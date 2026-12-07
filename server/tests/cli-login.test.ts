/**
 * `symplax login` through the browser, end to end on the real routers and a real
 * Postgres: the CLI starts a login, a signed-in person approves it, the CLI collects a
 * key that works. And every way it should not work: expired, used twice, denied,
 * approved by the wrong kind of account, collected twice at once, or reached with a key.
 *
 * Needs a THROWAWAY database; refuses unless its name contains "scratch".
 *
 *     DATABASE_URL=postgres://.../symplax_scratch npx tsx tests/cli-login.test.ts
 */
import http from 'http';

const dbName = (process.env.DATABASE_URL || '').split('?')[0].split('/').pop() || '';
if (!dbName.includes('scratch')) {
  console.error(`refusing to run: the database "${dbName}" is not a scratch database, and this test deletes every row it touches`);
  process.exit(1);
}
process.env.JWT_SECRET ||= 'scratch-jwt-secret-for-cli-login-tests';
process.env.ENCRYPTION_KEY ||= 'a'.repeat(64);
process.env.FRONTEND_URL = 'https://symplax.test';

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
  const { requireEmailVerified } = await import('../src/middleware/auth');
  const { normalizeUserCode } = await import('../src/routes/cli-login.routes');
  const { safeReturnPath } = await import('../../src/lib/return-to');

  // ── the pieces with no database ──────────────────────────────────────
  check('a typed code is forgiving about case, spaces and the dash', normalizeUserCode('wxzb cdfg') === 'WXZB-CDFG' && normalizeUserCode('WXZBCDFG') === 'WXZB-CDFG' && normalizeUserCode('wxzb-cdfg') === 'WXZB-CDFG');
  check('but not about letters codes never use, so a typo is not someone else\'s code', normalizeUserCode('WXZB-CDF0') === null && normalizeUserCode('AEIO-UUUU') === null && normalizeUserCode('WXYZ-BCDF') === null && normalizeUserCode('WXZB') === null);
  check('after signing in, only a path on this site is a place to return to',
    safeReturnPath('/cli/authorize?code=WXYZ-BCDF') === '/cli/authorize?code=WXYZ-BCDF' && safeReturnPath('https://evil.test') === null
    && safeReturnPath('//evil.test') === null && safeReturnPath('/\\evil.test') === null && safeReturnPath('javascript:alert(1)') === null && safeReturnPath(null) === null);

  // ── setup ────────────────────────────────────────────────────────────
  for (const t of ['cliLogin', 'apiKey', 'auditLog', 'teamMember', 'team', 'session', 'user']) await db[t].deleteMany({});
  const mk = (n: string, extra: any = {}) => db.user.create({ data: { email: `${n}@scratch.test`, password: 'x', name: n, emailVerified: true, plan: 'PRO', subscriptionStatus: 'active', subscriptionEndsAt: new Date(Date.now() + 30 * 864e5), ...extra } });
  const u: any = { ada: await mk('ada'), bob: await mk('bob'), free: await mk('free', { plan: 'FREE' }), unverified: await mk('unverified', { emailVerified: false }) };
  const team = await db.team.create({ data: { name: 'Acme', slug: 'acme-cli', ownerId: u.bob.id } });
  const tok: any = {};
  for (const n of Object.keys(u)) { tok[n] = generateToken({ userId: u[n].id, email: u[n].email }); await db.session.create({ data: { userId: u[n].id, token: tok[n] } }); }

  const app = express(); app.set('trust proxy', 1); app.use(express.json());
  const r = (p: string) => require(`../src/routes/${p}`).default;
  app.use('/api/me', r('me.routes'));
  app.use('/api/cli', r('cli-login.routes'));
  app.use('/api/deployments', requireEmailVerified, r('deployment.routes'));
  const server = http.createServer(app); initSocket(server);
  await new Promise<void>((res) => server.listen(0, res));
  const port = (server.address() as any).port;
  const call = (method: string, path: string, body?: any, bearer?: string) => new Promise<{ status: number; body: any }>((resolve) => {
    const data = body ? JSON.stringify(body) : undefined;
    const req = http.request({ port, path, method, headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}), ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => {
      let s = ''; res.on('data', (c) => (s += c)); res.on('end', () => { let b: any = s; try { b = JSON.parse(s); } catch { /* text */ } resolve({ status: res.statusCode || 0, body: b }); });
    });
    if (data) req.write(data); req.end();
  });
  const start = async (clientName = 'MacBook-Pro') => (await call('POST', '/api/cli/device', { clientName })).body;
  const poll = async (deviceCode: string) => (await call('POST', '/api/cli/token', { deviceCode })).body;

  // ── the happy path ───────────────────────────────────────────────────
  const s1 = await start();
  check('starting a login needs no account, and returns a code to show and a page to open',
    /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/.test(s1.userCode) && s1.deviceCode.length >= 40 && s1.verificationUriComplete === `https://symplax.test/cli/authorize?code=${s1.userCode}` && s1.expiresIn === 600, JSON.stringify(s1));
  check('the device code is only stored hashed', !(await db.cliLogin.findFirst({ where: { deviceCodeHash: s1.deviceCode } })));
  check('polling before approval: pending', (await poll(s1.deviceCode)).status === 'pending');
  check('polling too fast: told to slow down', (await poll(s1.deviceCode)).status === 'slow_down');
  const seen = await call('GET', `/api/cli/device/${encodeURIComponent(s1.userCode.toLowerCase().replace('-', ' '))}`, undefined, tok.ada);
  check('the approve page sees the machine, where it asked from, and when', seen.status === 200 && seen.body.login.clientName === 'MacBook-Pro' && seen.body.login.status === 'pending' && 'requestIp' in seen.body.login, JSON.stringify(seen.body));
  check('the page needs a signed-in person', (await call('GET', `/api/cli/device/${s1.userCode}`)).status === 401);
  const ok = await call('POST', `/api/cli/device/${s1.userCode}/approve`, { scopes: ['apps:read', 'logs:read'], lifetimeDays: 30 }, tok.ada);
  check('approving with chosen access', ok.status === 200 && ok.body.approved === true, JSON.stringify(ok.body));
  check('no key exists yet: it is made when the terminal collects it', (await db.apiKey.count({ where: { userId: u.ada.id } })) === 0);
  await sleep(1100);
  const got = await poll(s1.deviceCode);
  check('the terminal collects a key, with who it belongs to', got.status === 'approved' && /^sk_live_/.test(got.key) && got.user.email === u.ada.email, JSON.stringify(got).slice(0, 200));
  const me = await call('GET', '/api/me', undefined, got.key);
  check('and the key works, named after the machine, with exactly what was approved',
    me.status === 200 && me.body.key.name === 'CLI on MacBook-Pro' && JSON.stringify(me.body.key.scopes) === '["apps:read","logs:read"]' && Math.abs(new Date(me.body.key.expiresAt).getTime() - (Date.now() + 30 * 864e5)) < 60_000, JSON.stringify(me.body));
  check('the key is stored only as a hash, never in the login row', !JSON.stringify(await db.cliLogin.findMany()).includes(got.key));
  check('collecting again gets nothing: a code works once', (await poll(s1.deviceCode)).status === 'expired');
  check('both the approval and the key are audited', (await db.auditLog.count({ where: { userId: u.ada.id, action: 'cli_login_approved' } })) === 1 && (await db.auditLog.findMany({ where: { userId: u.ada.id, action: 'api_key_created' } })).some((a: any) => /signing in to the CLI/.test(a.message)));
  check('and approving the same code again is refused', (await call('POST', `/api/cli/device/${s1.userCode}/approve`, { scopes: ['apps:read'] }, tok.ada)).status === 409);

  // ── the ways it must not work ────────────────────────────────────────
  check('a made-up device code is invalid', (await poll('not-a-real-code')).status === 'invalid');
  check('a made-up user code is not found, with what to do', /symplax login/.test((await call('GET', '/api/cli/device/BBBB-CCCC', undefined, tok.ada)).body.error ?? ''));
  const s2 = await start();
  await call('POST', `/api/cli/device/${s2.userCode}/deny`, {}, tok.ada);
  await sleep(1100);
  check('cancelled in the browser: the terminal is told, and no key is made', (await poll(s2.deviceCode)).status === 'denied' && (await db.apiKey.count({ where: { userId: u.ada.id } })) === 1);
  const s3 = await start();
  await db.cliLogin.update({ where: { userCode: s3.userCode }, data: { expiresAt: new Date(Date.now() - 1000) } });
  const lateApprove = await call('POST', `/api/cli/device/${s3.userCode}/approve`, { scopes: ['apps:read'] }, tok.ada);
  check('an expired code cannot be approved, and the page says it expired and what to do', lateApprove.status === 409 && /expired/.test(lateApprove.body.error) && /symplax login/.test(lateApprove.body.error), JSON.stringify(lateApprove.body));
  check('and the terminal is told it expired', (await poll(s3.deviceCode)).status === 'expired');
  check('the page says so too', (await call('GET', `/api/cli/device/${s3.userCode}`, undefined, tok.ada)).body.login.status === 'expired');
  const s4 = await start();
  check('an account with an unverified email cannot approve', (await call('POST', `/api/cli/device/${s4.userCode}/approve`, { scopes: ['apps:read'] }, tok.unverified)).status === 403);
  check('nobody can approve for a team they are not in', (await call('POST', `/api/cli/device/${s4.userCode}/approve`, { scopes: ['apps:read'], teamId: team.id }, tok.ada)).status === 404);
  check('or with no access at all', (await call('POST', `/api/cli/device/${s4.userCode}/approve`, { scopes: [] }, tok.ada)).status === 400);
  check('or an access that does not exist', (await call('POST', `/api/cli/device/${s4.userCode}/approve`, { scopes: ['billing:write'] }, tok.ada)).status === 400);
  check('an API key cannot approve a login, only a signed-in person can', (await call('POST', `/api/cli/device/${s4.userCode}/approve`, { scopes: ['apps:read'] }, got.key)).body.code === 'NOT_AVAILABLE_TO_API_KEYS');
  const team4 = await call('POST', `/api/cli/device/${s4.userCode}/approve`, { scopes: ['apps:read'], teamId: team.id }, tok.bob);
  await sleep(1100);
  const teamKey = await poll(s4.deviceCode);
  check('a team member can approve into the team workspace', team4.status === 200 && (await call('GET', '/api/me', undefined, teamKey.key)).body.key.workspace.name === 'Acme');

  // Plan limit: Free allows 2 keys.
  for (let i = 0; i < 2; i++) {
    const s = await start(); await call('POST', `/api/cli/device/${s.userCode}/approve`, { scopes: ['apps:read'] }, tok.free); await sleep(1100); await poll(s.deviceCode);
  }
  const s5 = await start();
  const full = await call('POST', `/api/cli/device/${s5.userCode}/approve`, { scopes: ['apps:read'] }, tok.free);
  check('at the plan\'s key limit, the page says so before anyone goes back to the terminal', full.status === 403 && full.body.code === 'PLAN_LIMIT_REACHED', JSON.stringify(full.body));

  // Approved, then the account fills its last slot elsewhere before the terminal collects.
  await db.apiKey.updateMany({ where: { userId: u.free.id }, data: { revokedAt: new Date() } });
  const s6 = await start();
  await call('POST', `/api/cli/device/${s6.userCode}/approve`, { scopes: ['apps:read'] }, tok.free);
  for (let i = 0; i < 2; i++) { const s = await start(); await call('POST', `/api/cli/device/${s.userCode}/approve`, { scopes: ['apps:read'] }, tok.free); await sleep(1100); await poll(s.deviceCode); }
  await sleep(1100);
  const late = await poll(s6.deviceCode);
  check('approved, but the limit was reached before collecting: the terminal gets the reason', late.status === 'failed' && /plan allows 2/.test(late.error), JSON.stringify(late));

  // Two polls racing for one approved login.
  const s7 = await start();
  await call('POST', `/api/cli/device/${s7.userCode}/approve`, { scopes: ['apps:read'] }, tok.ada);
  await sleep(1100);
  const race = await Promise.all([poll(s7.deviceCode), poll(s7.deviceCode), poll(s7.deviceCode)]);
  check('three polls at once for one approval: exactly one key', race.filter((x) => x.status === 'approved').length === 1 && (await db.apiKey.count({ where: { userId: u.ada.id, name: 'CLI on MacBook-Pro' } })) === 2, JSON.stringify(race.map((x) => x.status)));

  // What the machine is called is shown on a page and put in a key's name.
  const s8 = await start('<img src=x onerror=alert(1)>\u0000\nevil');
  check('a machine name is cleaned before it is shown or used', (await db.cliLogin.findUnique({ where: { userCode: s8.userCode } })).clientName === 'img srcx onerroralert1evil');

  // Old requests are cleared as new ones arrive.
  await db.cliLogin.update({ where: { userCode: s8.userCode }, data: { expiresAt: new Date(Date.now() - 2 * 864e5) } });
  await start();
  check('requests more than a day past expiry are cleared away', !(await db.cliLogin.findUnique({ where: { userCode: s8.userCode } })));

  server.close();
  for (const t of ['cliLogin', 'apiKey', 'auditLog', 'teamMember', 'team', 'session', 'user']) await db[t].deleteMany({});
  await prisma.$disconnect();
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
