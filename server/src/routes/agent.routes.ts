import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { agentAuth } from '../middleware/agent-auth.middleware';
import { getIO } from '../lib/socket';
import { DeploymentEventEmitter } from '../services/deployment.events';
import { failLocalBuild } from '../services/deployment.service';
import { failLocalDownload } from '../lib/local-backup-stream';
import { generateFailureInsight, generateReleaseFailureInsight, generateRuntimeFailureInsight } from '../lib/failure-insight';
import { sendEmail } from '../lib/email';
import { getDeployFailedTemplate, getMemorySpikeTemplate, getDockerCleanupTemplate } from '../templates/email-templates';
import { WatchdogService } from '../services/watchdog.service';
import { getUserNotifPrefs } from '../lib/user-prefs';
import { awsService } from '../services/aws.service';
import { cacheDel, cacheDelPattern } from '../lib/cache';
import { decryptEnvVars } from '../services/encryption.service';
import { createNotification } from '../lib/notify';
import { setDockerStatsCache } from '../lib/docker-stats-cache';
import { purgeAppCache } from '../services/cloudflare.service';
import { requestCertificatesAfterDeploy, recordIssuedCertificate } from '../services/ssl-retry.service';
import { runtimeEnvVars } from '../lib/runtime-env';

// Alert cooldown (1h)
const alertCooldown = new Map<string, number>();
const ALERT_COOLDOWN_MS = 60 * 60 * 1000;

function canSendAlert(key: string): boolean {
  const last = alertCooldown.get(key) ?? 0;
  if (Date.now() - last < ALERT_COOLDOWN_MS) return false;
  alertCooldown.set(key, Date.now());
  return true;
}

// Per-server throttle maps - write to DB at most once per interval
const serverLastSeenUpdate = new Map<string, number>();
const serverMetricLastWrite = new Map<string, number>();
const LAST_SEEN_THROTTLE_MS = 30 * 1000;
const METRIC_DB_THROTTLE_MS = 10 * 1000;

const router = Router();

function supportsServiceDiscovery(version?: string): boolean {
  if (!version) return false;
  const current = version.split('.').map(Number);
  const required = [2, 1, 33];
  for (let index = 0; index < required.length; index += 1) {
    const value = current[index] ?? 0;
    if (value !== required[index]) return value > required[index];
  }
  return true;
}

// Queue this only once per server. The agent picks it up on its normal polling
// loop, so a newly connected VPS gets a useful inventory without a second
// setup step or any change to its workloads.
async function queueInitialServiceDiscovery(serverId: string, version?: string): Promise<void> {
  if (!supportsServiceDiscovery(version)) return;
  const existing = await prisma.serverAction.findFirst({
    where: { serverId, type: 'server_discover_services' },
    select: { id: true },
  });
  if (existing) return;
  await prisma.serverAction.create({
    data: { serverId, type: 'server_discover_services', payload: {}, status: 'pending' },
  });
}

// All agent endpoints require HMAC auth (per-server secret with legacy fallback)
router.use(agentAuth);

const metricsSchema = z.object({
  cpuUsage: z.number().min(0).max(100),
  memoryUsage: z.number().min(0).max(100),
  diskUsage: z.number().min(0).max(100),
  networkIn: z.number().min(0).optional(),
  networkOut: z.number().min(0).optional(),
  dockerStats: z.array(z.any()).optional(),
  dockerDf: z.record(z.any()).optional(),
  diskDf: z.record(z.any()).optional(), // { size, used, avail, pct } - sent alongside dockerDf every 5 min
  // Server info
  os: z.string().optional(),
  kernel: z.string().optional(),
  hostname: z.string().optional(),
  cpuCores: z.number().optional(),
  memoryMb: z.number().optional(),
  diskGb: z.number().optional(),
  agentVersion: z.string().optional(),
});

const pendingActionQuerySchema = z.object({
  serverId: z.string().min(1),
});

const actionResultSchema = z.object({
  serverId: z.string().min(1),
  actionId: z.string().min(1),
  status: z.enum(['completed', 'failed', 'port_reassigned']),
  result: z.any().optional(),
  message: z.string().optional().nullable(),
  failedPhase: z.string().optional().nullable(),
});

// Agent heartbeat
router.post('/heartbeat', async (req: Request, res: Response) => {
  try {

    const { serverId } = req.body;
    if (!serverId) return res.status(400).json({ error: 'serverId required' });

    const server = await prisma.server.findUnique({
      where: { id: serverId },
      select: { id: true, status: true, userId: true, name: true, ipAddress: true },
    });

    await prisma.server.updateMany({
      where: { id: serverId },
      data: { lastSeen: new Date(), status: 'online' },
    });

    // A failed recovery is a record of one moment, not a condition. The
    // dashboard showed a red "Recovery didn't work" panel on a server that
    // was online and heartbeating every ten seconds, because the status from
    // an attempt hours earlier was never cleared, and the customer read it as
    // their server still being broken. An agent reporting in is proof it is
    // up and talking. Only 'failed' is cleared: an in-progress recovery has
    // its own screen and must survive the agent coming back mid-rescue.
    await prisma.server.updateMany({
      where: { id: serverId, recoveryStatus: 'failed' },
      data: { recoveryStatus: null, recoveryError: null },
    });

    if (server?.status === 'offline') {
      WatchdogService.serverRecovered(serverId, server.userId, server.name, server.ipAddress ?? '');
    }

    res.json({ ok: true });
  } catch (error) {
    res.status(500).json({ error: 'Heartbeat failed' });
  }
});

