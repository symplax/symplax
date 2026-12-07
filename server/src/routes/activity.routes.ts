import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { authenticate, AuthRequest } from '../middleware/auth';
import { serverAccessFilter } from '../lib/team-access';
// Internal/read-only agent actions - telemetry, background prefetch, and
// diagnostic scans, not something a user did. Surfacing these flooded the
// activity feed (e.g. every logs-tab prefetch created its own "Logs" entry)
// with noise that drowned out real events like deploys and restarts. Moved to
// a shared module because the activity heatmap needs the exact same exclusion.
import { NOISE_ACTION_TYPES } from '../lib/action-types';

const router = Router();

// All routes require authentication
router.use(authenticate);

const actorSelect = { select: { id: true, name: true, email: true, avatar: true } };

// Get activity stats for the last 7 days
router.get('/stats', async (req: AuthRequest, res) => {
  try {
    const userId = req.user!.userId;
    const teamId = (req.headers['x-team-id'] as string) || null;

    const serverFilter = await serverAccessFilter(userId, teamId);
    if (!serverFilter) return res.status(403).json({ error: 'Access denied' });

    const sevenDaysAgo = new Date();
    sevenDaysAgo.setHours(0, 0, 0, 0);
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6);

    // Count actions per day
    const actions = await prisma.serverAction.findMany({
      where: {
        server: serverFilter,
        type: { notIn: NOISE_ACTION_TYPES },
        createdAt: { gte: sevenDaysAgo },
      },
      select: { createdAt: true },
    });

    const deployments = await prisma.deployment.findMany({
      where: {
        server: serverFilter,
        createdAt: { gte: sevenDaysAgo },
      },
      select: { createdAt: true },
    });

    // Also count redeploys/rollbacks in the deployment bar
    const redeployExecutions = await (prisma.deploymentExecution as any).findMany({
      where: {
        type: { in: ['redeploy', 'rollback'] },
        deployment: { server: serverFilter },
        startedAt: { gte: sevenDaysAgo },
      },
      select: { startedAt: true },
    });

    // Group by day
    const dailyStats: Record<string, { servers: number; deployments: number }> = {};
    for (let i = 0; i < 7; i++) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const dateKey = d.toISOString().split('T')[0];
      dailyStats[dateKey] = { servers: 0, deployments: 0 };
    }

    actions.forEach((a) => {
      const dateKey = new Date(a.createdAt).toISOString().split('T')[0];
      if (dailyStats[dateKey]) {
        dailyStats[dateKey].servers++;
      } else {
        const today = new Date().toISOString().split('T')[0];
        if (dailyStats[today]) dailyStats[today].servers++;
      }
    });

    const allDeploymentEvents = [
      ...deployments.map((d) => ({ date: d.createdAt })),
      ...redeployExecutions.map((e: any) => ({ date: e.startedAt })),
    ];

    allDeploymentEvents.forEach((d) => {
      const dateKey = new Date(d.date).toISOString().split('T')[0];
      if (dailyStats[dateKey]) {
        dailyStats[dateKey].deployments++;
      } else {
        const today = new Date().toISOString().split('T')[0];
        if (dailyStats[today]) dailyStats[today].deployments++;
      }
    });

    // Convert to sorted array
    const statsArray = Object.entries(dailyStats)
      .map(([date, counts]) => ({ date, ...counts }))
      .sort((a, b) => a.date.localeCompare(b.date));

    res.json({ stats: statsArray });
  } catch (error) {
    console.error('Get activity stats error:', error);
    res.status(500).json({ error: 'Failed to fetch activity stats' });
  }
});

