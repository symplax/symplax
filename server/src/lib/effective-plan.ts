import { prisma } from './prisma';
import { isSelfHosted } from './instance';

// The plan actually enforced for a user, as the highest of two independent
// sources: their own direct/BYO subscription (User.plan) and the management
// level of any active VPS they bought through Symplax. Deliberately doesn't
// write back to User.plan - a user can hold both at once (e.g. a BYO Pro
// subscriber who also buys a managed VPS, or vice versa), and computing this
// at read time means cancelling one source never clobbers the other.
export const PLAN_RANK: Record<string, number> = { FREE: 0, PRO: 1, TEAM: 2 };

function rank(plan: string | null | undefined): number {
  return PLAN_RANK[plan ?? 'FREE'] ?? 0;
}

export interface EffectivePlanDetails {
  plan: 'FREE' | 'PRO' | 'TEAM';
  // Which record actually grants the winning plan - 'byo' means the user's
  // own direct subscription (cancellable via /billing/cancel), 'vps' means a
  // managed VPS purchase (nothing to cancel there, it lapses with the VPS).
  // Display code needs this to avoid showing a "Cancel Subscription" button
  // that would silently no-op (or worse, stomp User.subscriptionStatus) for
  // a plan that was never actually a direct subscription.
  source: 'byo' | 'vps' | null;
  subscriptionStatus: string | null;
  subscriptionEndsAt: Date | null;
}

// excludeInstanceId lets a caller ask "what would this user's plan be
// WITHOUT counting this specific instance" - needed by the deprovision
// cron's sole-coverage check, which must not let the very instance it's
// about to delete count as its own justification for deleting it.
export async function getEffectivePlanDetails(userId: string, excludeInstanceId?: string): Promise<EffectivePlanDetails> {
  // A self-hosted install has no Symplax billing: everyone has every feature.
  // This is the one place plans are decided, so checkPlanLimit and every
  // direct caller follow it. Permissions are separate and still apply.
  if (isSelfHosted()) return { plan: 'TEAM', source: null, subscriptionStatus: null, subscriptionEndsAt: null };
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { plan: true, subscriptionStatus: true, subscriptionEndsAt: true },
  });
  if (!user) return { plan: 'FREE', source: null, subscriptionStatus: null, subscriptionEndsAt: null };

  const now = new Date();
  // Cancelling stops the next charge, not the month already paid for: the
  // cancel dialog and Settings ("Access until") both promise the plan until
  // subscriptionEndsAt. Counting only 'active' dropped a cancelled customer to
  // Free the moment they clicked. A cancelled plan with no end date has no paid
  // period to honour, so it does not count.
  const paidThrough = !!user.subscriptionEndsAt && user.subscriptionEndsAt > now;
  const directPlanActive =
    (user.subscriptionStatus === 'active' && (!user.subscriptionEndsAt || paidThrough)) ||
    (user.subscriptionStatus === 'cancelled' && paidThrough);

  let best = directPlanActive ? rank(user.plan) : 0;
  let source: 'byo' | 'vps' | null = directPlanActive && best > 0 ? 'byo' : null;
  let subscriptionStatus = directPlanActive ? user.subscriptionStatus : null;
  let subscriptionEndsAt = directPlanActive ? user.subscriptionEndsAt : null;

  const activeVpsInstances = await prisma.vpsInstance.findMany({
    where: {
      userId,
      subscriptionStatus: 'active',
      subscriptionEndsAt: { gt: now },
      managementLevel: { not: null },
      ...(excludeInstanceId ? { id: { not: excludeInstanceId } } : {}),
    },
    select: { managementLevel: true, subscriptionStatus: true, subscriptionEndsAt: true },
  });

  for (const instance of activeVpsInstances) {
    const instanceRank = rank(instance.managementLevel?.toUpperCase());
    // Strictly greater, not >=: on a tie, keep the BYO subscription as the
    // displayed source since it's the one with real, user-manageable billing
    // history - the VPS coverage is redundant in that case anyway.
    if (instanceRank > best) {
      best = instanceRank;
      source = 'vps';
      subscriptionStatus = instance.subscriptionStatus;
      subscriptionEndsAt = instance.subscriptionEndsAt;
    }
  }

  const plan = (Object.keys(PLAN_RANK) as Array<'FREE' | 'PRO' | 'TEAM'>).find((p) => PLAN_RANK[p] === best) ?? 'FREE';
  return { plan, source, subscriptionStatus, subscriptionEndsAt };
}

export async function getEffectivePlan(userId: string, excludeInstanceId?: string): Promise<'FREE' | 'PRO' | 'TEAM'> {
  return (await getEffectivePlanDetails(userId, excludeInstanceId)).plan;
}
