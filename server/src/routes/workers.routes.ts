import { Router, Response } from 'express';
import { prisma } from '../lib/prisma';
import { authenticate, AuthRequest } from '../middleware/auth';
import { deploymentWhereForDeveloper, deploymentWhereForUser } from '../lib/team-access';
import { meetsMinimumVersion } from '../lib/marketplace-catalog';
import { waitForServerAction } from '../lib/server-actions';
import { audit } from '../lib/audit';
import { workersFor } from '../lib/workers';

/**
 * An app's workers: always-on processes beside its web server, such as a Laravel
 * queue worker. Each runs in its own container from the app's image, variables and
 * volumes; the agent keeps them on the app's current version (see sync_workers).
 *
 * Reading is open to anyone on the app's team. Changing one is a developer's, as a
 * deploy is: a worker runs a command with the app's secrets.
 */
const router = Router();
router.use(authenticate);

export const WORKERS_MIN_AGENT_VERSION = '2.1.55';
const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MAX_WORKERS = 10;


const appSelect = { id: true, name: true, status: true, serverId: true, server: { select: { status: true, agentVersion: true, name: true } } } as const;

/** Why the server cannot run workers right now, or null when it can. */
function notReady(app: { status: string; server: { status: string; agentVersion: string | null; name: string } | null }): string | null {
  if (app.server?.status !== 'online') return 'This app\'s server is offline.';
  if (!meetsMinimumVersion(app.server?.agentVersion, WORKERS_MIN_AGENT_VERSION)) {
    return `Workers need agent ${WORKERS_MIN_AGENT_VERSION} or later on ${app.server?.name}. Update it from the server's Settings.`;
  }
  if (app.status !== 'deployed') return 'Deploy the app first: workers start from its running version.';
  return null;
}

/** Ask the agent and wait. Returns the live state of each worker, or an error to show. */
async function ask(serverId: string, userId: string, type: string, payload: object, timeoutMs: number) {
  const action = await prisma.serverAction.create({ data: { serverId, type, payload, status: 'pending', performedBy: userId } });
  const r = await waitForServerAction(action.id, timeoutMs);
  return r.ok ? { states: (r.result?.workers ?? []) as any[] } : { error: r.error || 'The server did not answer.' };
}

const sync = async (app: { id: string; serverId: string }, userId: string) =>
  ask(app.serverId, userId, 'workers_sync', { appId: app.id, workers: await workersFor(app.id) }, 90_000);

router.get('/deployments/:id/workers', async (req: AuthRequest, res: Response) => {
  const userId = req.user!.userId;
  const app = await prisma.deployment.findFirst({ where: deploymentWhereForUser(req.params.id, userId) as any, select: appSelect });
  if (!app) return res.status(404).json({ error: 'Deployment not found' });
  const workers = await workersFor(app.id);
  const blocked = notReady(app as any);
  // Live state only when asked: the tab asks, the deploy path never needs it.
  let states: any[] | null = null;
  let error: string | null = blocked;
  if (req.query.status === '1' && workers.length && !blocked) {
    const r = await ask(app.serverId, userId, 'workers_status', { appId: app.id, workers }, 20_000);
    states = r.states ?? null;
    error = r.error ?? null;
  }
  res.json({ workers, states, error, minAgentVersion: WORKERS_MIN_AGENT_VERSION });
});

router.post('/deployments/:id/workers', async (req: AuthRequest, res: Response) => {
  const userId = req.user!.userId;
  const app = await prisma.deployment.findFirst({ where: deploymentWhereForDeveloper(req.params.id, userId) as any, select: appSelect });
  if (!app) return res.status(404).json({ error: 'Deployment not found' });
  const name = String(req.body?.name ?? '').trim().toLowerCase();
  const command = String(req.body?.command ?? '').trim();
  if (!NAME.test(name)) return res.status(400).json({ error: 'Name it with lowercase letters, numbers and dashes, like queue or emails.' });
  if (!command || command.length > 2000) return res.status(400).json({ error: 'Give the command that starts it, like php artisan queue:work.' });
  const blocked = notReady(app as any);
  if (blocked) return res.status(409).json({ error: blocked });
  if ((await prisma.appWorker.count({ where: { deploymentId: app.id } })) >= MAX_WORKERS) {
    return res.status(409).json({ error: `An app can have up to ${MAX_WORKERS} workers.` });
  }
  if (await prisma.appWorker.findUnique({ where: { deploymentId_name: { deploymentId: app.id, name } } })) {
    return res.status(409).json({ error: `This app already has a worker called ${name}.` });
  }
  const worker = await prisma.appWorker.create({ data: { deploymentId: app.id, name, command } });
  audit({ userId, action: 'worker_created', status: 'success', message: `Worker ${name} added to ${app.name}`, ipAddress: req.ip });
  // Saved whatever the server says: the card shows the error and the next deploy retries.
  const r = await sync(app, userId);
  res.status(201).json({ worker, states: r.states ?? null, error: r.error ?? null });
});

