import { Router, Response } from 'express';
import { isValidCron } from 'cron-validator';
import { prisma } from '../lib/prisma';
import { authenticate, AuthRequest } from '../middleware/auth';
import { PLAN_LIMITS } from '../lib/plan-limits';
import { getEffectivePlan } from '../lib/effective-plan';
import { deploymentWhereForDeveloper } from '../lib/team-access';

const router = Router();
router.use(authenticate);

// ── Helpers ───────────────────────────────────────────────────────────────────

async function getDeploymentForUser(deploymentId: string, userId: string) {
  // Cron jobs are the app creator's to manage, and only while they still have developer
  // standing on its server. A job runs a command inside the app's container, so someone
  // removed from the team must not keep the ability to schedule one.
  return prisma.deployment.findFirst({
    where: { ...deploymentWhereForDeveloper(deploymentId, userId), userId },
    select: { id: true, serverId: true, userId: true, name: true },
  });
}

async function getCronJobCount(userId: string): Promise<number> {
  return prisma.cronJob.count({ where: { userId } });
}

async function getUserPlan(userId: string): Promise<string> {
  // Was reading user.plan directly, which stays FREE by design for a VPS
  // purchase's Pro/Team management (see effective-plan.ts) - that silently
  // capped cron jobs at 0 for anyone whose Team/Pro access came from a
  // managed VPS instead of a direct subscription.
  return getEffectivePlan(userId);
}

function cronLimit(plan: string): number {
  return (PLAN_LIMITS[plan as keyof typeof PLAN_LIMITS] as any)?.maxCronJobs ?? 0;
}

async function queueAgentAction(serverId: string, type: string, payload: object, userId: string) {
  return prisma.serverAction.create({
    data: { serverId, type, payload, status: 'pending', performedBy: userId },
  });
}

// ── GET /deployments/:id/cron-jobs ────────────────────────────────────────────

router.get('/deployments/:id/cron-jobs', async (req: AuthRequest, res: Response) => {
  const userId = req.user!.userId;
  const deployment = await getDeploymentForUser(req.params.id, userId);
  if (!deployment) return res.status(404).json({ error: 'Deployment not found' });

  const jobs = await prisma.cronJob.findMany({
    where: { deploymentId: deployment.id },
    orderBy: { createdAt: 'asc' },
  });

  // Runs are fetched per job rather than as a nested `runs: { take: 50 }`
  // include. Prisma's nested take abandons the (cronJobId, startedAt) index
  // once there's more than one parent row, switching to a
  // ROW_NUMBER() OVER (PARTITION BY ...) plan that scans and sorts the whole
  // cron_job_runs table across every user's jobs, not just this deployment's.
  // Same failure mode that made GET /servers take 18s on server_metrics; it's
  // latent here only because agent.routes.ts caps runs at 50 per job, so the
  // table stays small today and would degrade as the platform grows.
  const runsPerJob = await Promise.all(
    jobs.map((job) =>
      prisma.cronJobRun.findMany({
        where: { cronJobId: job.id },
        orderBy: { startedAt: 'desc' },
        take: 50,
      })
    )
  );
  const jobsWithRuns = jobs.map((job, i) => ({ ...job, runs: runsPerJob[i] }));

  const plan = await getUserPlan(userId);
  const limit = cronLimit(plan);
  const count = jobs.length;

  return res.json({ success: true, jobs: jobsWithRuns, plan, limit, count });
});

// ── POST /deployments/:id/cron-jobs ───────────────────────────────────────────

