import { Response, NextFunction } from 'express';
import { prisma } from '../lib/prisma';
import { AuthRequest } from './auth';
import { getEffectivePlan } from '../lib/effective-plan';

/**
 * Whether a lapsed plan has locked this server for its owner.
 *
 * Only connected servers are ever locked, and the oldest of them stays usable,
 * because Free allows one connection. A server bought through Symplax is paid
 * for by the hour on its own and is never locked by a lapsed plan: locking it
 * meant a customer paying for a server could not deploy to it.
 */
export async function serverLockedFor(userId: string, serverId: string): Promise<{ locked: boolean; downgraded: boolean }> {
  const owner = await (prisma.user as any).findUnique({ where: { id: userId }, select: { lockedAt: true } });
  // getEffectivePlan, not owner.plan directly - a user whose BYO plan
  // lapsed (lockedAt set) but who separately has an active managed-VPS
  // Pro/Team purchase is still genuinely paid and shouldn't be locked out.
  if (!owner?.lockedAt || (await getEffectivePlan(userId)) !== 'FREE') return { locked: false, downgraded: false };
  const bought = await prisma.server.count({ where: { id: serverId, vpsInstance: { isNot: null } } });
  if (bought) return { locked: false, downgraded: true };
  const primary = await prisma.server.findFirst({
    where: { userId, vpsInstance: { is: null } },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });
  return { locked: serverId !== primary?.id, downgraded: true };
}

const lockedResponse = (res: Response) =>
  res.status(403).json({ error: 'This server is locked. Upgrade to Pro to restore full access.', code: 'SERVER_LOCKED' });

// Blocks write actions on servers that are locked due to plan downgrade.
// "Locked" is decided by serverLockedFor above.
export async function assertServerNotLocked(
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const userId = req.user?.userId;
    const serverId = req.params.id || req.params.serverId;
    if (!userId || !serverId) { next(); return; }
    if ((await serverLockedFor(userId, serverId)).locked) { lockedResponse(res); return; }
    next();
  } catch {
    next();
  }
}

// For deployment routes - resolves serverId from the deployment, then checks lock.
export async function assertDeploymentServerNotLocked(
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const userId = req.user?.userId;
    const deploymentId = req.params.id;
    if (!userId || !deploymentId) { next(); return; }
    const deployment = await prisma.deployment.findFirst({ where: { id: deploymentId, userId }, select: { serverId: true } });
    if (!deployment) { next(); return; }
    const serverId = deployment.serverId;
    if ((await serverLockedFor(userId, serverId)).locked) { lockedResponse(res); return; }
    next();
  } catch {
    next();
  }
}

// For database routes - resolves serverId from the database record, then checks lock.
export async function assertDatabaseServerNotLocked(
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const userId = req.user?.userId;
    const dbId = req.params.id;
    if (!userId || !dbId) { next(); return; }
    const db = await prisma.database.findFirst({ where: { id: dbId, userId }, select: { serverId: true } });
    if (!db) { next(); return; }
    const serverId = db.serverId;
    if ((await serverLockedFor(userId, serverId)).locked) { lockedResponse(res); return; }
    next();
  } catch {
    next();
  }
}
