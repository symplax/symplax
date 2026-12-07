/**
 * Self-hosted mode (SYMPLAX_MODE=selfhosted, lib/instance.ts).
 *
 * A self-hosted install has no Symplax billing, so everyone gets every feature;
 * its first account is its admin and sign-up is then closed to everyone not
 * invited; and with no mail set up nobody has to verify an email, which until
 * now guarded most of the API and would have locked its first user out. The
 * hosted product must not change at all: these check that too.
 *
 * Real routers on a real Postgres. Needs a THROWAWAY database; refuses unless
 * its name contains "scratch".
 *
 *     DATABASE_URL=postgres://.../symplax_scratch npx tsx tests/self-hosted.test.ts
 */
import http from 'http';
import { readFileSync } from 'fs';
import { join } from 'path';

const dbName = (process.env.DATABASE_URL || '').split('?')[0].split('/').pop() || '';
if (!dbName.includes('scratch')) {
  console.error(`refusing to run: the database "${dbName}" is not a scratch database, and this test deletes every row it touches`);
  process.exit(1);
}
process.env.JWT_SECRET ||= 'scratch-jwt-secret-for-self-hosted-tests';
process.env.ENCRYPTION_KEY ||= 'a'.repeat(64);

let passed = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}
const selfHosted = (extra: Record<string, string> = {}) => ({ SYMPLAX_MODE: 'selfhosted', ...extra } as NodeJS.ProcessEnv);

