import cron from 'node-cron';
import { prisma } from '../lib/prisma';
import { NOISE_ACTION_TYPES } from '../lib/action-types';

// Nothing in the app can read a metric older than 7 days: both chart endpoints
// (GET /servers/:id/metrics and GET /servers/metrics-batch) accept only
// timeRange '24h' or '7d', and every other consumer reads just the single
// newest row. Measured on real data before this existed: 208,062 rows / 365MB,
// of which 195,460 (94%) were past that 7-day ceiling and therefore
// permanently unreachable - each row is ~1.8KB because the `dockerData`
// snapshot is stored inline.
//
// 14 days rather than 7 deliberately: double the widest window anything can
// actually request, so a chart can never come up short even with clock skew,
// a backfill, or a future 7d+buffer view - while still bounding the table.
const RETENTION_DAYS = 14;

// Deleted in bounded batches instead of one big DELETE. An unbounded delete of
// ~200k wide rows takes a long-lived lock and writes one enormous WAL
// transaction; batching keeps each statement short so it never blocks the
// metric inserts the agents are doing continuously.
const BATCH_SIZE = 5_000;
const MAX_BATCHES_PER_RUN = 100; // safety stop: 500k rows/run is far above real growth

async function pruneOldMetrics(): Promise<void> {
  const cutoff = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000);
  let totalDeleted = 0;

  for (let i = 0; i < MAX_BATCHES_PER_RUN; i++) {
    // Prisma's deleteMany has no LIMIT, so the batch is expressed as a
    // subquery over the (serverId, timestamp) index via raw SQL.
    const deleted: number = await prisma.$executeRaw`
      DELETE FROM "server_metrics"
      WHERE "id" IN (
        SELECT "id" FROM "server_metrics"
        WHERE "timestamp" < ${cutoff}
        LIMIT ${BATCH_SIZE}
      )
    `;
    totalDeleted += deleted;
    if (deleted < BATCH_SIZE) break; // drained
  }

  if (totalDeleted > 0) {
    console.log(
      `[Metrics Retention] Deleted ${totalDeleted} server_metrics rows older than ${RETENTION_DAYS} days`
    );
  }
}

// server_actions can't be pruned on age alone: the activity heatmap reads a
// full 364 days, and every row in the table is currently inside that window.
// The volume problem is compositional instead. Transport-only action types
// (NOISE_ACTION_TYPES) were 60,725 of 62,858 rows, and nothing reads a
// completed one after the fact: the activity feed and heatmap both exclude
// them by type, and every other consumer looks an action up by id or by
// pending/running status. So they only need to outlive their own in-flight
// dispatch, which is seconds. 7 days is generous headroom for debugging a
// recent failure while still keeping 96% of the table from accumulating.
const NOISE_ACTION_RETENTION_DAYS = 7;

async function pruneNoiseActions(): Promise<void> {
  const cutoff = new Date(Date.now() - NOISE_ACTION_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  let totalDeleted = 0;

  for (let i = 0; i < MAX_BATCHES_PER_RUN; i++) {
    // deleteMany rather than raw SQL here: batching is done by taking the ids
    // first, which keeps the `type IN (...)` list parameterized by Prisma
    // instead of hand-interpolated.
    const batch = await prisma.serverAction.findMany({
      where: { type: { in: NOISE_ACTION_TYPES }, createdAt: { lt: cutoff } },
      select: { id: true },
      take: BATCH_SIZE,
    });
    if (batch.length === 0) break;

    const { count } = await prisma.serverAction.deleteMany({
      where: { id: { in: batch.map((a) => a.id) } },
    });
    totalDeleted += count;
    if (batch.length < BATCH_SIZE) break; // drained
  }

  if (totalDeleted > 0) {
    console.log(
      `[Metrics Retention] Deleted ${totalDeleted} transport-only server_actions rows older than ${NOISE_ACTION_RETENTION_DAYS} days`
    );
  }
}

/**
 * Uptime probes, pruned on the same schedule as the other time series.
 *
 * One row per app per minute is 1,440 a day each, so this is the fastest
 * growing table on the box once more than a handful of apps are monitored.
 * Thirty days rather than the metrics' fourteen, because "has this been
 * flaky recently" is a question people ask about a month, and a row here is
 * far smaller than a metrics row.
 */
const UPTIME_RETENTION_DAYS = 30;

async function pruneOldUptimeChecks(): Promise<number> {
  const cutoff = new Date(Date.now() - UPTIME_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  let totalDeleted = 0;
  for (;;) {
    const batch = await prisma.uptimeCheck.findMany({
      where: { checkedAt: { lt: cutoff } },
      select: { id: true },
      take: 5000,
    });
    if (batch.length === 0) break;
    const { count } = await prisma.uptimeCheck.deleteMany({
      where: { id: { in: batch.map((r) => r.id) } },
    });
    totalDeleted += count;
    if (batch.length < 5000) break;
  }
  if (totalDeleted > 0) {
    console.log(
      `[Metrics Retention] Deleted ${totalDeleted} uptime_checks rows older than ${UPTIME_RETENTION_DAYS} days`
    );
  }
  return totalDeleted;
}

/**
 * Console recordings, pruned on the same schedule.
 *
 * These hold whatever scrolled through an operator's terminal, which can
 * include secrets they printed or pasted. Ninety days is long enough to answer
 * "who changed this and how" after the fact and short enough that Symplax is
 * not an indefinite archive of its customers' shell history. Deleting the
 * session cascades to its chunks.
 */
const CONSOLE_RETENTION_DAYS = 90;

async function pruneOldConsoleRecordings(): Promise<number> {
  const cutoff = new Date(Date.now() - CONSOLE_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  let totalDeleted = 0;
  for (;;) {
    const batch = await prisma.consoleSession.findMany({
      where: { startedAt: { lt: cutoff } },
      select: { id: true },
      take: 200,
    });
    if (batch.length === 0) break;
    const { count } = await prisma.consoleSession.deleteMany({
      where: { id: { in: batch.map((r) => r.id) } },
    });
    totalDeleted += count;
    if (batch.length < 200) break;
  }
  if (totalDeleted > 0) {
    console.log(
      `[Metrics Retention] Deleted ${totalDeleted} console sessions older than ${CONSOLE_RETENTION_DAYS} days`
    );
  }
  return totalDeleted;
}

export function startMetricsRetentionScheduler(): void {
  // 03:15 daily - off the top of the hour so it doesn't pile onto the other
  // schedulers, and in the quietest part of the day.
  cron.schedule('15 3 * * *', () => {
    // Sequential, not Promise.all: both are bulk deletes against tables the
    // agents are actively writing to, so there's no reason to double the
    // concurrent write pressure for a job with no deadline.
    pruneOldMetrics()
      .then(() => pruneNoiseActions())
      .then(() => pruneOldUptimeChecks())
      .then(() => pruneOldConsoleRecordings())
      .catch((err) => console.error('[Metrics Retention] Prune failed:', err));
  });
  console.log(
    `[Metrics Retention] Scheduler started — daily at 03:15, prunes server_metrics older than ${RETENTION_DAYS} days and transport-only server_actions older than ${NOISE_ACTION_RETENTION_DAYS} days`
  );
}

// Exported for one-off manual/admin invocation and for tests.
export {
  pruneOldMetrics,
  pruneNoiseActions,
  pruneOldUptimeChecks,
  RETENTION_DAYS,
  NOISE_ACTION_RETENTION_DAYS,
  UPTIME_RETENTION_DAYS,
  pruneOldConsoleRecordings,
  CONSOLE_RETENTION_DAYS,
};
