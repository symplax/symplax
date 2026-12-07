/**
 * A local server never emails real people: only NODE_ENV=production sends.
 *
 *     npx tsx tests/local-email.test.ts
 */
import fs from 'fs';
import path from 'path';
import { localEmailTarget } from '../src/lib/email';

let passed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean) {
  if (ok) { passed++; console.log(`ok    ${name}`); } else { failures.push(name); console.log(`FAIL  ${name}`); }
}

check('the live server sends', localEmailTarget({ NODE_ENV: 'production' } as any) === 'send');
check('and ignores DEV_EMAIL_TO', localEmailTarget({ NODE_ENV: 'production', DEV_EMAIL_TO: 'me@x.com' } as any) === 'send');
check('a local server prints instead', localEmailTarget({ NODE_ENV: 'development' } as any) === 'print');
check('so does one with no NODE_ENV at all', localEmailTarget({} as any) === 'print');
check('DEV_EMAIL_TO sends everything to that one address', localEmailTarget({ NODE_ENV: 'development', DEV_EMAIL_TO: ' me@x.com ' } as any) === 'me@x.com');

const index = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.ts'), 'utf8');
for (const job of ['startUptimeMonitor', 'startHostDiskAlert']) {
  check(`${job} only runs on the live server`, new RegExp(`if \\(LIVE( && HOSTED)?\\) ${job}\\(\\);`).test(index) && !new RegExp(`^${job}\\(\\);`, 'm').test(index));
}
const hooksPath = path.join(__dirname, '..', 'src', 'cloud', 'index.ts');
const hooks = fs.readFileSync(hooksPath, 'utf8');
if (hooks.includes('startSystemBackupScheduler')) { // not in the public copy
  check('startSystemBackupScheduler only runs on the live server', /if \(live\) startSystemBackupScheduler\(\);/.test(hooks) && /cloud\.startSchedulers\(\{ live: LIVE \}\)/.test(index));
}

console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
