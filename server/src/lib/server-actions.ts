import { prisma } from './prisma';

/** Wait for the agent to finish an action, polling its row. A timeout marks it failed. */
export async function waitForServerAction(actionId: string, timeoutMs = 30_000): Promise<{ ok: boolean; result?: any; error?: string }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 400));
    const action = await prisma.serverAction.findUnique({ where: { id: actionId }, select: { status: true, result: true } });
    if (action?.status === 'completed') return { ok: true, result: action.result };
    if (action?.status === 'failed') return { ok: false, error: (action.result as any)?.message || 'Action failed' };
  }
  await prisma.serverAction.update({ where: { id: actionId }, data: { status: 'failed', completedAt: new Date() } });
  return { ok: false, error: 'Timed out waiting for agent' };
}
