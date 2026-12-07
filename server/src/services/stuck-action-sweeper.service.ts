import cron from 'node-cron';
import { prisma } from '../lib/prisma';

/**
 * Fail actions the agent claimed and never answered.
 *
 * An action goes `pending` -> `running` when an agent claims it, and `completed`
 * or `failed` when it reports back. Nothing moved it out of `running` if the
 * report never came, so a server that died mid-action left the row there
 * permanently. One sat in `running` for over an hour on a box that had gone
 * unresponsive, and nothing anywhere surfaced it.
 *
 * That matters more now that deletes wait for confirmation. A removal stuck in
 * `running` would leave its database or app marked `deleting` forever, with the
 * user unable to tell whether it was in progress or abandoned. Failing the
 * action is what turns an invisible hang into something visible and retryable.
 *
 * Deliberately generous. The longest legitimate action is a build-and-deliver,
 * which can run for several minutes on a slow server pulling a large image, and
 * failing one of those early would be worse than the problem being solved.
 */
const STUCK_AFTER_MINUTES = 30;

/**
 * `afterMinutes` is injectable so this can be tested without waiting half an
 * hour, and without faking timestamps through raw SQL: the column is written by
 * Prisma's query engine and read back through it, and a raw write bypasses that
 * handling, which made a planted row come back an hour out.
 */
export async function sweepStuckActions(afterMinutes: number = STUCK_AFTER_MINUTES): Promise<number> {
  const cutoff = new Date(Date.now() - afterMinutes * 60 * 1000);

  // Keyed on updatedAt, not createdAt: an agent that is still reporting
  // progress on a long action keeps the row fresh, and only one that has gone
  // quiet looks abandoned.
  const stuck = await prisma.serverAction.findMany({
    where: { status: 'running', updatedAt: { lt: cutoff } },
    select: { id: true, type: true, serverId: true, payload: true },
  });
  if (stuck.length === 0) return 0;

  await prisma.serverAction.updateMany({
    where: { id: { in: stuck.map((a) => a.id) } },
    data: {
      status: 'failed',
      completedAt: new Date(),
      result: { message: `No response from the agent for ${afterMinutes} minutes.` },
    },
  });

  // Release whatever the abandoned action was holding.
  //
  // Failing the action alone was not enough: a delete now leaves its row in
  // 'deleting' until the agent confirms, so an abandoned removal would leave
  // that row spinning forever, with no way for the user to tell "in progress"
  // from "never going to happen". Marking it 'error' turns a permanent spinner
  // into a visible failure they can act on, and the container really is still
  // there, so the row is telling the truth.
  const abandonedRemovals = stuck.filter(
    (a) => a.type === 'remove_database' || a.type === 'app_remove'
  );
  for (const a of abandonedRemovals) {
    const payload = a.payload as any;
    try {
      if (a.type === 'remove_database' && payload?.databaseId) {
        await prisma.database.updateMany({
          where: { id: payload.databaseId, status: 'deleting' },
          data: { status: 'error' },
        });
      } else if (a.type === 'app_remove' && payload?.appId) {
        await prisma.deployment.updateMany({
          where: { id: payload.appId, status: 'deleting' },
          data: { status: 'error' },
        });
      }
    } catch (err) {
      console.error('[StuckActions] Could not release a stuck removal:', err);
    }
  }

  const byType = stuck.reduce<Record<string, number>>((acc, a) => {
    acc[a.type] = (acc[a.type] ?? 0) + 1;
    return acc;
  }, {});
  console.warn(
    `[StuckActions] Failed ${stuck.length} action(s) with no agent response: ` +
      Object.entries(byType).map(([t, n]) => `${t} x${n}`).join(', ')
  );

  return stuck.length;
}

export function startStuckActionSweeper(): void {
  // Every ten minutes. The threshold is thirty, so a stuck action surfaces
  // within forty at worst, which is far better than never.
  cron.schedule('*/10 * * * *', () => {
    sweepStuckActions().catch((err) => console.error('[StuckActions] Sweep failed:', err));
  });
  console.log('[StuckActions] Sweeper started');
}