router.post('/servers/:id/metrics', async (req: Request, res: Response) => {

  try {


    const serverId = req.params.id;
    const data = metricsSchema.parse(req.body);

    // Write metric to DB throttled per server (at most once per 10s)
    const metricNow = Date.now();
    const lastWrite = serverMetricLastWrite.get(serverId) ?? 0;
    if (metricNow - lastWrite > METRIC_DB_THROTTLE_MS) {
      serverMetricLastWrite.set(serverId, metricNow);
      prisma.serverMetric.create({
        data: {
          serverId,
          cpuUsage: data.cpuUsage,
          memoryUsage: data.memoryUsage,
          diskUsage: data.diskUsage,
          networkIn: data.networkIn,
          networkOut: data.networkOut,
          dockerData: data.dockerStats ? JSON.parse(JSON.stringify(data.dockerStats)) : null,
          agentVersion: data.agentVersion,
        },
      }).catch(e => console.error('[Metrics] DB write error:', e));
    }

    // Throttle server lastSeen update to once per 30s
    const now = Date.now();
    const lastUpdate = serverLastSeenUpdate.get(serverId) ?? 0;
    if (now - lastUpdate > LAST_SEEN_THROTTLE_MS) {
      serverLastSeenUpdate.set(serverId, now);
      // A stale "Recovery didn't work" is retired here, not only on
      // /heartbeat. That endpoint is a keepalive the agent runs during long
      // operations; this is the one it calls all the time, so clearing it
      // only there left the red panel sitting on a healthy server exactly as
      // before. Written as a conditional update so an in-progress recovery,
      // which has its own screen, is never cleared out from under itself.
      (prisma.server as any).updateMany({
        where: { id: serverId, recoveryStatus: 'failed' },
        data: { recoveryStatus: null, recoveryError: null },
      }).catch(() => {});

      (prisma.server as any).update({
        where: { id: serverId },
        data: {
          lastSeen: new Date(),
          status: 'online',
          ...(data.os           ? { os: data.os }                     : {}),
          ...(data.cpuCores     ? { cpuCores: data.cpuCores }          : {}),
          ...(data.memoryMb     ? { memoryMb: data.memoryMb }          : {}),
          ...(data.diskGb       ? { diskGb: data.diskGb }              : {}),
          ...(data.agentVersion ? { agentVersion: data.agentVersion }  : {}),
        },
      }).catch(() => {});

      queueInitialServiceDiscovery(serverId, data.agentVersion)
        .catch((err) => console.error('[Discovery] Failed to queue initial scan:', err));
    }

    // Detect memory spikes
    if (data.dockerStats && data.dockerStats.length > 0) {
      const MEMORY_THRESHOLD = 85;
      for (const stat of data.dockerStats) {
        const containerName: string = stat.name || '';
        if (!containerName.startsWith('symplax_app_')) continue;
        const memPerc = parseFloat(stat.memPerc ?? '0');
        if (isNaN(memPerc) || memPerc < MEMORY_THRESHOLD) continue;

        const deploymentId = containerName.replace('symplax_app_', '');
        const cooldownKey = `memory:${deploymentId}`;
        if (!canSendAlert(cooldownKey)) continue;

        try {
          const deployment = await (prisma.deployment as any).findUnique({
            where: { id: deploymentId },
            include: { user: true, server: true },
          });
          if (!deployment?.user?.email) continue;

          const prefs = await getUserNotifPrefs(deployment.userId);
          if (!prefs.server) continue;

          const dashboardUrl = `${process.env.FRONTEND_URL || 'http://localhost:3000'}/dashboard/apps/${deploymentId}`;
          await sendEmail({
            to: deployment.user.email,
            subject: `Memory Alert: ${deployment.name} is using ${memPerc.toFixed(0)}% memory`,
            html: getMemorySpikeTemplate(
              deployment.user.name,
              deployment.name,
              deployment.server?.name || serverId,
              memPerc,
              dashboardUrl,
            ),
          });
        } catch (e) {
          console.error('[Alert] Failed to send memory spike email:', e);
        }
      }
    }

    // ── Docker reclaimable space alert (24h cooldown per server) ─────────────
    if (data.dockerDf) {
      const DOCKER_RECLAIM_THRESHOLD_MB = 3072; // 3 GB
      const DOCKER_COOLDOWN_MS = 24 * 60 * 60 * 1000;
      let totalReclaimMB = 0;
      for (const [key, row] of Object.entries(data.dockerDf as Record<string, any>)) {
        if (key.includes('volume')) continue;
        const s: string = row.reclaimable || '0';
        const n = parseFloat(s);
        if (s.toLowerCase().includes('gb') || s.toLowerCase().includes('g')) totalReclaimMB += n * 1024;
        else if (s.toLowerCase().includes('mb') || s.toLowerCase().includes('m')) totalReclaimMB += n;
        else if (s.toLowerCase().includes('kb') || s.toLowerCase().includes('k')) totalReclaimMB += n / 1024;
      }
      if (totalReclaimMB >= DOCKER_RECLAIM_THRESHOLD_MB) {
        const cooldownKey = `docker:${serverId}`;
        // Fast path: in-memory guard avoids a DB query on every 30s heartbeat
        const lastSentAt = alertCooldown.get(cooldownKey) ?? 0;
        if (Date.now() - lastSentAt >= DOCKER_COOLDOWN_MS) {
          try {
            const server = await prisma.server.findUnique({
              where: { id: serverId },
              include: { user: { select: { email: true, name: true } } },
            });
            if (server?.user?.email) {
              const prefs = await getUserNotifPrefs(server.userId);
              if (prefs.server) {
                // DB-persisted guard: survives restarts (in-memory resets on deploy)
                const recentAlert = await prisma.notification.findFirst({
                  where: {
                    userId: server.userId,
                    category: `docker-cleanup:${serverId}`,
                    createdAt: { gte: new Date(Date.now() - DOCKER_COOLDOWN_MS) },
                  },
                  orderBy: { createdAt: 'desc' },
                });
                if (recentAlert) {
                  // Sync in-memory so subsequent heartbeats skip the DB query
                  alertCooldown.set(cooldownKey, recentAlert.createdAt.getTime());
                } else {
                  alertCooldown.set(cooldownKey, Date.now());
                  const reclaimableGB = totalReclaimMB >= 1024
                    ? `${(totalReclaimMB / 1024).toFixed(1)} GB`
                    : `${Math.round(totalReclaimMB)} MB`;
                  const dashboardUrl = `${process.env.FRONTEND_URL || 'http://localhost:3000'}/dashboard/servers/${serverId}?tab=maintenance`;
                  await sendEmail({
                    to: server.user.email,
                    subject: `Docker Cleanup Needed: ${server.name}`,
                    html: getDockerCleanupTemplate(server.user.name, server.name, reclaimableGB, dashboardUrl),
                  });
                  await createNotification(server.userId, {
                    title: 'Docker Cleanup Needed',
                    message: `Your server "${server.name}" has ${reclaimableGB} of reclaimable Docker space. Running a cleanup will free this up without affecting your apps.`,
                    type: 'warning',
                    category: `docker-cleanup:${serverId}`,
                  });
                }
              }
            }
          } catch (e) { console.error('[Alert] Docker cleanup email failed:', e); }
        }
      }
    }

    // Cache dockerDf + diskDf for instant maintenance page loads
    if (data.dockerDf && data.diskDf) {
      setDockerStatsCache(serverId, data.dockerDf, data.diskDf);
    }

    try {
      getIO().to(`server-${serverId}`).emit(`server-metrics-${serverId}`, {
        cpuUsage: data.cpuUsage,
        memoryUsage: data.memoryUsage,
        diskUsage: data.diskUsage,
        networkIn: data.networkIn,
        networkOut: data.networkOut,
        dockerStats: data.dockerStats,
        status: 'online',
        timestamp: new Date(),
        ...(data.os ? { os: data.os } : {}),
      });
    } catch (e) {
      console.error('[Socket] Failed to broadcast server metrics', e);
    }

    return res.json({ success: true });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation error', details: error.errors });
    }
    console.error('Agent metrics error:', error);
    return res.status(500).json({ error: 'Failed to ingest metrics' });
  }
});

