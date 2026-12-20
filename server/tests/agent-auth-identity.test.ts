/**
 * An agent may only act as the server its signature was checked for.
 *
 * Every agent route reads the server from the query, the body or the path, while the signature is checked for the
 * X-Server-ID header. Before this test, one server's agent (every Cloud customer holds their own server's secret)
 * could sign as itself and claim another server's actions, an Apps pool server's included, which carry other
 * accounts' secrets, or report results for them.
 *
 * Needs a THROWAWAY database; refuses unless its name contains "scratch".
 *
 *     DATABASE_URL=postgres://.../symplax_scratch npx tsx tests/agent-auth-identity.test.ts
 */
import http from 'http';
import crypto from 'crypto';

const dbName = (process.env.DATABASE_URL || '').split('?')[0].split('/').pop() || '';
if (!dbName.includes('scratch')) {
  console.error(`refusing to run: the database "${dbName}" is not a scratch database`);
  process.exit(1);
}
process.env.ENCRYPTION_KEY ||= 'a'.repeat(64);
process.env.JWT_SECRET ||= 'scratch-jwt-secret-for-agent-auth-tests';

let passed = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail: unknown = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}\n        ${JSON.stringify(detail)?.slice(0, 300)}`); }
}

async function main() {
  const express = (await import('express')).default;
  const { prisma } = await import('../src/lib/prisma');
  const db = prisma as any;
  const { encrypt } = await import('../src/services/encryption.service');

  const tag = crypto.randomBytes(4).toString('hex');
  const mk = (n: string) => db.user.create({ data: { email: `${n}-${tag}@scratch.test`, password: 'x', name: n, emailVerified: true } });
  const mallory = await mk('mallory'), victim = await mk('victim');
  const mine = await db.server.create({ data: { name: 'mine', ipAddress: '10.20.0.1', userId: mallory.id, status: 'online', agentVersion: '2.1.112', password: encrypt('x'), agentSecret: encrypt('mallory-secret') } });
  const pool = await db.server.create({ data: { name: 'pool', ipAddress: '10.20.0.2', userId: victim.id, status: 'online', agentVersion: '2.1.112', password: encrypt('x'), agentSecret: encrypt('pool-secret') } });
  const secretAction = () => db.serverAction.create({ data: { serverId: pool.id, type: 'app_restart', status: 'pending', payload: { envVars: { DATABASE_URL: 'postgres://victim' } } } });
  const theirs = await secretAction();

  const app = express();
  app.use(express.json({ verify: (req: any, _res, buf) => { req.rawBody = buf; } }));
  app.use('/api/agent', require('../src/routes/agent.routes').default);
  const server = http.createServer(app);
  (await import('../src/lib/socket')).initSocket(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as any).port;

  /** A request signed with `secret` as `as`, the way the agent signs. */
  const signed = (as: string, secret: string, method: string, path: string, body?: unknown) => new Promise<{ status: number; body: any }>((resolve) => {
    const raw = body === undefined ? '' : JSON.stringify(body);
    const ts = String(Date.now());
    const msg = `${method}\n${path.replace(/^\/api/, '')}\n${ts}\n${crypto.createHash('sha256').update(raw).digest('hex')}`;
    const headers = { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(raw)), 'X-Server-ID': as, 'X-Timestamp': ts, 'X-Signature': crypto.createHmac('sha256', secret).update(msg).digest('hex') };
    const req = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let s = ''; res.on('data', (c) => (s += c)); res.on('end', () => { let b: any = s; try { b = JSON.parse(s); } catch { /* text */ } resolve({ status: res.statusCode || 0, body: b }); });
    });
    req.end(raw);
  });

  try {
    // Another server's actions, asked for with this server's own valid signature.
    const steal = await signed(mine.id, 'mallory-secret', 'GET', `/api/agent/pending-actions?serverId=${pool.id}&apps=1`);
    check('pending-actions for another server is refused', steal.status === 403, steal);
    check('  and its action is still waiting for its own server', (await db.serverAction.findUnique({ where: { id: theirs.id } })).status === 'pending');

    const report = await signed(mine.id, 'mallory-secret', 'POST', '/api/agent/action-result', { serverId: pool.id, actionId: theirs.id, status: 'failed', result: { message: 'x' } });
    check('action-result for another server is refused', report.status === 403, report);
    check('  and the action is untouched', (await db.serverAction.findUnique({ where: { id: theirs.id } })).status === 'pending');

    const beat = await signed(mine.id, 'mallory-secret', 'POST', '/api/agent/heartbeat', { serverId: pool.id });
    check('a heartbeat for another server is refused', beat.status === 403, beat);

    const metrics = await signed(mine.id, 'mallory-secret', 'POST', `/api/agent/servers/${pool.id}/metrics`, { cpu: 1 });
    check('metrics for another server (by path) are refused', metrics.status === 403, metrics);

    // The real pool agent, and any agent about itself, still work.
    const own = await signed(pool.id, 'pool-secret', 'GET', `/api/agent/pending-actions?serverId=${pool.id}`);
    check('the pool agent still gets its own action', own.status === 200 && own.body?.action?.id === theirs.id, own);
    const ownResult = await signed(pool.id, 'pool-secret', 'POST', '/api/agent/action-result', { serverId: pool.id, actionId: theirs.id, status: 'completed', result: {} });
    check('the pool agent still reports its own result', ownResult.status === 200, ownResult);
    const mineOwn = await signed(mine.id, 'mallory-secret', 'GET', `/api/agent/pending-actions?serverId=${mine.id}`);
    check('another agent still polls for itself', mineOwn.status === 200 && mineOwn.body?.action === null, mineOwn);

    // ── Routes that act on an app, database or cron job by its own id ──
    const app = await db.deployment.create({ data: { name: 'theirs', userId: victim.id, serverId: pool.id, gitUrl: 'https://github.com/a/b', branch: 'main', status: 'deployed' } });
    const ex = await db.deploymentExecution.create({ data: { deploymentId: app.id, status: 'BUILDING' } });
    await db.deployment.update({ where: { id: app.id }, data: { activeExecutionId: ex.id } });
    const dbRow = await db.database.create({ data: { name: 'theirdb', engine: 'POSTGRES', version: '17', status: 'running', serverId: pool.id, userId: victim.id, containerName: 'symplax-db-theirdb', port: 5432, username: encrypt('u'), password: encrypt('p'), databaseName: 'app' } });
    const job = await db.cronJob.create({ data: { name: 'nightly', schedule: '0 0 * * *', command: 'true', deploymentId: app.id, serverId: pool.id, userId: victim.id } });
    const logsOf = () => db.deploymentLog.count({ where: { executionId: ex.id } });

    const fakeLog = await signed(mine.id, 'mallory-secret', 'POST', '/api/agent/deployment-logs', { deploymentId: app.id, message: 'injected' });
    check('a log line for another server\'s app is refused', fakeLog.status === 403 && (await logsOf()) === 0, fakeLog);
    const fakeEvent = await signed(mine.id, 'mallory-secret', 'POST', '/api/agent/deployment-event', { deploymentId: app.id, state: 'FAILED', message: 'x' });
    check('an event for another server\'s app is refused', fakeEvent.status === 403 && (await db.deployment.findUnique({ where: { id: app.id } })).status === 'deployed', fakeEvent);
    const fakeDb = await signed(mine.id, 'mallory-secret', 'POST', '/api/agent/database-log', { databaseId: dbRow.id, message: 'x', status: 'error' });
    check('a state for another server\'s database is refused', fakeDb.status === 403 && (await db.database.findUnique({ where: { id: dbRow.id } })).status === 'running', fakeDb);
    const fakeCron = await signed(mine.id, 'mallory-secret', 'POST', '/api/agent/cron-log', { jobId: job.id, status: 'success', output: 'x' });
    check('a run of another server\'s cron job is refused', fakeCron.status === 403 && (await db.cronJobRun.count({ where: { cronJobId: job.id } })) === 0, fakeCron);
    const action = await secretAction();
    const fakeActionLog = await signed(mine.id, 'mallory-secret', 'POST', '/api/agent/deployment-logs', { deploymentId: action.id, message: 'x' });
    check('a log line for another server\'s action is refused', fakeActionLog.status === 403, fakeActionLog);

    const realLog = await signed(pool.id, 'pool-secret', 'POST', '/api/agent/deployment-logs', { deploymentId: app.id, message: 'hello' });
    check('the app\'s own server still writes its log', realLog.status === 200 && (await logsOf()) === 1, realLog);
    const realDb = await signed(pool.id, 'pool-secret', 'POST', '/api/agent/database-log', { databaseId: dbRow.id, message: 'ok', status: 'running' });
    check('and its database state', realDb.status === 200, realDb);
    const realCron = await signed(pool.id, 'pool-secret', 'POST', '/api/agent/cron-log', { jobId: job.id, status: 'success', output: 'ok' });
    check('and its cron runs', realCron.status === 200 && (await db.cronJobRun.count({ where: { cronJobId: job.id } })) === 1, realCron);
    // A server given an action for the app (a build server builds apps that run elsewhere) may report on it.
    await db.serverAction.create({ data: { serverId: mine.id, type: 'app_local_build', status: 'running', payload: { appId: app.id } } });
    const builder = await signed(mine.id, 'mallory-secret', 'POST', '/api/agent/deployment-event', { deploymentId: app.id, state: 'FAILED', message: 'build failed' });
    check('a server building the app may report on it', builder.status === 200, builder);
    await db.cronJob.deleteMany({ where: { id: job.id } });
    await db.database.deleteMany({ where: { id: dbRow.id } });
    await db.deployment.deleteMany({ where: { id: app.id } });

    // A wrong signature is still refused as before.
    const forged = await signed(pool.id, 'mallory-secret', 'GET', `/api/agent/pending-actions?serverId=${pool.id}`);
    check('a signature made with the wrong secret is still refused', forged.status === 401, forged);
  } finally {
    await db.serverAction.deleteMany({ where: { serverId: { in: [mine.id, pool.id] } } }).catch(() => {});
    await db.server.deleteMany({ where: { id: { in: [mine.id, pool.id] } } }).catch(() => {});
    await db.user.deleteMany({ where: { id: { in: [mallory.id, victim.id] } } }).catch(() => {});
    server.close();
    console.log(`\n${passed} passed, ${failures.length} failed`);
    process.exit(failures.length ? 1 : 0);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
