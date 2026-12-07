import { Client as SshClient } from 'ssh2';
import { prisma } from './prisma';
import { decrypt } from './encryption';

/**
 * Web console: an interactive root PTY on a customer's server, driven from the
 * dashboard.
 *
 * The PTY lives here, on the API, not in the browser and not in the agent. The
 * agent is poll-based and has no persistent channel, so routing an interactive
 * shell through it would mean inventing one; the API already holds each
 * server's SSH credentials and already opens connections for log streaming.
 *
 * A session deliberately outlives the socket that created it. Sockets drop for
 * reasons that have nothing to do with the shell (a laptop sleeping, a train
 * tunnel, a Vercel redeploy swapping the page), and killing a running
 * `apt upgrade` because of a two-second network blip is the kind of thing that
 * makes people stop trusting a tool. The PTY is held for GRACE_MS and the next
 * socket can reattach to it by id.
 */

/** How long a detached session survives without a socket attached. */
const GRACE_MS = 60_000;

/** No keystrokes for this long and the shell is closed. */
const IDLE_MS = 30 * 60_000;

/** Sessions one user may hold open on one server at a time. */
const MAX_SESSIONS_PER_SERVER = 4;

/**
 * Recording stops after this many bytes and the session is flagged truncated.
 *
 * Without a cap, one `cat /dev/urandom` or a tail of a large log writes
 * unbounded rows. Two megabytes is far more than a human-driven session
 * produces and small enough that a runaway one is harmless.
 */
const RECORDING_BYTE_CAP = 2 * 1024 * 1024;

/** How often buffered output is written to the recording. */
const FLUSH_MS = 2_000;

/**
 * Largest single output payload pushed to the browser at once.
 *
 * xterm.js will happily try to render whatever it is given, so a command that
 * dumps megabytes locks up the operator's own tab. Output is coalesced per
 * tick and anything past this is dropped with a visible notice, which is worse
 * than perfect fidelity and much better than a frozen browser.
 */
const MAX_CHUNK_BYTES = 128 * 1024;

type Pending = { direction: 'in' | 'out'; data: string };

interface Session {
  id: string;
  userId: string;
  serverId: string;
  conn: SshClient;
  stream: any;
  /**
   * Null while detached: the socket went away but the shell is still alive.
   *
   * Takes the session id because the caller wires this up before the id
   * exists, and a browser with several terminals open needs to know which one
   * a given burst of output belongs to.
   */
  emit: ((sessionId: string, data: string) => void) | null;
  detachedTimer: NodeJS.Timeout | null;
  flushTimer: NodeJS.Timeout;
  idleTimer: NodeJS.Timeout;
  pending: Pending[];
  seq: number;
  bytes: number;
  truncated: boolean;
  closing: boolean;
}

const sessions = new Map<string, Session>();

function countFor(userId: string, serverId: string) {
  let n = 0;
  for (const s of sessions.values()) if (s.userId === userId && s.serverId === serverId) n++;
  return n;
}

async function flush(s: Session) {
  if (s.pending.length === 0) return;
  const batch = s.pending;
  s.pending = [];
  // Coalesce consecutive same-direction writes so a chatty shell does not
  // produce one row per keystroke.
  const rows: { sessionId: string; seq: number; direction: string; data: string }[] = [];
  for (const p of batch) {
    const last = rows[rows.length - 1];
    if (last && last.direction === p.direction) last.data += p.data;
    else rows.push({ sessionId: s.id, seq: s.seq++, direction: p.direction, data: p.data });
  }
  try {
    await prisma.consoleRecordingChunk.createMany({ data: rows });
    await prisma.consoleSession.update({
      where: { id: s.id },
      data: { bytes: s.bytes, truncated: s.truncated },
    });
  } catch (err) {
    // A failed recording write must never take the shell down with it. The
    // operator is mid-command; losing the audit trail is the lesser harm, and
    // it is visible in the logs.
    console.error(`[console] recording flush failed for ${s.id}:`, err);
  }
}