/**
 * The firewall state every database on this server is supposed to be in.
 *
 * The agent cannot work this out on its own: publicAccess lives here, not on
 * the box. Without it, a rule that predates a fix, or drifts for any other
 * reason, stays wrong until a human notices. Two customer databases sat open
 * to the internet for at least three weeks that way, both marked private,
 * because they were created before the rule format changed and nothing ever
 * re-applied it.
 *
 * Only databases whose container should exist are returned. A deleting or
 * errored row has no port to govern, and re-adding a rule for a port nothing
 * listens on just leaves litter behind.
 */
router.get('/db-access', async (req: Request, res: Response) => {
  try {
    const { serverId } = pendingActionQuerySchema.parse(req.query);
    const server = await prisma.server.findUnique({ where: { id: serverId }, select: { id: true } });
    if (!server) return res.status(404).json({ success: false, message: 'Server not found' });

    const databases = await prisma.database.findMany({
      where: { serverId, status: { in: ['running', 'stopped'] } },
      select: { id: true, name: true, port: true, publicAccess: true, allowedIps: true },
    });

    res.json({
      success: true,
      databases: databases.map((db) => ({
        port: db.port,
        publicAccess: db.publicAccess,
        // Stored as [{ ip, label }]; the agent only needs the addresses.
        allowedIps: Array.isArray(db.allowedIps)
          ? (db.allowedIps as any[]).map((e) => (typeof e === 'string' ? e : e?.ip)).filter(Boolean)
          : [],
      })),
    });
  } catch (error) {
    console.error('[Agent] db-access error:', error);
    res.status(400).json({ success: false, message: 'Invalid request' });
  }
});

router.get('/pending-actions', async (req: Request, res: Response) => {
  try {


    const { serverId } = pendingActionQuerySchema.parse(req.query);

    const server = await prisma.server.findUnique({
      where: { id: serverId },
      select: { id: true },
    });

    if (!server) {
      return res.status(404).json({ success: false, message: 'Server not found' });
    }

    // One statement rather than an interactive transaction.
    //
    // This is the hottest endpoint here: every agent on every server polls it
    // on a short interval. An interactive transaction holds a pool connection
    // open across several round trips to claim a single row, and under load
    // that starves the pool. Observed in dev: this two-query transaction spent
    // 14,854ms waiting for a connection before running its first query, well
    // past the 5s transaction timeout, so the claim failed and the agent got a
    // 500 despite nothing being slow.
    //
    // FOR UPDATE SKIP LOCKED is the standard queue claim. Concurrent pollers
    // step over a row someone else has taken instead of blocking on it, which
    // is also stricter than the version above: that one could have two
    // requests read the same pending row before either had updated it.
    //
    // updatedAt is set by hand because Prisma's @updatedAt is applied by its
    // query engine rather than by the database, so a raw statement leaves it
    // untouched. The index on (serverId, status, createdAt) already serves the
    // inner select.
    const claimed = await prisma.$queryRaw<{ id: string; type: string; payload: unknown }[]>`
      UPDATE "server_actions"
      SET status = 'running', "updatedAt" = now()
      WHERE id = (
        SELECT id FROM "server_actions"
        WHERE "serverId" = ${serverId} AND status = 'pending'
        ORDER BY "createdAt" ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id, type, payload
    `;
    const action = claimed[0] ?? null;

    return res.json({
      success: true,
      action: action
        ? {
            id: action.id,
            type: action.type,
            payload: action.payload,
          }
        : null,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ success: false, message: 'Validation error' });
    }
    console.error('Agent pending actions error:', error);
    return res.status(500).json({ success: false, message: 'Failed to fetch actions' });
  }
});

