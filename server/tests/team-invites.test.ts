/**
 * Team invites: the address on an invite and on an account are matched without
 * regard to case, and an invite is used once even when accepted twice at the same
 * moment.
 *
 * Accounts keep their email as typed at sign-up, so an invite to carol.case@x had
 * to be refused for the account Carol.Case@x. And two accepts at once (a double
 * click, two tabs) both passed the checks, the second failing with a 500 on the
 * unique member row. Real routers on a real Postgres.
 *
 * Needs a THROWAWAY database; refuses unless its name contains "scratch".
 *
 *     DATABASE_URL=postgres://.../symplax_scratch npx tsx tests/team-invites.test.ts
 */
import http from 'http';

const dbName = (process.env.DATABASE_URL || '').split('?')[0].split('/').pop() || '';
if (!dbName.includes('scratch')) {
  console.error(`refusing to run: the database "${dbName}" is not a scratch database, and this test deletes every row it touches`);
  process.exit(1);
}
process.env.JWT_SECRET ||= 'scratch-jwt-secret-for-team-invite-tests';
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
  const { initSocket } = await import('../src/lib/socket');

  const wipe = async () => { for (const t of ['teamInvite', 'teamMember', 'team', 'session', 'user']) await db[t].deleteMany({}).catch(() => {}); };
  await wipe();
  const mk = (name: string, email: string) => db.user.create({ data: { email, password: 'x', name, emailVerified: true, plan: 'TEAM', subscriptionStatus: 'active', subscriptionEndsAt: new Date(Date.now() + 30 * 864e5) } });
  const u: any = {
    alice: await mk('alice', 'alice@scratch.test'),
    carol: await mk('carol', 'Carol.Case@scratch.test'),
    dan: await mk('dan', 'dan@scratch.test'),
    eve: await mk('eve', 'eve@scratch.test'),
  };
  const team = await db.team.create({ data: { name: 'Acme', slug: 'acme-invites', ownerId: u.alice.id } });
  await db.teamMember.create({ data: { teamId: team.id, userId: u.alice.id, role: 'ADMIN' } });

  const tok: any = {};
  for (const n of Object.keys(u)) { tok[n] = generateToken({ userId: u[n].id, email: u[n].email }); await db.session.create({ data: { userId: u[n].id, token: tok[n] } }); }

  const app = express(); app.use(express.json());
  app.use('/api/teams', require('../src/routes/team.routes').default);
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
  const tokenFor = async (email: string) => (await db.teamInvite.findFirst({ where: { teamId: team.id, email, acceptedAt: null } }))?.token;

  // ── case ────────────────────────────────────────────────────────────────
  const inv = await call('alice', 'POST', `/api/teams/${team.id}/invite`, { email: '  carol.case@SCRATCH.test ', role: 'DEVELOPER' });
  check('an invite is created', inv.status === 201, `${inv.status} ${JSON.stringify(inv.body)}`);
  check('and kept in lower case', !!(await tokenFor('carol.case@scratch.test')));
  const carolAccept = await call('carol', 'POST', `/api/teams/invite/${await tokenFor('carol.case@scratch.test')}/accept`);
  check('the account Carol.Case@ can accept an invite to carol.case@', carolAccept.status === 200, `${carolAccept.status} ${JSON.stringify(carolAccept.body)}`);
  check('and is a member', !!(await db.teamMember.findFirst({ where: { teamId: team.id, userId: u.carol.id } })));

  const again = await call('alice', 'POST', `/api/teams/${team.id}/invite`, { email: 'CAROL.CASE@scratch.test' });
  check('inviting a member again, in other letters, is refused as already a member', again.status === 409, `${again.status}`);

  // An invite written before this change, in mixed case, is replaced by a new one.
  await db.teamInvite.create({ data: { teamId: team.id, email: 'Dan@Scratch.Test', role: 'VIEWER', expiresAt: new Date(Date.now() + 864e5) } });
  await call('alice', 'POST', `/api/teams/${team.id}/invite`, { email: 'dan@scratch.test' });
  const pendingForDan = await db.teamInvite.count({ where: { teamId: team.id, email: { equals: 'dan@scratch.test', mode: 'insensitive' }, acceptedAt: null } });
  check('a new invite replaces an older one in other letters, not beside it', pendingForDan === 1, `${pendingForDan} pending`);

  const wrong = await call('eve', 'POST', `/api/teams/invite/${await tokenFor('dan@scratch.test')}/accept`);
  check('someone else still cannot accept it', wrong.status === 403, `${wrong.status}`);

  // ── two accepts at once ─────────────────────────────────────────────────
  const danToken = await tokenFor('dan@scratch.test');
  const results = await Promise.all(Array.from({ length: 20 }, () => call('dan', 'POST', `/api/teams/invite/${danToken}/accept`)));
  const codes = results.map((r) => r.status).sort();
  check('twenty accepts at once: one joins', codes.filter((c) => c === 200).length === 1, codes.join(','));
  check('the others are told, none fails with a 500', codes.every((c) => c === 200 || c === 409 || c === 404), codes.join(','));
  check('one member row', (await db.teamMember.count({ where: { teamId: team.id, userId: u.dan.id } })) === 1);
  check('with the invite\'s role', (await db.teamMember.findFirst({ where: { teamId: team.id, userId: u.dan.id } }))?.role === 'DEVELOPER');

  const late = await call('dan', 'POST', `/api/teams/invite/${danToken}/accept`);
  check('an invite already used cannot be used again', late.status === 404 || late.status === 409, `${late.status}`);

  server.close();
  await wipe();
  await prisma.$disconnect();
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
