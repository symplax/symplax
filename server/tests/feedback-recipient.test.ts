/**
 * Where feedback goes. It used to fall back to the founder's own Gmail address, written into the
 * code, so a self-hosted install (which sets no recipient) sent what its people typed, with their
 * email and the page they were on, to Symplax. Now the recipient comes from the deployment, and
 * with none set nothing is sent anywhere.
 *
 * Needs a THROWAWAY database; refuses unless its name contains "scratch".
 *
 *     DATABASE_URL=postgres://.../symplax_scratch npx tsx tests/feedback-recipient.test.ts
 */
import http from 'http';

const dbName = (process.env.DATABASE_URL || '').split('?')[0].split('/').pop() || '';
if (!dbName.includes('scratch')) {
  console.error(`refusing to run: the database "${dbName}" is not a scratch database, and this test deletes every row it touches`);
  process.exit(1);
}
process.env.JWT_SECRET ||= 'scratch-jwt-secret-for-feedback-tests';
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

  // The real mail code runs. With no mail server configured it logs who it would have written to,
  // which is exactly what this checks, so the log is read rather than the function replaced.
  const sent: { to: string }[] = [];
  const realLog = console.log;
  console.log = (...args: any[]) => {
    const m = /\[Email\] not sent .*To: (\S+)/.exec(args.join(' '));
    if (m) sent.push({ to: m[1] }); else realLog(...args);
  };

  for (const t of ['session', 'user']) await db[t]?.deleteMany({}).catch(() => {});
  const user = await db.user.create({ data: { email: 'someone@scratch.test', password: 'x', name: 'someone', emailVerified: true, plan: 'FREE' } });
  const token = generateToken({ userId: user.id, email: user.email });
  await db.session.create({ data: { userId: user.id, token } });

  const app = express(); app.use(express.json());
  app.use('/api/feedback', require('../src/routes/feedback.routes').default);
  const server = http.createServer(app);
  await new Promise<void>((res) => server.listen(0, res));
  const port = (server.address() as any).port;
  const post = () => new Promise<{ status: number; body: any }>((resolve) => {
    const data = JSON.stringify({ message: 'It would help to have dark mode on the logs page', page: '/dashboard' });
    const req = http.request({ port, path: '/api/feedback', method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, (res) => {
      let s = ''; res.on('data', (c) => (s += c)); res.on('end', () => { let b: any = s; try { b = JSON.parse(s); } catch { /* text */ } resolve({ status: res.statusCode || 0, body: b }); });
    });
    req.write(data); req.end();
  });

  delete process.env.FOUNDER_EMAIL; delete process.env.ADMIN_EMAIL;
  const none = await post();
  check('with no recipient configured it says so, and is honest about it', none.status === 503 && /not set up/.test(none.body.error), `${none.status} ${JSON.stringify(none.body)}`);
  check('and sends nothing to anyone', sent.length === 0, JSON.stringify(sent));

  process.env.ADMIN_EMAIL = 'ops@hosted.test';
  const viaAdmin = await post();
  check('the deployment\'s admin address receives it when no founder address is set', viaAdmin.status === 200 && sent.at(-1)?.to === 'ops@hosted.test', JSON.stringify(sent));

  process.env.FOUNDER_EMAIL = 'founder@hosted.test';
  const viaFounder = await post();
  check('a founder address wins over the admin one', viaFounder.status === 200 && sent.at(-1)?.to === 'founder@hosted.test', JSON.stringify(sent));
  check('every message went to a configured address, never to one written in the code', sent.every((m) => m.to.endsWith('@hosted.test')));

  // Whether the dashboard should offer the button at all: a reader, and mail that can reach them.
  const inst = await import('../src/lib/instance');
  const env = (o: Record<string, string> = {}) => o as NodeJS.ProcessEnv;
  const selfHosted = (o: Record<string, string> = {}) => env({ SYMPLAX_MODE: 'selfhosted', ...o });
  check('hosted with a reader: available', inst.feedbackAvailable(env({ ADMIN_EMAIL: 'ops@hosted.test' })) === true);
  check('nobody reads it: not available', inst.feedbackAvailable(env()) === false);
  check('self-hosted with a reader but no mail: not available', inst.feedbackAvailable(selfHosted({ FOUNDER_EMAIL: 'me@own.test' })) === false);
  check('self-hosted with a reader and SMTP: available', inst.feedbackAvailable(selfHosted({ FOUNDER_EMAIL: 'me@own.test', SMTP_HOST: 'mail.own.test' })) === true);
  check('self-hosted with mail but no reader: not available', inst.feedbackAvailable(selfHosted({ SMTP_HOST: 'mail.own.test' })) === false);
  check('a blank address is no reader', inst.feedbackRecipient(env({ FOUNDER_EMAIL: '  ', ADMIN_EMAIL: '' })) === null);
  check('the instance info tells the dashboard', (await inst.instanceInfo(selfHosted())).feedback === false
    && (await inst.instanceInfo(env({ ADMIN_EMAIL: 'ops@hosted.test' }))).feedback === true);

  // And the route agrees with it: on an install with a reader but no way to mail them, nothing is "sent".
  process.env.SYMPLAX_MODE = 'selfhosted';
  delete process.env.SMTP_HOST; delete process.env.RESEND_API_KEY;
  const before = sent.length;
  const noMail = await post();
  check('self-hosted with no mail answers that it is not set up, and sends nothing',
    noMail.status === 503 && /not set up/.test(noMail.body.error) && sent.length === before, `${noMail.status} ${JSON.stringify(noMail.body)}`);
  delete process.env.SYMPLAX_MODE;

  for (const t of ['session', 'user']) await db[t]?.deleteMany({}).catch(() => {});
  server.close();
  console.log = realLog;
  console.log(`\n${passed} passed, ${failures.length} failed`);
  await prisma.$disconnect();
  process.exit(failures.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
