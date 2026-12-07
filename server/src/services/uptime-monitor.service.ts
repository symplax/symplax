import cron from 'node-cron';
import { prisma } from '../lib/prisma';
import { sendEmail } from '../lib/email';
import { getUserNotifPrefs } from '../lib/user-prefs';
import { getAppDownTemplate, getAppRecoveredTemplate } from '../templates/email-templates';

/**
 * Outside-in uptime monitoring.
 *
 * Every health check Symplax had before this one ran on the customer's server,
 * against the container's own IP. That answers "did this build come up" and
 * nothing else. It does not traverse DNS, nginx or TLS, which is where apps
 * actually break: two apps have now served 502 to the world for hours while
 * their container passed its health check and the dashboard said "deployed".
 * Both were reported by the customer, which is the part worth fixing.
 *
 * So this probes the public URL from the API, the same way a visitor would,
 * and is deliberately a second measurement rather than a reuse of the first.
 */

/** How often the sweep runs. */
const CHECK_CRON = '* * * * *';

/**
 * Consecutive failures before an app is called down and its owner emailed.
 *
 * Three at a one-minute cadence means roughly three minutes to detection and,
 * more importantly, that a single blip cannot send mail. A restart, a deploy,
 * or one dropped packet produces one failure, never three in a row.
 */
const FAILURES_BEFORE_DOWN = 3;

/** Per-probe timeout. Generous: a slow app is not a down app. */
const PROBE_TIMEOUT_MS = 10_000;

/**
 * How many probes are in flight at once.
 *
 * All background work here is in-process (see the durable-job-queue note), so
 * an unbounded fan-out across every app on the platform would compete with the
 * API's own request handling on a single shared event loop.
 */
const CONCURRENCY = 8;

type Probe = {
  ok: boolean;
  httpStatus: number | null;
  responseMs: number;
  error: string | null;
};

/**
 * Probe one URL and decide whether the app is answering.
 *
 * The rule is: 5xx and connection-level failures are down, everything else is
 * up. A 401, 403 or 404 means the app received the request and replied, which
 * is the thing being measured. nj.symplax.app returns 404 on / and is perfectly
 * healthy; treating non-2xx as down would have reported it broken for months.
 */
export async function probeUrl(url: string, timeoutMs = PROBE_TIMEOUT_MS): Promise<Probe> {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      method: 'GET',
      // Not followed on purpose. A 301 to https, or to a canonical host, is the
      // app answering; following it would instead measure wherever it points,
      // which may not even be this app.
      redirect: 'manual',
      signal: controller.signal,
      headers: { 'User-Agent': 'Symplax-Uptime/1.0' },
    });
    const responseMs = Date.now() - started;
    const down = res.status >= 500;
    return {
      ok: !down,
      httpStatus: res.status,
      responseMs,
      error: down ? `HTTP_${res.status}` : null,
    };
  } catch (err: any) {
    const responseMs = Date.now() - started;
    // fetch collapses every transport failure into TypeError, so the cause
    // chain is the only place the real reason survives. Worth unwrapping: "the
    // DNS record is gone" and "the app refused the connection" are different
    // problems with different fixes, and an owner reading an alert needs to
    // know which one they have.
    const code = err?.cause?.code || err?.code || '';
    let reason = 'CONNECTION_FAILED';
    if (err?.name === 'AbortError') reason = 'TIMEOUT';
    else if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') reason = 'DNS_FAILURE';
    else if (code === 'ECONNREFUSED') reason = 'CONNECTION_REFUSED';
    else if (code === 'ECONNRESET') reason = 'CONNECTION_RESET';
    else if (code === 'CERT_HAS_EXPIRED') reason = 'TLS_CERT_EXPIRED';
    else if (typeof code === 'string' && code.startsWith('ERR_TLS')) reason = 'TLS_FAILURE';
    return { ok: false, httpStatus: null, responseMs, error: reason };
  } finally {
    clearTimeout(timer);
  }
}

/** Run tasks with a ceiling on how many are in flight at once. */
async function pooled<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const item = items[cursor++];
      try {
        await fn(item);
      } catch (err) {
        console.error('[uptime] worker error:', err);
      }
    }
  });
  await Promise.all(workers);
}

/**
 * Apps worth probing right now.
 *
 * Everything excluded here is excluded to avoid a false alarm rather than to
 * save work:
 *
 * - No domain: nothing to probe from outside.
 * - Not deployed: a failed or pending app is not expected to answer, and
 *   saying so again every minute is noise.
 * - Server offline: the app is not down, its machine is. Alerting per-app
 *   would send one email per app for a single outage and point the owner at
 *   the wrong thing. These get 'unknown'.
 * - A deploy running right now: the container is legitimately being replaced,
 *   and a deploy is exactly when a brief 502 is expected and meaningless.
 */
