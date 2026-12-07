/**
 * The disk alert for the server Symplax runs on.
 *
 * A full disk stops Postgres writing and takes the whole product down, and the disk sat
 * at 82 to 84% with nothing watching it. This checks the percentage matches what `df`
 * shows, that the alert fires at 90% and not before, that it does not repeat every ten
 * minutes, and that it is started with the API.
 *
 *     npx tsx tests/host-disk-alert.test.ts
 */
import { readFileSync } from 'fs';
import { statfs } from 'fs/promises';
import { execSync } from 'child_process';
import { join } from 'path';
import { checkHostDisk, diskUsage, DISK_ALERT_PERCENT, DISK_REARM_PERCENT } from '../src/services/host-disk-alert.service';

let passed = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

/** A disk of 1 MiB blocks, 50 of them reserved for root, at exactly the given Use%. */
function disk(percent: number) {
  const used = percent * 10, avail = 1000 - used, reserved = 50;
  return { bsize: 1024 ** 2, blocks: used + avail + reserved, bfree: avail + reserved, bavail: avail };
}

async function main() {
  // ── the figure ─────────────────────────────────────────────────────────
  check('the threshold is 90%', DISK_ALERT_PERCENT === 90 && DISK_REARM_PERCENT < DISK_ALERT_PERCENT);
  const u = diskUsage({ bsize: 4096, blocks: 1000, bfree: 300, bavail: 250 });
  check('Use% counts reserved blocks as neither used nor free, as df does', u.percent === Math.ceil((700 / 950) * 100), String(u.percent));
  check('and rounds up, as df does', diskUsage({ bsize: 1, blocks: 1000, bfree: 101, bavail: 101 }).percent === 90);
  check('without floating point pushing an exact 89% over the line', diskUsage({ bsize: 1, blocks: 1000, bfree: 110, bavail: 110 }).percent === 89);
  check('an empty statfs does not divide by zero', diskUsage({ bsize: 4096, blocks: 0, bfree: 0, bavail: 0 }).percent === 0);

  // The real disk this runs on, against df. Same filesystem, same moment, so the two
  // should agree within a point (something may write in between). Linux only, which is
  // where it runs: macOS's root is a sealed APFS volume whose statfs counts differ from df's.
  if (process.platform !== 'linux') console.log('skip  comparing against df: not Linux');
  else try {
    const real = diskUsage(await statfs('/'));
    const dfLine = execSync('df -P /', { encoding: 'utf8' }).trim().split('\n').pop()!;
    const dfPct = Number(dfLine.split(/\s+/)[4].replace('%', ''));
    check('on this machine, the figure matches df within a point', Math.abs(real.percent - dfPct) <= 1, `ours ${real.percent}% df ${dfPct}%`);
  } catch (e) {
    console.log(`skip  comparing against df: ${(e as Error).message}`);
  }

  // ── when it sends ──────────────────────────────────────────────────────
  const mails: { subject: string; html: string }[] = [];
  const send = async (m: any) => { mails.push(m); return undefined as any; };
  const sent = new Map<string, number>();
  const at = (p: number, now: number) => checkHostDisk({ stat: async () => disk(p), send, now, sent });
  const H = 60 * 60 * 1000;

  check('at 84%, the level it sits at today, nothing is sent', (await at(84, 0)) === 'ok' && mails.length === 0);
  check('at 89%, nothing is sent', (await at(89, 1)) === 'ok' && mails.length === 0);
  check('at 90%, an alert goes out', (await at(90, 2)) === 'alerted' && mails.length === 1);
  check('the subject says how full it is', mails[0]?.subject.includes('90% full'));
  check('the email says what to do, and warns off the command that would delete the kept release',
    !!mails[0] && mails[0].html.includes('docker system df') && mails[0].html.includes('prune-images.sh') && mails[0].html.includes('Do not run <code>docker image prune -a</code>'));
  check('no em dashes in the email', !!mails[0] && !mails[0].subject.includes('—') && !mails[0].html.includes('—'));
  check('ten minutes later, still at 92%, it does not repeat', (await at(92, 2 + H / 6)) === 'cooldown' && mails.length === 1);
  check('after six hours still above, it reminds once', (await at(93, 2 + 6 * H)) === 'alerted' && mails.length === 2);
  check('dipping to 87% does not re-arm it (no flapping around the line)', (await at(87, 3 + 6 * H)) === 'ok' && (await at(90, 4 + 6 * H)) === 'cooldown' && mails.length === 2);
  check('dropping below 85% after a cleanup re-arms it, so the next climb alerts at once',
    (await at(80, 5 + 6 * H)) === 'ok' && (await at(91, 6 + 6 * H)) === 'alerted' && mails.length === 3);

  // ── it is running ──────────────────────────────────────────────────────
  const index = readFileSync(join(__dirname, '../src/index.ts'), 'utf8');
  check('it is started with the API', /import \{ startHostDiskAlert \} from '\.\/services\/host-disk-alert\.service'/.test(index) && /^if \(LIVE && HOSTED\) startHostDiskAlert\(\);/m.test(index));

  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}
main();
