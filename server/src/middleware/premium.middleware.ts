import { Response, NextFunction } from 'express';
import { prisma } from '../lib/prisma';
import { AuthRequest } from './auth';
import { PLAN_LIMITS } from '../lib/plan-limits';
import { isTeamMember } from '../lib/team-access';
import { getEffectivePlan } from '../lib/effective-plan';

export type PlanResource =
  | 'maxServers'
  | 'maxProjects'
  | 'maxContainers'
  | 'maxDeploysPerDay'
  | 'backups'
  | 'ai_analysis'
  | 'scheduledDeploys'
  | 'autoDeploy'
  | 'postDeployCommands'
  | 'rbac'
  | 'auditLogs'
  | 'teamMembers'
  | 'maxCronJobs';

const UNLIMITED = 999999;

function getUpgradeRequired(plan: string): 'PRO' | 'TEAM' {
  return plan === 'FREE' ? 'PRO' : 'TEAM';
}

export const checkPlanLimit = (resource: PlanResource, getTeamId?: (req: AuthRequest) => string | undefined) => {
  return async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const userId = req.user?.userId;
      if (!userId) return res.status(401).json({ error: 'Unauthorized' });

      // Team features are billed to the team owner, not the acting member.
      // Resolve which plan actually governs this request: if the caller is
      // operating inside a team workspace and is genuinely a member of it, use
      // the OWNER's plan for every gate below - otherwise a FREE-plan member
      // invited as ADMIN to a paid TEAM gets blocked from every RBAC/backup/AI
      // action their role should grant them, while the team itself is fully
      // paid for. Most routes identify the team via the x-team-id header;
      // team-management routes (server/src/routes/team.routes.ts) have the
      // team id directly in the URL instead, hence the optional resolver.
      const teamId = getTeamId ? getTeamId(req) : (req.headers['x-team-id'] as string | undefined);
      let team: { id: string; ownerId: string } | null = null;
      let plan: keyof typeof PLAN_LIMITS;

      if (teamId && (await isTeamMember(userId, teamId))) {
        const teamRow = await (prisma.team as any).findUnique({
          where: { id: teamId },
          select: { id: true, ownerId: true },
        });
        if (!teamRow) return res.status(404).json({ error: 'Team not found' });
        team = { id: teamRow.id, ownerId: teamRow.ownerId };
        plan = await getEffectivePlan(teamRow.ownerId);
      } else {
        plan = await getEffectivePlan(userId);
      }

      const limits = PLAN_LIMITS[plan] as any;

      // ── Boolean feature gates ─────────────────────────────
      const booleanGates: PlanResource[] = ['backups', 'ai_analysis', 'scheduledDeploys', 'autoDeploy', 'postDeployCommands', 'rbac', 'auditLogs'];
      if (booleanGates.includes(resource)) {
        if (!limits[resource]) {
          return res.status(403).json({
            error: 'PLAN_LIMIT_REACHED',
            resource,
            currentPlan: plan,
            limit: false,
            current: true,
            upgradeRequired: getUpgradeRequired(plan),
          });
        }
        return next();
      }

      // ── Team members gate - TEAM plan only ───────────────
      if (resource === 'teamMembers') {
        if (limits.teamMembers === 0) {
          return res.status(403).json({
            error: 'PLAN_LIMIT_REACHED',
            resource,
            currentPlan: plan,
            limit: 0,
            current: 0,
            upgradeRequired: 'TEAM',
          });
        }
        return next();
      }

      // ── Numeric limits ────────────────────────────────────

      const limit: number = limits[resource];

      if (limit >= UNLIMITED) return next();

      // Count the whole team's usage when acting in a team workspace, not just
      // this member's own resources - otherwise a deploy count keyed to
      // whichever member happens to be calling never reflects the team's
      // actual usage (and the limit is silently never enforced for anyone but
      // the resource's original creator).
      let currentCount = 0;

      // A server bought through Symplax is not a connection: the plan's server
      // limit is for servers people bring, and bought ones are paid for by the
      // hour on their own (the pricing page promises as many as you want).
      // Counting them meant a Free user with one connected server could not buy
      // one, and one bought server used up a Free account's only connection.
      const connectedOnly = { vpsInstance: { is: null } };

      if (team) {
        if (resource === 'maxServers') {
          currentCount = await prisma.server.count({ where: { teamId: team.id, ...connectedOnly } });
        } else if (resource === 'maxProjects') {
          currentCount = await prisma.project.count({ where: { server: { teamId: team.id } } });
        } else if (resource === 'maxContainers') {
          currentCount = await prisma.deployment.count({ where: { server: { teamId: team.id } } });
        } else if (resource === 'maxCronJobs') {
          currentCount = await prisma.cronJob.count({ where: { deployment: { server: { teamId: team.id } } } });
        } else if (resource === 'maxDeploysPerDay') {
          const last24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
          currentCount = await prisma.deploymentHistory.count({
            where: { deployment: { server: { teamId: team.id } }, createdAt: { gte: last24h } },
          });
        }
      } else {
        if (resource === 'maxServers') {
          currentCount = await prisma.server.count({ where: { userId, ...connectedOnly } });
        } else if (resource === 'maxProjects') {
          currentCount = await prisma.project.count({
            where: { server: { userId } },
          });
        } else if (resource === 'maxContainers') {
          currentCount = await prisma.deployment.count({ where: { userId } });
        } else if (resource === 'maxCronJobs') {
          currentCount = await prisma.cronJob.count({ where: { userId } });
        } else if (resource === 'maxDeploysPerDay') {
          const last24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
          currentCount = await prisma.deploymentHistory.count({
            where: { deployment: { userId }, createdAt: { gte: last24h } },
          });
        }
      }

      if (currentCount >= limit) {
        return res.status(403).json({
          error: 'PLAN_LIMIT_REACHED',
          resource,
          currentPlan: plan,
          limit,
          current: currentCount,
          upgradeRequired: getUpgradeRequired(plan),
        });
      }

      next();
    } catch (error) {
      console.error('Plan limit check error:', error);
      res.status(500).json({ error: 'Internal server error during limit check' });
    }
  };
};
