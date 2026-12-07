import { PrismaClient } from '@prisma/client';
import { decrypt } from './encryption.service';
import { sendEmail } from '../lib/email';
import { getSlowQueryTemplate } from '../templates/email-templates';
import { getIO } from '../lib/socket';

const prisma = new PrismaClient();

const SLOW_QUERY_THRESHOLD_S = 10;
const CHECK_INTERVAL_MS = 60_000; // every 60 seconds
const ALERT_COOLDOWN_MS = 10 * 60 * 1000; // 10 minutes per database

// Track last alert time per database to avoid spam
const lastAlerted = new Map<string, number>();

async function waitForAction(serverId: string, actionId: string, timeoutMs = 20_000): Promise<any> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    await new Promise(r => setTimeout(r, 800));
    const action = await prisma.serverAction.findUnique({
      where: { id: actionId },
      select: { status: true, result: true },
    });
    if (action?.status === 'completed') return action.result;
    if (action?.status === 'failed') return null;
  }
  return null;
}

async function checkDatabase(db: any, user: any) {
  try {
    const password = decrypt(db.password);
    const username = db.username ? decrypt(db.username) : 'postgres';

    const query = `SELECT pid::text, ROUND(EXTRACT(EPOCH FROM (now() - query_start)))::text || 's' AS duration, query FROM pg_stat_activity WHERE state = 'active' AND query NOT LIKE '%pg_stat_activity%' AND (now() - query_start) > interval '${SLOW_QUERY_THRESHOLD_S} seconds' ORDER BY query_start ASC`;

    const action = await prisma.serverAction.create({
      data: {
        serverId: db.serverId,
        type: 'query_database',
        payload: {
          containerName: db.containerName,
          databaseName: db.databaseName || 'postgres',
          username,
          password,
          query,
        },
        status: 'pending',
      },
    });

    const result = await waitForAction(db.serverId, action.id);
    if (!result || !result.rows || result.rows.length === 0) return;

    const slowQueries: { pid: string; duration: string; query: string }[] = result.rows.map((r: any) => ({
      pid: r.pid,
      duration: r.duration,
      query: r.query,
    }));

    // Check cooldown
    const lastAlert = lastAlerted.get(db.id) ?? 0;
    if (Date.now() - lastAlert < ALERT_COOLDOWN_MS) return;
    lastAlerted.set(db.id, Date.now());

    const io = getIO();
    const dashboardUrl = `${process.env.FRONTEND_URL || 'http://localhost:3000'}/dashboard/databases/${db.id}/data`;

    // Socket notification
    io.to(`user-${db.userId}`).emit('slow-query-alert', {
      databaseId: db.id,
      databaseName: db.name,
      count: slowQueries.length,
      queries: slowQueries,
    });

    // Email notification
    if (user?.email) {
      await sendEmail({
        to: user.email,
        subject: `Slow Query Alert: ${db.name}`,
        html: getSlowQueryTemplate(user.name || 'there', db.name, slowQueries, dashboardUrl),
      });
    }

    console.log(`[SlowQueryMonitor] Alert sent for database ${db.name} (${slowQueries.length} slow queries)`);
  } catch (err) {
    // Silent - don't crash the monitor for one bad database
  }
}

async function runCheck() {
  try {
    const databases = await prisma.database.findMany({
      where: { engine: 'POSTGRES', status: 'running' },
      include: { user: { select: { id: true, email: true, name: true } } },
    });

    await Promise.all(databases.map(db => checkDatabase(db, (db as any).user)));
  } catch (err) {
    console.error('[SlowQueryMonitor] Check failed:', err);
  }
}

let interval: ReturnType<typeof setInterval> | null = null;

export function startSlowQueryMonitor() {
  if (interval) return;
  console.log('[SlowQueryMonitor] Starting — checking every 60s for queries > 10s');
  interval = setInterval(runCheck, CHECK_INTERVAL_MS);
}

export function stopSlowQueryMonitor() {
  if (interval) {
    clearInterval(interval);
    interval = null;
  }
}
