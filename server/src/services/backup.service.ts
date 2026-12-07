import cron from 'node-cron';
import { prisma } from '../lib/prisma';
import { backupBucketFor, backupUploadUrl, backupDownloadUrl, backupRestoreUrl, deleteBackupObject, assertRestorableOn } from '../lib/backup-store';

const SCHEDULE_TO_CRON: Record<string, string> = {
  hourly: '0 * * * *',
  daily: '0 2 * * *',
  weekly: '0 2 * * 0',
  monthly: '0 2 1 * *',
};

export async function triggerBackup(deploymentId: string, isAutomatic = false, performedBy?: string): Promise<void> {
  const deployment = await prisma.deployment.findUnique({
    where: { id: deploymentId },
  });

  if (!deployment) return;

  const bucketName = await backupBucketFor(deployment.serverId);
  const timestamp = Date.now();
  const key = `backups/${deploymentId}/${timestamp}.tar.gz`;
  const uploadUrl = await backupUploadUrl(bucketName, key);

  const retentionDays = (deployment as any).backupRetentionDays ?? 30;
  const expiresAt = new Date(Date.now() + retentionDays * 24 * 60 * 60 * 1000);

  const backup = await (prisma.backup as any).create({
    data: {
      deploymentId,
      serverId: deployment.serverId,
      bucketName,
      s3Key: key,
      status: 'pending',
      isAutomatic,
      expiresAt,
    },
  });

  await prisma.serverAction.create({
    data: {
      serverId: deployment.serverId,
      type: 'app_backup',
      payload: {
        deploymentId,
        backupId: backup.id,
        uploadUrl,
        name: deployment.name,
      },
      ...(performedBy ? { performedBy } : {}),
    },
  });

  console.log(`[Backup] Triggered ${isAutomatic ? 'automatic' : 'manual'} backup for deployment ${deploymentId}`);
}

export async function cleanupExpiredBackups(): Promise<void> {
  const expired = await (prisma.backup as any).findMany({
    where: {
      expiresAt: { lte: new Date() },
      status: 'completed',
    },
  });

  if (expired.length === 0) return;

  // Never delete a deployment's last remaining backup, even if it's expired -
  // an empty backup schedule (or a long gap between deploys) shouldn't leave
  // a user with zero disaster-recovery options.
  const deploymentIds = [...new Set(expired.map((b: any) => b.deploymentId))] as string[];
  const latestPerDeployment = await Promise.all(
    deploymentIds.map((deploymentId) =>
      (prisma.backup as any).findFirst({
        where: { deploymentId, status: 'completed' },
        orderBy: { createdAt: 'desc' },
        select: { id: true },
      })
    )
  );
  const protectedIds = new Set(latestPerDeployment.filter(Boolean).map((b: any) => b.id));

  for (const backup of expired) {
    if (protectedIds.has(backup.id)) {
      console.log(`[Backup] Skipping deletion of ${backup.id} — last remaining backup for deployment ${backup.deploymentId}`);
      continue;
    }
    try {
      await deleteBackupObject(backup.bucketName, backup.s3Key);
      await (prisma.backup as any).delete({ where: { id: backup.id } });
      console.log(`[Backup] Cleaned up expired backup ${backup.id}`);
    } catch (e) {
      console.error(`[Backup] Failed to clean up expired backup ${backup.id}:`, e);
    }
  }
}

// Backups that never got a status update from the agent (offline server, crashed
// upload, dropped action) stay 'pending' forever and never enter the retention
// cleanup above, which only looks at 'completed' rows - leaking the DB row and
// any partially-uploaded S3 object indefinitely.
const STALE_PENDING_HOURS = 24;

export async function sweepStalePendingBackups(): Promise<void> {
  const staleThreshold = new Date(Date.now() - STALE_PENDING_HOURS * 60 * 60 * 1000);
  const stale = await (prisma.backup as any).findMany({
    where: { status: 'pending', createdAt: { lte: staleThreshold } },
  });

  for (const backup of stale) {
    try {
      await deleteBackupObject(backup.bucketName, backup.s3Key).catch(() => {});
      await (prisma.backup as any).update({ where: { id: backup.id }, data: { status: 'failed' } });
      console.log(`[Backup] Marked stale pending backup ${backup.id} as failed`);
    } catch (e) {
      console.error(`[Backup] Failed to sweep stale pending backup ${backup.id}:`, e);
    }
  }
}

// Failed backups are kept around briefly for visibility in the UI, but
// shouldn't accumulate forever - purge anything failed for 30+ days.
const FAILED_RETENTION_DAYS = 30;

export async function purgeOldFailedBackups(): Promise<void> {
  const staleThreshold = new Date(Date.now() - FAILED_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const stale = await (prisma.backup as any).findMany({
    where: { status: 'failed', createdAt: { lte: staleThreshold } },
  });

  for (const backup of stale) {
    try {
      await deleteBackupObject(backup.bucketName, backup.s3Key).catch(() => {});
      await (prisma.backup as any).delete({ where: { id: backup.id } });
    } catch (e) {
      console.error(`[Backup] Failed to purge old failed backup ${backup.id}:`, e);
    }
  }
}

export function startBackupScheduler(): void {
  // Run scheduled backups every hour - check which deployments are due
  cron.schedule('0 * * * *', async () => {
    try {
      const now = new Date();
      const hour = now.getUTCHours();
      const dayOfWeek = now.getUTCDay(); // 0 = Sunday
      const dayOfMonth = now.getUTCDate();

      const deployments = await (prisma.deployment as any).findMany({
        where: {
          backupSchedule: { in: ['hourly', 'daily', 'weekly', 'monthly'] },
          status: 'deployed',
        },
        select: {
          id: true,
          backupSchedule: true,
        },
      });

      for (const dep of deployments) {
        const schedule = dep.backupSchedule;
        let shouldRun = false;

        if (schedule === 'hourly') shouldRun = true;
        else if (schedule === 'daily' && hour === 2) shouldRun = true;
        else if (schedule === 'weekly' && dayOfWeek === 0 && hour === 2) shouldRun = true;
        else if (schedule === 'monthly' && dayOfMonth === 1 && hour === 2) shouldRun = true;

        if (shouldRun) {
          // One app's backup being refused (an agent still updating, say) must
          // not stop every app after it in the list.
          await triggerBackup(dep.id, true).catch((e) => console.error(`[Backup Scheduler] ${dep.id}:`, e?.message || e));
        }
      }
    } catch (e) {
      console.error('[Backup Scheduler] Error during scheduled run:', e);
    }
  });

  // Run retention cleanup daily at 3am UTC
  cron.schedule('0 3 * * *', async () => {
    try {
      await cleanupExpiredBackups();
      await sweepStalePendingBackups();
      await purgeOldFailedBackups();
    } catch (e) {
      console.error('[Backup Retention] Cleanup error:', e);
    }
  });

  console.log('[Backup Scheduler] Started');
}
