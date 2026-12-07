/** What the signed-in account is using and may use. Both products ask this; paying is in cloud/routes/billing.routes.ts. */
import { Router, Response } from 'express';
import { prisma } from '../lib/prisma';
import { PLAN_LIMITS } from '../lib/plan-limits';
import { authenticate, AuthRequest } from '../middleware/auth';
import { getEffectivePlanDetails } from '../lib/effective-plan';

const router = Router();

router.get('/usage', authenticate, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });

    const user = (await prisma.user.findUnique({
      where: { id: userId },
      include: {
        // Connected servers only, the ones the plan's server limit counts.
        servers: { where: { vpsInstance: { is: null } }, select: { id: true } },
        billingRecords: {
          orderBy: { createdAt: 'desc' },
          take: 50,
        },
        _count: {
          select: {
            deployments: true,
          },
        },
      },
    })) as any;

    if (!user) return res.status(404).json({ error: 'User not found' });

    const projectCount = await prisma.project.count({
      where: { server: { userId } },
    });

    // Calculate deployments in last 24h
    const last24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const deployCountToday = await prisma.deploymentHistory.count({
      where: {
        deployment: { userId },
        createdAt: { gte: last24h },
      },
    });

    const containerCount = await prisma.deployment.count({
      where: { userId },
    });

    const databaseCount = await prisma.database.count({
      where: { userId },
    });

    // The plan actually enforced can come from a managed VPS purchase
    // instead of (or in addition to) a direct subscription - user.plan alone
    // stays FREE in that case by design (see effective-plan.ts), so reading
    // it directly here would show "Free Tier" to someone who just paid for
    // Pro/Team management on a VPS. subscriptionStatus/subscriptionEndsAt
    // below follow whichever source actually granted the plan, so "Next
    // Renewal" reflects real data instead of the (possibly empty) BYO fields.
    const { plan, source: planSource, subscriptionStatus, subscriptionEndsAt } = await getEffectivePlanDetails(userId);
    const limits = PLAN_LIMITS[plan];

    // Whether anything will charge this customer again without them acting.
    // Not cosmetic: some plans are paid for once and never renew, and
    // calling that date "Next Renewal" would tell someone a charge is coming
    // when in fact their access simply stops. A VPS-sourced plan is billed
    // with the VPS itself and does recur.
    const subRow = await (prisma.user as any).findUnique({
      where: { id: userId },
      select: { subscriptionId: true },
    });
    const autoRenews = planSource === 'vps' ? true : Boolean(subRow?.subscriptionId);

    res.json({
      plan,
      planSource,
      usage: {
        servers: user.servers.length,
        projects: projectCount,
        containers: containerCount,
        deploymentsToday: deployCountToday,
        teamMembers: 1,
        databases: databaseCount,
      },
      limits,
      subscriptionStatus,
      subscriptionEndsAt,
      autoRenews,
      transactions: user.billingRecords || [],
    });
  } catch (error) {
    console.error('Billing usage error:', error);
    res.status(500).json({ error: 'Failed to fetch usage' });
  }
});

export default router;
