/**
 * Settings > Storage on a self-hosted install: where backups are kept, for its admin.
 *
 *  - GET    /  what is connected. The secret key is never sent back.
 *  - POST   /  connect, or replace the keys. Saved only after a test file was written and read back.
 *  - DELETE /  go back to the servers' own disks.
 *
 * A backup in cloud storage records its bucket, not the account. So while any exist, the new
 * settings must be able to see them, and disconnecting is refused: otherwise they could no longer
 * be downloaded or restored.
 */
import { Router, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { authenticate, AuthRequest } from '../middleware/auth';
import { requireAdmin } from '../middleware/requireAdmin';
import { prisma } from '../lib/prisma';
import { isSelfHosted } from '../lib/instance';
import { audit } from '../lib/audit';
import { activeStorage, storageSource, resolveStorageInput, saveStorageConfig, clearStorageConfig, type StorageConfig } from '../lib/backup-storage-config';
import { testStorage, canSeeObject } from '../lib/s3-client';

const router = Router();

const inCloud = { status: { not: 'failed' }, NOT: { bucketName: { startsWith: 'local:' } } };

async function cloudBackups() {
  const [apps, databases] = await Promise.all([
    prisma.backup.count({ where: inCloud }),
    prisma.databaseBackup.count({ where: inCloud }),
  ]);
  return apps + databases;
}

/** Why these settings would strand backups already taken, or null when they would not. */
export async function wouldStrand(config: StorageConfig): Promise<string | null> {
  const query = { where: inCloud, select: { bucketName: true }, distinct: ['bucketName' as const] };
  const used = [...(await prisma.backup.findMany(query)), ...(await prisma.databaseBackup.findMany(query))];
  if (used.some((row) => row.bucketName !== config.bucket)) {
    return 'You have backups in another bucket. Delete those backups before changing storage.';
  }
  if (used.length === 0) return null;
  const latest = { where: { ...inCloud, status: 'completed' }, orderBy: { createdAt: 'desc' as const }, select: { s3Key: true } };
  const found = (await prisma.backup.findFirst(latest)) ?? (await prisma.databaseBackup.findFirst(latest));
  if (found && !(await canSeeObject(config, found.s3Key))) {
    return 'These settings cannot see your existing backups. Use keys for the same storage account.';
  }
  return null;
}

async function state() {
  const config = activeStorage();
  return {
    source: storageSource(),
    storage: config && {
      provider: config.provider,
      bucket: config.bucket,
      region: config.region,
      endpoint: config.endpoint ?? null,
      accessKeyHint: config.accessKeyId.slice(-4),
    },
    cloudBackups: await cloudBackups(),
  };
}

// Each attempt makes the API call an address the admin typed; there is no reason to do that quickly.
const connectLimiter = rateLimit({ windowMs: 10 * 60_000, max: 30, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many attempts. Try again in a few minutes.' } });

router.use(authenticate, requireAdmin, (_req, res, next) => (isSelfHosted() ? next() : void res.status(404).end()));

router.get('/', async (_req, res: Response) => res.json(await state()));

router.post('/', connectLimiter, async (req: AuthRequest, res: Response) => {
  if (storageSource() === 'env') return res.status(409).json({ error: 'Storage is set in this install\'s environment file, so it is changed there.' });
  const resolved = resolveStorageInput(req.body);
  if (!resolved.ok) return res.status(400).json({ error: resolved.error });
  const problem = (await testStorage(resolved.config)) ?? (await wouldStrand(resolved.config));
  if (problem) return res.status(400).json({ error: problem });
  await saveStorageConfig(resolved.config);
  audit({ userId: req.user!.userId, action: 'backup_storage_connect', status: 'success', message: `Backup storage set to bucket ${resolved.config.bucket} (${resolved.config.provider})`, ipAddress: req.ip });
  res.json(await state());
});

router.delete('/', async (req: AuthRequest, res: Response) => {
  if (storageSource() === 'env') return res.status(409).json({ error: 'Storage is set in this install\'s environment file, so it is changed there.' });
  const count = await cloudBackups();
  if (count > 0) {
    return res.status(409).json({ error: `You have ${count} backup${count === 1 ? '' : 's'} in this storage. Delete ${count === 1 ? 'it' : 'them'} before disconnecting.` });
  }
  await clearStorageConfig();
  audit({ userId: req.user!.userId, action: 'backup_storage_disconnect', status: 'success', message: 'Backup storage disconnected; new backups stay on each server', ipAddress: req.ip });
  res.json(await state());
});

export default router;