router.patch('/deployments/:id/workers/:workerId', async (req: AuthRequest, res: Response) => {
  const userId = req.user!.userId;
  const app = await prisma.deployment.findFirst({ where: deploymentWhereForDeveloper(req.params.id, userId) as any, select: appSelect });
  if (!app) return res.status(404).json({ error: 'Deployment not found' });
  const worker = await prisma.appWorker.findFirst({ where: { id: req.params.workerId, deploymentId: app.id } });
  if (!worker) return res.status(404).json({ error: 'Worker not found' });
  const command = req.body?.command !== undefined ? String(req.body.command).trim() : worker.command;
  if (!command || command.length > 2000) return res.status(400).json({ error: 'Give the command that starts it, like php artisan queue:work.' });
  const blocked = notReady(app as any);
  if (blocked) return res.status(409).json({ error: blocked });
  const updated = await prisma.appWorker.update({ where: { id: worker.id }, data: { command } });
  audit({ userId, action: 'worker_updated', status: 'success', message: `Worker ${worker.name} on ${app.name} changed`, ipAddress: req.ip });
  const r = await sync(app, userId);
  res.json({ worker: updated, states: r.states ?? null, error: r.error ?? null });
});

router.delete('/deployments/:id/workers/:workerId', async (req: AuthRequest, res: Response) => {
  const userId = req.user!.userId;
  const app = await prisma.deployment.findFirst({ where: deploymentWhereForDeveloper(req.params.id, userId) as any, select: appSelect });
  if (!app) return res.status(404).json({ error: 'Deployment not found' });
  const worker = await prisma.appWorker.findFirst({ where: { id: req.params.workerId, deploymentId: app.id } });
  if (!worker) return res.status(404).json({ error: 'Worker not found' });
  await prisma.appWorker.delete({ where: { id: worker.id } });
  audit({ userId, action: 'worker_removed', status: 'success', message: `Worker ${worker.name} removed from ${app.name}`, ipAddress: req.ip });
  // Removed here whatever the server says; its container goes on the next sync or deploy.
  const r = notReady(app as any) ? { error: null } : await sync(app, userId);
  res.json({ ok: true, error: r.error ?? null });
});

router.post('/deployments/:id/workers/:workerId/restart', async (req: AuthRequest, res: Response) => {
  const userId = req.user!.userId;
  const app = await prisma.deployment.findFirst({ where: deploymentWhereForDeveloper(req.params.id, userId) as any, select: appSelect });
  if (!app) return res.status(404).json({ error: 'Deployment not found' });
  const worker = await prisma.appWorker.findFirst({ where: { id: req.params.workerId, deploymentId: app.id }, select: { id: true, name: true, command: true } });
  if (!worker) return res.status(404).json({ error: 'Worker not found' });
  const blocked = notReady(app as any);
  if (blocked) return res.status(409).json({ error: blocked });
  // A worker the server does not have yet (added while it was offline) is started, not restarted.
  const r = await ask(app.serverId, userId, 'worker_restart', { appId: app.id, worker }, 60_000);
  const final = r.error && /No such container|Could not restart/.test(r.error) ? await sync(app, userId) : r;
  audit({ userId, action: 'worker_restarted', status: final.error ? 'error' : 'success', message: `Worker ${worker.name} on ${app.name} restarted`, ipAddress: req.ip });
  res.status(final.error ? 502 : 200).json({ states: final.states ?? null, error: final.error ?? null });
});

router.get('/deployments/:id/workers/:workerId/logs', async (req: AuthRequest, res: Response) => {
  const userId = req.user!.userId;
  const app = await prisma.deployment.findFirst({ where: deploymentWhereForUser(req.params.id, userId) as any, select: appSelect });
  if (!app) return res.status(404).json({ error: 'Deployment not found' });
  const worker = await prisma.appWorker.findFirst({ where: { id: req.params.workerId, deploymentId: app.id }, select: { id: true } });
  if (!worker) return res.status(404).json({ error: 'Worker not found' });
  const tail = Math.min(Math.max(parseInt(String(req.query.tail ?? '200'), 10) || 200, 1), 2000);
  const action = await prisma.serverAction.create({
    data: { serverId: app.serverId, type: 'logs', payload: { type: 'docker', container: `symplax_worker_${app.id}_${worker.id}`, tail }, status: 'pending', performedBy: userId },
  });
  const r = await waitForServerAction(action.id, 20_000);
  if (!r.ok) return res.status(502).json({ error: r.error || 'The server could not read the logs.' });
  const text = String(r.result?.logs ?? '');
  res.json({ lines: text ? text.split('\n') : [] });
});

export default router;
