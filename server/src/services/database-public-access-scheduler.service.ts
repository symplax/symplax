import cron from 'node-cron';
import { prisma } from '../lib/prisma';
import { getIO } from '../lib/socket';
import { createNotification } from '../lib/notify';

// Databases with no expiry at all ('never') are excluded from both phases
// below by construction - publicAccessExpiresAt is null for them, and both
// queries filter on it being set, so a deliberate "never" choice never gets
// warned about or auto-disabled. Only databases with a real expiry window
// are covered.

// Warns ~1h before an expiry fires, so enabling this for a genuinely
// long-running need (not just a quick migration) doesn't turn into a silent
// disconnect mid-work - the user gets a heads-up and can just re-enable
// (which resets the timer) instead of being surprised by a dead connection.
async function warnBeforeExpiryPhase(): Promise<void> {
  const soon = new Date(Date.now() + 60 * 60 * 1000);
  const upcoming = await prisma.database.findMany({
    where: {
      publicAccess: true,
      publicAccessExpiresAt: { lte: soon, gt: new Date() },
      publicAccessExpiryWarnedAt: null,
    },
  });

  for (const db of upcoming) {
    try {
      await createNotification(db.userId, {
        title: 'Public access expiring soon',
        message: `"${db.name}" will stop being publicly reachable in about an hour. Re-enable it from the database page if you still need it.`,
        type: 'warning',
        category: 'Databases',
      });
      await prisma.database.update({
        where: { id: db.id },
        // updatedAt explicitly preserved - see the same comment in
        // database.routes.ts's /public-access handler.
        data: { publicAccessExpiryWarnedAt: new Date(), updatedAt: db.updatedAt },
      });
    } catch (error) {
      console.error(`[Database Public Access] Failed to send expiry warning for database ${db.id}:`, error);
    }
  }
}

// Auto-disables public access once its window is up, so a customer who
// enables this to run one migration or connect a laptop tool doesn't leave a
// database sitting on the public internet indefinitely if they forget to
// turn it back off - the exact failure mode a real Dokploy issue reported.
async function expirePublicAccessPhase(): Promise<void> {
  const expired = await prisma.database.findMany({
    where: { publicAccess: true, publicAccessExpiresAt: { lte: new Date() } },
  });

  for (const db of expired) {
    try {
      // Just flips the firewall rule on the existing, already-running
      // container - no container recreate needed, see set_db_port_access
      // in agent-template.ts.
      await prisma.serverAction.create({
        data: {
          serverId: db.serverId,
          type: 'set_database_public_access',
          performedBy: db.userId,
          payload: {
            databaseId: db.id,
            port: db.port,
            publicAccess: false,
          },
          status: 'pending',
        },
      });

      await prisma.database.update({
        where: { id: db.id },
        // updatedAt explicitly preserved - see the same comment in
        // database.routes.ts's /public-access handler.
        data: { publicAccess: false, publicAccessExpiresAt: null, updatedAt: db.updatedAt },
      });

      getIO().to(`user-${db.userId}`).emit('database-updated', { id: db.id, status: db.status });
      console.log(`[Database Public Access] Auto-disabled expired public access for database ${db.id}`);
    } catch (error) {
      console.error(`[Database Public Access] Failed to auto-disable for database ${db.id}:`, error);
    }
  }
}

export function startDatabasePublicAccessScheduler(): void {
  cron.schedule('* * * * *', async () => {
    try {
      await warnBeforeExpiryPhase();
      await expirePublicAccessPhase();
    } catch (error) {
      console.error('[Database Public Access] Scheduler tick failed:', error);
    }
  });
  console.log('[Database Public Access] Scheduler started — checking for expired public access every minute');
}
