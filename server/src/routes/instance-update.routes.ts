/**
 * Updating a self-hosted install: Symplax itself, and the agents on its servers.
 *
 *  - GET  /        what this install runs, what is newest, whether it can update itself
 *  - POST /check   look again now
 *  - POST /apply   update Symplax: runs the installer again on the install's own server, through
 *                  that server's agent. The installer keeps every secret and all data, pulls the
 *                  new images and restarts; it is the same thing as running it by hand.
 *  - POST /agents/:serverId   update one server's agent (SSH first; if that fails and the agent
 *                  is alive, it is asked to replace itself)
 */
import { Router, Response } from 'express';
import { authenticate, AuthRequest } from '../middleware/auth';
import { requireAdmin } from '../middleware/requireAdmin';
import { prisma } from '../lib/prisma';
import { isSelfHosted } from '../lib/instance';
import { decrypt } from '../services/encryption.service';
import { audit } from '../lib/audit';
import { serverWhereForAdmin } from '../lib/team-access';
import { bundledAgentVersion, queueAgentSelfUpdate } from '../lib/agent-self-update';
import { latestRelease, updateAvailable, parseSemver } from '../lib/release-check';
import { autoUpdateDisabled } from '../services/agent-auto-update.service';
import { installAgentOnServer } from './server.routes';
import { installHost } from './instance-host.routes';

const router = Router();

export const currentVersion = (env: NodeJS.ProcessEnv = process.env) => (env.SYMPLAX_VERSION || 'dev').trim();

const DEFAULT_INSTALL_URL = 'https://symplax.com/install.sh';

/**
 * The shell command the host's agent runs. Detached from the agent (systemd-run, or setsid), because
 * the update restarts Symplax and the agent must not wait for, or be killed with, it. Only a
 * validated x.y.z and a plain https address are ever put into it.
 */
export function buildUpdateCommand(version: string, installUrl = DEFAULT_INSTALL_URL): string {
  if (!parseSemver(version) || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error('not a release version');
  if (!/^https:\/\/[a-z0-9.-]+(:\d+)?\/[\w./-]*$/i.test(installUrl)) throw new Error('not a plain https address');
  const inner = `curl -fsSL ${installUrl} | SYMPLAX_VERSION=${version} bash >> /var/log/symplax-update.log 2>&1`;
  return `if command -v systemd-run >/dev/null 2>&1; then systemd-run --no-block --collect --unit=symplax-update bash -c '${inner}'; else nohup setsid bash -c '${inner}' >/dev/null 2>&1 & fi`;
}

async function hostState() {
  const host = installHost();
  if (!host.available) return { server: null as null | { id: string; status: string; lastSeen: Date | null }, online: false };
  const server = await prisma.server.findFirst({ where: { ipAddress: host.ip }, select: { id: true, status: true, lastSeen: true } });
  const online = !!server && server.status === 'online' && !!server.lastSeen && Date.now() - new Date(server.lastSeen).getTime() < 2 * 60_000;
  return { server, online };
}

async function info(refresh = false) {
  const { latest, checkedAt } = await latestRelease({ force: refresh });
  const current = currentVersion();
  const host = await hostState();
  return {
    current,
    latest,
    available: updateAvailable(current, latest),
    checkedAt,
    // null when the registry could not be reached, so the page can say so instead of "up to date".
    checked: latest !== null,
    host: { connected: !!host.server, online: host.online },
    agent: { bundled: bundledAgentVersion, autoUpdate: !autoUpdateDisabled() },
  };
}

router.get('/', authenticate, requireAdmin, async (_req, res: Response) => {
  if (!isSelfHosted()) return res.status(404).end();
  res.json(await info());
});

router.post('/check', authenticate, requireAdmin, async (_req, res: Response) => {
  if (!isSelfHosted()) return res.status(404).end();
  res.json(await info(true));
});

router.post('/apply', authenticate, requireAdmin, async (req: AuthRequest, res: Response) => {
  if (!isSelfHosted()) return res.status(404).end();
  const state = await info(true);
  if (!state.available || !state.latest) return res.status(409).json({ error: 'This install is already on the newest version.' });
  const host = await hostState();
  if (!host.server) {
    return res.status(409).json({ error: 'This install cannot update itself until its own server is connected (Servers, Connect this server). Or run the installer by hand.', code: 'HOST_NOT_CONNECTED' });
  }
  if (!host.online) {
    return res.status(409).json({ error: 'This install\'s own server is not reporting right now, so it cannot be asked to update. Try again in a minute.', code: 'HOST_OFFLINE' });
  }

  const command = buildUpdateCommand(state.latest, process.env.SYMPLAX_INSTALL_URL || DEFAULT_INSTALL_URL);
  const action = await prisma.serverAction.create({
    data: { serverId: host.server.id, type: 'shell_exec', status: 'pending', payload: { command }, performedBy: req.user!.userId },
  });
  audit({ userId: req.user!.userId, action: 'symplax_update', status: 'success', message: `Update to ${state.latest} started (was ${state.current})`, ipAddress: req.ip, serverId: host.server.id });
  res.status(202).json({ queued: true, target: state.latest, actionId: action.id });
});

router.post('/agents/:serverId', authenticate, async (req: AuthRequest, res: Response) => {
  if (!isSelfHosted()) return res.status(404).end();
  const { serverId } = req.params;
  const server = await prisma.server.findFirst({ where: serverWhereForAdmin(serverId, req.user!.userId) as any });
  if (!server) return res.status(404).json({ error: 'Server not found' });
  if (server.agentVersion === bundledAgentVersion) return res.json({ ok: true, upToDate: true });

  await (prisma.server as any).update({ where: { id: serverId }, data: { lastAgentUpdateAt: new Date(), lastAgentUpdateStatus: 'updating' } });
  try {
    await installAgentOnServer({
      host: server.ipAddress,
      port: server.port,
      username: server.username,
      password: server.password ? decrypt(server.password) : undefined,
      privateKey: server.privateKey ? decrypt(server.privateKey) : undefined,
      serverId: server.id,
    });
    await (prisma.server as any).update({ where: { id: serverId }, data: { lastAgentUpdateAt: new Date(), lastAgentUpdateStatus: 'success' } });
    audit({ userId: req.user!.userId, action: 'agent_update', status: 'success', message: `Agent updated on ${server.name}`, ipAddress: req.ip, serverId });
    return res.json({ ok: true, via: 'ssh' });
  } catch (err: any) {
    // SSH did not work. A live agent can still replace itself.
    const outcome = await queueAgentSelfUpdate(serverId).catch((e: any) => ({ queued: false as const, reason: e?.message || 'could not queue' }));
    await (prisma.server as any).update({ where: { id: serverId }, data: { lastAgentUpdateStatus: outcome.queued ? 'queued_self_update' : 'failed' } }).catch(() => {});
    if (outcome.queued) return res.json({ ok: true, via: outcome.via, note: 'The agent will apply this itself within a minute.' });
    return res.status(500).json({ error: err?.message || 'Update failed' });
  }
});

export default router;
