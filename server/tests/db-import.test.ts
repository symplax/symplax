/**
 * Importing a database from elsewhere: the API around the agent's copy.
 *
 * The agent is played here, signing its requests the way a real one does, so the
 * routes, the job rows and the agent's answers are all real. The copy itself is
 * exercised on real Docker by tests/run_db_import_tests.py.
 *
 * Needs a THROWAWAY database; refuses unless its name contains "scratch".
 *
 *     DATABASE_URL=postgres://.../symplax_scratch npx tsx tests/db-import.test.ts
 */
import http from 'http';
import crypto from 'crypto';

const dbName = (process.env.DATABASE_URL || '').split('?')[0].split('/').pop() || '';
if (!dbName.includes('scratch')) {
  console.error(`refusing to run: the database "${dbName}" is not a scratch database, and this test deletes every row it touches`);
  process.exit(1);
}
process.env.JWT_SECRET ||= 'scratch-jwt-secret-for-import-tests';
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
  const { generateToken } = await import('../src/lib/jwt');
  const { encrypt } = await import('../src/services/encryption.service');

  const tables = ['auditLog', 'serverActionLog', 'serverAction', 'database', 'session', 'server', 'user'];
  for (const t of tables) await db[t].deleteMany({}).catch(() => {});
  const mk = (n: string) => db.user.create({ data: { email: `${n}@scratch.test`, password: 'x', name: n, emailVerified: true, plan: 'PRO', subscriptionStatus: 'active' } });
  const ada = await mk('ada'), bob = await mk('bob');
  const box = await db.server.create({ data: { name: 'box', ipAddress: '10.12.0.1', userId: ada.id, status: 'online', agentVersion: '2.1.54', password: encrypt('x'), agentSecret: encrypt('agent-secret') } });
  const pg = await db.database.create({ data: { name: 'shopdb', engine: 'POSTGRES', version: '17', status: 'running', serverId: box.id, userId: ada.id, containerName: 'symplax-db-shopdb-ab12', port: 5432, username: encrypt('u'), password: encrypt('newpass'), databaseName: 'app' } });
  const tok: Record<string, string> = {};
  for (const u of [ada, bob]) { tok[u.id] = generateToken({ userId: u.id, email: u.email }); await db.session.create({ data: { userId: u.id, token: tok[u.id] } }); }

  const app = express();
  app.use(express.json({ limit: '5mb', verify: (req: any, _res, buf) => { req.rawBody = buf; } }));
  app.use('/api/databases', require('../src/routes/database.routes').default);
  app.use('/api/agent', require('../src/routes/agent.routes').default);
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, r));
  const port = (server.address() as any).port;

  const request = (method: string, path: string, body: unknown, headers: Record<string, string>) => new Promise<{ status: number; body: any }>((resolve) => {
    const data = body === undefined ? '' : JSON.stringify(body);
    const req = http.request({ port, path, method, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), ...headers } }, (res) => {
      let s = ''; res.on('data', (c) => (s += c)); res.on('end', () => { let b: any = s; try { b = JSON.parse(s); } catch { /* text */ } resolve({ status: res.statusCode || 0, body: b }); });
    });
    req.end(data);
  });
  const call = (u: any, method: string, path: string, body?: unknown) => request(method, path, body, { Authorization: `Bearer ${tok[u.id]}` });
  // The agent, signing as a real one does.
  const agent = (path: string, body: any) => {
    const raw = JSON.stringify(body);
    const ts = String(Date.now());
    const msg = `POST\n${path.replace(/^\/api/, '')}\n${ts}\n${crypto.createHash('sha256').update(raw).digest('hex')}`;
    return request('POST', path, body, { 'X-Server-ID': box.id, 'X-Timestamp': ts, 'X-Signature': crypto.createHmac('sha256', 'agent-secret').update(msg).digest('hex') });
  };
  // Answer the next action of a type the way the agent would, once it appears.
  const answerNext = (type: string, answer: (a: any) => Promise<void>) => (async () => {
    for (let i = 0; i < 100; i++) {
      const a = await db.serverAction.findFirst({ where: { type, status: 'pending' } });
      if (a) { await db.serverAction.update({ where: { id: a.id }, data: { status: 'running' } }); return answer(a); }
      await new Promise((r) => setTimeout(r, 100));
    }
  })();

  const SOURCE = 'postgresql://railway:old%20p%40ss@roundhouse.proxy.rlwy.net:41234/railway';
  const url = (p = '') => `/api/databases/${pg.id}/import${p}`;

  // ── refused before anything reaches the server ───────────────────────
  check('an address for another engine is refused, showing what one looks like', /postgresql:\/\/user:password@host/.test((await call(ada, 'POST', url('/check'), { url: 'mysql://a:b@h/d' })).body.error));
  check('so is no address at all', (await call(ada, 'POST', url('/check'), {})).status === 400);
  check('someone without the database gets nothing', (await call(bob, 'POST', url('/check'), { url: SOURCE })).status === 404);
  await db.server.update({ where: { id: box.id }, data: { agentVersion: '2.1.53' } });
  check('an agent older than 2.1.54 is asked to update first', /agent 2\.1\.54/.test((await call(ada, 'POST', url('/check'), { url: SOURCE })).body.error));
  await db.server.update({ where: { id: box.id }, data: { agentVersion: '2.1.54' } });
  await db.database.update({ where: { id: pg.id }, data: { status: 'stopped' } });
  check('a stopped database is asked to start first: the copy runs inside it', (await call(ada, 'POST', url('/check'), { url: SOURCE })).status === 409);
  await db.database.update({ where: { id: pg.id }, data: { status: 'running' } });
  check('none of that left a job for the agent', (await db.serverAction.count()) === 0);

  // ── the check ────────────────────────────────────────────────────────
  let sent: any = null;
  const probe = { engine: 'POSTGRES', version: '16.4', sizeBytes: 81920, tables: { 'public.users': 1500 }, targetTables: {} };
  const answered = answerNext('db_migrate_probe', async (a) => { sent = a.payload; await agent('/api/agent/action-result', { serverId: box.id, actionId: a.id, status: 'completed', result: probe }); });
  const checked = await call(ada, 'POST', url('/check'), { url: SOURCE });
  await answered;
  check('the check asks the agent and returns what it found, with the host and never the password', checked.status === 200 && checked.body.version === '16.4' && checked.body.host === 'roundhouse.proxy.rlwy.net:41234' && !JSON.stringify(checked.body).includes('p%40ss'), JSON.stringify(checked.body));
  check('the agent got the address and the new database\'s details', sent?.sourceUrl === SOURCE && sent?.containerName === 'symplax-db-shopdb-ab12' && sent?.username === 'u' && sent?.password === 'newpass');
  const probeRow = await db.serverAction.findFirst({ where: { type: 'db_migrate_probe' } });
  check('once the agent answered, the address and passwords are wiped from the job', !JSON.stringify(probeRow.payload).includes('rlwy') && !JSON.stringify(probeRow.payload).includes('newpass'), JSON.stringify(probeRow.payload));

  const failing = answerNext('db_migrate_probe', async (a) => { await agent('/api/agent/action-result', { serverId: box.id, actionId: a.id, status: 'failed', result: { message: 'password authentication failed for user "railway"' } }); });
  const bad = await call(ada, 'POST', url('/check'), { url: SOURCE });
  await failing;
  check('a check that fails says why, in the agent\'s words', bad.status === 400 && /password authentication failed/.test(bad.body.error), JSON.stringify(bad.body));

  // ── the copy ─────────────────────────────────────────────────────────
  const started = await call(ada, 'POST', url(), { url: SOURCE });
  check('the copy starts and hands back a job to follow', started.status === 200 && !!started.body.actionId);
  check('a second copy into the same database is refused while one runs', (await call(ada, 'POST', url(), { url: SOURCE })).status === 409);
  const job = started.body.actionId;
  await agent('/api/agent/deployment-logs', { deploymentId: job, message: 'Copying with pg_dump into psql' });
  await agent('/api/agent/deployment-logs', { deploymentId: job, message: 'Copying public.users' });
  let status = await call(ada, 'GET', url(`/${job}`));
  check('while it runs, the log shows what it is doing', status.body.status === 'running' && JSON.stringify(status.body.log) === JSON.stringify(['Copying with pg_dump into psql', 'Copying public.users']), JSON.stringify(status.body));
  check('and someone else cannot follow it', (await call(bob, 'GET', url(`/${job}`))).status === 404);
  await agent('/api/agent/action-result', { serverId: box.id, actionId: job, status: 'completed', result: { source: { 'public.users': 1500 }, target: { 'public.users': 1500 }, problems: [], problemCount: 0, seconds: 12 } });
  status = await call(ada, 'GET', url(`/${job}`));
  check('when it ends, the counts on both sides come back', status.body.status === 'completed' && status.body.result.target['public.users'] === 1500 && status.body.log.length === 2);
  const copyRow = await db.serverAction.findUnique({ where: { id: job } });
  check('and the address is wiped from the job', !JSON.stringify(copyRow.payload).includes('rlwy'));
  const audits = await db.auditLog.findMany({ where: { action: 'database_import_started' } });
  check('starting it is audited by host, without the password', audits.length === 1 && /roundhouse\.proxy\.rlwy\.net:41234/.test(audits[0].message) && !/p%40ss|old p@ss/.test(JSON.stringify(audits)));
  check('a new copy can start once the last one ended', (await call(ada, 'POST', url(), { url: SOURCE })).status === 200);

  const { scopeForRequest } = await import('../src/lib/api-key-routes');
  check('API keys cannot import: it is the dashboard\'s for now', scopeForRequest('POST', `/api/databases/x/import`) === null && scopeForRequest('POST', `/api/databases/x/import/check`) === null);

  server.close();
  console.log(`\n${passed} passed, ${failures.length} failed`);
  await prisma.$disconnect();
  process.exit(failures.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
