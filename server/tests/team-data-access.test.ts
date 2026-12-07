/**
 * Who in a team may open the data in a database, and add servers to the team.
 *
 * A VIEWER is read-only: they see that a database exists, its status, logs and backup
 * list, but not the data in it. Until now every route behind the console helper let any
 * member in, so a viewer could read every row and run DELETE, UPDATE or DROP; download a
 * full backup; and read a Redis password through the variables page. A viewer could also
 * add a server to the team. Real routers on a real Postgres; a fake agent answers the
 * actions a developer's queries queue, so nothing waits on a real server.
 *
 * Needs a THROWAWAY database; refuses unless its name contains "scratch".
 *
 *     DATABASE_URL=postgres://.../symplax_scratch npx tsx tests/team-data-access.test.ts
 */
import http from 'http';

const dbName = (process.env.DATABASE_URL || '').split('?')[0].split('/').pop() || '';
if (!dbName.includes('scratch')) {
  console.error(`refusing to run: the database "${dbName}" is not a scratch database, and this test deletes every row it touches`);
  process.exit(1);
}
process.env.JWT_SECRET ||= 'scratch-jwt-secret-for-team-data-tests';
process.env.ENCRYPTION_KEY ||= 'a'.repeat(64);

let passed = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const express = (await import('express')).default;
  const { prisma } = await import('../src/lib/prisma');
  const db = prisma as any;
  const { generateToken } = await import('../src/lib/jwt');
  const { initSocket } = await import('../src/lib/socket');
  const { encrypt: encryptCredential } = await import('../src/services/encryption.service');
  const { encrypt: encryptServer } = await import('../src/lib/encryption');

  for (const t of ['serverAction', 'databaseBackup', 'database', 'teamMember', 'team', 'server', 'session', 'user']) await db[t].deleteMany({});
  const mk = (n: string) => db.user.create({ data: { email: `${n}@scratch.test`, password: 'x', name: n, emailVerified: true, plan: 'TEAM', subscriptionStatus: 'active', subscriptionEndsAt: new Date(Date.now() + 30 * 864e5) } });
  const u: any = {};
  for (const n of ['alice', 'dave', 'erin', 'frank', 'bob']) u[n] = await mk(n);
  const team = await db.team.create({ data: { name: 'Acme', slug: 'acme-data', ownerId: u.alice.id } });
  const mem: any = {};
  for (const [n, r] of [['dave', 'ADMIN'], ['erin', 'DEVELOPER'], ['frank', 'VIEWER']]) mem[n] = await db.teamMember.create({ data: { teamId: team.id, userId: u[n].id, role: r } });
  const box = await db.server.create({ data: { name: 'team-box', ipAddress: '10.6.0.1', userId: u.alice.id, teamId: team.id, status: 'online', password: encryptServer('x'), agentSecret: encryptServer('y') } });
  const mkDb = (name: string, engine: string, port: number) => db.database.create({ data: { name, engine, version: '1', status: 'running', serverId: box.id, userId: u.alice.id, containerName: `c-${name}`, port, databaseName: 'app', username: encryptCredential('u'), password: encryptCredential('REDISPASS-' + name) } });
  const pg = await mkDb('pg', 'POSTGRES', 5601), redis = await mkDb('cache', 'REDIS', 5602), mongo = await mkDb('docs', 'MONGODB', 5603), ch = await mkDb('olap', 'CLICKHOUSE', 5604), my = await mkDb('mysql', 'MYSQL', 5605);
  const backup = await db.databaseBackup.create({ data: { databaseId: pg.id, serverId: box.id, engine: 'POSTGRES', status: 'completed', bucketName: 'b', s3Key: 'k', size: '1' } });

  const tok: any = {};
  for (const n of Object.keys(u)) { tok[n] = generateToken({ userId: u[n].id, email: u[n].email }); await db.session.create({ data: { userId: u[n].id, token: tok[n] } }); }

  // A fake agent: answers every queued action at once. CONFIG GET * returns the password.
  let stop = false;
  (async () => {
    while (!stop) {
      const pending = await db.serverAction.findMany({ where: { status: 'pending' } });
      for (const a of pending) {
        const isConfig = a.type === 'redis_command' && JSON.stringify(a.payload).includes('CONFIG');
        const result = isConfig ? { raw: `requirepass\n${a.payload.password}\nmaxmemory\n0` } : { rows: [], fields: [], raw: '', tables: [], keys: [], collections: [] };
        await db.serverAction.update({ where: { id: a.id }, data: { status: 'completed', result } }).catch(() => {});
      }
      await sleep(80);
    }
  })();

  const app = express(); app.use(express.json());
  const r = (p: string) => require(`../src/routes/${p}`).default;
  app.use('/api/databases', r('database.routes'));
  app.use('/api/servers', r('server.routes'));
  app.use('/api/teams', r('team.routes'));
  const server = http.createServer(app); initSocket(server);
  await new Promise<void>((res) => server.listen(0, res));
  const port = (server.address() as any).port;
  const call = (who: string, method: string, path: string, body?: any, headers: Record<string, string> = {}) => new Promise<{ status: number; body: any }>((resolve) => {
    const data = body ? JSON.stringify(body) : undefined;
    const req = http.request({ port, path, method, headers: { Authorization: `Bearer ${tok[who]}`, 'Content-Type': 'application/json', ...headers, ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => {
      let s = ''; res.on('data', (c) => (s += c)); res.on('end', () => { let b: any = s; try { b = JSON.parse(s); } catch { /* text */ } resolve({ status: res.statusCode || 0, body: b }); });
    });
    if (data) req.write(data); req.end();
  });

  // Every route that touches the data in a database.
  const dataRoutes: [string, string, any?][] = [
    ['POST', `/api/databases/${pg.id}/query`, { query: 'SELECT 1' }],
    ['POST', `/api/databases/${pg.id}/query`, { query: 'DELETE FROM users', force: true }],
    ['GET', `/api/databases/${pg.id}/postgres/tables`],
    ['GET', `/api/databases/${pg.id}/postgres/schema/users`],
    ['POST', `/api/databases/${redis.id}/redis/command`, { command: 'GET k' }],
    ['GET', `/api/databases/${redis.id}/redis/keys`],
    ['GET', `/api/databases/${redis.id}/variables`],
    ['GET', `/api/databases/${my.id}/mysql/tables`],
    ['POST', `/api/databases/${my.id}/mysql/query`, { query: 'SELECT 1' }],
    ['POST', `/api/databases/${ch.id}/clickhouse/query`, { query: 'SELECT 1' }],
    ['GET', `/api/databases/${ch.id}/clickhouse/tables`],
    ['GET', `/api/databases/${mongo.id}/mongo/collections`],
    ['POST', `/api/databases/${mongo.id}/mongo/admin`, { command: { ping: 1 } }],
    ['POST', `/api/databases/${mongo.id}/mongo/document`, { collection: 'c', document: { a: 1 } }],
    ['DELETE', `/api/databases/${mongo.id}/mongo/collection/c`],
  ];
  dataRoutes.push(['GET', `/api/databases/${pg.id}/backups/${backup.id}/download`]);

  // ── a viewer ─────────────────────────────────────────────────────────
  const viewerDetail = await call('frank', 'GET', `/api/databases/${pg.id}`);
  check('a viewer still sees the database itself', viewerDetail.status === 200 && viewerDetail.body.database.name === 'pg');
  check('and is told they cannot open its data, so the page hides those tabs', viewerDetail.body.database.canOpenData === false, JSON.stringify(viewerDetail.body.database?.canOpenData));
  const viewerResults = [];
  for (const [m, p, b] of dataRoutes) viewerResults.push([m, p, (await call('frank', m, p, b)).status]);
  check('every route that reads or changes data refuses a viewer', viewerResults.every(([, , st]) => st === 404), viewerResults.filter(([, , st]) => st !== 404).map((x) => x.join(' ')).join('; '));
  check('and nothing was sent to the server on a viewer\'s behalf', (await db.serverAction.count()) === 0);
  check('a viewer can still read the database\'s logs and backup list', (await call('frank', 'GET', `/api/databases/${pg.id}/backups`)).status === 200);
  check('an outsider gets nothing at all', (await call('bob', 'GET', `/api/databases/${pg.id}`)).status === 404 && (await call('bob', 'POST', `/api/databases/${pg.id}/query`, { query: 'SELECT 1' })).status === 404);

  // ── a developer ──────────────────────────────────────────────────────
  check('a developer can open the data', (await call('erin', 'GET', `/api/databases/${pg.id}`)).body.database.canOpenData === true);
  const devQuery = await call('erin', 'POST', `/api/databases/${pg.id}/query`, { query: 'SELECT 1' });
  check('and run a query: it reaches the server', devQuery.status !== 404 && (await db.serverAction.count({ where: { serverId: box.id } })) >= 1, `${devQuery.status} ${JSON.stringify(devQuery.body).slice(0, 120)}`);
  const devVars = await call('erin', 'GET', `/api/databases/${redis.id}/variables`);
  check('a developer sees Redis settings, but not the password among them', devVars.status === 200 && devVars.body.variables.find((v: any) => v.key === 'requirepass')?.value === '••••••••' && !JSON.stringify(devVars.body).includes('REDISPASS'), JSON.stringify(devVars.body).slice(0, 200));
  check('other settings are shown as they are', devVars.body.variables?.find((v: any) => v.key === 'maxmemory')?.value === '0');
  const adminVars = await call('dave', 'GET', `/api/databases/${redis.id}/variables`);
  check('an admin, who may see database passwords, sees it there too', adminVars.status === 200 && adminVars.body.variables.find((v: any) => v.key === 'requirepass')?.value === 'REDISPASS-cache', `${adminVars.status} ${JSON.stringify(adminVars.body).slice(0, 200)}`);

  // ── standing changes take effect at once, cache or not ───────────────
  await call('erin', 'GET', `/api/databases/${pg.id}`); // warm the 30s cache
  await call('alice', 'PATCH', `/api/teams/${team.id}/members/${mem.erin.id}`, { role: 'VIEWER' });
  const demoted = await call('erin', 'GET', `/api/databases/${pg.id}`);
  check('demote a developer to viewer and the page knows on the very next load, despite the cache', demoted.body.database?.canOpenData === false);
  check('and the console refuses them at once', (await call('erin', 'POST', `/api/databases/${pg.id}/query`, { query: 'SELECT 1' })).status === 404);

  // ── the dead status route ────────────────────────────────────────────
  const status = await call('alice', 'POST', `/api/databases/${pg.id}/status`, { status: 'pwned' });
  check('the old status route, which let any member set any status, is gone', status.status === 404 && (await db.database.findUnique({ where: { id: pg.id } })).status === 'running');

  // ── adding a server to the team ──────────────────────────────────────
  const serverBody = { name: 'new-box', ipAddress: '127.0.0.1', port: 1, username: 'root', authMethod: 'password', password: 'x' };
  const viewerAdd = await call('frank', 'POST', '/api/servers', serverBody, { 'x-team-id': team.id });
  check('a viewer cannot add a server to the team, and is told why', viewerAdd.status === 403 && /Viewers cannot add servers/.test(viewerAdd.body.error), `${viewerAdd.status} ${JSON.stringify(viewerAdd.body)}`);
  check('and no server was created', (await db.server.count({ where: { name: 'new-box' } })) === 0);
  const outsiderAdd = await call('bob', 'POST', '/api/servers', serverBody, { 'x-team-id': team.id });
  check('someone outside the team is refused, not quietly given a personal server', outsiderAdd.status === 404 && (await db.server.count({ where: { name: 'new-box' } })) === 0, `${outsiderAdd.status}`);
  // The address is not a real server, so setting it up fails after the team check; what
  // matters here is that an admin is let through it, where a viewer was stopped.
  const adminAdd = await call('dave', 'POST', '/api/servers', serverBody, { 'x-team-id': team.id });
  check('an admin gets past the team check', adminAdd.status !== 403 && !(adminAdd.status === 404 && /Team not found/.test(adminAdd.body?.error ?? '')), `${adminAdd.status} ${JSON.stringify(adminAdd.body).slice(0, 150)}`);
  await call('alice', 'PATCH', `/api/teams/${team.id}/members/${mem.erin.id}`, { role: 'DEVELOPER' }); // she was demoted above
  const devAdd = await call('erin', 'POST', '/api/servers', serverBody, { 'x-team-id': team.id });
  check('so does a developer, as for creating apps and databases', devAdd.status !== 403 && !(devAdd.status === 404 && /Team not found/.test(devAdd.body?.error ?? '')), `${devAdd.status} ${JSON.stringify(devAdd.body).slice(0, 120)}`);

  stop = true;
  server.close();
  await sleep(200);
  for (const t of ['serverAction', 'databaseBackup', 'database', 'teamMember', 'team', 'server', 'session', 'user']) await db[t].deleteMany({}).catch(() => {});
  await prisma.$disconnect();
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
