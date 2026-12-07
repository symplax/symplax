/**
 * Rolling back goes to the version asked for, and never back to the one just left.
 *
 * The History page let you pick any older version, then never sent which: the API
 * always took the second-newest entry. And because a rollback writes its own entry,
 * rolling back twice put the broken deploy straight back.
 *
 * Needs a THROWAWAY database; refuses unless its name contains "scratch".
 *
 *     DATABASE_URL=postgres://.../symplax_scratch npx tsx tests/rollback-choice.test.ts
 */
import http from 'http';

const dbName = (process.env.DATABASE_URL || '').split('?')[0].split('/').pop() || '';
if (!dbName.includes('scratch')) {
  console.error(`refusing to run: the database "${dbName}" is not a scratch database, and this test deletes every row it touches`);
  process.exit(1);
}
process.env.JWT_SECRET ||= 'scratch-jwt-secret-for-rollback-tests';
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
  const { encryptEnvVars } = await import('../src/services/encryption.service');
  const { encrypt: encryptServer } = await import('../src/lib/encryption');

  const tables = ['serverAction', 'deploymentExecution', 'deploymentHistory', 'deployment', 'server', 'session', 'user'];
  const wipe = async () => { for (const t of tables) await db[t].deleteMany({}).catch(() => {}); };
  await wipe();
  const user = await db.user.create({ data: { email: 'ro@scratch.test', password: 'x', name: 'ro', emailVerified: true, plan: 'PRO', subscriptionStatus: 'active' } });
  const box = await db.server.create({ data: { name: 'box', ipAddress: '10.8.0.1', userId: user.id, status: 'online', password: encryptServer('x'), agentSecret: encryptServer('y') } });
  const app0 = await db.deployment.create({ data: { name: 'site', userId: user.id, serverId: box.id, gitUrl: 'https://github.com/a/b', branch: 'main', status: 'deployed', envVars: encryptEnvVars({}) } });
  let t = Date.now() - 3600_000;
  const entry = (image: string, type = 'deploy', isSuccessful = true) => db.deploymentHistory.create({ data: { deploymentId: app0.id, imageUri: `reg/site:${image}`, type, isSuccessful, createdAt: new Date((t += 60_000)) } });
  const v1 = await entry('v1'), v2 = await entry('v2'), broken = await entry('v3-failed', 'deploy', false), v3 = await entry('v3');
  void v2; void broken;

  const token = generateToken({ userId: user.id, email: user.email });
  await db.session.create({ data: { userId: user.id, token } });
  const app = express(); app.use(express.json());
  app.use('/api/deployments', require('../src/routes/deployment.routes').default);
  const server = http.createServer(app);
  await new Promise<void>((res) => server.listen(0, res));
  const port = (server.address() as any).port;
  const rollback = (body?: any) => new Promise<{ status: number; body: any }>((resolve) => {
    const data = JSON.stringify(body ?? {});
    const req = http.request({ port, path: `/api/deployments/${app0.id}/rollback`, method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, (res) => {
      let s = ''; res.on('data', (c) => (s += c)); res.on('end', () => { let b: any = s; try { b = JSON.parse(s); } catch { /* text */ } resolve({ status: res.statusCode || 0, body: b }); });
    });
    req.write(data); req.end();
  });
  // What the agent does when a rollback finishes: the action completes and the
  // version it went to is recorded as a new 'rollback' entry, now the live one.
  const finish = async (image: string) => {
    await db.serverAction.updateMany({ where: { status: 'pending' }, data: { status: 'completed' } });
    await db.deploymentHistory.create({ data: { deploymentId: app0.id, imageUri: image, type: 'rollback', isSuccessful: true, createdAt: new Date((t += 60_000)) } });
  };
  const sent = async () => (await db.serverAction.findFirst({ where: { type: 'app_rollback', status: 'pending' } }))?.payload?.imageUri;

  // ── the version picked on the History page ───────────────────────────
  let r = await rollback({ historyId: v1.id });
  check('picking an older version rolls back to that one, not the second-newest', r.status === 200 && (await sent()) === 'reg/site:v1' && r.body.targetImageUri === 'reg/site:v1', `${r.status} ${JSON.stringify(r.body)} ${await sent()}`);
  await finish('reg/site:v1');

  // ── rolling back again, with no choice (CLI, API) ────────────────────
  r = await rollback();
  check('rolling back again goes to the newest good version that is not live: v3, which is what the person had before', r.status === 200 && (await sent()) === 'reg/site:v3', `${r.status} ${await sent()}`);
  await finish('reg/site:v3');
  r = await rollback();
  check('and from v3 it goes to v1, the last other version that ran, never re-applying v3', r.status === 200 && (await sent()) === 'reg/site:v1', `${await sent()}`);
  await finish('reg/site:v1');

  // ── refusals ─────────────────────────────────────────────────────────
  const before = await db.serverAction.count();
  r = await rollback({ historyId: v1.id });
  check('picking the version already live is refused, and says so', r.status === 400 && /already live/.test(r.body.error));
  const failedEntry = await db.deploymentHistory.findFirst({ where: { isSuccessful: false } });
  r = await rollback({ historyId: failedEntry.id });
  check('a version that failed to deploy cannot be rolled back to', r.status === 404);
  const other = await db.deployment.create({ data: { name: 'other', userId: user.id, serverId: box.id, gitUrl: 'https://github.com/a/c', branch: 'main', status: 'deployed', envVars: encryptEnvVars({}) } });
  const foreign = await db.deploymentHistory.create({ data: { deploymentId: other.id, imageUri: 'reg/other:x', isSuccessful: true } });
  r = await rollback({ historyId: foreign.id });
  check('another app\'s version cannot be rolled back to', r.status === 404);
  check('and none of the refusals sent anything to the server', (await db.serverAction.count()) === before);

  // ── an app with a single version ─────────────────────────────────────
  await db.deploymentHistory.deleteMany({ where: { deploymentId: app0.id, NOT: { id: v3.id } } });
  r = await rollback();
  check('with only one version there is nothing to roll back to', r.status === 400 && /Not enough deployment history/.test(r.body.error));

  server.close();
  await wipe();
  await prisma.$disconnect();
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
