/**
 * "Connect this server": the server a self-hosted Symplax is installed on,
 * added as its first server in one click.
 *
 * The installer makes an SSH key that only this API holds (mounted read-only at
 * SYMPLAX_HOST_KEY_FILE), allows it for root on the host, and records the host's
 * address and name. Connecting is then the ordinary add-server flow with that
 * key: the agent is installed over SSH and the server is set up as any other.
 * The setup leaves Docker and nginx as it finds them, which is what keeps
 * Symplax's own containers and the dashboard's nginx site running throughout.
 */
import { Router, Response } from 'express';
import { existsSync, readFileSync } from 'fs';
import { authenticate, AuthRequest } from '../middleware/auth';
import { requireAdmin } from '../middleware/requireAdmin';
import { prisma } from '../lib/prisma';
import { isSelfHosted } from '../lib/instance';
import { encrypt } from '../services/encryption.service';
import { installAgentOnServer } from './server.routes';
import { audit } from '../lib/audit';
import { getIO } from '../lib/socket';
import { cacheDelPattern } from '../lib/cache';

const router = Router();

export function installHost(env: NodeJS.ProcessEnv = process.env) {
  const keyFile = env.SYMPLAX_HOST_KEY_FILE || '/run/symplax/host_key';
  const ip = (env.SYMPLAX_HOST_IP || '').trim();
  const available = isSelfHosted(env) && !!ip && existsSync(keyFile);
  // The installer records the port sshd really listens on, so a box with SSH moved off 22
  // is reached (and its firewall rule written) on the right one.
  const port = Number(env.SYMPLAX_HOST_SSH_PORT) > 0 ? Number(env.SYMPLAX_HOST_SSH_PORT) : 22;
  return { available, ip, keyFile, port, name: (env.SYMPLAX_HOST_NAME || '').trim() || 'This server' };
}

async function hostServer(ip: string) {
  return prisma.server.findFirst({ where: { ipAddress: ip }, select: { id: true, name: true, status: true } });
}

/** Whether the install's own server can be connected, and whether it is. */
router.get('/', authenticate, requireAdmin, async (_req, res: Response) => {
  const host = installHost();
  if (!host.available) return res.json({ available: false, connected: false });
  const server = await hostServer(host.ip);
  res.json({ available: true, connected: !!server, server, ip: host.ip, name: host.name });
});

/** Thrown for what the person can fix or should be told, with the HTTP status to answer with. */
export class HostConnectError extends Error {
  constructor(message: string, readonly status: number, readonly server?: unknown) { super(message); }
}

/**
 * Adds the install's own server as `userId`'s first server: the server row, then the ordinary
 * agent install over SSH. Used by the button, and by sign-up for the first admin, so a new
 * install shows its own server working without anyone asking for it.
 */
export async function connectInstallHost(userId: string, ipAddress?: string) {
  const host = installHost();
  if (!host.available) {
    throw new HostConnectError('This install cannot connect its own server. It was not set up by the installer.', 404);
  }
  const existing = await hostServer(host.ip);
  if (existing) throw new HostConnectError('This server is already connected.', 409, existing);

  const privateKey = readFileSync(host.keyFile, 'utf8');
  const server = await prisma.server.create({
    data: {
      name: host.name,
      ipAddress: host.ip,
      port: host.port,
      username: 'root',
      privateKey: encrypt(privateKey),
      status: 'connecting',
      user: { connect: { id: userId } },
    } as any,
  });

  // The servers page adds it live, as it does any server being connected.
  try { getIO().to(`user-${userId}`).emit('server:created', server); } catch { /* no socket yet */ }
  await cacheDelPattern(`servers:${userId}:*`);

  try {
    await installAgentOnServer({ host: host.ip, port: host.port, username: 'root', privateKey, serverId: server.id });
  } catch (err: any) {
    await prisma.server.delete({ where: { id: server.id } }).catch(() => {});
    await cacheDelPattern(`servers:${userId}:*`);
    console.error('[InstanceHost] connect failed:', err);
    throw new HostConnectError(
      `Could not reach this server over SSH: ${err?.message || 'unknown error'}. Check that SSH is running on port ${host.port}.`, 502);
  }

  audit({ userId, action: 'server_added', status: 'success', message: `Connected the install's own server "${host.name}" (${host.ip})`, ipAddress, serverId: server.id });
  return { id: server.id, name: server.name, status: server.status };
}

router.post('/connect', authenticate, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const server = await connectInstallHost(req.user!.userId, req.ip);
    res.status(201).json({ server });
  } catch (err: any) {
    if (err instanceof HostConnectError) return res.status(err.status).json({ error: err.message, ...(err.server ? { server: err.server } : {}) });
    console.error('[InstanceHost] connect error:', err);
    res.status(500).json({ error: 'Could not connect this server.' });
  }
});

export default router;