// Get all activity for user with pagination
router.get('/', async (req: AuthRequest, res) => {
  try {
    const userId = req.user!.userId;
    const teamId = (req.headers['x-team-id'] as string) || null;
    const page  = parseInt(req.query.page  as string) || 1;
    const limit = parseInt(req.query.limit as string) || 20;
    const type  = req.query.type as string | undefined;
    const skip  = (page - 1) * limit;

    const serverFilter = await serverAccessFilter(userId, teamId);
    if (!serverFilter) return res.status(403).json({ error: 'Access denied' });

    const includeActions     = !type || type === 'server_action';
    const includeDeployments = !type || type === 'deployment';

    const [actions, totalActions, deployments, totalDeployments, executions, totalExecutions] = await Promise.all([
      includeActions
        ? prisma.serverAction.findMany({
            where: { server: serverFilter, type: { notIn: NOISE_ACTION_TYPES } },
            include: {
              server: { select: { id: true, name: true, os: true } },
              actor: actorSelect,
            },
            orderBy: { createdAt: 'desc' },
            take: skip + limit,
          })
        : [],
      includeActions ? prisma.serverAction.count({ where: { server: serverFilter, type: { notIn: NOISE_ACTION_TYPES } } }) : 0,
      includeDeployments
        ? (prisma.deployment as any).findMany({
            where: { server: serverFilter },
            include: {
              server: { select: { id: true, name: true, os: true } },
              user: actorSelect,
            },
            orderBy: { createdAt: 'desc' },
            take: skip + limit,
          })
        : [],
      includeDeployments ? prisma.deployment.count({ where: { server: serverFilter } }) : 0,
      // Redeploys and rollbacks as discrete activity items
      includeDeployments
        ? (prisma.deploymentExecution as any).findMany({
            where: {
              type: { in: ['redeploy', 'rollback'] },
              deployment: { server: serverFilter },
            },
            include: {
              actor: actorSelect,
              deployment: {
                select: {
                  name: true,
                  branch: true,
                  framework: true,
                  server: { select: { id: true, name: true, os: true } },
                },
              },
            },
            orderBy: { startedAt: 'desc' },
            take: skip + limit,
          })
        : [],
      includeDeployments
        ? (prisma.deploymentExecution as any).count({
            where: {
              type: { in: ['redeploy', 'rollback'] },
              deployment: { server: serverFilter },
            },
          })
        : 0,
    ]);

    // server_action entries don't have a direct deployment relation (only
    // appId inside their JSON payload) - batch-resolve framework for the
    // ones that reference an app, so the feed can show the app's real icon
    // instead of a generic one.
    const appIds = Array.from(
      new Set(
        (actions as any[])
          .map((a) => (a.payload as any)?.appId)
          .filter((id): id is string => typeof id === 'string')
      )
    );
    const appFrameworks = appIds.length
      ? await prisma.deployment.findMany({
          where: { id: { in: appIds } },
          select: { id: true, framework: true },
        })
      : [];
    const frameworkByAppId = new Map(appFrameworks.map((d) => [d.id, d.framework]));

    const activityItems = [
      ...(actions as any[]).map((a) => ({
        id: a.id,
        type: 'server_action' as const,
        action: a.type,
        status: a.status,
        timestamp: a.createdAt,
        server: a.server,
        actor: a.actor ?? null,
        metadata: {
          payload: a.payload,
          result: a.result,
          completedAt: a.completedAt,
          framework: frameworkByAppId.get((a.payload as any)?.appId) ?? null,
        },
      })),
      ...(deployments as any[]).map((d) => ({
        id: d.id,
        type: 'deployment' as const,
        action: 'deployment',
        status: d.status,
        timestamp: d.createdAt,
        server: d.server,
        actor: d.user ?? null,
        metadata: { name: d.name, gitUrl: d.gitUrl, branch: d.branch, deployedAt: d.deployedAt, framework: d.framework },
      })),
      ...(executions as any[]).map((e) => ({
        id: e.id,
        type: 'execution' as const,
        action: e.type, // 'redeploy' | 'rollback'
        status: e.status.toLowerCase(),
        timestamp: e.startedAt,
        server: e.deployment?.server ?? null,
        actor: e.actor ?? null,
        metadata: {
          name: e.deployment?.name,
          branch: e.deployment?.branch,
          framework: e.deployment?.framework,
          imageUri: e.imageUri,
          completedAt: e.completedAt,
        },
      })),
    ].filter((item) => item.server !== null);

    activityItems.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

    res.json({
      activity: activityItems.slice(skip, skip + limit),
      pagination: {
        page,
        limit,
        hasMore: totalActions + totalDeployments + totalExecutions > skip + limit,
      },
    });
  } catch (error) {
    console.error('Get activity error:', error);
    res.status(500).json({ error: 'Failed to fetch activity feed' });
  }
});

export default router;
