/**
 * Creating an app with a database already linked.
 *
 * Linking after creating raced the build that creating starts: an AI assistant
 * deploying through the API created the app, linked the database a second later,
 * and the first build could run its release command without DATABASE_URL. Now the
 * create call takes the database, so the app is born with its address, and a
 * database still starting holds the build until it is up. Also covers
 * buildTimeKeys, which the create call used to drop without a word.
 *
 * Needs a THROWAWAY database; refuses unless its name contains "scratch".
 *
 *     DATABASE_URL=postgres://.../symplax_scratch npx tsx tests/create-with-database.test.ts
 */
import http from 'http';

const dbName = (process.env.DATABASE_URL || '').split('?')[0].split('/').pop() || '';
if (!dbName.includes('scratch')) {
  console.error(`refusing to run: the database "${dbName}" is not a scratch database, and this test deletes every row it touches`);
  process.exit(1);
}
process.env.JWT_SECRET ||= 'scratch-jwt-secret-for-create-db-tests';
process.env.ENCRYPTION_KEY ||= 'a'.repeat(64);
delete process.env.APP_URL; // no GitHub webhook registration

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
  const { encrypt: encryptCredential, decryptEnvVars } = await import('../src/services/encryption.service');
  const { encrypt: encryptServer } = await import('../src/lib/encryption');
  const { DeploymentService } = await import('../src/services/deployment.service');
  const { cacheDel } = await import('../src/lib/cache');

  // No real builds. Record each trigger and what the app's environment held at that moment.
  const triggers: { id: string; env: Record<string, string>; adopted?: string }[] = [];
  (DeploymentService as any).triggerDeployment = async (id: string, _t?: string, _by?: string, adopt?: string) => {
    const dep = await db.deployment.findUnique({ where: { id } });
    triggers.push({ id, env: decryptEnvVars(dep.envVars) as Record<string, string>, adopted: adopt });
  };

  const tables = ['apiKey', 'deploymentLog', 'deploymentExecution', 'deploymentDatabaseLink', 'deployment', 'notification', 'serverAction', 'database', 'teamMember', 'team', 'server', 'session', 'user'];
  const wipe = async () => { for (const t of tables) await db[t]?.deleteMany({}).catch(() => {}); };
  await wipe();
  const mk = (n: string) => db.user.create({ data: { email: `${n}@scratch.test`, password: 'x', name: n, emailVerified: true, plan: 'TEAM', subscriptionStatus: 'active', subscriptionEndsAt: new Date(Date.now() + 30 * 864e5) } });
  const alice = await mk('alice'), bob = await mk('bob');
  const mkServer = (name: string, ip: string, userId: string) => db.server.create({ data: { name, ipAddress: ip, userId, status: 'online', password: encryptServer('x'), agentSecret: encryptServer('y') } });
  const box = await mkServer('box', '10.7.0.1', alice.id), other = await mkServer('other', '10.7.0.2', alice.id), bobBox = await mkServer('bob-box', '10.7.0.3', bob.id);
  const mkDb = (name: string, serverId: string, userId: string, status = 'running', engine = 'POSTGRES') => db.database.create({ data: { name, engine, version: '16', status, serverId, userId, containerName: `c-${name}`, port: 5701, databaseName: 'app', username: encryptCredential('arrow'), password: encryptCredential('pw-' + name) } });
  const pg = await mkDb('pg', box.id, alice.id);

  const tok: any = {};
  for (const [n, u] of [['alice', alice], ['bob', bob]] as const) { tok[n] = generateToken({ userId: u.id, email: u.email }); await db.session.create({ data: { userId: u.id, token: tok[n] } }); }

  const app = express(); app.use(express.json());
  app.use('/api/deployments', require('../src/routes/deployment.routes').default);
  app.use('/api/databases', require('../src/routes/database.routes').default);
  const server = http.createServer(app); initSocket(server);
  await new Promise<void>((res) => server.listen(0, res));
  const port = (server.address() as any).port;
  const call = (who: string, method: string, path: string, body?: any) => new Promise<{ status: number; body: any }>((resolve) => {
    const data = body ? JSON.stringify(body) : undefined;
    const req = http.request({ port, path, method, headers: { Authorization: `Bearer ${tok[who]}`, 'Content-Type': 'application/json', ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => {
      let s = ''; res.on('data', (c) => (s += c)); res.on('end', () => { let b: any = s; try { b = JSON.parse(s); } catch { /* text */ } resolve({ status: res.statusCode || 0, body: b }); });
    });
    if (data) req.write(data); req.end();
  });
  const create = (who: string, extra: any) => call(who, 'POST', '/api/deployments', { gitUrl: 'https://github.com/acme/site.git', serverId: box.id, ...extra });

  // ── a running database on the same server ────────────────────────────
  const made = await create('alice', { name: 'site', databaseId: pg.id, envVars: { NEXT_PUBLIC_SITE_URL: 'https://site.symplax.app' }, buildTimeKeys: ['NEXT_PUBLIC_SITE_URL', 'NEXT_PUBLIC_SITE_URL'] });
  check('create an app with a database', made.status === 201, `${made.status} ${JSON.stringify(made.body).slice(0, 200)}`);
  const site = await db.deployment.findFirst({ where: { name: 'site' } });
  check('its first build already has DATABASE_URL, with the internal address', triggers.length === 1 && triggers[0].env.DATABASE_URL === 'postgresql://arrow:pw-pg@c-pg:5432/app', JSON.stringify(triggers[0]?.env.DATABASE_URL));
  check('the variables it was given are kept beside it', triggers[0]?.env.NEXT_PUBLIC_SITE_URL === 'https://site.symplax.app');
  check('it is recorded as linked, the way an import links', site?.linkedDatabaseId === pg.id && (await db.deploymentDatabaseLink.count({ where: { deploymentId: site.id, databaseId: pg.id } })) === 1);
  check('buildTimeKeys is saved, once each, instead of dropped', JSON.stringify(site?.buildTimeKeys) === '["NEXT_PUBLIC_SITE_URL"]', JSON.stringify(site?.buildTimeKeys));
  check('the response does not carry the database password', !JSON.stringify(made.body).includes('pw-pg'));

  // ── a database on another server gets the public address ─────────────
  const far = await mkDb('far', other.id, alice.id);
  const privateFar = await create('alice', { name: 'far-private', databaseId: far.id });
  check('with its public access off it is refused, and says why', privateFar.status === 409 && /public access is off/.test(privateFar.body.error), `${privateFar.status} ${JSON.stringify(privateFar.body)}`);
  await db.database.update({ where: { id: far.id }, data: { publicAccess: true } });
  await create('alice', { name: 'far-app', databaseId: far.id });
  check('a database on another server is reached by its public address', triggers.at(-1)?.env.DATABASE_URL === 'postgresql://arrow:pw-far@10.7.0.2:5701/app', JSON.stringify(triggers.at(-1)?.env.DATABASE_URL));

  // ── Redis and Valkey carry their password ────────────────────────────
  for (const engine of ['REDIS', 'VALKEY']) {
    const kv = await mkDb(`kv-${engine.toLowerCase()}`, box.id, alice.id, 'running', engine);
    await create('alice', { name: `kv-app-${engine.toLowerCase()}`, databaseId: kv.id });
    const url = triggers.at(-1)?.env.REDIS_URL;
    check(`${engine.toLowerCase()} is linked as REDIS_URL with its password, since it runs with --requirepass`, url === `redis://:pw-kv-${engine.toLowerCase()}@c-kv-${engine.toLowerCase()}:6379`, String(url));
  }

  // ── refusals ─────────────────────────────────────────────────────────
  const before = await db.deployment.count();
  const broken = await mkDb('broken', box.id, alice.id, 'error');
  const r1 = await create('alice', { name: 'x1', databaseId: broken.id });
  check('a database that failed to set up is refused, and says so', r1.status === 409 && /failed to set up/.test(r1.body.error), `${r1.status} ${JSON.stringify(r1.body)}`);
  const bobDb = await mkDb('bobs', bobBox.id, bob.id);
  const r2 = await create('alice', { name: 'x2', databaseId: bobDb.id });
  check('someone else\'s database is not found', r2.status === 404 && r2.body.error === 'Database not found');
  const r3 = await create('alice', { name: 'x3', databaseId: 'nope' });
  check('an unknown database is not found', r3.status === 404);
  const r4 = await create('alice', { name: 'x4', buildTimeKeys: ['OK', 'not a name; rm -rf'] });
  check('a build-time key that is not a variable name is refused', r4.status === 400, `${r4.status}`);
  check('and none of the refused calls created an app', (await db.deployment.count()) === before);
  check('nor started a build', triggers.length === 4);

  // ── no database: unchanged ───────────────────────────────────────────
  await create('alice', { name: 'plain' });
  const plain = await db.deployment.findFirst({ where: { name: 'plain' } });
  check('without a database, nothing is linked and the build starts at once', triggers.length === 5 && !plain.linkedDatabaseId && !triggers[4].env.DATABASE_URL && (await db.deploymentDatabaseLink.count({ where: { deploymentId: plain.id } })) === 0);

  // ── a database still starting holds the build ────────────────────────
  const fresh = await mkDb('fresh', box.id, alice.id, 'provisioning');
  const r5 = await create('alice', { name: 'waits', databaseId: fresh.id });
  const waits = await db.deployment.findFirst({ where: { name: 'waits' } });
  check('a database still starting: the app is created', r5.status === 201);
  await sleep(4000);
  check('but no build starts yet', triggers.length === 5);
  check('and the app says it is getting ready, with a line that explains', waits && (await db.deployment.findUnique({ where: { id: waits.id } })).status === 'PREPARING' && (await db.deploymentLog.count({ where: { message: { contains: 'postgres database' } } })) >= 1);
  await db.database.update({ where: { id: fresh.id }, data: { status: 'running' } });
  for (let i = 0; i < 30 && triggers.length === 5; i++) await sleep(200);
  check('once the database is up, the build starts, with its address', triggers.length === 6 && triggers[5].id === waits.id && triggers[5].env.DATABASE_URL === 'postgresql://arrow:pw-fresh@c-fresh:5432/app', JSON.stringify(triggers[5]));
  check('in the same execution the wait was logged under', !!triggers[5]?.adopted && triggers[5].adopted === (await db.deployment.findUnique({ where: { id: waits.id } })).activeExecutionId);

  // ── an API key needs databases:write to link ─────────────────────────
  const { createApiKey } = await import('../src/services/api-key.service');
  tok.appsOnly = (await createApiKey({ userId: alice.id, teamId: null, name: 'apps', scopes: ['apps:write'] as any, lifetimeDays: 30, via: 'settings' })).key;
  tok.both = (await createApiKey({ userId: alice.id, teamId: null, name: 'both', scopes: ['apps:write', 'databases:write'] as any, lifetimeDays: 30, via: 'settings' })).key;
  const viaKey = await create('appsOnly', { name: 'k1', databaseId: pg.id });
  check('a key with only apps:write cannot pull a database password into an app', viaKey.status === 403 && /databases:write/.test(viaKey.body.error) && !(await db.deployment.findFirst({ where: { name: 'k1' } })), `${viaKey.status} ${JSON.stringify(viaKey.body)}`);
  check('it can still create an app with no database', (await create('appsOnly', { name: 'k2' })).status === 201);
  check('a key with databases:write as well can link one', (await create('both', { name: 'k3', databaseId: pg.id })).status === 201 && triggers.at(-1)?.env.DATABASE_URL?.includes('c-pg'));

  // ── linking from the database page still works the same ──────────────
  const later = await mkDb('later', box.id, alice.id);
  const linked = await call('alice', 'POST', `/api/databases/${later.id}/link-app`, { deploymentId: plain.id });
  const plainEnv = decryptEnvVars((await db.deployment.findUnique({ where: { id: plain.id } })).envVars) as Record<string, string>;
  check('linking an existing app gives the same address as before', linked.status === 200 && linked.body.envKey === 'DATABASE_URL' && plainEnv.DATABASE_URL === 'postgresql://arrow:pw-later@c-later:5432/app', `${linked.status} ${plainEnv.DATABASE_URL}`);

  const listed = await call('alice', 'GET', `/api/databases/${later.id}/linked-apps`);
  check('an app linked by the internal address shows under Linked Apps', listed.status === 200 && listed.body.apps?.some((a: any) => a.id === plain.id), JSON.stringify(listed.body));
  check('and has nothing wrong with it', listed.body.apps?.find((a: any) => a.id === plain.id)?.problem === null, JSON.stringify(listed.body));

  // ── an app holding an address it cannot reach is called out ──────────
  const { encryptEnvVars } = await import('../src/services/encryption.service');
  const setUrl = (url: string) => db.deployment.update({ where: { id: plain.id }, data: { envVars: encryptEnvVars({ DATABASE_URL: url }) } });
  const problemOf = async (id: string, appId: string) => {
    await cacheDel(`db-linked:${alice.id}:${id}`);
    const r = await call('alice', 'GET', `/api/databases/${id}/linked-apps`);
    return r.body.apps?.find((a: any) => a.id === appId);
  };
  await setUrl('postgresql://arrow:pw-later@10.7.0.1:5701/app');
  check('same server on the public address is flagged, the mistake that timed out', (await problemOf(later.id, plain.id))?.problem === 'wrong-address');
  await setUrl('postgresql://arrow:pw-later@c-later:5432/app?sslmode=disable');
  const withOption = await problemOf(later.id, plain.id);
  check('an address with ?sslmode=disable added still counts as linked', withOption?.problem === null, JSON.stringify(withOption));

  const fixed = await call('alice', 'POST', `/api/databases/${later.id}/link-app`, { deploymentId: plain.id });
  check('linking again writes the address that works', fixed.status === 200);

  const onOther = await db.deployment.findFirst({ where: { name: 'far-app' } });
  check('another server over public access is fine', (await problemOf(far.id, onOther.id))?.problem === null);
  await db.database.update({ where: { id: far.id }, data: { publicAccess: false } });
  check('and is flagged once public access is off', (await problemOf(far.id, onOther.id))?.problem === 'public-access-off');
  const relink = await call('alice', 'POST', `/api/databases/${far.id}/link-app`, { deploymentId: plain.id });
  check('linking across servers with public access off is refused', relink.status === 409 && /public access is off/.test(relink.body.error), `${relink.status} ${JSON.stringify(relink.body)}`);
  const refusedEnv = decryptEnvVars((await db.deployment.findUnique({ where: { id: plain.id } })).envVars) as Record<string, string>;
  check('and leaves the app as it was', refusedEnv.DATABASE_URL === 'postgresql://arrow:pw-later@c-later:5432/app', refusedEnv.DATABASE_URL);

  server.close();
  await sleep(200);
  await wipe();
  await prisma.$disconnect();
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
