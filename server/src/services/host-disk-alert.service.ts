import { statfs } from 'fs/promises';
import { sendEmail } from '../lib/email';
import { shouldAlert } from '../lib/alert-cooldown';

/**
 * Tell the founder when the disk of the server Symplax itself runs on is nearly full.
 *
 * Everything lives on that one disk: Postgres, Redis, the images of the running API and
 * of the release kept for a rollback, build cache and container logs. A full disk stops
 * Postgres writing, which takes the whole product down, and it had been sitting at 82 to
 * 84% with nothing watching it. Keeping the previous release for rollbacks added close to
 * a gigabyte more.
 *
 * Measured from inside the API container. The container's root is an overlay whose
 * statfs reports the filesystem underneath it, which on this box is the host's only disk,
 * so the figure matches `df -h /` on the host.
 */

export const DISK_ALERT_PERCENT = 90;
/** Below this, a later climb past the threshold alerts again at once instead of waiting out the cooldown. */
export const DISK_REARM_PERCENT = 85;
const CHECK_INTERVAL_MS = 10 * 60 * 1000;
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || process.env.EMAIL_FROM_ADDRESS || 'hello@symplax.com';
const KEY = 'host-disk';

type StatFs = { bsize: number; blocks: number; bfree: number; bavail: number };
export type DiskUsage = { percent: number; usedGb: number; totalGb: number; availGb: number };

/**
 * The same figure `df` shows as Use%: used over used plus what an ordinary user can still
 * write, rounded up. The blocks reserved for root count as neither, which is why df's
 * percentage is higher than used over total.
 */
export function diskUsage(s: StatFs): DiskUsage {
  const gb = (blocks: number) => (blocks * s.bsize) / 1024 ** 3;
  const used = s.blocks - s.bfree;
  // Multiplied before dividing, as df does: 890 / 1000 * 100 is 89.00000000000001 in floating point, which rounds up to 90.
  const percent = used + s.bavail > 0 ? Math.ceil((used * 100) / (used + s.bavail)) : 0;
  return { percent, usedGb: gb(used), totalGb: gb(s.blocks), availGb: gb(s.bavail) };
}

const lastSent = new Map<string, number>();

/** One check. Exported with its dependencies injectable so the test can drive it. */
export async function checkHostDisk(
  deps: {
    stat?: () => Promise<StatFs>;
    send?: typeof sendEmail;
    now?: number;
    sent?: Map<string, number>;
  } = {},
): Promise<'alerted' | 'cooldown' | 'ok'> {
  const stat = deps.stat ?? (() => statfs('/'));
  const send = deps.send ?? sendEmail;
  const now = deps.now ?? Date.now();
  const sent = deps.sent ?? lastSent;

  const u = diskUsage(await stat());
  if (u.percent < DISK_REARM_PERCENT) sent.delete(KEY);
  if (u.percent < DISK_ALERT_PERCENT) return 'ok';
  if (!shouldAlert(KEY, now, sent)) return 'cooldown';
  sent.set(KEY, now);

  const f = (n: number) => n.toFixed(1);
  console.error(`[HostDisk] Disk is ${u.percent}% full (${f(u.availGb)} GB left). Alerting ${ADMIN_EMAIL}.`);
  await send({
    to: ADMIN_EMAIL,
    subject: `Action needed: the Symplax server's disk is ${u.percent}% full`,
    html: `
      <p>The disk of the server Symplax runs on is <strong>${u.percent}% full</strong>: ${f(u.usedGb)} GB used of ${f(u.totalGb)} GB, ${f(u.availGb)} GB left.</p>
      <p><strong>If it fills, Postgres stops writing and the whole product goes down.</strong></p>
      <p><strong>What to do:</strong> SSH in and run <code>docker system df</code> to see what is using the space. Usually safe to clear:</p>
      <ul>
        <li>Build cache: <code>docker builder prune -af</code></li>
        <li>Unused images, keeping the releases a rollback needs: <code>cd /opt/symplax &amp;&amp; ./deploy/prune-images.sh</code></li>
        <li>Large container logs: <code>du -sh /var/lib/docker/containers/*/*-json.log | sort -h | tail</code></li>
      </ul>
      <p>Do not run <code>docker image prune -a</code>: it deletes the previous release, and with it the ability to roll back.</p>
      <p style="color:#666;font-size:12px">Checked every 10 minutes. You will get at most one of these every six hours while the disk stays above ${DISK_ALERT_PERCENT}%, and a new one at once if it drops below ${DISK_REARM_PERCENT}% and climbs back.</p>
    `,
  });
  return 'alerted';
}

let interval: ReturnType<typeof setInterval> | null = null;

export function startHostDiskAlert() {
  if (interval) return;
  const run = () => checkHostDisk().catch((err) => console.error('[HostDisk] Check failed:', err));
  run();
  interval = setInterval(run, CHECK_INTERVAL_MS);
}
