/**
 * Settings > Storage > "Symplax backup", on a self-hosted install, for its admin.
 *
 *  - GET  /                 whether it is on, the last result, the copies kept on this server
 *  - POST /enable           turns it on; returns the recovery key (made once, kept)
 *  - GET  /key              the recovery key again
 *  - POST /run              back up now
 *  - GET  /download/:name   one of the copies on this server
 *  - POST /disable
 *  - POST /reconnect        after a restore onto a new address: point every server's agent at it
 */
import { Router, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { authenticate, AuthRequest } from '../middleware/auth';
import { requireAdmin } from '../middleware/requireAdmin';
import { isSelfHosted } from '../lib/instance';
import { audit } from '../lib/audit';
import { prisma } from '../lib/prisma';
import { decrypt } from '../services/encryption.service';
import { installAgentOnServer } from './server.routes';
import { acknowledgeMove, enableInstanceBackup, disableInstanceBackup, recoveryKey, runInstanceBackup, backupFile, instanceBackupState } from '../services/instance-backup.service';

const router = Router();
router.use(authenticate, requireAdmin, (_req, res, next) => (isSelfHosted() ? next() : void res.status(404).end()));

// The key and the backups are the keys to everything: slow down anything guessing at them.
const slow = rateLimit({ windowMs: 10 * 60_000, max: 30, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many attempts. Try again in a few minutes.' } });

router.get('/', async (_req, res: Response) => res.json(await instanceBackupState()));

router.post('/enable', slow, async (req: AuthRequest, res: Response) => {
  const key = await enableInstanceBackup();
  audit({ userId: req.user!.userId, action: 'instance_backup_enable', status: 'success', message: 'Symplax backups turned on', ipAddress: req.ip });
  res.json({ recoveryKey: key, ...(await instanceBackupState()) });
});

router.get('/key', slow, async (req: AuthRequest, res: Response) => {
  const key = await recoveryKey();
  if (!key) return res.status(404).json({ error: 'Backups have not been turned on.' });
  audit({ userId: req.user!.userId, action: 'instance_backup_key_shown', status: 'success', message: 'The recovery key was shown', ipAddress: req.ip });
  res.json({ recoveryKey: key });
});

router.post('/run', slow, async (req: AuthRequest, res: Response) => {
  try {
    await runInstanceBackup();
    res.json(await instanceBackupState());
  } catch (e: any) {
    res.status(400).json({ error: String(e?.message || 'The backup could not be made.') });
  }
});

router.get('/download/:name', slow, async (req: AuthRequest, res: Response) => {
  const file = await backupFile(String(req.params.name));
  if (!file) return res.status(404).json({ error: 'That backup is no longer on this server.' });
  audit({ userId: req.user!.userId, action: 'instance_backup_download', status: 'success', message: `Downloaded ${req.params.name}`, ipAddress: req.ip });
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${req.params.name}"`);
  res.send(file);
});

router.post('/disable', async (req: AuthRequest, res: Response) => {
  await disableInstanceBackup();
  audit({ userId: req.user!.userId, action: 'instance_backup_disable', status: 'success', message: 'Symplax backups turned off', ipAddress: req.ip });
  res.json(await instanceBackupState());
});

/**
 * Each server's agent keeps the address of the Symplax it reports to. After a restore onto a new
 * address those are wrong, so each is installed again over SSH with the saved login, which writes
 * the current address. A server whose login no longer works is named, and is reconnected by hand.
 */
router.post('/reconnect', slow, async (req: AuthRequest, res: Response) => {
  const servers = await prisma.server.findMany({ select: { id: true, name: true, ipAddress: true, port: true, username: true, password: true, privateKey: true } });
  const results: { id: string; name: string; ok: boolean; error?: string }[] = [];
  for (const server of servers) {
    try {
      await Promise.race([
        installAgentOnServer({
          host: server.ipAddress, port: server.port, username: server.username,
          password: server.password ? decrypt(server.password) : undefined,
          privateKey: server.privateKey ? decrypt(server.privateKey) : undefined,
          serverId: server.id,
        }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('It did not answer in time.')), 180_000)),
      ]);
      results.push({ id: server.id, name: server.name, ok: true });
    } catch (e: any) {
      results.push({ id: server.id, name: server.name, ok: false, error: String(e?.message || 'Could not connect.').slice(0, 160) });
    }
  }
  // Done when every server took the new address; otherwise the notice stays, with the ones that did not.
  if (results.length > 0 && results.every((r) => r.ok)) await acknowledgeMove();
  audit({ userId: req.user!.userId, action: 'instance_reconnect_servers', status: results.every((r) => r.ok) ? 'success' : 'warning', message: `Reconnected ${results.filter((r) => r.ok).length} of ${results.length} servers`, ipAddress: req.ip });
  res.json({ results, ...(await instanceBackupState()) });
});

export default router;