async function main() {
  const inst = await import('../src/lib/instance');
  const { localEmailTarget } = await import('../src/lib/email');

  // ── the switch ──────────────────────────────────────────────────────────
  check('unset is hosted', inst.instanceMode({}) === 'hosted');
  check('anything but "selfhosted" is hosted', inst.instanceMode({ SYMPLAX_MODE: 'self' }) === 'hosted' && inst.instanceMode({ SYMPLAX_MODE: 'cloud' }) === 'hosted');
  check('SYMPLAX_MODE=selfhosted, in any case', inst.isSelfHosted({ SYMPLAX_MODE: ' SelfHosted ' }));

  // ── mail ────────────────────────────────────────────────────────────────
  check('hosted always sends through Resend, even with an SMTP_HOST set', inst.mailTransport({ SMTP_HOST: 'smtp.gmail.com' }) === 'resend');
  check('self-hosted with SMTP_HOST uses SMTP', inst.mailTransport(selfHosted({ SMTP_HOST: 'mail.example.com', RESEND_API_KEY: 're_x' })) === 'smtp');
  check('self-hosted with only a Resend key uses Resend', inst.mailTransport(selfHosted({ RESEND_API_KEY: 're_x' })) === 'resend');
  check('self-hosted with neither has no mail', inst.mailTransport(selfHosted()) === 'none');
  check('hosted still verifies emails', inst.requiresEmailVerification({}));
  check('self-hosted with mail verifies emails', inst.requiresEmailVerification(selfHosted({ SMTP_HOST: 'mail.example.com' })));
  check('self-hosted with no mail does not', !inst.requiresEmailVerification(selfHosted()));
  check('with no mail, a message is printed to the logs even in production', localEmailTarget(selfHosted({ NODE_ENV: 'production' })) === 'print');
  check('hosted production still sends', localEmailTarget({ NODE_ENV: 'production' }) === 'send');

  // ── the rest runs as a self-hosted install with no mail ─────────────────
  const { prisma } = await import('../src/lib/prisma');
  const db = prisma as any;
  const wipe = async () => { for (const t of ['teamInvite', 'teamMember', 'team', 'session', 'user']) await db[t].deleteMany({}).catch(() => {}); };
  await wipe();

  const express = (await import('express')).default;
  const { requireEmailVerified, authenticate } = await import('../src/middleware/auth');
  const app = express(); app.use(express.json());
  app.use('/api/auth', require('../src/routes/auth.routes').default);
  app.get('/api/guarded', authenticate as any, requireEmailVerified as any, (_req, res) => { res.json({ ok: true }); });
  app.get('/api/instance', async (_req, res) => { res.json(await inst.instanceInfo()); });
  const server = http.createServer(app);
  const { initSocket } = await import('../src/lib/socket');
  initSocket(server);
  await new Promise<void>((res) => server.listen(0, res));
  const port = (server.address() as any).port;
  const call = (method: string, path: string, body?: any, token?: string) => new Promise<{ status: number; body: any }>((resolve) => {
    const data = body ? JSON.stringify(body) : undefined;
    const req = http.request({ port, path, method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => {
      let s = ''; res.on('data', (c) => (s += c)); res.on('end', () => { let b: any = s; try { b = JSON.parse(s); } catch { /* text */ } resolve({ status: res.statusCode || 0, body: b }); });
    });
    if (data) req.write(data); req.end();
  });
  const register = (email: string) => call('POST', '/api/auth/register', { email, password: 'a-Long-pass-phrase-42', name: email.split('@')[0] });

  const saved = { mode: process.env.SYMPLAX_MODE, open: process.env.SYMPLAX_OPEN_SIGNUP, smtp: process.env.SMTP_HOST, resend: process.env.RESEND_API_KEY };
  process.env.SYMPLAX_MODE = 'selfhosted';
  delete process.env.SYMPLAX_OPEN_SIGNUP; delete process.env.SMTP_HOST; delete process.env.RESEND_API_KEY;

  const fresh = await call('GET', '/api/instance');
  check('a fresh install says it needs its admin made, and has no billing', fresh.body.needsSetup === true && fresh.body.billing === false && fresh.body.mode === 'selfhosted', JSON.stringify(fresh.body));

  const first = await register('owner@internal.lan');
  const owner = await db.user.findFirst({ where: { email: 'owner@internal.lan' } });
  check('the first account is made, with an internal mail domain', first.status === 201, `${first.status} ${JSON.stringify(first.body)}`);
  check('and is the admin', owner?.isAdmin === true && first.body.user?.isAdmin === true);
  check('and needs no email verification', owner?.emailVerified === true && first.body.user?.emailVerified === true);
  const guarded = await call('GET', '/api/guarded', undefined, first.body.token);
  check('so the routes email verification guards are open to it', guarded.status === 200, `${guarded.status}`);
  check('and the install no longer needs setting up', (await call('GET', '/api/instance')).body.needsSetup === false);

  const stranger = await register('stranger@internal.lan');
  check('after that, someone not invited cannot sign up', stranger.status === 403 && stranger.body.code === 'SIGNUP_CLOSED', `${stranger.status}`);
  check('and is told to ask the admin', /Ask its admin to invite you/.test(stranger.body.error ?? ''));

  const team = await db.team.create({ data: { name: 'Ops', slug: 'ops-selfhosted', ownerId: owner.id } });
  await db.teamInvite.create({ data: { teamId: team.id, email: 'invited@internal.lan', role: 'DEVELOPER', expiresAt: new Date(Date.now() + 864e5) } });
  const invited = await register('Invited@Internal.lan');
  const invitedUser = await db.user.findFirst({ where: { email: 'Invited@Internal.lan' } });
  check('someone with an invite can, whatever the case of their email', invited.status === 201, `${invited.status} ${JSON.stringify(invited.body)}`);
  check('and is not an admin', invitedUser?.isAdmin === false);

  await db.teamInvite.create({ data: { teamId: team.id, email: 'late@internal.lan', role: 'VIEWER', expiresAt: new Date(Date.now() - 1000) } });
  check('an expired invite does not count', (await register('late@internal.lan')).status === 403);

  process.env.SYMPLAX_OPEN_SIGNUP = 'true';
  check('SYMPLAX_OPEN_SIGNUP=true opens sign-up to anyone', (await register('anyone@internal.lan')).status === 201);
  check('without making them admin', (await db.user.findFirst({ where: { email: 'anyone@internal.lan' } }))?.isAdmin === false);
  delete process.env.SYMPLAX_OPEN_SIGNUP;

  // ── plans ───────────────────────────────────────────────────────────────
  const { getEffectivePlan } = await import('../src/lib/effective-plan');
  check('every account has every feature: a Free account counts as Team', invitedUser.plan === 'FREE' && (await getEffectivePlan(invitedUser.id)) === 'TEAM');
  process.env.SYMPLAX_MODE = '';
  check('on hosted the same account is Free', (await getEffectivePlan(invitedUser.id)) === 'FREE');
  process.env.SYMPLAX_MODE = 'selfhosted';

  // ── mail set up: verification comes back ────────────────────────────────
  process.env.SMTP_HOST = 'mail.internal.lan';
  process.env.SYMPLAX_OPEN_SIGNUP = 'true';
  await register('withmail@internal.lan');
  check('with mail set up, new accounts verify their email again', (await db.user.findFirst({ where: { email: 'withmail@internal.lan' } }))?.emailVerified === false);
  delete process.env.SMTP_HOST; delete process.env.SYMPLAX_OPEN_SIGNUP;

  // ── hosted is untouched ─────────────────────────────────────────────────
  process.env.SYMPLAX_MODE = '';
  const hostedInfo = await inst.instanceInfo();
  check('hosted reports billing on, nothing to set up, open sign-up', hostedInfo.billing === true && hostedInfo.needsSetup === false && hostedInfo.openSignup === true);
  check('hosted sign-up is open to anyone', (await inst.signupDecision('anyone-else@example.com')).allowed === true);

  const index = readFileSync(join(__dirname, '../src/index.ts'), 'utf8');
  check('the hosted-only routes, schedulers and workers start on hosted only',
    /^if \(HOSTED\) cloud\.mountRoutes\(/m.test(index) && /^if \(HOSTED\) cloud\.startSchedulers\(/m.test(index) && index.includes('if (ok && HOSTED) cloud.startWorkers();'));
  check('a hosted install refuses to start without that code', /if \(HOSTED && !cloud\.available\) \{[\s\S]{0,200}process\.exit\(1\)/.test(index));
  const { cloud } = await import('../src/cloud');
  if (cloud.available) {
    const hooks = readFileSync(join(__dirname, '../src/cloud/index.ts'), 'utf8');
    for (const s of ['startPaygBillingScheduler', 'startGracePeriodScheduler', 'startVpsRetryScheduler', 'startAwsCostsScheduler']) {
      check(`${s} is one of those schedulers`, new RegExp(`^    ${s}\\(\\);`, 'm').test(hooks));
    }
  }

  Object.assign(process.env, { SYMPLAX_MODE: saved.mode ?? '' });
  server.close();
  await wipe();
  await prisma.$disconnect();
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
