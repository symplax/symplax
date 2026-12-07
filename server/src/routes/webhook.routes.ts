import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { prisma } from '../lib/prisma';
import { serverLockedFor } from '../middleware/locked-server.middleware';
import { DeploymentService } from '../services/deployment.service';
import { getIO } from '../lib/socket';
import { awsService } from '../services/aws.service';

const router = Router();

// In-memory debounce: deploymentId → timestamp of last queued deploy
const deployDebounce = new Map<string, number>();
const DEBOUNCE_MS = 30_000;

// A push or PR is believed only when it carries the app's own signature. An app
// with no secret (auto-deploy on, but its hook never made) used to accept any
// unsigned request naming its repository, so anyone could set off its builds.
function isSignedFor(rawBody: Buffer, signature: string | undefined, secret: string | null | undefined): boolean {
  if (!secret || !signature) return false;
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  try {
    return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
  } catch { return false; }
}

router.post('/github', async (req: Request, res: Response) => {
  const rawBody: Buffer = (req as any).rawBody ?? Buffer.from(JSON.stringify(req.body));
  const payload = req.body;
  const event = req.header('x-github-event');
  const signature = req.header('x-hub-signature-256');
  const signedFor = (dep: { webhookSecret?: string | null }) => isSignedFor(rawBody, signature, dep.webhookSecret);

  if (event !== 'push' && event !== 'pull_request') {
    return res.status(200).json({ message: 'Event ignored' });
  }

  // Handle PR events
  if (event === 'pull_request') {
    const { action, pull_request: pr, repository } = payload;
    // Only deploy on open/reopen/synchronize (new commits pushed to PR)
    if (!['opened', 'reopened', 'synchronize'].includes(action)) {
      return res.status(200).json({ message: 'PR action ignored' });
    }

    const targetBranch = pr?.base?.ref;
    const cloneUrl = repository?.clone_url?.replace(/\.git$/, '');

    // gitUrl is nullable now that marketplace installs exist, and they have no
    // repository at all. Excluded in the query rather than the filter below,
    // because that filter dereferences dep.gitUrl directly - one repo-less
    // deployment would throw here and kill auto-deploy for every other user
    // whose push happens to land in this handler.
    const deployments = await (prisma.deployment as any).findMany({
      where: { branch: targetBranch, autoDeploy: true, deployOnPr: true, gitUrl: { not: null } },
    });

    const matching = deployments.filter((dep: any) => {
      const depUrl = dep.gitUrl.replace(/\.git$/, '');
      if (!(depUrl.includes(cloneUrl) || cloneUrl.includes(depUrl))) return false;

      return signedFor(dep);
    });

    for (const dep of matching) {
      try {
        await (prisma.deployment as any).update({
          where: { id: dep.id },
          data: { lastTriggerSource: `pr-${pr.number}` },
        });
        await DeploymentService.triggerDeployment(dep.id, 'redeploy', dep.userId);
      } catch { /* continue */ }
    }

    return res.json({ success: true, triggered: matching.length });
  }

  const { repository, ref } = payload;
  const cloneUrl = repository?.clone_url;
  const branch = ref?.replace('refs/heads/', '');

  if (!cloneUrl || !branch) {
    return res.status(400).json({ error: 'Invalid webhook payload' });
  }

  const baseUrl = cloneUrl.replace(/\.git$/, '');

  // gitUrl: { not: null } for the same reason as the PR handler above - a
  // marketplace install defaults to branch 'main' and autoDeploy true, so it
  // would land in this set and throw on the dereference below.
  const potentialDeployments = await (prisma.deployment as any).findMany({
    where: { branch, autoDeploy: true, gitUrl: { not: null } },
    include: { server: true },
  });

  // All files touched in this push across all commits
  const changedFiles: string[] = (payload.commits ?? []).flatMap((c: any) => [
    ...(c.added ?? []), ...(c.modified ?? []), ...(c.removed ?? []),
  ]);

  const matchingDeployments = potentialDeployments.filter((dep: any) => {
    const depUrl = dep.gitUrl.replace(/\.git$/, '');
    if (!(depUrl.includes(baseUrl) || baseUrl.includes(depUrl))) return false;

    if (!signedFor(dep)) return false;

    // Monorepo: only redeploy if a file under rootPath changed
    if (dep.rootPath && changedFiles.length > 0) {
      const root = dep.rootPath.endsWith('/') ? dep.rootPath : `${dep.rootPath}/`;
      if (!changedFiles.some((f: string) => f.startsWith(root))) return false;
    }

    // Watch paths filter: only deploy if a file in watched paths changed
    const watchPaths: string[] = Array.isArray(dep.watchPaths) ? dep.watchPaths : [];
    if (watchPaths.length > 0 && changedFiles.length > 0) {
      const matched = changedFiles.some((f: string) =>
        watchPaths.some((w: string) => f.startsWith(w.endsWith('/') ? w : `${w}/`) || f === w)
      );
      if (!matched) return false;
    }

    // Ignored paths filter: skip deploy if ALL changed files are in ignored paths
    const ignoredPaths: string[] = Array.isArray(dep.ignoredPaths) ? dep.ignoredPaths : [];
    if (ignoredPaths.length > 0 && changedFiles.length > 0) {
      const allIgnored = changedFiles.every((f: string) =>
        ignoredPaths.some((ig: string) => f.startsWith(ig.endsWith('/') ? ig : `${ig}/`) || f === ig)
      );
      if (allIgnored) return false;
    }

    return true;
  });

  if (matchingDeployments.length === 0) {
    return res.status(200).json({ message: 'No matching deployments found' });
  }

  const results = [];

  // Trigger redeployment for each (respecting the queue)
  for (const dep of matchingDeployments) {
    try {
      // A lapsed plan locks connected servers past the first, never bought ones.
      if ((await serverLockedFor(dep.userId, dep.serverId)).locked) {
        results.push({ name: dep.name, status: 'skipped', reason: 'Server locked: plan downgraded' });
        continue;
      }

      // Check for active builds on this server
      const activeBuild = await prisma.serverAction.findFirst({
        where: {
          serverId: dep.serverId,
          type: { in: ['app_deploy', 'app_pull_deploy'] },
          status: { in: ['pending', 'running'] },
        },
      });

      const concurrentBuilds = (dep as any).concurrentBuilds ?? 'queue';

      if (activeBuild) {
        if (concurrentBuilds === 'skip') {
          results.push({ name: dep.name, status: 'skipped', reason: 'Active build running — skip mode' });
          continue;
        }

        if (concurrentBuilds === 'cancel') {
          // Cancel the active build action and any running Fargate task
          await prisma.serverAction.update({
            where: { id: activeBuild.id },
            data: { status: 'failed', completedAt: new Date() },
          });
          // Stop the in-progress build if there's one running
          const activeExecution = await (prisma.deploymentExecution as any).findFirst({
            where: { deploymentId: dep.id, status: 'RUNNING' },
            select: { id: true, ecsTaskArn: true },
          });
          if (activeExecution?.ecsTaskArn) {
            awsService.stopBuild(activeExecution.ecsTaskArn).catch(() => {});
          }
        }
        // queue mode: fall through and trigger - runs after current finishes naturally
      }

      // Debounce: ignore if a deploy was already queued in the last 30s
      const lastQueued = deployDebounce.get(dep.id) ?? 0;
      if (Date.now() - lastQueued < DEBOUNCE_MS) {
        results.push({ name: dep.name, status: 'debounced', reason: 'Deploy already queued recently' });
        continue;
      }
      deployDebounce.set(dep.id, Date.now());

      await (prisma.deployment as any).update({
        where: { id: dep.id },
        data: { lastTriggerSource: 'github-push' },
      });

      await DeploymentService.triggerDeployment(dep.id);
      results.push({ name: dep.name, status: 'triggered' });

      // Notify user's app list in real time
      getIO().to(`user-${dep.userId}`).emit('deployment-updated', {
        id: dep.id,
        status: 'deploying',
        lastTriggerSource: 'github-push',
      });
    } catch (e: any) {
      results.push({ name: dep.name, status: 'failed', error: e.message });
    }
  }

  res.json({ success: true, results });
});

// ── POST /deploy-hook/:id/:secret - public deploy hook trigger ────────────────
router.post('/deploy-hook/:id/:secret', async (req: Request, res: Response) => {
  try {
    const deployment = await (prisma.deployment as any).findFirst({
      where: { id: req.params.id },
      select: { id: true, deployHookSecret: true, userId: true },
    });

    const providedBuf = Buffer.from(req.params.secret || '');
    const expectedBuf = Buffer.from(deployment?.deployHookSecret || '');
    const secretValid =
      !!deployment?.deployHookSecret &&
      providedBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(providedBuf, expectedBuf);

    if (!secretValid) {
      return res.status(401).json({ error: 'Invalid deploy hook' });
    }
    const result = await DeploymentService.triggerDeployment(deployment.id, 'redeploy', deployment.userId);
    res.json({ message: 'Deploy triggered', executionId: result.executionId });
  } catch (err) {
    res.status(500).json({ error: 'Failed to trigger deploy' });
  }
});

export default router;
