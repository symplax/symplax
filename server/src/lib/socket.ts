import { Server as SocketIOServer } from 'socket.io';
import { Server as HttpServer } from 'http';
import { Client as SshClient } from 'ssh2';
import { prisma } from './prisma';
import { decrypt } from './encryption';
import { verifyToken } from './jwt';
import { logStreamCommand } from './log-stream-command';
import {
  serverWhereForUser,
  serverWhereForAdmin,
  deploymentWhereForUser,
  databaseWhereForUser,
} from './team-access';
import {
  openSession,
  writeToSession,
  resizeSession,
  detachSession,
  reattachSession,
  closeSession,
  serverIdOfSession,
} from './console-session';

let io: SocketIOServer | null = null;

// Track active log streams: "socketId:serverId:container" → cleanup fn
const activeStreams = new Map<string, () => void>();

function streamKey(socketId: string, serverId: string, container: string) {
  return `${socketId}:${serverId}:${container}`;
}

/**
 * Whether this user may join a room.
 *
 * Rooms were joined on request with no check at all, so any connected client
 * could sit in `user-<someone else's id>`, or any deployment or database room,
 * and receive that account's events. Every room name encodes the id of the
 * thing it belongs to, so each one resolves to an ownership query.
 *
 * Unknown prefixes are refused rather than allowed. A new room type should
 * fail closed and be noticed here, not quietly broadcast to everyone.
 */
async function canJoinRoom(userId: string, room: string): Promise<boolean> {
  const sep = room.lastIndexOf('-');
  if (sep <= 0) return false;
  const prefix = room.slice(0, sep);
  const id = room.slice(sep + 1);
  if (!id) return false;

  switch (prefix) {
    case 'user':
      return id === userId;
    case 'server':
      return !!(await prisma.server.findFirst({ where: serverWhereForUser(id, userId), select: { id: true } }));
    // 'action' rooms are keyed by deployment id, same as 'deployment'.
    case 'deployment':
    case 'action':
      return !!(await prisma.deployment.findFirst({
        where: deploymentWhereForUser(id, userId) as any,
        select: { id: true },
      }));
    case 'execution': {
      // Keyed by execution id, so resolve to its deployment before checking.
      const exec = await prisma.deploymentExecution.findUnique({
        where: { id },
        select: { deploymentId: true },
      });
      if (!exec) return false;
      return !!(await prisma.deployment.findFirst({
        where: deploymentWhereForUser(exec.deploymentId, userId) as any,
        select: { id: true },
      }));
    }
    case 'database':
    case 'db-backups':
      return !!(await prisma.database.findFirst({
        where: databaseWhereForUser(id, userId) as any,
        select: { id: true },
      }));
    default:
      return false;
  }
}

function killStream(key: string) {
  const end = activeStreams.get(key);
  if (end) {
    try { end(); } catch {}
    activeStreams.delete(key);
  }
}

