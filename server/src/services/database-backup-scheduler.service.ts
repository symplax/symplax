import cron from 'node-cron';
import { prisma } from '../lib/prisma';
import { decrypt } from '../services/encryption.service';
import { backupBucketFor, backupUploadUrl, backupDownloadUrl, backupRestoreUrl, deleteBackupObject, assertRestorableOn } from '../lib/backup-store';

async function triggerScheduledBackups(schedule: 'daily' | 'weekly' | 'monthly'): Promise<void> {
  const databases = await prisma.database.findMany({
    where: { backupSchedule: schedule, status: 'running' },
    include: { server: true },
  });

  if (databases.length === 0) return;

  for (const db of databases) {
    try {
      // Per server: on a self-hosted install with no store set, each server keeps its own.
      const bucketName = await backupBucketFor(db.serverId);
      const password = decrypt(db.password);
      const username = db.username ? decrypt(db.username) : '';
      const timestamp = Date.now();
      const ext = db.engine === 'POSTGRES' ? 'sql.gz' : db.engine === 'MONGODB' ? 'archive.gz' : 'rdb.gz';
      const s3Key = `database-backups/${db.id}/${timestamp}.${ext}`;
      const uploadUrl = await backupUploadUrl(bucketName, s3Key);

      const backup = await (prisma.databaseBackup as any).create({
        data: {
          databaseId: db.id,
          serverId: db.serverId,
          bucketName,
          s3Key,
          engine: db.engine,
          status: 'pending',
          isAutomatic: true,
          expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        },
      });

      await prisma.serverAction.create({
        data: {
          serverId: db.serverId,
          type: 'database_backup',
          payload: {
            databaseId: db.id,
            backupId: backup.id,
            uploadUrl,
            engine: db.engine,
            containerName: db.containerName,
            databaseName: db.databaseName,
            username,
            password,
          },
          performedBy: db.userId,
        },
      });

      console.log(`[DB Scheduler] Triggered ${schedule} backup for database ${db.id}`);
    } catch (err) {
      console.error(`[DB Scheduler] Failed to trigger backup for database ${db.id}:`, err);
    }
  }
}

// Daily at 02:00
// Weekly on Sunday at 02:30
// Monthly on 1st at 03:00
export function startDatabaseBackupScheduler(): void {
  cron.schedule('0 2 * * *',   () => triggerScheduledBackups('daily').catch(console.error));
  cron.schedule('30 2 * * 0',  () => triggerScheduledBackups('weekly').catch(console.error));
  cron.schedule('0 3 1 * *',   () => triggerScheduledBackups('monthly').catch(console.error));
}