router.post('/action-result', async (req: Request, res: Response) => {
  try {


    const data = actionResultSchema.parse(req.body);

    const action = await prisma.serverAction.findFirst({
      where: { id: data.actionId, serverId: data.serverId },
      select: { id: true },
    });

    if (!action) {
      return res.status(404).json({ success: false, message: 'Action not found' });
    }

    await prisma.serverAction.update({
      where: { id: data.actionId },
      data: {
        status: data.status,
        result: data.result ?? (data.message ? { message: data.message } : undefined),
        completedAt: new Date(),
      },
    });

    // An import carries the old database's address, password and all, to the agent.
    // Once the agent has answered, nothing needs it again.
    if (data.status === 'completed' || data.status === 'failed') {
      const done = await prisma.serverAction.findUnique({ where: { id: data.actionId }, select: { type: true, payload: true } });
      if (done?.type.startsWith('db_migrate_') && (done.payload as any)?.sourceUrl) {
        const { sourceUrl: _gone, password: _also, ...rest } = done.payload as any;
        await prisma.serverAction.update({ where: { id: data.actionId }, data: { payload: rest } });
      }
      // A build carries the GitHub token and the app's secrets for the build.
      // Kept only for the executionId once the agent has answered.
      if (done?.type === 'app_local_build' && (done.payload as any)?.env) {
        const { appId, executionId } = done.payload as any;
        await prisma.serverAction.update({ where: { id: data.actionId }, data: { payload: { appId, executionId } } });
      }
    }

    // A self-hosted build the agent turned away or could not run. The script
    // reports its own failures to /builds/complete; this is for when it never
    // got that far, so the deploy fails now instead of at the watchdog.
    if (data.status === 'failed') {
      const build = await prisma.serverAction.findUnique({ where: { id: data.actionId }, select: { type: true, payload: true } });
      const executionId = (build?.payload as any)?.executionId;
      if (build?.type === 'backup_send_local' && (build.payload as any)?.token) {
        failLocalDownload((build.payload as any).token, String(data.result?.message || data.message || 'the server did not say why'));
      }
      if (build?.type === 'app_local_build' && executionId) {
        const reason = String(data.result?.message || data.message || 'the server did not say why');
        failLocalBuild(executionId, reason).catch(() => {});
      }
    }

    // The start route marks a database running as it asks; when the agent could
    // not start it, put that right rather than show a dead database as running.
    if (data.status === 'failed') {
      const started = await prisma.serverAction.findUnique({ where: { id: data.actionId }, select: { type: true, payload: true } });
      const databaseId = (started?.payload as any)?.databaseId;
      if (started?.type === 'start_database' && databaseId) {
        await prisma.database.updateMany({ where: { id: databaseId, serverId: data.serverId }, data: { status: 'stopped' } });
      }
    }

    // Emit log action result
    if (data.status === 'completed' || data.status === 'failed') {
      const logsAction = await prisma.serverAction.findFirst({
        where: { id: data.actionId, serverId: data.serverId, type: 'logs' },
        select: { id: true },
      });
      if (logsAction) {
        try {
          getIO()
            .to(`server-${data.serverId}`)
            .emit(`action-result-${data.actionId}`, {
              status: data.status,
              result: data.result ?? null,
            });
        } catch (e) {
          console.error('[Socket] Failed to broadcast log action result', e);
        }
      }
    }

    // Sync app_deploy result
    if (data.status === 'completed' || data.status === 'failed') {
      const action = await prisma.serverAction.findUnique({
        where: { id: data.actionId },
      });

      if (
        action &&
        (action.type === 'app_deploy' ||
          action.type === 'app_pull_deploy' ||
          action.type === 'app_rollback')
      ) {
        const payload = action.payload as any;
        const deploymentId = payload.appId;

        if (deploymentId) {
          // Auto-retry delivery once on ECR auth failure - fetch a fresh token and re-queue
          if (data.status === 'failed') {
            const errMsg: string = (data.result?.message || (data as any).message || '').toLowerCase();
            const isEcrAuthFailure = errMsg.includes('unauthorized') || errMsg.includes('authentication') ||
              errMsg.includes('no basic auth') || errMsg.includes('ecr') || errMsg.includes('denied') ||
              errMsg.includes('timed out') || errMsg.includes('timeout');
            const retryCount = (action.payload as any).ecrRetryCount || 0;

            if (isEcrAuthFailure && retryCount < 1) {
              console.log(`[Agent] ECR auth failure for ${deploymentId} — auto-retrying delivery with fresh token`);
              try {
                const deployment = await (prisma.deployment as any).findUnique({ where: { id: deploymentId } });
                let ecrPassword: string | null = null;
                let ecrRegistry: string | null = null;
                const authData = await awsService.getECRAuthToken();
                if (authData.authorizationToken) {
                  const decoded = Buffer.from(authData.authorizationToken, 'base64').toString('utf8');
                  ecrPassword = decoded.split(':').slice(1).join(':');
                  ecrRegistry = authData.proxyEndpoint?.replace('https://', '') || null;
                }
                await prisma.serverAction.create({
                  data: {
                    serverId: action.serverId,
                    type: 'app_pull_deploy',
                    performedBy: action.performedBy || deployment?.userId,
                    payload: {
                      ...(action.payload as any),
                      ecrPassword,
                      ecrRegistry,
                      envVars: deployment ? runtimeEnvVars(deployment as any) : {},
                      ecrRetryCount: 1,
                    },
                    status: 'pending',
                  },
                });

                // Log the auto-retry so the user sees it
                const execId = (await prisma.deployment.findUnique({ where: { id: deploymentId }, select: { activeExecutionId: true } }))?.activeExecutionId;
                if (execId) {
                  const retryLog = await prisma.deploymentLog.create({
                    data: { executionId: execId, level: 'info', message: 'Registry auth failed — retrying delivery with a fresh token…' },
                  });
                  const io = getIO();
                  io.to(`execution-${execId}`).emit(`execution-log-${execId}`, retryLog);
                  io.to(`deployment-${deploymentId}`).emit(`deployment-log-${deploymentId}`, retryLog);
                }
                return res.json({ ok: true });
              } catch (retryErr) {
                console.error('[Agent] ECR auto-retry failed:', retryErr);
                // Fall through to normal failure handling
              }
            }
          }

          const newStatus = data.status === 'completed' ? 'deployed' : 'failed';

          // The image the server actually pulled, reported by agent 2.1.21+.
          // Recorded only on success: a failed deploy leaves the previous
          // container serving, so the previous digest is still the truth, and
          // overwriting it would make a stale app look current.
          const reportedDigest: string | null =
            data.status === 'completed' && typeof data.result?.imageDigest === 'string'
              ? data.result.imageDigest.trim() || null
              : null;

          // The port the deploy actually used, reported by agent 2.1.31+. When
          // the user named one this is the same value coming back, so writing it
          // is a no-op; when they did not, it is the port read off the image's
          // EXPOSE, and without recording it the app page would show nothing and
          // every redeploy would have to detect it again.
          const reportedPort: number | null =
            data.status === 'completed' && Number.isInteger(data.result?.appPort)
              ? Number(data.result.appPort)
              : null;

          // Same reasoning as the port: recorded so the app page shows what is
          // actually mounted, and so a later redeploy or rollback reuses the
          // paths rather than re-deriving them. Empty is a real answer here
          // (plenty of images need no volume), so only a non-empty list is
          // written and an older agent that reports nothing changes nothing.
          const reportedVolumes: string[] | null =
            data.status === 'completed' &&
            Array.isArray(data.result?.volumes) &&
            data.result.volumes.length > 0
              ? (data.result.volumes as string[])
              : null;

          // The app can be gone by the time its result arrives. Deleting an app
          // removes the row straight away while the agent may still be mid
          // deploy, and the report that lands afterwards has nothing to write
          // to. Prisma's update throws P2025 for that, which aborted the rest
          // of this handler: the execution was never closed out, no history was
          // written, no notification was sent, and the agent got a 500 and
          // retried, producing the same error again on a loop.
          //
          // The action itself is already recorded further up, so nothing is
          // lost by stopping here. A result for a deleted app is not a failure,
          // it is an answer to a question nobody is asking any more.
          const updatedDeployment = await (prisma.deployment as any)
            .update({
              where: { id: deploymentId },
              data: {
                status: newStatus,
                deployedAt: data.status === 'completed' ? new Date() : undefined,
                ...(reportedDigest ? { imageDigest: reportedDigest } : {}),
                ...(reportedPort ? { port: reportedPort } : {}),
                ...(reportedVolumes ? { volumes: reportedVolumes } : {}),
              },
            })
            .catch((err: any) => {
              if (err?.code === 'P2025') return null;
              throw err;
            });

          if (!updatedDeployment) {
            console.log(
              `[Agent] Result for ${deploymentId} arrived after the app was deleted, nothing to record.`
            );
            return res.json({ success: true, message: 'Deployment no longer exists' });
          }


          let executionDuration: number | null = null;
          let executionCommitSha: string | null = null;
          let executionCommitMessage: string | null = null;
          if (updatedDeployment.activeExecutionId) {
            const execBefore = await prisma.deploymentExecution.findUnique({
              where: { id: updatedDeployment.activeExecutionId },
              select: { startedAt: true, commitSha: true, commitMessage: true },
            });
            await prisma.deploymentExecution.update({
              where: { id: updatedDeployment.activeExecutionId },
              data: {
                status: data.status === 'completed' ? 'SUCCESS' : 'FAILED',
                completedAt: new Date(),
                ...(data.status === 'failed' ? { failedPhase: data.failedPhase || 'DELIVERING' } : {}),
              } as any,
            });
            if (execBefore?.startedAt) {
              executionDuration = Math.round(
                (Date.now() - execBefore.startedAt.getTime()) / 1000
              );
            }
            executionCommitSha = execBefore?.commitSha || null;
            executionCommitMessage = (execBefore as any)?.commitMessage || null;
          }

          // The new version is live, so the edge must stop serving the old one's files.
          // And a new app gets its certificate now, not at the next ten-minute sweep.
          if (data.status === 'completed') {
            void purgeAppCache([(updatedDeployment as any).subdomain, (updatedDeployment as any).domain]);
            void requestCertificatesAfterDeploy(deploymentId);
          }

          // Track history
          if (data.status === 'completed' && payload.imageUri) {
            const isRollback = action.type === 'app_rollback';
            let triggeredBy = 'manual';
            let historyCommitSha = executionCommitSha || payload.commitSha || null;
            let historyCommitMessage = executionCommitMessage || null;

            // Resolve triggering user
            if (updatedDeployment.userId) {
              const deployer = await prisma.user.findUnique({
                where: { id: updatedDeployment.userId },
                select: { name: true, githubUsername: true },
              });
              if (deployer) {
                triggeredBy = deployer.githubUsername || deployer.name || 'manual';
              }
            }

            // Add trigger source
            const triggerSource = (updatedDeployment as any).lastTriggerSource ?? 'manual';
            if (triggerSource === 'github-push') {
              triggeredBy = `github-push:${triggeredBy}`;
              // Reset so next manual deploy isn't also tagged
              await (prisma.deployment as any).update({
                where: { id: deploymentId },
                data: { lastTriggerSource: 'manual' },
              });
            }

            if (isRollback) {
              // For rollbacks, copy commit info from the history entry we rolled back to
              const targetHistory = await (prisma as any).deploymentHistory.findFirst({
                where: { deploymentId, imageUri: payload.imageUri, isSuccessful: true },
                orderBy: { createdAt: 'desc' },
                select: { commitSha: true, commitMessage: true },
              });
              if (targetHistory) {
                historyCommitSha = targetHistory.commitSha || historyCommitSha;
                historyCommitMessage = targetHistory.commitMessage || historyCommitMessage;
              }
            }

            await (prisma as any).deploymentHistory.create({
              data: {
                deploymentId,
                imageUri: payload.imageUri,
                commitSha: historyCommitSha,
                commitMessage: historyCommitMessage,
                branch: (updatedDeployment as any).branch || null,
                triggeredBy,
                duration: executionDuration,
                type: isRollback ? 'rollback' : 'deploy',
                isSuccessful: true,
              },
            });
          }

          // Slack & Discord notifications
          const deployStatus = data.status === 'completed';
          const notifText = `${deployStatus ? '✅' : '❌'} *${updatedDeployment.name}* ${deployStatus ? 'deployed successfully' : 'deployment failed'}`;

          const slackWebhook = (updatedDeployment as any).slackWebhook;
          if (slackWebhook) {
            fetch(slackWebhook, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ text: notifText }),
            }).catch(() => {});
          }

          const discordWebhook = (updatedDeployment as any).discordWebhook;
          if (discordWebhook) {
            fetch(discordWebhook, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ content: notifText.replace(/\*/g, '**') }),
            }).catch(() => {});
          }

          try {
            getIO()
              .to(`user-${updatedDeployment.userId}`)
              .emit('deployment-updated', updatedDeployment);
          } catch (e) {
            console.error('[Socket] Failed to broadcast deployment update', e);
          }

          // Send email alert (gated by user's deployment notification preference)
          try {
            const [user, prefs] = await Promise.all([
              prisma.user.findUnique({
                where: { id: updatedDeployment.userId },
                select: { email: true, name: true },
              }),
              getUserNotifPrefs(updatedDeployment.userId),
            ]);
            if (user?.email && prefs.deployments) {
              const dashboardUrl = `${process.env.FRONTEND_URL || 'http://localhost:3000'}/dashboard/apps/${deploymentId}`;
              const commitMsg = executionCommitMessage || null;

              if (data.status === 'failed') {
                const rawError: string = data.result?.message || (data as any).message || '';
                const errorMsg = rawError
                  ? rawError
                      .replace(/Shadow container\s+/gi, '')
                      .replace(/healthcheck failed:/gi, 'Health check failed:')
                      .replace(/HTTP_(\d+)/g, (_, code) =>
                        code === '404' ? 'App returned 404, no health endpoint found' :
                        code === '500' ? 'App returned a 500 error on startup' :
                        `App returned HTTP ${code}`)
                      .replace(/CONTAINER_CRASHED/g, 'Container crashed on startup')
                      .replace(
                        /TCP_CONNECTION_FAILED/g,
                        updatedDeployment.port
                          ? `nothing is listening on port ${updatedDeployment.port}`
                          : 'the app never opened its port')
                  : null;
                await sendEmail({
                  to: user.email,
                  subject: `Deployment failed: ${updatedDeployment.name}`,
                  html: getDeployFailedTemplate(
                    user.name,
                    updatedDeployment.name,
                    commitMsg,
                    errorMsg,
                    dashboardUrl,
                  ),
                });
              }
            }
          } catch (e) {
            console.error('[Alert] Failed to send deploy email:', e);
          }

          const state = data.status === 'completed' ? 'SUCCESS' : 'FAILED';
          const message =
            data.status === 'completed'
              ? 'Deployment successfully completed.'
              : `Deployment failed: ${data.result?.message || data.message || 'Unknown error'}`;

          const execId = updatedDeployment.activeExecutionId;
          if (execId) {
            const { event, log } = await DeploymentEventEmitter.emitProductEvent(
              execId,
              state,
              message
            );

            try {
              const io = getIO();
              // Emit to execution room
              io.to(`execution-${execId}`).emit(`execution-event-${execId}`, event);
              io.to(`execution-${execId}`).emit(`execution-log-${execId}`, log);
              io.to(`deployment-${deploymentId}`).emit(`deployment-event-${deploymentId}`, event);
              io.to(`deployment-${deploymentId}`).emit(`deployment-log-${deploymentId}`, log);
            } catch (e) {
              console.error('Socket error emitting explicit event', e);
            }
          }
        }
      }

      if (action && action.type === 'app_backup') {
        const payload = action.payload as any;
        const backupId = payload.backupId;

        if (backupId) {
          const newStatus = data.status === 'completed' ? 'completed' : 'failed';
          const size = data.result?.size;

          const updatedBackup = await (prisma.backup as any).update({
            where: { id: backupId },
            data: {
              status: newStatus,
              size: size ? BigInt(size) : undefined,
            },
          });

          // Update lastBackupAt on the deployment when backup succeeds
          if (newStatus === 'completed') {
            await prisma.deployment.update({
              where: { id: updatedBackup.deploymentId },
              data: { lastBackupAt: new Date() },
            });
          }

          // Emit backup live status
          try {
            const safeBackup = {
              ...updatedBackup,
              size: updatedBackup.size ? updatedBackup.size.toString() : null,
            };
            getIO()
              .to(`deployment-${updatedBackup.deploymentId}`)
              .emit(`backup-update-${updatedBackup.deploymentId}`, safeBackup);
          } catch (e) {
            console.error('[Socket] Failed to broadcast backup update', e);
          }
        }
      }

      if (action && action.type === 'database_backup') {
        const payload = action.payload as any;
        const backupId = payload.backupId;

        if (backupId) {
          const newStatus = data.status === 'completed' ? 'completed' : 'failed';
          const size = data.result?.size;

          const updatedBackup = await (prisma.databaseBackup as any).update({
            where: { id: backupId },
            data: {
              status: newStatus,
              size: size ? BigInt(size) : undefined,
              ...(newStatus === 'failed' && data.result?.message
                ? { note: data.result.message }
                : {}),
            },
          });

          try {
            const safeBackup = { ...updatedBackup, size: updatedBackup.size ? updatedBackup.size.toString() : null };
            getIO().to(`db-backups-${updatedBackup.databaseId}`).emit(`db-backup-update-${updatedBackup.databaseId}`, safeBackup);
          } catch (e) {
            console.error('[Socket] Failed to broadcast database backup update', e);
          }
        }
      }

      if (action && action.type === 'database_restore') {
        const payload = action.payload as any;
        const databaseId = payload.databaseId;
        if (databaseId) {
          const status = data.status === 'completed' ? 'completed' : 'failed';
          // Bust table list + schema caches so the next fetch returns restored data
          if (status === 'completed' && action.performedBy) {
            const uid = action.performedBy;
            await Promise.allSettled([
              cacheDel(`db-tables:${uid}:${databaseId}`),
              cacheDelPattern(`db-schema:${uid}:${databaseId}:*`),
            ]);
          }
          try {
            getIO().to(`db-backups-${databaseId}`).emit(`db-restore-result-${databaseId}`, { status, message: data.result?.message });
          } catch (e) {
            console.error('[Socket] Failed to broadcast database restore result', e);
          }
        }
      }

      // nginx now answers to the name, so this is the moment a certificate can
      // work. Skipped by the same rules as a deploy: only names that resolve here.
      if (action && action.type === 'app_update_domain' && data.status === 'completed') {
        const domainAppId = (action.payload as any)?.appId;
        if (domainAppId) void requestCertificatesAfterDeploy(domainAppId);
      }

      if (action && action.type === 'enable_ssl') {
        const payload = action.payload as any;
        const result = data.result as any;
        const appId = result?.appId || payload?.appId;
        const sslEnabled =
          result?.sslEnabled === true ||
          (data.status === 'completed' && result?.message?.includes('SSL enabled'));

        console.log('[SSL] Processing enable_ssl result:', {
          appId,
          status: data.status,
          sslEnabled,
          result,
        });

        if (appId && data.status === 'completed' && sslEnabled) {
          await recordIssuedCertificate(appId, String(payload?.domain ?? ''), result.expiryDate);

          try {
            const updatedDeployment = await prisma.deployment.findUnique({
              where: { id: appId },
            });
            if (updatedDeployment) {
              const io = getIO();
              io.to(`user-${updatedDeployment.userId}`).emit(
                'deployment-updated',
                updatedDeployment
              );
              io.to(`deployment-${appId}`).emit('deployment-updated', updatedDeployment);
              io.to(`deployment-${appId}`).emit(`ssl-updated-${appId}`, { sslEnabled: true });
            }
          } catch (e) {
            console.error('[Socket] Failed to broadcast SSL update', e);
          }
        } else if (data.status === 'failed') {
          try {
            // Kept for the Domains card. Only the domain's own failure: the www
            // half and the free address have their own state.
            if (appId && payload?.domain) {
              await prisma.deployment.updateMany({
                where: { id: appId, domain: payload.domain },
                data: { sslLastError: String(data.result?.message || data.message || 'Unknown error').slice(0, 500) },
              });
            }
            const updatedDeployment = await prisma.deployment.findUnique({
              where: { id: appId },
            });
            if (updatedDeployment) {
              const io = getIO();
              io.to(`user-${updatedDeployment.userId}`).emit(
                'deployment-updated',
                updatedDeployment
              );
              io.to(`deployment-${appId}`).emit('deployment-updated', updatedDeployment);
              io.to(`deployment-${appId}`).emit(`ssl-updated-${appId}`, {
                sslEnabled: false,
                error: data.result?.message || data.message || 'Unknown error',
              });

              // HTTPS failing is not the deploy failing: the app was already live when this was asked. Sent as a
              // FAILED step it turned the page red and marked the deploy as failed. It is a line in the log, where
              // the agent has usually already put one of its own.
              const executionId = updatedDeployment.activeExecutionId;
              if (executionId) {
                const already = await prisma.deploymentLog.findFirst({
                  where: { executionId, message: { startsWith: 'EVENT:SSL:Failed' }, timestamp: { gt: new Date(Date.now() - 60_000) } },
                  select: { id: true },
                });
                if (!already) {
                  const log = await prisma.deploymentLog.create({
                    data: { executionId, level: 'info', message: `EVENT:SSL:Failed - ${data.result?.message || data.message || 'Unknown error'}` },
                  });
                  io.to(`deployment-${appId}`).emit(`deployment-log-${appId}`, log);
                }
              }
            }
          } catch (e) {
            console.error('[Socket] Failed to broadcast SSL failure', e);
          }
        }
      }
    }
    // ── App removal result ────────────────────────────────────────────────────
    //
    // This handler did not exist. app_remove queued an action and nothing ever
    // read its result, so the delete route had to guess: it waited ten seconds
    // and deleted the row regardless. On a server too busy to answer in time
    // that left a container running with no record of it anywhere.
    //
    // Now the route leaves the row as 'deleting' when it is unsure, and this
    // finishes the job whenever the answer arrives, however late.
    if (data.status === 'completed' || data.status === 'failed') {
      const rmAction = await prisma.serverAction.findUnique({ where: { id: data.actionId } });
      if (rmAction?.type === 'app_remove') {
        const appId = (rmAction.payload as any)?.appId;
        if (appId) {
          if (data.status === 'completed') {
            // deleteMany, because the row may already be gone: the route
            // deletes it itself when the agent confirms inside its own wait.
            const owner = await prisma.deployment.findUnique({ where: { id: appId }, select: { userId: true } });
            const removed = await prisma.deployment.deleteMany({ where: { id: appId } });
            if (removed.count > 0) {
              console.log(`[Agent] ${appId} removed on the server, row deleted.`);
              // A late confirmation is exactly when the page is still open on a
              // stale card, so this is the emit that matters most.
              if (owner) {
                try {
                  getIO().to(`user-${owner.userId}`).emit('deployment-deleted', { id: appId });
                } catch {}
              }
            }
          } else {
            // Left visible and marked, rather than deleted. A removal that
            // failed is the exact case where the row must survive, because it
            // is the only handle on a container that is still running.
            await prisma.deployment.updateMany({
              where: { id: appId },
              data: { status: 'error' },
            });
            console.warn(`[Agent] Removal of ${appId} failed; row kept so it can be retried.`);
          }
        }
      }
    }

    // ── Database provisioning/removal result ──────────────────────────────────
    if (data.status === 'completed' || data.status === 'failed' || data.status === 'port_reassigned') {
      const dbAction = await prisma.serverAction.findUnique({ where: { id: data.actionId } });
      if (dbAction && (dbAction.type === 'provision_database' || dbAction.type === 'remove_database')) {
        const payload = dbAction.payload as any;
        const databaseId = payload.databaseId;
        if (databaseId) {
          try {
            if (data.status === 'port_reassigned') {
              const reassignedPort = data.result?.port;
              if (reassignedPort) {
                await (prisma.database as any).updateMany({ where: { id: databaseId }, data: { port: reassignedPort } });
              }
            } else if (dbAction.type === 'remove_database' && data.status === 'completed') {
              // The container is genuinely gone, so now the row can go. This is
              // the other half of DELETE /databases/:id, which only marks the
              // row 'deleting' and leaves the real removal to this
              // confirmation. Before, the route deleted immediately and this
              // branch set a status on a row that no longer existed.
              //
              // deleteMany rather than delete: the user may have already forced
              // it away, and a missing row here is success, not an error.
              const removed = await prisma.database.deleteMany({ where: { id: databaseId } });
              if (removed.count > 0) {
                const io = getIO();
                io.to(`database-${databaseId}`).emit('database-status', { id: databaseId, status: 'deleted' });
              }
            } else {
              const newStatus = data.status === 'completed'
                ? 'running'
                : 'error';
              // updateMany skips silently if the record was orphaned (creation request aborted)
              const result = await (prisma.database as any).updateMany({
                where: { id: databaseId },
                data: { status: newStatus },
              });
              if (result.count > 0) {
                const db = await prisma.database.findUnique({ where: { id: databaseId }, select: { userId: true } });
                if (db) {
                  const io = getIO();
                  io.to(`database-${databaseId}`).emit('database-status', { id: databaseId, status: newStatus, error: data.result?.message });
                  io.to(`user-${db.userId}`).emit('database-updated', { id: databaseId, status: newStatus });
                }
              }
            }
          } catch (e) {
            console.error('[Database] Failed to update status:', e);
          }
        }
      }
    }
    // --------------------------------------------------

    return res.json({ success: true });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ success: false, message: 'Validation error' });
    }
    console.error('Agent action result error:', error);
    return res.status(500).json({ success: false, message: 'Failed to record action result' });
  }
});

