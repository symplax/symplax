import { prisma } from '../lib/prisma';

/**
 * Undo a part-finished import.
 *
 * Shared by every importer rather than copied into each, because the ordering
 * below was learned from a real orphan and is the kind of thing a second copy
 * silently loses. Compose was the first caller; Railway is the second, and it
 * can create several apps at once, which is why this takes a list.
 *
 * The principle is that a half-import is worse than none. An app cannot work
 * without the databases it was about to be wired to, and whatever did get
 * created is unexplained clutter on someone's server that they did not ask
 * for and cannot easily attribute.
 */
export async function rollbackImport(
  deploymentIds: string[],
  databaseIds: string[],
  userId: string,
  label = 'Import',
) {
  for (const id of databaseIds) {
    try {
      const db = await prisma.database.findUnique({
        where: { id },
        select: { id: true, serverId: true, containerName: true, port: true },
      });
      if (!db) continue;

      // Stop the provision before removing, or the two race.
      //
      // provisionManagedDatabase returns as soon as it has queued work for the
      // agent, not when the container exists. Queueing a removal straight
      // afterwards meant the removal could run first, find nothing, report
      // success, and then provisioning would finish and create the container
      // anyway. Observed exactly that: both actions completed in the same
      // second and the rollback left two running containers behind, which is
      // the orphan this function exists to prevent.
      //
      // A provision still pending has not reached the agent, so cancelling it
      // is enough and there is nothing to remove. One already running or
      // completed did create a container, so that still needs the removal.
      const provision = await prisma.serverAction.findFirst({
        where: {
          serverId: db.serverId,
          type: 'provision_database',
          status: { in: ['pending', 'running'] },
        },
        orderBy: { createdAt: 'desc' },
      });

      if (provision && (provision.payload as any)?.databaseId === db.id) {
        if (provision.status === 'pending') {
          await prisma.serverAction.update({
            where: { id: provision.id },
            data: {
              status: 'failed',
              completedAt: new Date(),
              result: { message: 'Cancelled: the import it belonged to was rolled back.' },
            },
          });
        } else {
          // Mid-flight. Give the agent a moment to finish creating the
          // container so the removal has something to act on, rather than
          // racing it again.
          for (let i = 0; i < 10; i++) {
            await new Promise((r) => setTimeout(r, 1000));
            const latest = await prisma.serverAction.findUnique({
              where: { id: provision.id },
              select: { status: true },
            });
            if (latest?.status !== 'running') break;
          }
        }
      }

      await prisma.serverAction.create({
        data: {
          serverId: db.serverId,
          type: 'remove_database',
          performedBy: userId,
          payload: {
            databaseId: db.id,
            containerName: db.containerName,
            // The import created this database seconds ago, so there is no
            // data of the user's to preserve and leaving the volume behind
            // would just accumulate.
            deleteVolume: true,
            port: db.port,
          },
          status: 'pending',
        },
      });
      await prisma.database.delete({ where: { id: db.id } });
    } catch (err) {
      console.error(`[${label}] rollback of database ${id} failed:`, err);
    }
  }
  for (const deploymentId of deploymentIds) {
    try {
      await prisma.deployment.delete({ where: { id: deploymentId } });
    } catch (err) {
      console.error(`[${label}] rollback of deployment ${deploymentId} failed:`, err);
    }
  }
}