router.post('/deployments/:id/cron-jobs', async (req: AuthRequest, res: Response) => {
  const userId = req.user!.userId;
  const deployment = await getDeploymentForUser(req.params.id, userId);
  if (!deployment) return res.status(404).json({ error: 'Deployment not found' });

  // Plan gate
  const plan = await getUserPlan(userId);
  const limit = cronLimit(plan);
  if (limit === 0) {
    return res.status(403).json({
      error: 'PLAN_LIMIT_REACHED',
      code: 'PLAN_LIMIT_REACHED',
      // error stays the code, which the dashboard reads. This is for an API caller.
      message: 'Cron jobs need the Pro plan or higher. Upgrade at https://symplax.com/dashboard/settings?tab=billing',
      resource: 'maxCronJobs',
      currentPlan: plan,
      limit: 0,
      upgradeRequired: 'PRO',
    });
  }
  const count = await getCronJobCount(userId);
  if (limit < 999999 && count >= limit) {
    return res.status(403).json({
      error: 'PLAN_LIMIT_REACHED',
      code: 'PLAN_LIMIT_REACHED',
      message: `Your plan allows ${limit} cron jobs and you have ${count}. Upgrade to Team for more, or pause one you no longer need.`,
      resource: 'maxCronJobs',
      currentPlan: plan,
      limit,
      current: count,
      upgradeRequired: 'TEAM',
    });
  }

  const { name, command, schedule } = req.body;
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  if (!str(name).trim() || !str(command).trim() || !str(schedule).trim()) {
    return res.status(400).json({ error: 'name, command and schedule are required' });
  }
  if (!isValidCron(schedule, { seconds: false })) {
    return res.status(400).json({ error: 'Invalid cron expression' });
  }

  const job = await prisma.cronJob.create({
    data: {
      deploymentId: deployment.id,
      serverId: deployment.serverId,
      userId,
      name: name.trim(),
      command: command.trim(),
      schedule: schedule.trim(),
      status: 'active',
    },
  });

  // Tell the agent to install the cron entry
  const containerName = `symplax_app_${deployment.id}`;
  await queueAgentAction(deployment.serverId, 'setup_cron', {
    jobId: job.id,
    deploymentId: deployment.id,
    containerName,
    command: job.command,
    schedule: job.schedule,
  }, userId);

  return res.json({ success: true, job });
});

// ── PATCH /deployments/:id/cron-jobs/:jobId ───────────────────────────────────

router.patch('/deployments/:id/cron-jobs/:jobId', async (req: AuthRequest, res: Response) => {
  const userId = req.user!.userId;
  const deployment = await getDeploymentForUser(req.params.id, userId);
  if (!deployment) return res.status(404).json({ error: 'Deployment not found' });

  const existing = await prisma.cronJob.findFirst({ where: { id: req.params.jobId, deploymentId: deployment.id } });
  if (!existing) return res.status(404).json({ error: 'Cron job not found' });

  const { name, command, schedule } = req.body;
  const notText = [name, command, schedule].some((v) => v !== undefined && typeof v !== 'string');
  if (notText) return res.status(400).json({ error: 'name, command and schedule must be text' });
  if (schedule && !isValidCron(schedule, { seconds: false })) {
    return res.status(400).json({ error: 'Invalid cron expression' });
  }

  const updated = await prisma.cronJob.update({
    where: { id: existing.id },
    data: {
      ...(name ? { name: name.trim() } : {}),
      ...(command ? { command: command.trim() } : {}),
      ...(schedule ? { schedule: schedule.trim() } : {}),
    },
  });

  const containerName = `symplax_app_${deployment.id}`;
  await queueAgentAction(deployment.serverId, 'update_cron', {
    jobId: updated.id,
    containerName,
    command: updated.command,
    schedule: updated.schedule,
    paused: updated.status === 'paused',
  }, userId);

  return res.json({ success: true, job: updated });
});

// ── DELETE /deployments/:id/cron-jobs/:jobId ──────────────────────────────────

router.delete('/deployments/:id/cron-jobs/:jobId', async (req: AuthRequest, res: Response) => {
  const userId = req.user!.userId;
  const deployment = await getDeploymentForUser(req.params.id, userId);
  if (!deployment) return res.status(404).json({ error: 'Deployment not found' });

  const existing = await prisma.cronJob.findFirst({ where: { id: req.params.jobId, deploymentId: deployment.id } });
  if (!existing) return res.status(404).json({ error: 'Cron job not found' });

  await prisma.cronJob.delete({ where: { id: existing.id } });

  await queueAgentAction(deployment.serverId, 'remove_cron', { jobId: existing.id }, userId);

  return res.json({ success: true });
});

// ── POST /deployments/:id/cron-jobs/:jobId/toggle ────────────────────────────

router.post('/deployments/:id/cron-jobs/:jobId/toggle', async (req: AuthRequest, res: Response) => {
  const userId = req.user!.userId;
  const deployment = await getDeploymentForUser(req.params.id, userId);
  if (!deployment) return res.status(404).json({ error: 'Deployment not found' });

  const existing = await prisma.cronJob.findFirst({ where: { id: req.params.jobId, deploymentId: deployment.id } });
  if (!existing) return res.status(404).json({ error: 'Cron job not found' });

  const newStatus = existing.status === 'active' ? 'paused' : 'active';
  // A job the customer toggles is theirs again: renewal must not resume one they chose to pause.
  const updated = await prisma.cronJob.update({ where: { id: existing.id }, data: { status: newStatus, pausedForBilling: false } });

  await queueAgentAction(deployment.serverId, newStatus === 'paused' ? 'pause_cron' : 'resume_cron', { jobId: existing.id }, userId);

  return res.json({ success: true, job: updated });
});

export default router;