/**
 * Whether the server this request was signed as (agentAuth) may report on this app, database or action: it is on that
 * server, or that server was given an action for it (a build server builds apps that run on another server). Without
 * this, any server's agent could write logs, events and states into another account's app or database by its id.
 */
async function agentMayReport(res: Response, kind: 'deployment' | 'database' | 'action', id: string, ownerServerId: string | null | undefined): Promise<boolean> {
  const serverId = String(res.locals.agentServerId ?? '');
  if (!serverId) return false;
  if (ownerServerId === serverId) return true;
  if (kind === 'action') return false;
  const keys = kind === 'deployment' ? ['appId', 'deploymentId'] : ['databaseId'];
  const given = await prisma.serverAction.findFirst({
    where: { serverId, OR: keys.map((key) => ({ payload: { path: [key], equals: id } })) },
    select: { id: true },
  });
  return !!given;
}

const NOT_YOURS = { success: false, message: 'This server may not report on that' };

router.post('/deployment-logs', async (req: Request, res: Response) => {
  try {


    const { deploymentId, message, level = 'info' } = req.body;

    if (!deploymentId || !message) {
      return res.status(400).json({ success: false, message: 'Missing deploymentId or message' });
    }

    // Get activeExecutionId
    const deployment = await prisma.deployment.findUnique({
      where: { id: deploymentId },
      select: { id: true, activeExecutionId: true, serverId: true },
    });
    if (deployment && !(await agentMayReport(res, 'deployment', deploymentId, deployment.serverId))) return res.status(403).json(NOT_YOURS);

    if (deployment) {
      // Save and emit log
      if (deployment.activeExecutionId) {
        const execId = deployment.activeExecutionId;
        const { rawLog, productEvent } = await DeploymentEventEmitter.emitLog(
          execId,
          message,
          level as 'info' | 'warning' | 'error'
        );

        try {
          const io = getIO();
          io.to(`execution-${execId}`).emit(`execution-log-${execId}`, rawLog);
          // Also emit to legacy deployment room for backward compat
          io.to(`deployment-${deploymentId}`).emit(`deployment-log-${deploymentId}`, rawLog);
          if (productEvent) {
            io.to(`execution-${execId}`).emit(`execution-event-${execId}`, productEvent);
            io.to(`deployment-${deploymentId}`).emit(
              `deployment-event-${deploymentId}`,
              productEvent
            );
          }
        } catch (e) {
          console.error('[Socket] Failed to broadcast deployment log', e);
        }
      } else {
        // Handle standalone events
        console.log(
          '[Agent Logs] No activeExecutionId, emitting fallback log to deployment room:',
          deploymentId
        );
        try {
          const fallbackLog = {
            id: 'fallback-' + Date.now(),
            deploymentId,
            message,
            level,
            timestamp: new Date().toISOString(),
          };
          const io = getIO();
          io.to(`deployment-${deploymentId}`).emit(`deployment-log-${deploymentId}`, fallbackLog);

          // Check for standalone events
          const productEvent = DeploymentEventEmitter.translateRawLogToEvent(
            message,
            level === 'error'
          );
          if (productEvent) {
            io.to(`deployment-${deploymentId}`).emit(
              `deployment-event-${deploymentId}`,
              productEvent
            );
          }

          console.log('[Agent Logs] Emitted fallback log:', message.substring(0, 50));
        } catch (e) {
          console.error('[Socket] Failed to broadcast fallback deployment log', e);
        }
      }
    } else {
      // Handle server actions
      const action = await prisma.serverAction.findUnique({
        where: { id: deploymentId },
        select: { id: true, serverId: true },
      });
      if (action && !(await agentMayReport(res, 'action', deploymentId, action.serverId))) return res.status(403).json(NOT_YOURS);

      if (action) {
        const acLog = await (prisma as any).serverActionLog.create({
          data: {
            actionId: deploymentId,
            message,
            level,
          },
        });

        try {
          getIO().to(`action-${deploymentId}`).emit(`action-log-${deploymentId}`, acLog);
        } catch (e) {}
      }
    }

    return res.json({ success: true });
  } catch (error) {
    console.error('Agent deployment logs error:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    return res.status(500).json({
      success: false,
      message: 'Failed to record log',
      error: errorMessage,
    });
  }
});

