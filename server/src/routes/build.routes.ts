/**
 * Build routes - authenticated exclusively by x-build-token
 * (HMAC-SHA256 of ENCRYPTION_KEY + executionId).
 *
 * These endpoints are called by the Fargate builder container in real time:
 *   POST /builds/log      - stream log lines to the frontend, one or a batch
 *   POST /builds/complete - signal success or failure, trigger VPS pull/deploy
 *
 * No user JWT is involved - these are machine-to-machine calls from inside AWS.
 */

import { workersFor } from '../lib/workers';
import { redirectsFor } from '../lib/domain-alias';
import { Router, Request, Response } from 'express';
import { createHmac, timingSafeEqual } from 'crypto';
import { prisma } from '../lib/prisma';
import { DeploymentService } from '../services/deployment.service';
import { getIO } from '../lib/socket';
import { awsService } from '../services/aws.service';
import { isLocalImage } from '../lib/local-build';
import { decryptEnvVars } from '../services/encryption.service';
import { DeploymentEventEmitter } from '../services/deployment.events';
import { generateBuildFailureInsight } from '../lib/failure-insight';
import { trafficFor } from '../lib/background-app';
import { runtimeEnvVars } from '../lib/runtime-env';

const router = Router();

// ── Build token validation ────────────────────────────────────────────────────
function validateBuildToken(executionId: string, token: string): boolean {
  if (!token || !executionId) return false;
  const expected = createHmac('sha256', process.env.ENCRYPTION_KEY || '')
    .update(executionId)
    .digest('hex');
  try {
    const tokBuf = Buffer.from(token, 'hex');
    const expBuf = Buffer.from(expected, 'hex');
    if (tokBuf.length !== expBuf.length) return false;
    return timingSafeEqual(tokBuf, expBuf);
  } catch {
    return false;
  }
}

// ── POST /builds/log ─────────────────────────────────────────────────────────
// Fargate container streams each log line here in real time.
/** The most lines one request may carry. The build sends at most 200 at a time. */
const MAX_LOG_BATCH = 500;

