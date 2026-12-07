/**
 * Inviting someone to a team when the install has no mail: the invite email is only printed in the
 * server's logs, so the owner and admins are handed the link to pass on. Nobody else gets it, and
 * the raw token never leaves the server on its own.
 *
 *   DATABASE_URL=postgresql://.../symplax_scratch npx tsx tests/team-invite-link.test.ts
 */
import http from 'http';
import express from 'express';

process.env.JWT_SECRET ||= 'scratch-jwt-secret-for-team-invite-tests';
process.env.ENCRYPTION_KEY ||= '0'.repeat(64);
// Read once when the routes load, so set before they do.
process.env.FRONTEND_URL = 'https://symplax.example.test';

const dbName = (process.env.DATABASE_URL || '').split('?')[0].split('/').pop() || '';
if (!dbName.includes('scratch')) {
  console.error(`refusing to run: the database "${dbName}" is not a scratch database`);
  process.exit(1);
}

let passed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail = '') {
  if (ok) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

async function main() {
  const { prisma } = await import('../src/lib/prisma');
  const { generateToken } = await import('../src/lib/jwt');
  const { emailWillBeSent, signupDecision } = await import('../src/lib/instance');
  const teamRoutes = (await import('../src/routes/team.routes')).default;

  // ── does the email arrive? ──
  check('self-hosted with no mail: nothing arrives, so say so', emailWillBeSent({ SYMPLAX_MODE: 'selfhosted' } as any) === false);
  check('self-hosted with SMTP set up: it arrives', emailWillBeSent({ SYMPLAX_MODE: 'selfhosted', SMTP_HOST: 'smtp.example.test' } as any) === true);
  check('hosted: it arrives', emailWillBeSent({} as any) === true);

  // ── the routes ──
  process.env.SYMPLAX_MODE = 'selfhosted';
  delete process.env.SMTP_HOST; delete process.env.RESEND_API_KEY;

  const app = express();
  app.use(express.json());
  app.use('/api/teams', teamRoutes);
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${(server.address() as any).port}/api/teams`;

  const tag = `${Date.now()}`;
  const mk = async (name: string, isAdmin = false) => {
    const u = await prisma.user.create({ data: { email: `${name}-${tag}@example.test`, password: 'x', name, isAdmin } as any });
    const token = generateToken({ userId: u.id, email: u.email, isAdmin });
    await (prisma as any).session.create({ data: { userId: u.id, token, ua: 'test', ip: '127.0.0.1' } });
    return { u, h: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } };
  };
  const owner = await mk('owner', true);
  const adminMember = await mk('adminmember');
  const developer = await mk('developer');
  const viewer = await mk('viewer');
  const all = [owner, adminMember, developer, viewer];
  let teamId = '';

  try {
    const created = await (await fetch(base, { method: 'POST', headers: owner.h, body: JSON.stringify({ name: `Invite test ${tag}` }) })).json() as any;
    teamId = created.team.id;
    for (const [m, role] of [[adminMember, 'ADMIN'], [developer, 'DEVELOPER'], [viewer, 'VIEWER']] as const) {
      await prisma.teamMember.create({ data: { teamId, userId: m.u.id, role } as any });
    }

    const inviteEmail = `newcomer-${tag}@example.test`;
    const res = await fetch(`${base}/${teamId}/invite`, { method: 'POST', headers: owner.h, body: JSON.stringify({ email: inviteEmail, role: 'DEVELOPER' }) });
    const body = await res.json() as any;
    const stored = await prisma.teamInvite.findFirst({ where: { teamId, email: inviteEmail } });
    check('an invite is created', res.status === 201 && !!stored);
    check('the owner is given the link, and told no email was sent', body.emailSent === false && body.inviteUrl === `https://symplax.example.test/invite/${stored!.token}`, JSON.stringify(body));

    const asOwner = await (await fetch(`${base}/${teamId}`, { headers: owner.h })).json() as any;
    const inv = asOwner.team.invites[0];
    check('the pending list gives the owner the link to copy', inv.link === body.inviteUrl, JSON.stringify(inv));
    check('and never the raw token on its own', !('token' in inv));

    const asAdmin = await (await fetch(`${base}/${teamId}`, { headers: adminMember.h })).json() as any;
    check('an admin gets the link too', asAdmin.team.invites[0].link === body.inviteUrl);
    for (const [who, m] of [['a developer', developer], ['a viewer', viewer]] as const) {
      const r = await (await fetch(`${base}/${teamId}`, { headers: m.h })).json() as any;
      const i = r.team.invites[0];
      check(`${who} sees that someone is invited but gets no link and no token`, !!i && !('link' in i) && !('token' in i) && !JSON.stringify(r).includes(stored!.token));
    }

    check('the invited address may sign up on a closed install, a stranger may not',
      (await signupDecision(inviteEmail)).allowed === true && (await signupDecision(`stranger-${tag}@example.test`)).allowed === false);

    const again = await (await fetch(`${base}/${teamId}/invite`, { method: 'POST', headers: owner.h, body: JSON.stringify({ email: inviteEmail, role: 'VIEWER' }) })).json() as any;
    const after = await prisma.teamInvite.findMany({ where: { teamId, email: inviteEmail } });
    check('inviting the same person again replaces the link; the old one stops working', after.length === 1 && again.inviteUrl !== body.inviteUrl && again.inviteUrl.endsWith(after[0].token));
  } finally {
    if (teamId) {
      await prisma.teamInvite.deleteMany({ where: { teamId } });
      await prisma.teamMember.deleteMany({ where: { teamId } });
      await prisma.team.deleteMany({ where: { id: teamId } });
    }
    const ids = all.map((a) => a.u.id);
    await (prisma as any).session.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    server.close();
    await prisma.$disconnect();
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
