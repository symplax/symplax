import { prisma } from './prisma';

/** What every deploy and rollback sends the agent, so an app's workers follow it onto each new version. */
export async function workersFor(deploymentId: string) {
  return prisma.appWorker.findMany({ where: { deploymentId }, orderBy: { createdAt: 'asc' }, select: { id: true, name: true, command: true } });
}