function record(s: Session, direction: 'in' | 'out', data: string) {
  if (s.truncated) return;
  if (s.bytes + data.length > RECORDING_BYTE_CAP) {
    s.truncated = true;
    s.pending.push({ direction: 'out', data: '\r\n[recording truncated: session exceeded the size cap]\r\n' });
    return;
  }
  s.bytes += data.length;
  s.pending.push({ direction, data });
}

function armIdle(s: Session) {
  clearTimeout(s.idleTimer);
  s.idleTimer = setTimeout(() => {
    s.emit?.(s.id, '\r\n\u001b[33m[session closed: idle]\u001b[0m\r\n');
    void closeSession(s.id, 'idle');
  }, IDLE_MS);
}

export async function closeSession(sessionId: string, reason: string) {
  const s = sessions.get(sessionId);
  if (!s || s.closing) return;
  s.closing = true;
  sessions.delete(sessionId);
  clearTimeout(s.idleTimer);
  clearInterval(s.flushTimer);
  if (s.detachedTimer) clearTimeout(s.detachedTimer);
  try { s.stream?.end(); } catch {}
  try { s.conn.end(); } catch {}
  await flush(s);
  try {
    await prisma.consoleSession.update({
      where: { id: sessionId },
      data: { endedAt: new Date(), endReason: reason, bytes: s.bytes, truncated: s.truncated },
    });
  } catch (err) {
    console.error(`[console] could not close ${sessionId}:`, err);
  }
}

/**
 * Open a PTY on a server and start recording it.
 *
 * `authorizedServer` is the already-authorized row: this function does not
 * decide who may open a console. That check belongs with the socket layer,
 * which knows the authenticated user, and keeping it there means there is one
 * place to read rather than two to keep in agreement.
 */
export async function openSession(params: {
  userId: string;
  server: { id: string; ipAddress: string; port: number | null; username: string | null; privateKey: string | null; password: string | null };
  cols: number;
  rows: number;
  emit: (sessionId: string, data: string) => void;
  onExit: (sessionId: string) => void;
}): Promise<{ sessionId: string } | { error: string }> {
  const { userId, server, emit, onExit } = params;

  if (countFor(userId, server.id) >= MAX_SESSIONS_PER_SERVER) {
    return { error: `You already have ${MAX_SESSIONS_PER_SERVER} console sessions open on this server.` };
  }

  const privateKey = server.privateKey ? decrypt(server.privateKey) : undefined;
  const password = server.password ? decrypt(server.password) : undefined;
  if (!privateKey && !password) return { error: 'No SSH credentials are stored for this server.' };

  const row = await prisma.consoleSession.create({
    data: { serverId: server.id, userId },
    select: { id: true },
  });

  return new Promise((resolve) => {
    const conn = new SshClient();
    let settled = false;

    conn.on('ready', () => {
      conn.shell(
        { term: 'xterm-256color', cols: params.cols || 80, rows: params.rows || 24 },
        async (err, stream) => {
          if (err) {
            if (!settled) { settled = true; resolve({ error: `Could not start a shell: ${err.message}` }); }
            try { conn.end(); } catch {}
            await prisma.consoleSession.update({
              where: { id: row.id },
              data: { endedAt: new Date(), endReason: 'error' },
            }).catch(() => {});
            return;
          }

          const s: Session = {
            id: row.id, userId, serverId: server.id, conn, stream,
            emit, detachedTimer: null,
            flushTimer: setInterval(() => void flush(s), FLUSH_MS),
            idleTimer: setTimeout(() => {}, 0),
            pending: [], seq: 0, bytes: 0, truncated: false, closing: false,
          };
          sessions.set(row.id, s);
          armIdle(s);

          // Coalesce per tick: many small writes from a shell become one frame
          // for the browser, and an oversized burst is clipped rather than
          // forwarded whole.
          let outBuf = '';
          let scheduled = false;
          const pushOut = () => {
            scheduled = false;
            if (!outBuf) return;
            let data = outBuf;
            outBuf = '';
            if (data.length > MAX_CHUNK_BYTES) {
              data = data.slice(0, MAX_CHUNK_BYTES) + '\r\n\u001b[33m[output truncated]\u001b[0m\r\n';
            }
            record(s, 'out', data);
            s.emit?.(s.id, data);
          };
          const onData = (buf: Buffer) => {
            outBuf += buf.toString('utf8');
            if (!scheduled) { scheduled = true; setImmediate(pushOut); }
          };
          stream.on('data', onData);
          stream.stderr?.on('data', onData);

          stream.on('close', () => {
            s.emit?.(s.id, '\r\n\u001b[90m[session ended]\u001b[0m\r\n');
            onExit(s.id);
            void closeSession(s.id, 'server');
          });

          if (!settled) { settled = true; resolve({ sessionId: row.id }); }
        }
      );
    });

    conn.on('error', async (err) => {
      if (!settled) { settled = true; resolve({ error: `SSH error: ${err.message}` }); }
      await prisma.consoleSession.update({
        where: { id: row.id },
        data: { endedAt: new Date(), endReason: 'error' },
      }).catch(() => {});
    });

    conn.connect({
      host: server.ipAddress,
      port: server.port ?? 22,
      username: server.username ?? 'root',
      readyTimeout: 20_000,
      keepaliveInterval: 10_000,
      keepaliveCountMax: 6,
      ...(privateKey ? { privateKey } : { password }),
    });
  });
}

