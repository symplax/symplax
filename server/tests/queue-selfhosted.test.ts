/**
 * A self-hosted install has no Redis, and must not go looking for one at the address `redis`, which on some
 * hosts is a stranger's server. Hosted still probes it. Each case is a fresh process: the address is chosen
 * when the module loads.    npx tsx tests/queue-selfhosted.test.ts
 */
import { spawnSync } from 'child_process';

let passed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail = '') {
  if (ok) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

const script = `
  const { initQueues, isQueueAvailable } = require('./src/lib/queue');
  const started = Date.now();
  initQueues().then((ok) => { console.log(JSON.stringify({ ok, available: isQueueAvailable(), ms: Date.now() - started })); process.exit(0); });
`;
function run(env: Record<string, string>) {
  const clean = { ...process.env } as Record<string, string | undefined>;
  delete clean.REDIS_URL; delete clean.SYMPLAX_MODE;
  const r = spawnSync('npx', ['tsx', '-e', script], { env: { ...clean, ...env }, encoding: 'utf8', timeout: 30_000 });
  const line = r.stdout.split('\n').reverse().find((l) => l.startsWith('{'));
  return { out: r.stdout + r.stderr, result: line ? JSON.parse(line) : null };
}

const selfHosted = run({ SYMPLAX_MODE: 'selfhosted' });
check('self-hosted with no Redis set: no queue, and no attempt to connect anywhere',
  selfHosted.result?.ok === false && selfHosted.result.available === false && selfHosted.result.ms < 1000
  && /no Redis on this install/.test(selfHosted.out) && !/unreachable|ECONNREFUSED|ENOTFOUND|redis:6379/.test(selfHosted.out), selfHosted.out.slice(0, 300));

const own = run({ SYMPLAX_MODE: 'selfhosted', REDIS_URL: 'redis://127.0.0.1:1' });
check('self-hosted that sets its own REDIS_URL still uses it (and says when it cannot reach it)',
  own.result?.ok === false && /unreachable at redis:\/\/127\.0\.0\.1:1/.test(own.out), own.out.slice(0, 300));

const hosted = run({});
check('hosted still looks for the Redis beside its API, under the name redis',
  hosted.result?.ok === false && /unreachable at redis:\/\/redis:6379/.test(hosted.out), hosted.out.slice(0, 300));

console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