export const initSocket = (server: HttpServer) => {
  const defaultOrigins = ['http://localhost:3000', 'http://127.0.0.1:3000', 'http://localhost:3002', 'http://127.0.0.1:3002'];
  const corsOrigin = process.env.FRONTEND_URL
    ? Array.from(new Set([process.env.FRONTEND_URL, ...defaultOrigins]))
    : defaultOrigins;

  io = new SocketIOServer(server, {
    cors: {
      origin: corsOrigin,
      methods: ['GET', 'POST'],
      credentials: true,
    },
    allowEIO3: true,
    transports: ['websocket', 'polling'],
    pingInterval: 25000,
    pingTimeout: 60000,
  });

  /**
   * Authenticate the connection before any handler can run.
   *
   * There was no check of any kind here. A socket arrived, and from that point
   * it could stream `docker logs -f` off any server on the platform by naming
   * its id, which the API served by decrypting that customer's SSH credentials
   * and connecting on the caller's behalf. The same token the REST API already
   * requires is now required to open the socket at all, and the user is taken
   * from the verified token rather than from anything the client sends later.
   */
  io.use(async (socket, next) => {
    try {
      const token: unknown = socket.handshake.auth?.token;
      if (typeof token !== 'string' || !token) return next(new Error('UNAUTHENTICATED'));

      const decoded = verifyToken(token);
      // The session row is the revocation list: a signed token whose session
      // was deleted (logout, or an account locked out) must stop working here
      // exactly as it does on the REST side.
      const session = await prisma.session.findUnique({ where: { token }, select: { userId: true } });
      if (!session || session.userId !== decoded.userId) return next(new Error('UNAUTHENTICATED'));

      socket.data.userId = decoded.userId;
      return next();
    } catch {
      return next(new Error('UNAUTHENTICATED'));
    }
  });

  io.on('connection', (socket) => {
    const userId: string = socket.data.userId;
    console.log(`[Socket.io] Client connected: ${socket.id} (user ${userId})`);

    // Handlers read fields straight off what arrives, and one that throws takes the whole
    // API down with it. A message of the wrong shape is dropped before it reaches them.
    socket.use(([event, payload], next) => {
      const room = event === 'subscribe' || event === 'unsubscribe';
      if (room ? typeof payload === 'string' : typeof payload === 'object' && payload !== null) next();
    });

    // ── Room subscriptions ──────────────────────────────────────────────────
    socket.on('subscribe', async (room: string) => {
      if (typeof room !== 'string' || !room) return;
      if (socket.rooms.has(room)) return;
      if (!(await canJoinRoom(userId, room))) {
        console.warn(`[Socket.io] Refused ${socket.id} (user ${userId}) room: ${room}`);
        socket.emit('subscribe-denied', { room });
        return;
      }
      socket.join(room);
      console.log(`[Socket.io] Client ${socket.id} joined room: ${room}`);
    });

    socket.on('unsubscribe', (room: string) => {
      socket.leave(room);
      console.log(`[Socket.io] Client ${socket.id} left room: ${room}`);
    });

    // ── Live log streaming via SSH ──────────────────────────────────────────
    socket.on('start-log-stream', async ({ serverId, container, tail = 200 }: {
      serverId: string;
      container: string;
      tail?: number;
    }) => {
      // Built here, before anything else, so a name that is not a container name goes no further.
      const cmd = logStreamCommand(container, tail);
      if (!serverId || !cmd) {
        socket.emit('log-stream-error', { error: 'A server and a valid container name are required' });
        return;
      }

      const key = streamKey(socket.id, serverId, container);
      killStream(key); // kill any prior stream for same key

      try {
        // Scoped to the caller. This was findUnique by id alone, so naming any
        // server id streamed that customer's container logs over this socket.
        const srv = await prisma.server.findFirst({ where: serverWhereForUser(serverId, userId) });
        if (!srv) {
          // Deliberately the same message whether the server does not exist or
          // belongs to someone else, so this cannot be used to enumerate ids.
          socket.emit('log-stream-error', { error: 'Server not found' });
          return;
        }

        const authPrivateKey = srv.privateKey ? decrypt(srv.privateKey) : undefined;
        const authPassword   = srv.password   ? decrypt(srv.password)   : undefined;

        if (!authPrivateKey && !authPassword) {
          socket.emit('log-stream-error', { error: 'No SSH credentials available for this server' });
          return;
        }

        const conn = new SshClient();
        let destroyed = false;

        const cleanup = () => {
          if (destroyed) return;
          destroyed = true;
          try { conn.end(); } catch {}
          activeStreams.delete(key);
        };

        activeStreams.set(key, cleanup);

        conn.on('ready', () => {
          conn.exec(cmd, (err, stream) => {
            if (err) {
              socket.emit('log-stream-error', { error: `Exec error: ${err.message}` });
              cleanup();
              return;
            }

            // Update cleanup to also destroy the exec stream
            activeStreams.set(key, () => {
              if (destroyed) return;
              destroyed = true;
              try { stream.destroy(); } catch {}
              try { conn.end(); } catch {}
              activeStreams.delete(key);
            });

            // stdout and stderr are buffered separately and tagged, rather
            // than merged into one untagged stream. Which channel a line came
            // from is the only trustworthy severity signal a container gives
            // us: guessing from the text marks "Error tracking disabled" - an
            // informational line n8n prints on every boot - as an error.
            let outBuf = '';
            let errBuf = '';
            const makeFlush = (src: 'stdout' | 'stderr') => (data: Buffer) => {
              let buf = src === 'stderr' ? errBuf : outBuf;
              buf += data.toString();
              const parts = buf.split('\n');
              buf = parts.pop() ?? '';
              if (src === 'stderr') errBuf = buf;
              else outBuf = buf;
              for (const line of parts) {
                if (line.trim()) socket.emit('log-stream-line', { line, src });
              }
            };

            stream.on('data', makeFlush('stdout'));
            stream.stderr?.on('data', makeFlush('stderr'));

            stream.on('close', () => {
              // Flush any remaining buffer content
              if (outBuf.trim()) socket.emit('log-stream-line', { line: outBuf, src: 'stdout' });
              if (errBuf.trim()) socket.emit('log-stream-line', { line: errBuf, src: 'stderr' });
              socket.emit('log-stream-end', {});
              cleanup();
            });
          });
        });

        conn.on('error', (err) => {
          socket.emit('log-stream-error', { error: `SSH error: ${err.message}` });
          cleanup();
        });

        const sshConfig: any = {
          host: srv.ipAddress,
          port: srv.port ?? 22,
          username: srv.username ?? 'root',
          readyTimeout: 20000,
          keepaliveInterval: 10000,  // send keepalive every 10s to prevent ECONNRESET
          keepaliveCountMax: 6,      // allow 6 missed keepalives (~60s) before giving up
        };
        if (authPrivateKey) sshConfig.privateKey = authPrivateKey;
        else sshConfig.password = authPassword;

        conn.connect(sshConfig);

      } catch (err: any) {
        socket.emit('log-stream-error', { error: err.message });
      }
    });

    socket.on('stop-log-stream', ({ serverId, container }: { serverId: string; container: string }) => {
      const key = streamKey(socket.id, serverId, container);
      killStream(key);
      console.log(`[Socket.io] Stopped log stream ${key}`);
    });


    // ── Web console (interactive PTY) ───────────────────────────────────────
    //
    // Every handler authorizes against socket.data.userId, never against
    // anything the client sends. A session id is enough to type into a root
    // shell, so each one is also re-checked inside the session manager.
    const ownedSessions = new Set<string>();

    // A console is root on the server, so it is for the owner and admins only, not for
    // every member who can see the server. Checked when it opens, when a shell is
    // reclaimed after a reconnect, and again while it is in use, so a demotion ends it
    // within the interval instead of whenever the person closes the tab.
    const mayUseConsole = async (serverId: string) =>
      !!(await prisma.server.findFirst({ where: serverWhereForAdmin(serverId, userId), select: { id: true } }));
    const STANDING_RECHECK_MS = 30_000;
    const standingCheckedAt = new Map<string, number>();

    socket.on('console:open', async ({ serverId, cols, rows }: { serverId: string; cols?: number; rows?: number }) => {
      try {
        if (typeof serverId !== 'string' || !serverId) return;
        const server = await prisma.server.findFirst({
          where: serverWhereForAdmin(serverId, userId),
          select: { id: true, ipAddress: true, port: true, username: true, privateKey: true, password: true, status: true },
        });
        if (!server) {
          socket.emit('console:error', { error: 'Only the owner and admins can open a console on this server.' });
          return;
        }
        if (server.status !== 'online') {
          socket.emit('console:error', { error: 'This server is not online.' });
          return;
        }

        const result = await openSession({
          userId,
          server,
          cols: cols ?? 80,
          rows: rows ?? 24,
          emit: (sid, data) => socket.emit('console:output', { sessionId: sid, data }),
          onExit: (id) => { ownedSessions.delete(id); socket.emit('console:exit', { sessionId: id }); },
        });

        if ('error' in result) {
          socket.emit('console:error', { error: result.error });
          return;
        }
        ownedSessions.add(result.sessionId);
        socket.emit('console:ready', { sessionId: result.sessionId });
      } catch (err: any) {
        socket.emit('console:error', { error: err?.message || 'Could not open a console' });
      }
    });

    socket.on('console:input', async ({ sessionId, data }: { sessionId: string; data: string }) => {
      if (typeof sessionId !== 'string' || typeof data !== 'string') return;
      const last = standingCheckedAt.get(sessionId) ?? 0;
      if (Date.now() - last > STANDING_RECHECK_MS) {
        const serverId = serverIdOfSession(sessionId, userId);
        if (serverId && !(await mayUseConsole(serverId))) {
          ownedSessions.delete(sessionId);
          await closeSession(sessionId, 'access-removed');
          socket.emit('console:error', { sessionId, error: 'Your access to this console has ended.' });
          return;
        }
        standingCheckedAt.set(sessionId, Date.now());
      }
      if (!writeToSession(sessionId, userId, data)) {
        socket.emit('console:error', { sessionId, error: 'Session is no longer open' });
      }
    });

    socket.on('console:resize', ({ sessionId, cols, rows }: { sessionId: string; cols: number; rows: number }) => {
      if (typeof sessionId !== 'string') return;
      resizeSession(sessionId, userId, Math.max(2, cols | 0), Math.max(2, rows | 0));
    });

    socket.on('console:close', async ({ sessionId }: { sessionId: string }) => {
      if (typeof sessionId !== 'string' || !ownedSessions.has(sessionId)) return;
      ownedSessions.delete(sessionId);
      await closeSession(sessionId, 'closed');
    });

    // Reclaim a shell after a reconnect, so a dropped socket does not kill a
    // running command.
    socket.on('console:reattach', async ({ sessionId }: { sessionId: string }) => {
      if (typeof sessionId !== 'string') return;
      const serverId = serverIdOfSession(sessionId, userId);
      if (serverId && !(await mayUseConsole(serverId))) {
        await closeSession(sessionId, 'access-removed');
        socket.emit('console:reattached', { sessionId, ok: false });
        return;
      }
      const ok = reattachSession(sessionId, userId, (sid, data) => socket.emit('console:output', { sessionId: sid, data }));
      if (ok) ownedSessions.add(sessionId);
      socket.emit('console:reattached', { sessionId, ok });
    });

    // ── Cleanup on disconnect ───────────────────────────────────────────────
    socket.on('disconnect', () => {
      console.log(`[Socket.io] Client disconnected: ${socket.id}`);
      // Kill all active streams owned by this socket
      for (const key of [...activeStreams.keys()]) {
        if (key.startsWith(socket.id + ':')) killStream(key);
      }
      // Console sessions are detached rather than killed: the shell is held
      // briefly so a reconnect can reclaim it mid-command.
      for (const id of ownedSessions) detachSession(id);
    });
  });

  return io;
};

export const getIO = () => {
  if (!io) throw new Error('Socket.io has not been initialized!');
  return io;
};

export const getSocketCount = () => io?.sockets.sockets.size ?? 0;
