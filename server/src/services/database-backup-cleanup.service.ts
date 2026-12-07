import cron from 'node-cron';
import { prisma } from '../lib/prisma';
import { backupBucketFor, backupUploadUrl, backupDownloadUrl, backupRestoreUrl, deleteBackupObject, assertRestorableOn } from '../lib/backup-store';

async function purgeExpiredDatabaseBackups(): Promise<void> {
  const expired = await (prisma.databaseBackup as any).findMany({
    where: {
      expiresAt: { lte: new Date() },
      status: 'completed',
    },
    select: { id: true, bucketName: true, s3Key: true, databaseId: true },
  });

  if (expired.length === 0) return;

  // Never delete a database's last remaining backup, even if it's expired -
  // it should never leave a user with zero disaster-recovery options.
  const databaseIds = [...new Set(expired.map((b: any) => b.databaseId))] as string[];
  const latestPerDatabase = await Promise.all(
    databaseIds.map((databaseId) =>
      (prisma.databaseBackup as any).findFirst({
        where: { databaseId, status: 'completed' },
        orderBy: { createdAt: 'desc' },
        select: { id: true },
      })
    )
  );
  const protectedIds = new Set(latestPerDatabase.filter(Boolean).map((b: any) => b.id));

  let purged = 0;
  for (const backup of expired) {
    if (protectedIds.has(backup.id)) {
      console.log(`[DB Backup Cleanup] Skipping deletion of ${backup.id} — last remaining backup for database ${backup.databaseId}`);
      continue;
    }
    try {
      await deleteBackupObject(backup.bucketName, backup.s3Key);
    } catch (err) {
      console.error(`[DB Backup Cleanup] Failed to delete S3 object ${backup.s3Key}:`, err);
    }
    await (prisma.databaseBackup as any).delete({ where: { id: backup.id } });
    purged++;
  }

  console.log(`[DB Backup Cleanup] Purged ${purged} expired database backup(s)`);
}

// Backups that never got a status update from the agent stay 'pending' forever
// and never enter the retention cleanup above, which only looks at 'completed'
// rows - leaking the DB row and any partially-uploaded S3 object indefinitely.
const STALE_PENDING_HOURS = 24;
const FAILED_RETENTION_DAYS = 30;

async function sweepStalePendingDatabaseBackups(): Promise<void> {
  const staleThreshold = new Date(Date.now() - STALE_PENDING_HOURS * 60 * 60 * 1000);
  const stale = await (prisma.databaseBackup as any).findMany({
    where: { status: 'pending', createdAt: { lte: staleThreshold } },
  });

  for (const backup of stale) {
    try {
      await deleteBackupObject(backup.bucketName, backup.s3Key).catch(() => {});
      await (prisma.databaseBackup as any).update({ where: { id: backup.id }, data: { status: 'failed' } });
    } catch (e) {
      console.error(`[DB Backup Cleanup] Failed to sweep stale pending backup ${backup.id}:`, e);
    }
  }
}

async function purgeOldFailedDatabaseBackups(): Promise<void> {
  const staleThreshold = new Date(Date.now() - FAILED_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const stale = await (prisma.databaseBackup as any).findMany({
    where: { status: 'failed', createdAt: { lte: staleThreshold } },
  });

  for (const backup of stale) {
    try {
      await deleteBackupObject(backup.bucketName, backup.s3Key).catch(() => {});
      await (prisma.databaseBackup as any).delete({ where: { id: backup.id } });
    } catch (e) {
      console.error(`[DB Backup Cleanup] Failed to purge old failed backup ${backup.id}:`, e);
    }
  }
}

// Runs daily at 03:00
export function startDatabaseBackupCleanup(): void {
  cron.schedule('0 3 * * *', async () => {
    try {
      await purgeExpiredDatabaseBackups();
      await sweepStalePendingDatabaseBackups();
      await purgeOldFailedDatabaseBackups();
    } catch (err) {
      console.error('[DB Backup Cleanup] Unexpected error:', err);
    }
  });
}
