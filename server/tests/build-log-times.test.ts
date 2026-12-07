/**
 * POST /builds/log keeps the time each line was printed.
 *
 * The build machine sends its lines about once a second. Stamped on arrival,
 * every line in a batch had the same time and the dashboard could only show the
 * log in blocks, which looked pasted rather than live. Lines now carry `at`, the
 * millisecond they were printed, and the route stores it, within limits.
 *
 * Needs a THROWAWAY database; refuses unless its name contains "scratch".
 *
 *     DATABASE_URL=postgres://.../symplax_scratch npx tsx tests/build-log-times.test.ts
 */
import http from 'http';
import { createHmac } from 'crypto';

const dbName = (process.env.DATABASE_URL || '').split('?')[0].split('/').pop() || '';
if (!dbName.includes('scratch')) {
  console.error(`refusing to run: the database "${dbName}" is not a scratch database, and this test deletes every row it touches`);
  process.exit(1);
}
process.env.JWT_SECRET ||= 'scratch-jwt-secret-for-build-log-times';
process.env.ENCRYPTION_KEY ||= 'a'.repeat(64);

let passed = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

async function main() {
  const express = (await import('express')).default;
  const { prisma } = await import('../src/lib/prisma');
  const db = prisma as any;
  (await import('../src/lib/socket')).initSocket(http.createServer());

  await db.user.deleteMany({});
  await db.server.deleteMany({});
  const user = await db.user.create({ data: { email: 'logs@scratch.test', password: 'x', name: 'Logs', emailVerified: true } });
  const server = await db.server.create({ data: { name: 'box', ipAddress: '10.8.0.1', userId: user.id, status: 'online', password: 'x', agentSecret: 'y' } });
  const deployment = await db.deployment.create({ data: { name: 'app', userId: user.id, serverId: server.id, gitUrl: 'https://github.com/x/y', status: 'deploying' } });
  const execution = await db.deploymentExecution.create({ data: { deploymentId: deployment.id, status: 'BUILDING' } });
  const token = createHmac('sha256', process.env.ENCRYPTION_KEY!).update(execution.id).digest('hex');

  const app = express();
  app.use(express.json());
  app.use('/api/builds', require('../src/routes/build.routes').default);
  const listener = http.createServer(app);
  await new Promise<void>((r) => listener.listen(0, r));
  const port = (listener.address() as any).port;
  const send = (messages: any[]) => new Promise<number>((resolve) => {
    const data = JSON.stringify({ executionId: execution.id, messages });
    const req = http.request({ port, path: '/api/builds/log', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), 'x-build-token': token } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode || 0)); });
    req.end(data);
  });
  const stored = async () => (await db.deploymentLog.findMany({ where: { executionId: execution.id }, orderBy: { timestamp: 'asc' } }))
    .map((l: any) => ({ message: l.message, at: l.timestamp.getTime() }));
  const reset = () => db.deploymentLog.deleteMany({ where: { executionId: execution.id } });

  // ── a batch keeps the gaps between its lines ───────────────────────────
  const t0 = Date.now() - 1500;
  check('a batch is accepted', (await send([
    { level: 'info', message: 'a', at: t0 },
    { level: 'info', message: 'b', at: t0 + 250 },
    { level: 'info', message: 'c', at: t0 + 900 },
  ])) === 200);
  let rows = await stored();
  check('each line is stored at the time it was printed, not when the batch arrived',
    rows.map((r: any) => r.at - t0).join(',') === '0,250,900', JSON.stringify(rows.map((r: any) => r.at - t0)));

  // ── lines printed in the same millisecond keep their order ─────────────
  await reset();
  const t1 = Date.now() - 500;
  await send([{ message: 'x', at: t1 }, { message: 'y', at: t1 }, { message: 'z', at: t1 }]);
  rows = await stored();
  check('lines from the same millisecond keep the order they were sent in', rows.map((r: any) => r.message).join('') === 'xyz' && rows[2].at - rows[0].at === 2);

  // ── the next batch never sorts above the previous one ──────────────────
  await send([{ message: 'later batch, earlier clock', at: t1 - 100 }]);
  rows = await stored();
  check('a line stamped before the previous batch is still shown after it', rows[rows.length - 1].message === 'later batch, earlier clock' && rows[3].at > rows[2].at);

  // ── times that cannot be right are not believed ────────────────────────
  await reset();
  const before = Date.now();
  await send([{ message: 'from 1970', at: 5 }, { message: 'from next year', at: before + 365 * 86400_000 }, { message: 'not a number', at: 'soon' }]);
  rows = await stored();
  check('a time from long ago, from the future, or not a time at all is replaced by the arrival time',
    rows.length === 3 && rows.every((r: any) => r.at >= before && r.at < Date.now() + 1000), JSON.stringify(rows.map((r: any) => r.at - before)));

  // ── an old builder that sends no times still works as before ───────────
  await reset();
  const plain = Date.now();
  await send([{ level: 'info', message: 'one' }, { level: 'error', message: 'two' }]);
  rows = await stored();
  check('without times, lines are stamped on arrival, a millisecond apart', rows.length === 2 && rows[0].at >= plain && rows[1].at - rows[0].at === 1);

  listener.close();
  await db.user.deleteMany({});
  await db.server.deleteMany({});
  await prisma.$disconnect();
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