router.post('/deployment-event', async (req: Request, res: Response) => {
  try {


    const { deploymentId, state, message, healthCheck, runtimeLogs } = req.body;

    if (!deploymentId || !state) {
      return res.status(400).json({ success: false, message: 'Missing deploymentId or state' });
    }

    const deployment = await prisma.deployment.findUnique({
      where: { id: deploymentId },
      select: { activeExecutionId: true, port: true, releaseCommand: true, serverId: true },
    });
    if (deployment && !(await agentMayReport(res, 'deployment', deploymentId, deployment.serverId))) return res.status(403).json(NOT_YOURS);

    const execId = deployment?.activeExecutionId;

    /**
     * Say which port the probe dialled.
     *
     * The agent reports "Healthcheck failed: TCP_CONNECTION_FAILED" and never
     * names a number, which makes the one fact that identifies the fault the
     * one fact missing. An import whose app listened on 8080 while the probe
     * dialled 3000 printed that line directly above the container's own
     * "listening on 8080", and the mismatch was still invisible: it even sent
     * the log assistant off to check 0.0.0.0 binding, which was already right.
     *
     * Added here rather than in the agent because the server already knows the
     * port and this reaches every agent already running, rather than only the
     * ones that take a new version.
     */
    const withPort = (m: string) =>
      deployment?.port
        ? m.replace(
            /TCP_CONNECTION_FAILED/g,
            `nothing is listening on port ${deployment.port}`,
          )
        : m;
    const detailedMessage = typeof message === 'string' ? withPort(message) : message;

    if (execId) {
      // Generate failure insight - prefer a specific match against the
      // actual crash text (reliable, no guessing) over the generic
      // health-check-based insight, when one is available.
      const runtimeLogText = Array.isArray(runtimeLogs)
        ? runtimeLogs.map((l: any) => l?.msg || '').join('\n')
        : '';
      let insight =
        state === 'FAILED' && healthCheck
          ? (runtimeLogText && generateRuntimeFailureInsight(runtimeLogText)) || generateFailureInsight(healthCheck)
          : undefined;
      // A failed release command has no health check to read, only its own
      // output, which the agent has already written to this execution's log.
      if (!insight && state === 'FAILED' && typeof message === 'string' && /release command/i.test(message)) {
        const lines = await prisma.deploymentLog.findMany({
          where: { executionId: execId },
          orderBy: [{ timestamp: 'desc' }, { id: 'desc' }],
          take: 80,
          select: { message: true },
        });
        insight = generateReleaseFailureInsight(lines.map((l) => l.message).reverse().join('\n'), deployment?.releaseCommand) ?? undefined;
      }

      // Update execution status
      await prisma.deploymentExecution.update({
        where: { id: execId },
        data: {
          status: state,
          healthCheckResult: healthCheck ? JSON.parse(JSON.stringify(healthCheck)) : undefined,
          ...(runtimeLogs !== undefined
            ? { runtimeLogs: JSON.parse(JSON.stringify(runtimeLogs)) }
            : {}),
          ...(insight ? { failureInsight: insight as any } : {}),
        },
      });

      const { event, log } = await DeploymentEventEmitter.emitProductEvent(
        execId,
        state as any,
        detailedMessage
      );

      // Enrich socket event
      const enrichedEvent = {
        ...event,
        healthCheck: healthCheck || null,
        runtimeLogs: runtimeLogs || null,
        failureInsight: insight || null,
      };

      try {
        const io = getIO();
        if (io) {
          io.to(`execution-${execId}`).emit(`execution-event-${execId}`, enrichedEvent);
          io.to(`execution-${execId}`).emit(`execution-log-${execId}`, log);
          io.to(`deployment-${deploymentId}`).emit(`deployment-event-${deploymentId}`, enrichedEvent);
          io.to(`deployment-${deploymentId}`).emit(`deployment-log-${deploymentId}`, log);
        }
      } catch (e) {
        console.error('Socket error emitting explicit event', e);
      }
    }

    return res.json({ success: true });
  } catch (error) {
    console.error('Agent deployment event error:', error);
    return res.status(500).json({ success: false, message: 'Failed to record event' });
  }
});

