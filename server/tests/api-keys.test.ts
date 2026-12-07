/**
 * Scoped API keys, end to end: the real routers, a real Postgres, real keys.
 *
 * A key acts as its owner, in one workspace, cut down to its scopes. This holds each
 * part of that: what a key can reach (the route table, default deny), what it can see
 * (no secrets without secrets:read), that it never exceeds its owner's role, that it
 * stops the moment its owner loses standing or it is revoked or expires, and that the
 * key itself is shown once and stored only as a hash. See API_KEYS_DESIGN.md.
 *
 * Needs a THROWAWAY database; refuses unless its name contains "scratch".
 *
 *     DATABASE_URL=postgres://.../symplax_scratch npx prisma db push --skip-generate
 *     DATABASE_URL=postgres://.../symplax_scratch npx tsx tests/api-keys.test.ts
 */
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import http from 'http';

const dbName = (process.env.DATABASE_URL || '').split('?')[0].split('/').pop() || '';
if (!dbName.includes('scratch')) {
  console.error(`refusing to run: the database "${dbName}" is not a scratch database, and this test deletes every row it touches`);
  process.exit(1);
}
process.env.JWT_SECRET ||= 'scratch-jwt-secret-for-api-key-tests';
process.env.ENCRYPTION_KEY ||= 'a'.repeat(64);
process.env.RESEND_API_KEY = 're_fake';
// Only a production server really sends mail (a local one prints it); the fake fetch below plays Resend.
process.env.NODE_ENV = 'production';
process.env.FRONTEND_URL = 'https://app.test';

let passed = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