router.post('/log', async (req: Request, res: Response) => {
  const token = req.header('x-build-token') || '';
  const { executionId, message, level = 'info', messages } = req.body;

  if (!executionId || !validateBuildToken(executionId, token)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  // One line, or a batch. The build sent every line as its own request and
  // waited for each, about half a second apiece from the build machine, so a
  // build that printed a thousand lines spent most of its time on logging.
  const lines: { message: string; level: string; at: number | null }[] = (Array.isArray(messages) ? messages : [{ message, level }])
    .slice(0, MAX_LOG_BATCH)
    .map((l: any) => ({
      message: String(l?.message ?? '').slice(0, 4096), // cap length
      level: l?.level === 'error' ? 'error' : 'info',
      at: Number.isFinite(l?.at) ? Number(l.at) : null,
    }));
  if (lines.length === 0) return res.json({ ok: true });

  try {
    // The build token only proves control of this executionId - always resolve
    // deploymentId from the execution record, never trust it from the body.
    const execution = await prisma.deploymentExecution.findUnique({
      where: { id: executionId },
      select: { deploymentId: true },
    });
    if (!execution) {
      return res.status(404).json({ error: 'Execution not found' });
    }
    const deploymentId = execution.deploymentId;

    // Each line keeps the time it was printed, sent as `at` by the build
    // machine. Lines arrive about a second's worth at a time, and stamped on
    // arrival every line in a batch had the same time, so the dashboard could
    // only show the log in blocks. A time more than ten minutes old or ahead of
    // the clock is not believed. Either way each line is at least a millisecond
    // after the one before it, here and in the previous batch, so the order
    // they were sent in is the order they are shown in.
    const previous = await prisma.deploymentLog.findFirst({
      where: { executionId },
      orderBy: { timestamp: 'desc' },
      select: { timestamp: true },
    });
    const now = Date.now();
    let last = previous?.timestamp.getTime() ?? 0;
    const stamped = lines.map((l) => {
      const printed = l.at !== null && l.at > now - 10 * 60_000 && l.at < now + 5_000 ? l.at : now;
      last = Math.max(printed, last + 1);
      return { executionId, level: l.level, message: l.message, timestamp: new Date(last) };
    });
    const saved = await prisma.deploymentLog.createManyAndReturn({ data: stamped });
    saved.sort((x, y) => x.timestamp.getTime() - y.timestamp.getTime());

    const io = getIO();
    for (const dbLog of saved) {
      io.to(`execution-${executionId}`).emit(`execution-log-${executionId}`, dbLog);
      if (deploymentId) {
        io.to(`deployment-${deploymentId}`).emit(`deployment-log-${deploymentId}`, dbLog);
      }
    }

    return res.json({ ok: true, saved: saved.length });
  } catch (err) {
    console.error('[Build] log error:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
});

// ── POST /builds/complete ─────────────────────────────────────────────────────
// Fargate container signals build success or failure.
// On success: transitions to DELIVERING and creates the app_pull_deploy server action.
router.post('/complete', async (req: Request, res: Response) => {
  const token = req.header('x-build-token') || '';
  const {
    executionId,
    imageUri,
    success,
    errorMessage,
    volumes: volumesStr,
    detectedPort,
    detectedStartCommand,
    detectedBuildCommand,
  } = req.body;

  if (!executionId || !validateBuildToken(executionId, token)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  // The build token only proves control of this executionId - always resolve
  // deploymentId from the execution record, never trust it from the body.
  // Otherwise a customer with one valid build could point completion at any
  // other customer's deployment and push an attacker-controlled image to it.
  const boundExecution = await prisma.deploymentExecution.findUnique({
    where: { id: executionId },
    select: { deploymentId: true },
  });
  if (!boundExecution) {
    return res.status(404).json({ error: 'Execution not found' });
  }
  const deploymentId = boundExecution.deploymentId;

  // Ack the builder immediately. Its completion POST uses a short (10s) timeout,
  // but the work below (ECR token fetch + deploy dispatch) can exceed it - which
  // left builds stuck at "Image ready" with the builder logging "could not
  // signal completion" even though the image built fine. The dispatch runs
  // regardless; the builder just no longer needs to wait for it.
  res.json({ ok: true });

  const io = getIO();

  try {
    // ── Build failed ──────────────────────────────────────────────────────────
    if (!success) {
      await prisma.deployment.update({
        where: { id: deploymentId },
        data: { status: 'failed' },
      });

      // Pattern-match well-understood build failures (e.g. npm ci lockfile
      // mismatch) from the accumulated build log so the failure UI can show an
      // immediate, actionable explanation instead of a wall of raw npm output.
      const recentLogs = await prisma.deploymentLog.findMany({
        where: { executionId },
        orderBy: { timestamp: 'desc' },
        take: 100,
        select: { message: true },
      });
      // The app's own build settings go in too: a COPY that finds nothing is
      // usually the root directory being narrower than the Dockerfile expects,
      // and that cannot be read off the log.
      const buildConfig = await (prisma.deployment as any).findUnique({
        where: { id: deploymentId },
        select: { rootPath: true, dockerfilePath: true, envVars: true },
      });
      // Names only, which are stored in the clear; the values are never read here.
      const envVarNames = Object.keys((buildConfig?.envVars as Record<string, string> | null) ?? {});
      const buildInsight = generateBuildFailureInsight(
        recentLogs.map((l) => l.message).reverse().join('\n'),
        buildConfig ? { rootPath: buildConfig.rootPath, dockerfilePath: buildConfig.dockerfilePath, envVarNames } : undefined,
      );

      await prisma.deploymentExecution.update({
        where: { id: executionId },
        data: {
          status: 'FAILED',
          completedAt: new Date(),
          failedPhase: 'BUILDING',
          ...(buildInsight ? { failureInsight: buildInsight as any } : {}),
        } as any,
      });

      const safeMsg = (errorMessage || 'Build failed')
        .replace(/arn:aws:[^\s,)"']*/gi, '[resource]')
        .replace(/\b\d{12}\b/g, '***');

      const dbLog = await prisma.deploymentLog.create({
        data: { executionId, level: 'error', message: safeMsg },
      });
      io.to(`execution-${executionId}`).emit(`execution-log-${executionId}`, dbLog);
      if (deploymentId) {
        io.to(`deployment-${deploymentId}`).emit(`deployment-log-${deploymentId}`, dbLog);
      }

      const { event, log } = await DeploymentEventEmitter.emitProductEvent(executionId, 'FAILED');
      io.to(`execution-${executionId}`).emit(`execution-event-${executionId}`, event);
      io.to(`execution-${executionId}`).emit(`execution-log-${executionId}`, log);
      if (deploymentId) {
        io.to(`deployment-${deploymentId}`).emit(`deployment-event-${deploymentId}`, event);
        io.to(`deployment-${deploymentId}`).emit(`deployment-log-${deploymentId}`, log);
      }

      return;
    }

    // ── Build succeeded ───────────────────────────────────────────────────────
    const deployment = await (prisma.deployment as any).findUnique({
      where: { id: deploymentId },
    });

    if (!deployment) {
      console.error(`[Build] complete: deployment ${deploymentId} not found`);
      return;
    }

    await prisma.deployment.update({
      where: { id: deploymentId },
      data: { status: 'PULLING', lastImageUri: imageUri },
    });

    await prisma.deploymentExecution.update({
      where: { id: executionId },
      data: { status: 'DELIVERING', imageUri },
    });

    const { event, log } = await DeploymentEventEmitter.emitProductEvent(executionId, 'DELIVERING');
    io.to(`execution-${executionId}`).emit(`execution-event-${executionId}`, event);
    io.to(`execution-${executionId}`).emit(`execution-log-${executionId}`, log);
    io.to(`deployment-${deploymentId}`).emit(`deployment-event-${deploymentId}`, event);
    io.to(`deployment-${deploymentId}`).emit(`deployment-log-${deploymentId}`, log);

    // Merge newly detected volumes from Dockerfile VOLUME declarations
    const detectedVolumes: string[] = (volumesStr || '')
      .split(',')
      .map((v: string) => v.trim())
      .filter(Boolean);

    let finalVolumes: string[] = (deployment.volumes as string[]) || [];

    if (detectedVolumes.length) {
      const existing = new Set(finalVolumes);
      const newVols = detectedVolumes.filter((v) => !existing.has(v));
      if (newVols.length) {
        finalVolumes = [...finalVolumes, ...newVols];
        await prisma.deployment.update({
          where: { id: deploymentId },
          data: { volumes: finalVolumes },
        });
        for (const vol of newVols) {
          const volLog = await prisma.deploymentLog.create({
            data: { executionId, level: 'info', message: `Auto-detected Codebase Persistent Volume: ${vol}` },
          });
          io.to(`execution-${executionId}`).emit(`execution-log-${executionId}`, volLog);
          io.to(`deployment-${deploymentId}`).emit(`deployment-log-${deploymentId}`, volLog);
        }
      }
    }

    // Pre-fetch ECR token so the VPS agent doesn't need AWS CLI credentials
    // Not for an image built on the server (self-hosted), which is never pulled.
    const localImage = isLocalImage(imageUri);
    let ecrPassword: string | null = null;
    let ecrRegistry: string | null = null;
    if (!localImage) try {
      const authData = await awsService.getECRAuthToken();
      if (authData.authorizationToken) {
        const decoded = Buffer.from(authData.authorizationToken, 'base64').toString('utf8');
        ecrPassword = decoded.split(':').slice(1).join(':');
        ecrRegistry = authData.proxyEndpoint?.replace('https://', '') || null;
      }
    } catch {
      // Non-fatal - agent falls back to its own AWS CLI
    }

    // Dispatch pull+deploy action to the VPS agent
    const decryptedEnvVars = decryptEnvVars((deployment.envVars as Record<string, string>) || {});

    // Port priority:
    // 1. User's PORT env var - what the container will actually use (highest priority)
    // 2. Detected EXPOSE port from the Dockerfile (build-time signal)
    // 3. Deployment port setting (user configured in dashboard)
    // 4. Default 3000
    const envPort = decryptedEnvVars['PORT'] ? Number(decryptedEnvVars['PORT']) : null;
    const effectivePort =
      (envPort && !isNaN(envPort) ? envPort : null) ??
      (detectedPort && Number(detectedPort) !== 0 ? Number(detectedPort) : null) ??
      deployment.port ??
      3000;

    // Persist effective port so retries use the same port without rebuilding.
    // A background app has none, whatever the Dockerfile EXPOSEs.
    if (!(deployment as any).background && effectivePort && effectivePort !== deployment.port) {
      await prisma.deployment.update({ where: { id: deploymentId }, data: { port: effectivePort } });
    }

    // Persist what the builder actually used (auto-detected or the user's
    // override) so the Settings tab can show real values instead of generic
    // placeholder text. Empty/missing means the builder used a user-supplied
    // Dockerfile it couldn't introspect - leave any prior value untouched.
    if (detectedStartCommand || detectedBuildCommand) {
      await prisma.deployment.update({
        where: { id: deploymentId },
        data: {
          ...(detectedStartCommand ? { detectedStartCommand } : {}),
          ...(detectedBuildCommand ? { detectedBuildCommand } : {}),
        },
      });
    }

    await prisma.serverAction.create({
      data: {
        serverId: deployment.serverId,
        type: 'app_pull_deploy',
        performedBy: deployment.userId,
        payload: {
          appId: deployment.id,
          imageUri,
          domain: deployment.domain,
          // Every name, not just domain. With only the custom domain, the app's
          // symplax.app address got no nginx block and no 443 listener, so it
          // showed Cloudflare's 521 until certbot happened to open 443 for the
          // custom domain. The other deploy paths already sent this.
          domains: DeploymentService.domainsFor(deployment),
          redirects: redirectsFor(deployment),
          workers: await workersFor(deployment.id),
          appPort: effectivePort,
          healthCheckPath: deployment.healthCheckPath || '/',
          expectedStatus: deployment.healthCheckStatus || 200,
          // Null for every git deployment today, which leaves the agent on its
          // own default. Threaded through so a slow-booting repo app can be
          // given room without another agent change.
          healthTimeoutSeconds: (deployment as any).healthTimeoutSeconds ?? null,
          // The port it is checked on, even if a partial save dropped PORT.
          envVars: runtimeEnvVars({ ...(deployment as any), port: effectivePort }),
          volumes: finalVolumes,
          ecrPassword,
          ecrRegistry,
          releaseCommand: (deployment as any).releaseCommand || null,
          ...trafficFor(deployment as any),
        },
        status: 'pending',
      },
    });
  } catch (err) {
    console.error('[Build] complete error:', err);
  }
});

export default router;
