import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { cacheGet, cacheSet } from '../lib/cache';
import { authenticate, AuthRequest } from '../middleware/auth';
import { awsService } from '../services/aws.service';
import { triggerBackup } from '../services/backup.service';
import { checkPlanLimit } from '../middleware/premium.middleware';
import { isTeamMember, deploymentWhereForUser, deploymentWhereForDeveloper, resourceAccessOr, DEVELOPER_ROLES } from '../lib/team-access';
import { backupBucketFor, backupUploadUrl, backupDownloadUrl, backupRestoreUrl, deleteBackupObject, assertRestorableOn } from '../lib/backup-store';


const router = Router();

// ============================================
// GLOBAL BACKUPS OVERVIEW
// ============================================

// List ALL backups for the logged-in user (across all deployments)
router.get('/', authenticate, async (req: AuthRequest, res) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const teamId = (req.headers['x-team-id'] as string) || null;
    if (teamId && !(await isTeamMember(userId, teamId))) {
      return res.status(403).json({ error: 'Access denied' });
    }
    const serverFilter = teamId ? { teamId } : { userId, teamId: null };

    // Get deployments scoped to workspace, then their backups
    const deployments = await prisma.deployment.findMany({
      where: { server: serverFilter },
      // marketplaceApp so the list can show the app's own logo. Framework
      // detection cannot help there: a marketplace install has no framework and
      // no repository, so those rows fell back to a letter avatar while every
      // git app beside them showed a real icon.
      select: { id: true, name: true, serverId: true, framework: true, gitUrl: true, originType: true, marketplaceApp: true },
    });

    const deploymentIds = deployments.map((d) => d.id);
    const deploymentMap = new Map(deployments.map((d) => [d.id, d]));

    const backups = await (prisma.backup as any).findMany({
      where: { deploymentId: { in: deploymentIds } },
      orderBy: { createdAt: 'desc' },
      include: {
        server: { select: { id: true, name: true, os: true } },
      },
    });

    // Calculate storage stats
    let totalSizeBytes = BigInt(0);
    const backupsByApp: Record<string, number> = {};

    const safeBackups = backups.map((b: any) => {
      const { size, ...rest } = b;
      const sizeNum = size ? BigInt(size) : BigInt(0);
      totalSizeBytes += sizeNum;

      const dep = deploymentMap.get(b.deploymentId);
      const appName = dep?.name || 'Unknown';
      backupsByApp[appName] = (backupsByApp[appName] || 0) + 1;

      return {
        ...rest,
        size: size ? size.toString() : null,
        appName,
        framework: dep?.framework ?? null,
        gitUrl: dep?.gitUrl ?? null,
        marketplaceApp:
          (dep as any)?.originType === 'marketplace' ? (dep as any)?.marketplaceApp ?? null : null,
      };
    });

    // Calculate storage breakdown
    const totalStorageMB = Number(totalSizeBytes / BigInt(1024 * 1024));
    const totalStorageGB = (totalStorageMB / 1024).toFixed(2);

    res.json({
      success: true,
      backups: safeBackups,
      stats: {
        totalBackups: backups.length,
        totalStorageMB,
        totalStorageGB,
        backupsByApp,
        completedCount: backups.filter((b: any) => b.status === 'completed').length,
        pendingCount: backups.filter((b: any) => b.status === 'pending').length,
        failedCount: backups.filter((b: any) => b.status === 'failed').length,
      },
    });
  } catch (error: any) {
    console.error('List all backups error:', error);
    res.status(500).json({ error: error.message });
  }
});