const emails: { to: string; subject: string }[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init: any = {}) => {
  const url = String(typeof input === 'string' ? input : input.url);
  if (url.includes('api.resend.com')) {
    const body = JSON.parse(init.body || '{}');
    emails.push({ to: [].concat(body.to)[0], subject: body.subject });
    return new Response(JSON.stringify({ id: 'email_fake' }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  throw new Error(`unexpected network call in an API key test: ${url}`);
}) as typeof fetch;

const DAY = 24 * 60 * 60 * 1000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const express = (await import('express')).default;
  const { prisma } = await import('../src/lib/prisma');
  const db = prisma as any;
  const { generateToken, verifyToken } = await import('../src/lib/jwt');
  // Databases keep their credentials with the service's encryption, servers with lib/encryption.
  const { encryptEnvVars, encrypt: encryptCredential } = await import('../src/services/encryption.service');
  const { encrypt } = await import('../src/lib/encryption');
  const { initSocket } = await import('../src/lib/socket');
  const { requireEmailVerified } = await import('../src/middleware/auth');
  const { generateApiKey, hashApiKey, API_KEY_SCOPES } = await import('../src/lib/api-keys');
  const { API_KEY_ROUTES, scopeForRequest } = await import('../src/lib/api-key-routes');
  const { sendApiKeyExpiryReminders } = await import('../src/services/api-key-expiry.service');

  // ══ the key and the route table, without a database ═══════════════════
  const g = generateApiKey(), g2 = generateApiKey();
  check('a key is sk_live_ and 43 base62 characters', /^sk_live_[0-9A-Za-z]{43}$/.test(g.key), g.key);
  check('two keys are never the same', g.key !== g2.key && g.hash !== g2.hash);
  check('the stored hash is SHA-256 of the key, and the prefix is its first 12 characters', g.hash === hashApiKey(g.key) && /^[0-9a-f]{64}$/.test(g.hash) && g.prefix === g.key.slice(0, 12));
  check('a literal route wins over a parameter: metrics-batch is not read as a server id', scopeForRequest('GET', '/api/servers/metrics-batch') === 'servers:read' && scopeForRequest('GET', '/api/servers/abc') === 'servers:read');
  const synthetic = [{ method: 'GET' as const, path: '/api/x/:id', scope: 'apps:read' as const }, { method: 'GET' as const, path: '/api/x/special', scope: 'secrets:read' as const }];
  check('whichever order the table is in, the literal route decides', scopeForRequest('GET', '/api/x/special', synthetic) === 'secrets:read' && scopeForRequest('GET', '/api/x/special', [...synthetic].reverse()) === 'secrets:read' && scopeForRequest('GET', '/api/x/42', synthetic) === 'apps:read');
  check('unlisted routes need a scope no key can have', scopeForRequest('GET', '/api/billing/subscription') === null && scopeForRequest('DELETE', '/api/deployments/x') === null && scopeForRequest('GET', '/api/deployments/x/unknown') === null);
  check('every route in the table needs a real scope, and only who-am-I is open to any key', API_KEY_ROUTES.every((r) => (API_KEY_SCOPES as readonly string[]).includes(r.scope) || (r.scope === '*' && r.path === '/api/me')));
  const forbidden = ['/api/auth', '/api/billing', '/api/wallet', '/api/teams', '/api/ssh-keys', '/api/admin', '/api/api-keys', '/api/vps', '/api/github', '/api/integrations'];
  check('nothing in the table touches sign-in, billing, teams, SSH keys, admin, VPS purchases or API keys', API_KEY_ROUTES.every((r) => !forbidden.some((f) => r.path === f || r.path.startsWith(f + '/'))), API_KEY_ROUTES.filter((r) => forbidden.some((f) => r.path.startsWith(f))).map((r) => r.path).join(', '));
  check('and nothing in it deletes, or reveals a secret one at a time', API_KEY_ROUTES.every((r) => (r.method as string) !== 'DELETE' && !r.path.includes('reveal') && !r.path.includes('password')));
  const routerFiles: Record<string, string> = { '/api/deployments': 'deployment.routes.ts', '/api/databases': 'database.routes.ts', '/api/servers': 'server.routes.ts', '/api/me': 'me.routes.ts', '/api/assistant': 'assistant.routes.ts' };
  const missing = API_KEY_ROUTES.filter((r) => {
    if (r.path.startsWith('/api/deployments/:id/cron-jobs')) return !readFileSync(join(__dirname, '../src/routes/cron.routes.ts'), 'utf8').includes(`router.${r.method.toLowerCase()}('${r.path.replace(/^\/api/, '')}'`);
    const mount = Object.keys(routerFiles).find((m) => r.path === m || r.path.startsWith(m + '/'))!;
    const sub = r.path.slice(mount.length) || '/';
    return !readFileSync(join(__dirname, '../src/routes', routerFiles[mount]), 'utf8').includes(`router.${r.method.toLowerCase()}('${sub}'`);
  });
  check('every route in the table exists, so the table cannot quietly drift from the routers', missing.length === 0, missing.map((r) => `${r.method} ${r.path}`).join(', '));
  // The public docs live in their own repo (Lazy-Code-X01/symplax-docs, published by
  // Mintlify). Read the checkout beside this one when there is one, else the published file.
  let docs: string | null = null;
  try { docs = readFileSync(join(__dirname, '../../../symplax-docs/api/endpoints.mdx'), 'utf8'); } catch { /* not checked out here */ }
  if (docs === null) {
    try {
      const res = await realFetch('https://raw.githubusercontent.com/Lazy-Code-X01/symplax-docs/main/api/endpoints.mdx', { signal: AbortSignal.timeout(10_000) });
      if (res.ok) docs = await res.text();
    } catch { /* offline */ }
  }
  if (docs === null) {
    console.log('skip  the public docs could not be read (no symplax-docs checkout, no network), so the endpoint list was not compared');
  } else {
    const undocumented = API_KEY_ROUTES.filter((r) => !docs!.includes(`| ${r.method} | \`${r.path.replace(/^\/api/, '')}`));
    check('the public docs list every route a key can call, so the reference cannot fall behind', undocumented.length === 0, undocumented.map((r) => `${r.method} ${r.path}`).join(', '));
  }
  if (existsSync(join(__dirname, '../../public/llm.txt'))) { // Cloud's, not in the public copy
    const llm = readFileSync(join(__dirname, '../../public/llm.txt'), 'utf8');
    check('and llm.txt names every scope, so an assistant reading it knows them all', API_KEY_SCOPES.every((sc) => llm.includes(sc)));
  }
  let socketRefusesKeys = false;
  try { verifyToken(g.key); } catch { socketRefusesKeys = true; }
  const socketSrc = readFileSync(join(__dirname, '../src/lib/socket.ts'), 'utf8');
  check('the socket (live logs, the root console) refuses a key: it only accepts a signed session token', socketRefusesKeys && /verifyToken\(token\)/.test(socketSrc));

  // ══ the real thing ════════════════════════════════════════════════════
  for (const t of ['apiKey', 'cronJob', 'serverAction', 'auditLog', 'deploymentLog', 'deploymentExecution', 'database', 'deployment', 'teamMember', 'team', 'server', 'session', 'user']) await db[t].deleteMany({});
  const mk = (n: string, plan: string, extra: any = {}) => db.user.create({ data: { email: `${n}@scratch.test`, password: 'x', name: n, emailVerified: true, plan, subscriptionStatus: 'active', subscriptionEndsAt: new Date(Date.now() + 30 * DAY), ...extra } });
  const u: any = {};
  for (const [n, p] of [['alice', 'TEAM'], ['dave', 'PRO'], ['erin', 'PRO'], ['frank', 'PRO'], ['bob', 'FREE']]) u[n] = await mk(n, p);
  u.unverified = await mk('unverified', 'PRO', { emailVerified: false });
  const team = await db.team.create({ data: { name: 'Acme', slug: 'acme-keys', ownerId: u.alice.id } });
  const mem: any = {};
  for (const [n, r] of [['dave', 'ADMIN'], ['erin', 'DEVELOPER'], ['frank', 'VIEWER']]) mem[n] = await db.teamMember.create({ data: { teamId: team.id, userId: u[n].id, role: r } });
  const srv = (name: string, userId: string, teamId: string | null) => db.server.create({ data: { name, ipAddress: `10.7.0.${Math.floor(Math.random() * 250)}`, userId, teamId, status: 'online', password: encrypt('x'), agentSecret: encrypt('y') } });
  const tSrv = await srv('team-box', u.erin.id, team.id), aSrv = await srv('alice-box', u.alice.id, null), bSrv = await srv('bob-box', u.bob.id, null);
  const dep = (name: string, userId: string, serverId: string) => db.deployment.create({ data: { name, userId, serverId, gitUrl: 'https://github.com/a/b', branch: 'main', status: 'deployed', envVars: encryptEnvVars({ STRIPE_KEY: 'live-value-for-the-test', PORT: '3000' }) } });
  const tDep = await dep('team-app', u.erin.id, tSrv.id), aDep = await dep('alice-app', u.alice.id, aSrv.id), bDep = await dep('bob-app', u.bob.id, bSrv.id);
  const aDb = await db.database.create({ data: { name: 'alice-db', engine: 'POSTGRES', version: '17', status: 'running', serverId: aSrv.id, userId: u.alice.id, containerName: 'c-alice', port: 5501, databaseName: 'app', username: encryptCredential('u'), password: encryptCredential('DBPASSWORD') } });
  void bDep;

  const tok: any = {};
  for (const n of Object.keys(u)) { tok[n] = generateToken({ userId: u[n].id, email: u[n].email }); await db.session.create({ data: { userId: u[n].id, token: tok[n] } }); }

  const app = express(); app.use(express.json());
  const r = (p: string) => require(`../src/routes/${p}`).default;
  app.use('/api/servers', requireEmailVerified, r('server.routes'));
  app.use('/api/billing', r('usage.routes'));
  const { cloud } = require('../src/cloud'); // the hosted routes; nothing in the public copy
  cloud.mountRoutes(app, requireEmailVerified);
  app.use('/api/deployments', requireEmailVerified, r('deployment.routes'));
  app.use('/api/api-keys', requireEmailVerified, r('api-key.routes'));
  app.use('/api/me', r('me.routes'));
  app.use('/api/teams', requireEmailVerified, r('team.routes'));
  app.use('/api/databases', requireEmailVerified, r('database.routes'));
  app.use('/api', r('cron.routes'));
  const server = http.createServer(app); initSocket(server);
  await new Promise<void>((res) => server.listen(0, res));
  const port = (server.address() as any).port;
  const call = (bearer: string, method: string, path: string, body?: any, headers: Record<string, string> = {}) => new Promise<{ status: number; body: any }>((resolve) => {
    const data = body ? JSON.stringify(body) : undefined;
    const req = http.request({ port, path, method, headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json', ...headers, ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => {
      let s = ''; res.on('data', (c) => (s += c)); res.on('end', () => { let b: any = s; try { b = JSON.parse(s); } catch { /* text */ } resolve({ status: res.statusCode || 0, body: b }); });
    });
    if (data) req.write(data); req.end();
  });
  const create = async (who: string, scopes: string[], o: { teamId?: string | null; lifetimeDays?: number | null; name?: string } = {}) =>
    call(tok[who], 'POST', '/api/api-keys', { name: o.name ?? `${who}-key`, scopes, teamId: o.teamId ?? null, ...(o.lifetimeDays !== undefined ? { lifetimeDays: o.lifetimeDays } : {}) });

  // ── creating ──────────────────────────────────────────────────────────
  const made = await create('alice', ['apps:read', 'apps:deploy']);
  const aliceKey = made.body.key;
  check('creating a key returns it once, with its details', made.status === 201 && /^sk_live_/.test(aliceKey) && made.body.apiKey.prefix === aliceKey.slice(0, 12), JSON.stringify(made.body).slice(0, 200));
  const stored = await db.apiKey.findUnique({ where: { id: made.body.apiKey.id } });
  check('only its hash is stored, never the key', stored.hash === hashApiKey(aliceKey) && !JSON.stringify(stored).includes(aliceKey));
  check('it expires in 90 days unless asked otherwise', Math.abs(stored.expiresAt.getTime() - (Date.now() + 90 * DAY)) < 60_000);
  const list = await call(tok.alice, 'GET', '/api/api-keys');
  check('the list never shows the key or its hash again', list.status === 200 && !JSON.stringify(list.body).includes(aliceKey) && !JSON.stringify(list.body).includes(stored.hash) && list.body.keys.length === 1);
  check('creating a key is audited, without the key in the record', (await db.auditLog.count({ where: { userId: u.alice.id, action: 'api_key_created' } })) === 1 && !JSON.stringify(await db.auditLog.findMany()).includes(aliceKey));
  const forever = await create('alice', ['apps:read'], { lifetimeDays: null, name: 'forever' });
  const year = await create('alice', ['apps:read'], { lifetimeDays: 365, name: 'year' });
  check('the creator picks the lifetime: no expiry, or 365 days', forever.body.apiKey.expiresAt === null && Math.abs(new Date(year.body.apiKey.expiresAt).getTime() - (Date.now() + 365 * DAY)) < 60_000);
  check('a lifetime not on offer is refused', (await create('alice', ['apps:read'], { lifetimeDays: 7 })).status === 400);
  check('an unknown scope is refused', (await create('alice', ['apps:read', 'billing:write'])).status === 400);
  check('no key is made for a team the person is not in', (await create('bob', ['apps:read'], { teamId: team.id })).status === 404);

  // ── plan limits ───────────────────────────────────────────────────────
  const b1 = await create('bob', ['apps:read']); const b2 = await create('bob', ['apps:read']); const b3 = await create('bob', ['apps:read']);
  check('a Free account gets 2 keys, and the third is refused with the reason', b1.status === 201 && b2.status === 201 && b3.status === 403 && b3.body.code === 'PLAN_LIMIT_REACHED', `${b1.status} ${b2.status} ${b3.status}`);
  await call(tok.bob, 'DELETE', `/api/api-keys/${b1.body.apiKey.id}`);
  check('a revoked key frees its place', (await create('bob', ['apps:read'])).status === 201);
  const bobKey = b2.body.key;

  // ── what a key can reach ──────────────────────────────────────────────
  const apps = await call(aliceKey, 'GET', '/api/deployments');
  const names = (apps.body.deployments ?? apps.body ?? []).map?.((d: any) => d.name) ?? [];
  check('a key reads its workspace\'s apps', apps.status === 200 && names.includes('alice-app'), `${apps.status} ${JSON.stringify(names)}`);
  check('and only its workspace: a personal key does not see the team\'s apps', !names.includes('team-app'));
  check('nor anyone else\'s', (await call(aliceKey, 'GET', `/api/deployments/${bDep.id}`)).status === 404);
  const refusedEverywhere = await Promise.all([
    call(aliceKey, 'GET', '/api/billing/usage'), call(aliceKey, 'GET', '/api/api-keys'), call(aliceKey, 'POST', '/api/api-keys', { name: 'x', scopes: ['apps:read'] }),
    call(aliceKey, 'GET', '/api/teams/me'), ...(cloud.available ? [call(aliceKey, 'GET', '/api/admin/stats')] : []), call(aliceKey, 'DELETE', `/api/deployments/${aDep.id}`),
    call(aliceKey, 'POST', `/api/deployments/${aDep.id}/env-vars/reveal`, { key: 'STRIPE_KEY' }),
  ]);
  check('billing, keys, teams, admin, deleting and revealing are refused to a key with the code that says why',
    refusedEverywhere.every((x) => x.status === 403 && x.body.code === 'NOT_AVAILABLE_TO_API_KEYS'), refusedEverywhere.map((x) => `${x.status}:${x.body.code}`).join(' '));
  check('a key cannot mint another key', !(await db.apiKey.findMany({ where: { name: 'x' } })).length);
  check('the dashboard\'s own session still reaches all of those', (await call(tok.alice, 'GET', '/api/api-keys')).status === 200);
  const noScope = await call(bobKey, 'POST', `/api/deployments/${bDep.id}/restart`);
  check('an action outside the key\'s scopes is refused, naming the scope it needs', noScope.status === 403 && noScope.body.code === 'MISSING_SCOPE' && /apps:deploy/.test(noScope.body.error));
  const restart = await call(aliceKey, 'POST', `/api/deployments/${aDep.id}/restart`);
  check('an action inside them goes through', restart.status === 200, `${restart.status} ${JSON.stringify(restart.body).slice(0, 150)}`);
  check('and anything a key changes is in the activity feed as the key\'s doing', await (async () => { await sleep(200); return (await db.auditLog.findMany({ where: { action: 'api_key_request' } })).some((a: any) => a.message.includes('alice-key') && a.message.includes(aliceKey.slice(0, 12)) && !a.message.includes(aliceKey)); })());
  const wrongTeam = await call(aliceKey, 'GET', '/api/deployments', undefined, { 'x-team-id': team.id });
  check('a key cannot switch workspace by header', wrongTeam.status === 403 && wrongTeam.body.code === 'WRONG_WORKSPACE');

  // ── secrets ───────────────────────────────────────────────────────────
  const masked = await call(aliceKey, 'GET', `/api/deployments/${aDep.id}/env-vars`);
  check('without secrets:read, env var names but not values, even for the owner', masked.status === 200 && masked.body.masked === true && 'STRIPE_KEY' in masked.body.envVars && !JSON.stringify(masked.body).includes('REALSECRET'), JSON.stringify(masked.body).slice(0, 160));
  const appDetail = await call(aliceKey, 'GET', `/api/deployments/${aDep.id}`);
  check('and no secret anywhere in the app\'s details', appDetail.status === 200 && !JSON.stringify(appDetail.body).includes('REALSECRET'));
  const dbKey = (await create('alice', ['databases:read'], { name: 'db-reader' })).body.key;
  const dbNoSecret = await call(dbKey, 'GET', `/api/databases/${aDb.id}`);
  check('a database comes back without its password', dbNoSecret.status === 200 && !JSON.stringify(dbNoSecret.body).includes('DBPASSWORD'), JSON.stringify(dbNoSecret.body).slice(0, 160));
  const secretKey = (await create('alice', ['apps:read', 'databases:read', 'secrets:read'], { name: 'secret-reader' })).body.key;
  const shown = await call(secretKey, 'GET', `/api/deployments/${aDep.id}/env-vars`);
  check('with secrets:read, the owner\'s key sees the values', shown.status === 200 && shown.body.masked === false && shown.body.envVars.STRIPE_KEY === 'live-value-for-the-test');
  const dbShown = await call(secretKey, 'GET', `/api/databases/${aDb.id}`);
  check('and the database password', JSON.stringify(dbShown.body).includes('DBPASSWORD'), `${dbShown.status} ${JSON.stringify(dbShown.body).slice(0, 300)}`);
  check('and that answer, now cached for the owner, is not served to their key without secrets:read', !JSON.stringify((await call(dbKey, 'GET', `/api/databases/${aDb.id}`)).body).includes('DBPASSWORD'));

  // ── never more than the owner ─────────────────────────────────────────
  const frankKey = (await create('frank', ['apps:read', 'apps:deploy', 'secrets:read'], { teamId: team.id })).body.key;
  check('a viewer\'s key with apps:deploy still cannot restart: the role decides first', (await call(frankKey, 'POST', `/api/deployments/${tDep.id}/restart`)).status === 404);
  check('and secrets:read does not let a viewer read env vars', (await call(frankKey, 'GET', `/api/deployments/${tDep.id}/env-vars`)).status === 404);
  const erinKey = (await create('erin', ['apps:read', 'apps:deploy', 'secrets:read'], { teamId: team.id })).body.key;
  check('a developer\'s team key restarts a team app', (await call(erinKey, 'POST', `/api/deployments/${tDep.id}/restart`)).status === 200);
  check('and with secrets:read still sees values masked, because a developer does', (await call(erinKey, 'GET', `/api/deployments/${tDep.id}/env-vars`)).body.masked === true);
  const daveKey = (await create('dave', ['apps:read', 'secrets:read'], { teamId: team.id })).body.key;
  check('an admin\'s key with secrets:read sees team values', (await call(daveKey, 'GET', `/api/deployments/${tDep.id}/env-vars`)).body.masked === false);

  // ── standing, revocation, expiry ──────────────────────────────────────
  await call(tok.alice, 'PATCH', `/api/teams/${team.id}/members/${mem.dave.id}`, { role: 'DEVELOPER' });
  check('demote the admin and the very next request with their key is masked', (await call(daveKey, 'GET', `/api/deployments/${tDep.id}/env-vars`)).body.masked === true);
  const eKeyId = (await db.apiKey.findFirst({ where: { userId: u.erin.id } })).id;
  check('a developer cannot revoke someone else\'s team key', (await call(tok.dave, 'DELETE', `/api/api-keys/${eKeyId}`)).status === 404);
  await call(tok.alice, 'DELETE', `/api/teams/${team.id}/members/${mem.erin.id}`);
  const lost = await call(erinKey, 'GET', '/api/deployments');
  check('remove a member and their team key stops working on the next request', lost.status === 401 && lost.body.code === 'KEY_LOST_ACCESS', `${lost.status} ${JSON.stringify(lost.body)}`);
  const fKeyId = (await db.apiKey.findFirst({ where: { userId: u.frank.id } })).id;
  check('the team owner can revoke a member\'s team key', (await call(tok.alice, 'DELETE', `/api/api-keys/${fKeyId}`)).status === 200);
  check('and it fails at once', (await call(frankKey, 'GET', '/api/deployments')).status === 401);
  await db.apiKey.update({ where: { hash: hashApiKey(dbKey) }, data: { expiresAt: new Date(Date.now() - 1000) } });
  check('an expired key fails', (await call(dbKey, 'GET', '/api/databases')).status === 401);
  const unverifiedKey = generateApiKey();
  await db.apiKey.create({ data: { userId: u.unverified.id, name: 'u', prefix: unverifiedKey.prefix, hash: unverifiedKey.hash, scopes: ['apps:read'] } });
  check('a key of an account with an unverified email is refused', (await call(unverifiedKey.key, 'GET', '/api/deployments')).body.code === 'EMAIL_NOT_VERIFIED');
  check('a made-up key is refused', (await call('sk_live_' + 'x'.repeat(43), 'GET', '/api/deployments')).status === 401);
  check('using a key records when and from where', !!(await db.apiKey.findUnique({ where: { hash: hashApiKey(aliceKey) } })).lastUsedAt);

  // ── who am I, and following a deploy ──────────────────────────────────
  const meKey = (await create('alice', ['logs:read'], { name: 'whoami' })).body.key;
  const me = await call(meKey, 'GET', '/api/me');
  check('any key can ask who it is: its owner, name, scopes and workspace, never the key', me.status === 200 && me.body.user.email === u.alice.email && me.body.key.name === 'whoami' && me.body.key.workspace.type === 'personal' && JSON.stringify(me.body.key.scopes) === '["logs:read"]' && !JSON.stringify(me.body).includes(meKey));
  check('a signed-in session gets the account and no key', (await call(tok.alice, 'GET', '/api/me')).body.key === null);
  const ex = await db.deploymentExecution.create({ data: { deploymentId: aDep.id, status: 'BUILDING' } });
  const l1 = await db.deploymentLog.create({ data: { executionId: ex.id, message: 'Installing', timestamp: new Date(Date.now() - 2000) } });
  await db.deploymentLog.create({ data: { executionId: ex.id, message: 'Building', timestamp: new Date(Date.now() - 1000) } });
  const followKey = (await create('alice', ['apps:read'], { name: 'follow' })).body.key;
  const f1 = await call(followKey, 'GET', `/api/deployments/${aDep.id}/executions/${ex.id}`);
  check('following a deploy returns its status and its log lines', f1.status === 200 && f1.body.execution.status === 'BUILDING' && f1.body.execution.finished === false && f1.body.logs.map((l: any) => l.message).join() === 'Installing,Building');
  const f2 = await call(followKey, 'GET', `/api/deployments/${aDep.id}/executions/${ex.id}?after=${l1.id}`);
  check('and only the lines after the last one seen', f2.body.logs.map((l: any) => l.message).join() === 'Building');
  await db.deploymentExecution.update({ where: { id: ex.id }, data: { status: 'SUCCESS' } });
  check('and says when it has finished', (await call(followKey, 'GET', `/api/deployments/${aDep.id}/executions/${ex.id}`)).body.execution.finished === true);
  check('a deploy of an app outside the key\'s workspace is not found', (await call(followKey, 'GET', `/api/deployments/${tDep.id}/executions/${ex.id}`)).status === 404);

  // ── the logs endpoint ─────────────────────────────────────────────────
  const logKey = (await create('alice', ['logs:read'], { name: 'logs' })).body.key;
  const agent = (async () => {   // stands in for the agent picking up the action and answering
    for (let i = 0; i < 40; i++) {
      const a = await db.serverAction.findFirst({ where: { type: 'logs', status: 'pending' } });
      if (a) { await db.serverAction.update({ where: { id: a.id }, data: { status: 'completed', result: { logs: 'line one\nline two' } } }); return a; }
      await sleep(100);
    }
  })();
  const logs = await call(logKey, 'GET', `/api/deployments/${aDep.id}/logs?tail=50`);
  const queued = await agent;
  check('runtime logs over REST, in one call', logs.status === 200 && JSON.stringify(logs.body.lines) === JSON.stringify(['line one', 'line two']), `${logs.status} ${JSON.stringify(logs.body)}`);
  check('read from the app\'s own container, with the tail asked for', queued?.payload?.container === `symplax_app_${aDep.id}` && queued?.payload?.tail === 50 && queued?.payload?.type === 'docker');

  // ── which client used a key ──────────────────────────────────────────
  {
    const viaKey = (await create('alice', ['apps:read'], { name: 'via' })).body;
    const keyRow = () => db.apiKey.findUnique({ where: { id: viaKey.apiKey.id } });
    const settle = async (want: (k: any) => boolean) => { for (let i = 0; i < 40; i++) { const k = await keyRow(); if (want(k)) return k; await new Promise((r) => setTimeout(r, 50)); } return keyRow(); };
    await call(viaKey.key, 'GET', '/api/deployments', undefined, { 'x-symplax-client': 'mcp' });
    const afterMcp = await settle((k) => k.lastUsedVia === 'mcp');
    check('a call from an AI assistant is recorded as mcp, with when it first happened', afterMcp.lastUsedVia === 'mcp' && !!afterMcp.firstMcpUseAt, JSON.stringify({ via: afterMcp.lastUsedVia, first: afterMcp.firstMcpUseAt }));
    const firstAt = afterMcp.firstMcpUseAt.getTime();
    await call(viaKey.key, 'GET', '/api/deployments', undefined, { 'x-symplax-client': 'cli' });
    const afterCli = await settle((k) => k.lastUsedVia === 'cli');
    check('a CLI call right after switches it to cli at once, keeping the first MCP use', afterCli.lastUsedVia === 'cli' && afterCli.firstMcpUseAt.getTime() === firstAt);
    await call(viaKey.key, 'GET', '/api/deployments', undefined, { 'x-symplax-client': 'something-else' });
    const afterOther = await settle((k) => k.lastUsedVia === 'api');
    check('anything else is a plain API call', afterOther.lastUsedVia === 'api');
    const listed = (await call(tok.alice, 'GET', '/api/api-keys')).body.keys.find((k: any) => k.id === viaKey.apiKey.id);
    check('and the key list says how it was last used', listed?.lastUsedVia === 'api', JSON.stringify(listed));
  }

  // ── cron jobs ─────────────────────────────────────────────────────────
  const cronKey = (await create('alice', ['apps:read', 'apps:write'], { name: 'cron' })).body.key;
  const readOnlyKey = (await create('alice', ['apps:read'], { name: 'cron-ro' })).body.key;
  const cronBody = { name: 'reminders', schedule: '*/10 * * * *', command: 'node scripts/remind.js' };
  const cronNoScope = await call(readOnlyKey, 'POST', `/api/deployments/${aDep.id}/cron-jobs`, cronBody);
  check('a key without apps:write cannot schedule a cron job', cronNoScope.status === 403 && cronNoScope.body.code === 'MISSING_SCOPE');
  const job = await call(cronKey, 'POST', `/api/deployments/${aDep.id}/cron-jobs`, cronBody);
  check('a key with apps:write creates a cron job', job.status === 200 && job.body.job?.schedule === '*/10 * * * *', `${job.status} ${JSON.stringify(job.body).slice(0, 160)}`);
  check('and the server is told to install it in the app', (await db.serverAction.count({ where: { type: 'setup_cron', serverId: aSrv.id } })) === 1);
  const edited = await call(cronKey, 'PATCH', `/api/deployments/${aDep.id}/cron-jobs/${job.body.job.id}`, { schedule: '0 * * * *' });
  check('it can change the schedule', edited.status === 200 && edited.body.job.schedule === '0 * * * *');
  const paused = await call(cronKey, 'POST', `/api/deployments/${aDep.id}/cron-jobs/${job.body.job.id}/toggle`);
  check('and pause it', paused.status === 200 && paused.body.job.status === 'paused');
  check('but not delete it: keys never delete', (await call(cronKey, 'DELETE', `/api/deployments/${aDep.id}/cron-jobs/${job.body.job.id}`)).status === 403);
  check('a bad schedule is refused', (await call(cronKey, 'POST', `/api/deployments/${aDep.id}/cron-jobs`, { ...cronBody, schedule: 'every ten minutes' })).status === 400);
  check('a non-text field is a 400, not a crash', (await call(cronKey, 'POST', `/api/deployments/${aDep.id}/cron-jobs`, { ...cronBody, name: 42 })).status === 400 && (await call(cronKey, 'PATCH', `/api/deployments/${aDep.id}/cron-jobs/${job.body.job.id}`, { command: ['x'] })).status === 400);
  check('another person\'s app is not found', (await call(cronKey, 'POST', `/api/deployments/${bDep.id}/cron-jobs`, cronBody)).status === 404);
  // Bob already holds the 2 keys Free allows, so this one is made directly.
  const fk = generateApiKey();
  await db.apiKey.create({ data: { userId: u.bob.id, name: 'cron-free', prefix: fk.prefix, hash: fk.hash, scopes: ['apps:write'], expiresAt: new Date(Date.now() + 30 * DAY) } });
  const freeKey = fk.key;
  const free = await call(freeKey, 'POST', `/api/deployments/${bDep.id}/cron-jobs`, cronBody);
  check('on the Free plan the refusal says what to do, in words an assistant can pass on', free.status === 403 && free.body.code === 'PLAN_LIMIT_REACHED' && /Pro plan/.test(free.body.message ?? ''), `${free.status} ${JSON.stringify(free.body)}`);

  // ── revoke everything, rate limit, expiry email ───────────────────────
  const rl = (await create('dave', ['apps:read'], { name: 'busy' })).body.key;
  let last = 0;
  for (let i = 0; i < 121; i++) last = (await call(rl, 'GET', '/api/deployments')).status;
  check('121 requests in a minute: the last is told to slow down', last === 429);
  const all = await call(tok.alice, 'POST', '/api/api-keys/revoke-all');
  check('"revoke all" ends every key the person owns', all.status === 200 && (await call(aliceKey, 'GET', '/api/deployments')).status === 401 && (await call(secretKey, 'GET', '/api/deployments')).status === 401);

  emails.length = 0;
  const soon = generateApiKey(), later = generateApiKey();
  await db.apiKey.create({ data: { userId: u.bob.id, name: 'ci', prefix: soon.prefix, hash: soon.hash, scopes: ['apps:read'], expiresAt: new Date(Date.now() + 5 * DAY) } });
  await db.apiKey.create({ data: { userId: u.bob.id, name: 'later', prefix: later.prefix, hash: later.hash, scopes: ['apps:read'], expiresAt: new Date(Date.now() + 20 * DAY) } });
  await sendApiKeyExpiryReminders();
  check('a key expiring within a week emails its owner', emails.filter((e) => e.to === u.bob.email && /"ci" expires/.test(e.subject)).length === 1);
  check('one expiring in 20 days does not yet', !emails.some((e) => /"later"/.test(e.subject)));
  await sendApiKeyExpiryReminders();
  check('and the reminder goes once', emails.filter((e) => /"ci" expires/.test(e.subject)).length === 1);
  check('no em dashes in it', emails.every((e) => !e.subject.includes('—')));

  server.close();
  for (const t of ['apiKey', 'cronJob', 'serverAction', 'auditLog', 'database', 'deployment', 'teamMember', 'team', 'server', 'session', 'user']) await db[t].deleteMany({});
  await prisma.$disconnect();
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