// ── POST /agent/database-log - real-time provisioning step log from agent ─────
router.post('/database-log', agentAuth, async (req: Request, res: Response) => {
  try {
    const { databaseId, message, status } = req.body;
    if (!databaseId || !message) return res.status(400).json({ success: false });
    const target = await prisma.database.findUnique({ where: { id: String(databaseId) }, select: { serverId: true } });
    if (target && !(await agentMayReport(res, 'database', String(databaseId), target.serverId))) return res.status(403).json(NOT_YOURS);

    const io = getIO();
    io.to(`database-${databaseId}`).emit('database-log', { databaseId, message, status });

    // Update status in DB if provided (e.g. 'provisioning' → 'running' / 'error')
    if (status) {
      // Tolerates the row being gone. A database deleted while it was still
      // provisioning still has an agent finishing the job and reporting back,
      // and P2025 here turned that into a 500 the agent retried, so the same
      // error repeated for as long as it kept trying. There is nothing to
      // update and nothing to emit, which is a complete answer.
      const db = await prisma.database
        .update({ where: { id: databaseId }, data: { status } })
        .catch((err: any) => {
          if (err?.code === 'P2025') return null;
          throw err;
        });
      if (db) io.to(`user-${db.userId}`).emit('database-updated', { id: databaseId, status });
    }

    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ success: false });
  }
});