// List ALL database backups for the logged-in user (across all databases)
router.get('/db-backups', authenticate, async (req: AuthRequest, res) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const teamId = (req.headers['x-team-id'] as string) || null;
    if (teamId && !(await isTeamMember(userId, teamId))) {
      return res.status(403).json({ error: 'Access denied' });
    }
    const serverFilter = teamId ? { teamId } : { userId, teamId: null };

    const databases = await prisma.database.findMany({
      where: { server: serverFilter },
      select: {
        id: true, name: true, engine: true, backupSchedule: true,
        server: { select: { id: true, name: true, os: true } },
      },
    });

    const dbIds = databases.map((d) => d.id);
    const dbMap = new Map(databases.map((d) => [d.id, d]));

    const backups = await (prisma.databaseBackup as any).findMany({
      where: { databaseId: { in: dbIds } },
      orderBy: { createdAt: 'desc' },
    });

    // Derive lastBackupAt per database from the most recent completed backup
    const lastBackupByDb = new Map<string, string>();
    for (const b of backups) {
      if (b.status === 'completed' && !lastBackupByDb.has(b.databaseId)) {
        lastBackupByDb.set(b.databaseId, b.createdAt.toISOString());
      }
    }

    const safe = backups.map((b: any) => {
      const db = dbMap.get(b.databaseId);
      return {
        ...b,
        size: b.size ? b.size.toString() : null,
        databaseName: db?.name ?? 'Unknown',
        engine: db?.engine ?? b.engine,
        server: db?.server ?? null,
      };
    });

    const schedules = databases.map((d) => ({
      ...d,
      lastBackupAt: lastBackupByDb.get(d.id) ?? null,
    }));

    res.json({ success: true, backups: safe, schedules });
  } catch (error: any) {
    console.error('List all db backups error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Get backup settings for all deployments (for settings overview)
router.get('/settings', authenticate, async (req: AuthRequest, res) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    const teamId = (req.headers['x-team-id'] as string) || null;
    if (teamId && !(await isTeamMember(userId, teamId))) {
      return res.status(403).json({ error: 'Access denied' });
    }
    // Your own workspace is your personal servers only. A backup of an app on a team's
    // server is not yours to list because you once created it.
    const scopeFilter = teamId ? { server: { teamId } } : { userId, server: { teamId: null } };

    const allDeployments = await (prisma.deployment as any).findMany({
      where: scopeFilter,
      select: {
        id: true,
        name: true,
        volumes: true,
        backupSchedule: true,
        backupRetentionDays: true,
        autoBackupBeforeDeploy: true,
        lastBackupAt: true,
        status: true,
        server: { select: { id: true, name: true, os: true } },
      },
    });

    // Only return apps that have detected volumes
    const deployments = allDeployments.filter((d: any) => {
      const v = d.volumes;
      return Array.isArray(v) && v.length > 0;
    });

    res.json({ success: true, deployments });
  } catch (error: any) {
    console.error('Get backup settings error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Update backup settings for a deployment
router.patch('/settings/:deploymentId', authenticate, async (req: AuthRequest, res) => {
  try {
    const userId = req.user?.userId;
    const { deploymentId } = req.params;
    const { backupSchedule, backupRetentionDays, autoBackupBeforeDeploy } = req.body;

    if (!userId) {
      return res.status(401).json({ error: 'Unauthorized' });
    }

    // Verify access
    const deployment = await prisma.deployment.findFirst({
      where: deploymentWhereForDeveloper(deploymentId, userId) as any,
    });

    if (!deployment) {
      return res.status(404).json({ error: 'Deployment not found' });
    }

    const updated = await prisma.deployment.update({
      where: { id: deploymentId },
      data: {
        ...(backupSchedule !== undefined && { backupSchedule }),
        ...(backupRetentionDays !== undefined && { backupRetentionDays }),
        ...(autoBackupBeforeDeploy !== undefined && { autoBackupBeforeDeploy }),
      },
      select: {
        id: true,
        name: true,
        backupSchedule: true,
        backupRetentionDays: true,
        autoBackupBeforeDeploy: true,
      },
    });

    res.json({ success: true, deployment: updated });
  } catch (error: any) {
    console.error('Update backup settings error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Detect backup targets (volumes/mounts)
router.get('/deployments/:id/backup-targets', authenticate, async (req: AuthRequest, res) => {
  const { id } = req.params;

  try {
    const deployment = await prisma.deployment.findFirst({
      where: deploymentWhereForDeveloper(id, req.user!.userId) as any,
      include: { server: true },
    });

    if (!deployment) {
      return res.status(404).json({ error: 'Deployment not found' });
    }

    // Cached because this endpoint asks the agent a live question and then blocks
    // on it: it queues detect_backup_targets, polls the database every second for
    // up to 10s, and the agent's own loop ticks once a second - so even a healthy
    // answer costs a few seconds, and the Backups tab sat on skeletons for all of
    // it, every single time it was opened.
    //
    // What it returns only changes when the container is recreated, which is a
    // deploy. Five minutes of staleness costs nothing here (at worst a slightly
    // old size estimate), and repeat visits become instant.
    const targetsCacheKey = `backup-targets:${deployment.id}`;
    const cachedTargets = await cacheGet<any>(targetsCacheKey);
    if (cachedTargets) {
      return res.json({ success: true, ...cachedTargets });
    }

    // Create the detection action
    const action = await prisma.serverAction.create({
      data: {
        serverId: deployment.serverId,
        type: 'detect_backup_targets',
        payload: { deploymentId: id },
        performedBy: req.user?.userId,
      },
    });

    // Poll for result (10s timeout)
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1000));
      const current = await prisma.serverAction.findUnique({
        where: { id: action.id },
        select: { status: true, result: true },
      });

      if (current?.status === 'completed') {
        const result = (current.result as any) ?? {};
        await cacheSet(targetsCacheKey, result, 300);
        return res.json({ success: true, ...result });
      }
      if (current?.status === 'failed') {
        return res
          .status(500)
          .json({ error: (current.result as any)?.message || 'Detection failed' });
      }
    }

    res.status(408).json({ error: 'Detection timed out' });
  } catch (error: any) {
    console.error('Backup targets detection error:', error);
    res.status(500).json({ error: error.message });
  }
});


router.post('/deployments/:id/backups', authenticate, checkPlanLimit('backups'), async (req: AuthRequest, res) => {
  const { id } = req.params;

  try {
    const deployment = await prisma.deployment.findFirst({
      where: deploymentWhereForDeveloper(id, req.user!.userId) as any,
    });

    if (!deployment) {
      return res.status(404).json({ error: 'Deployment not found' });
    }

    await triggerBackup(id, false, req.user?.userId);

    res.json({ success: true });
  } catch (error: any) {
    console.error('Backup Initiation Error:', error);
    res.status(500).json({ error: error.message });
  }
});

// List Backups for Deployment
router.get('/deployments/:id/backups', authenticate, async (req: AuthRequest, res) => {
  const { id } = req.params;

  try {
    const deployment = await prisma.deployment.findFirst({
      where: deploymentWhereForUser(id, req.user!.userId) as any,
      select: { id: true },
    });

    if (!deployment) {
      return res.status(404).json({ error: 'Deployment not found' });
    }

    const backups = await (prisma.backup as any).findMany({
      where: { deploymentId: id },
      orderBy: { createdAt: 'desc' },
    });

    // Convert BigInt to string and rename size string field
    const safeBackups = backups.map((b: any) => {
      const { size, ...rest } = b;
      return {
        ...rest,
        size: size ? size.toString() : null,
      };
    });

    res.json({ success: true, backups: safeBackups });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// Get Download URL
router.get('/backups/:id/download', authenticate, async (req: AuthRequest, res) => {
  const { id } = req.params;

  try {
    const backup = await (prisma.backup as any).findFirst({
      where: {
        id,
        deployment: {
          OR: resourceAccessOr(req.user!.userId),
        },
      },
    });

    if (!backup) {
      return res.status(404).json({ error: 'Backup not found' });
    }

    const filename = `${backup.id}.tar.gz`;
    const url = await backupDownloadUrl(backup.bucketName, backup.s3Key, 3600, filename);
    res.json({ success: true, url });
  } catch (error: any) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

// Restore Backup
router.post(
  '/deployments/:id/backups/:backupId/restore',
  authenticate,
  async (req: AuthRequest, res) => {
    const { id, backupId } = req.params;

    try {
      const backup = await (prisma.backup as any).findUnique({
        where: { id: backupId },
      });

      if (!backup) {
        return res.status(404).json({ error: 'Backup not found' });
      }

      if (backup.deploymentId !== id) {
        return res.status(403).json({ error: 'Backup does not belong to this application' });
      }

      const deployment = await prisma.deployment.findFirst({
        where: deploymentWhereForDeveloper(id, req.user!.userId) as any,
        include: { server: true },
      });

      if (!deployment || !deployment.server) {
        return res.status(404).json({ error: 'Deployment or Server not found' });
      }

      // Generate a presigned URL for the agent to download the archive
      assertRestorableOn(backup.bucketName, deployment.serverId);
      const downloadUrl = await backupRestoreUrl(backup.bucketName, backup.s3Key);

      // Create a new execution explicitly for the restore so logs have a clean slate
      const execution = await prisma.deploymentExecution.create({
        data: {
          deploymentId: id,
          status: 'in_progress',
        },
      });

      // Dispatch the restore_backup action to the VPS agent
      await prisma.serverAction.create({
        data: {
          serverId: deployment.serverId,
          type: 'restore_backup',
          payload: {
            deploymentId: deployment.id,
            backupId: backup.id,
            downloadUrl,
            name: deployment.name,
            executionId: execution.id,
          },
          performedBy: req.user?.userId,
        },
      });

      res.json({ success: true, executionId: execution.id });
    } catch (error: any) {
      console.error('Backup Restore Error:', error);
      res.status(error.status || 500).json({ error: error.message });
    }
  }
);


router.delete('/backups/:id', authenticate, async (req: AuthRequest, res) => {
  const { id } = req.params;

  try {
    // Whoever may change this app may delete its backups: through the shared filter,
    // not by comparing against the account that made the app, which let someone
    // removed from the team keep deleting backups and kept team admins from it.
    const backup = await (prisma.backup as any).findFirst({
      where: { id, deployment: { OR: resourceAccessOr(req.user!.userId, DEVELOPER_ROLES) } },
    });

    if (!backup) {
      return res.status(404).json({ error: 'Backup not found' });
    }

    // Delete from S3 first, then remove DB record
    if (backup.bucketName && backup.s3Key) {
      try {
        await deleteBackupObject(backup.bucketName, backup.s3Key);
      } catch (s3Err) {
        console.error('[Backup] S3 delete failed, proceeding with DB removal:', s3Err);
      }
    }

    await (prisma.backup as any).delete({ where: { id } });

    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

export default router;