async function selectTargets() {
  const deployments = await prisma.deployment.findMany({
    where: {
      status: 'deployed',
      domain: { not: null },
      server: { status: 'online' },
    },
    select: {
      id: true,
      name: true,
      domain: true,
      userId: true,
      healthCheckPath: true,
      uptimeStatus: true,
      uptimeFailureCount: true,
      uptimeDownSince: true,
    },
  });
  if (deployments.length === 0) return [];

  // The in-flight execution states, as the deploy pipeline actually writes
  // them. Terminal states are SUCCESS and FAILED; everything else means a
  // container is being replaced right now.
  const deploying = await prisma.deploymentExecution.findMany({
    where: {
      deploymentId: { in: deployments.map((d) => d.id) },
      status: { in: ['PREPARING', 'BUILDING', 'DELIVERING', 'RUNNING'] },
    },
    select: { deploymentId: true },
  });
  const busy = new Set(deploying.map((e) => e.deploymentId));
  return deployments.filter((d) => !busy.has(d.id));
}

/** Park apps we deliberately did not probe, so stale 'up' does not linger. */
async function markUnknown() {
  await prisma.deployment.updateMany({
    where: {
      OR: [{ status: { not: 'deployed' } }, { domain: null }, { server: { status: { not: 'online' } } }],
      uptimeStatus: { not: 'unknown' },
    },
    data: { uptimeStatus: 'unknown', uptimeFailureCount: 0, uptimeDownSince: null },
  });
}

async function notify(
  kind: 'down' | 'recovered',
  app: { id: string; name: string; domain: string | null; userId: string; uptimeDownSince: Date | null },
  detail: string
) {
  try {
    const prefs = await getUserNotifPrefs(app.userId);
    // The same preference deploy mail already honours. An alert is still a
    // notification, and someone who turned deploy mail off did not ask for this.
    if (!prefs.deployments) return;

    const user = await prisma.user.findUnique({
      where: { id: app.userId },
      select: { email: true, name: true },
    });
    if (!user?.email) return;

    const url = `https://${app.domain}`;
    const name = user.name || 'there';
    const html =
      kind === 'down'
        ? getAppDownTemplate(name, app.name, url, detail)
        : getAppRecoveredTemplate(name, app.name, url, app.uptimeDownSince);
    await sendEmail({
      to: user.email,
      subject: kind === 'down' ? `${app.name} is not responding` : `${app.name} is back up`,
      html,
    });
  } catch (err) {
    // An alert that cannot be delivered must not take the sweep down with it,
    // or one bad address stops every other app being monitored.
    console.error(`[uptime] notify ${kind} failed for ${app.id}:`, err);
  }
}

/**
 * One pass over every app worth probing.
 *
 * Exported so it can be driven directly from a test or a script instead of
 * only by the scheduler.
 */
export async function runUptimeSweep(): Promise<{ checked: number; down: number }> {
  await markUnknown();
  const targets = await selectTargets();
  let down = 0;

  await pooled(targets, CONCURRENCY, async (app) => {
    const path = app.healthCheckPath || '/';
    const result = await probeUrl(`https://${app.domain}${path.startsWith('/') ? path : `/${path}`}`);

    await prisma.uptimeCheck.create({
      data: {
        deploymentId: app.id,
        status: result.ok ? 'up' : 'down',
        httpStatus: result.httpStatus,
        responseMs: result.responseMs,
        error: result.error,
      },
    });

    const failures = result.ok ? 0 : app.uptimeFailureCount + 1;
    const nowDown = failures >= FAILURES_BEFORE_DOWN;
    const wasDown = app.uptimeStatus === 'down';
    // 'unknown' holds until the threshold is crossed, so a newly deployed app
    // does not flash 'down' on its first slow minute.
    const status = nowDown ? 'down' : result.ok ? 'up' : app.uptimeStatus === 'up' ? 'up' : 'unknown';
    if (nowDown) down++;

    await prisma.deployment.update({
      where: { id: app.id },
      data: {
        uptimeStatus: status,
        uptimeLastCheckedAt: new Date(),
        uptimeLastStatusCode: result.httpStatus,
        uptimeResponseMs: result.responseMs,
        uptimeFailureCount: failures,
        uptimeDownSince: nowDown ? app.uptimeDownSince ?? new Date() : null,
      },
    });

    // Mail on the edge only. While an app stays down it is already down and
    // the owner already knows; repeating it every minute is how people learn
    // to filter the alerts that matter.
    if (nowDown && !wasDown) {
      await notify('down', app, result.error || 'No response');
    } else if (wasDown && result.ok) {
      await notify('recovered', app, '');
    }
  });

  return { checked: targets.length, down };
}

export function startUptimeMonitor() {
  cron.schedule(CHECK_CRON, async () => {
    try {
      const { checked, down } = await runUptimeSweep();
      if (down > 0) console.log(`[uptime] ${checked} checked, ${down} down`);
    } catch (err) {
      console.error('[uptime] sweep failed:', err);
    }
  });
  console.log('[uptime] monitor started');
}