// ── POST /cron-log  (called by VPS agent after each cron job run) ────────────
router.post('/cron-log', agentAuth, async (req: Request, res: Response) => {
  try {
    const { jobId, status, output, startedAt, completedAt } = req.body;
    if (!jobId || !status) return res.status(400).json({ error: 'jobId and status required' });

    const job = await prisma.cronJob.findUnique({ where: { id: jobId } });
    if (!job) return res.status(404).json({ error: 'Cron job not found' });
    if (job.serverId !== res.locals.agentServerId) return res.status(403).json({ error: 'This server may not report on that cron job' });

    const run = await prisma.cronJobRun.create({
      data: {
        cronJobId: jobId,
        status,
        output: output ?? null,
        startedAt: startedAt ? new Date(startedAt) : new Date(),
        completedAt: completedAt ? new Date(completedAt) : new Date(),
      },
    });

    // Keep only last 50 runs per job
    const allRuns = await prisma.cronJobRun.findMany({
      where: { cronJobId: jobId },
      orderBy: { startedAt: 'desc' },
      select: { id: true },
    });
    if (allRuns.length > 50) {
      const toDelete = allRuns.slice(50).map((r: any) => r.id);
      await prisma.cronJobRun.deleteMany({ where: { id: { in: toDelete } } });
    }

    await prisma.cronJob.update({
      where: { id: jobId },
      data: { lastRunAt: run.startedAt, lastRunStatus: status, lastRunOutput: output ?? null },
    });

    getIO().to(`deployment-${job.deploymentId}`).emit(`cron-run-${job.deploymentId}`, { jobId, run });

    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ success: false });
  }
});

export default router;