export function writeToSession(sessionId: string, userId: string, data: string): boolean {
  const s = sessions.get(sessionId);
  // The ownership check is here as well as at the socket layer: a session id
  // is the only thing needed to type into a root shell, so it is worth being
  // certain the id belongs to the caller rather than trusting the caller.
  if (!s || s.userId !== userId) return false;
  record(s, 'in', data);
  armIdle(s);
  try { s.stream.write(data); } catch { return false; }
  return true;
}

export function resizeSession(sessionId: string, userId: string, cols: number, rows: number): boolean {
  const s = sessions.get(sessionId);
  if (!s || s.userId !== userId) return false;
  try { s.stream.setWindow(rows, cols, 0, 0); } catch { return false; }
  return true;
}

/**
 * The socket went away. Hold the shell briefly rather than killing it.
 */
export function detachSession(sessionId: string) {
  const s = sessions.get(sessionId);
  if (!s) return;
  s.emit = null;
  if (s.detachedTimer) clearTimeout(s.detachedTimer);
  s.detachedTimer = setTimeout(() => void closeSession(sessionId, 'disconnected'), GRACE_MS);
}

/** A new socket claims an existing shell. Returns false if it is gone. */
export function reattachSession(sessionId: string, userId: string, emit: (sessionId: string, data: string) => void): boolean {
  const s = sessions.get(sessionId);
  if (!s || s.userId !== userId) return false;
  if (s.detachedTimer) { clearTimeout(s.detachedTimer); s.detachedTimer = null; }
  s.emit = emit;
  return true;
}

export function sessionsForSocketUser(userId: string): string[] {
  return [...sessions.values()].filter((s) => s.userId === userId).map((s) => s.id);
}

/** The server a person's open shell is on, or null if they have no such session. */
export function serverIdOfSession(sessionId: string, userId: string): string | null {
  const s = sessions.get(sessionId);
  return s && s.userId === userId ? s.serverId : null;
}

/**
 * Close every shell a person has open on these servers.
 *
 * A console is root, so it must not outlive the standing that allowed it: when
 * someone is removed from a team or demoted from admin, the shells they opened as an
 * admin end with that change instead of running until they close them.
 */
export async function closeSessionsForUserOnServers(userId: string, serverIds: string[], reason: string): Promise<number> {
  const ids = [...sessions.values()]
    .filter((s) => s.userId === userId && serverIds.includes(s.serverId))
    .map((s) => s.id);
  for (const id of ids) await closeSession(id, reason);
  return ids.length;
}
