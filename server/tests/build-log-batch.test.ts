/**
 * Build logs arrive one line at a time or in batches, and either way they are
 * kept in order with their level. Batches exist because the build waited about
 * half a second for every single line it sent, which was most of a long build.
 *
 *     DATABASE_URL=postgres://.../symplax_scratch npx tsx tests/build-log-batch.test.ts
 */
import http from 'http';
import express from 'express';
import { createHmac } from 'crypto';

const dbName = (process.env.DATABASE_URL || '').split('?')[0].split('/').pop() || '';
if (!/scratch|test/.test(dbName)) { console.error(`Refusing to run against "${dbName}"`); process.exit(1); }
process.env.ENCRYPTION_KEY ||= 'a'.repeat(64);
process.env.JWT_SECRET ||= 'scratch-jwt-secret-for-build-log-tests';

const failures: string[] = [];
let passed = 0;
function check(name: string, ok: boolean, detail = '') {
  if (ok) { passed++; console.log(`ok    ${name}`); } else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n      ${detail}` : ''}`); }
}

async function main() {
  const { prisma: db } = await import('../src/lib/prisma') as any;
  const { initSocket } = await import('../src/lib/socket');
  const { encrypt } = await import('../src/lib/encryption');
  for (const t of ['deploymentLog', 'deploymentExecution', 'deployment', 'server', 'user']) await db[t].deleteMany({}).catch(() => {});
  const user = await db.user.create({ data: { email: 'logs@scratch.test', password: 'x', name: 'logs', emailVerified: true } });
  const server = await db.server.create({ data: { name: 'box', ipAddress: '10.9.0.1', userId: user.id, status: 'online', password: encrypt('x'), agentSecret: encrypt('y') } });
  const dep = await db.deployment.create({ data: { name: 'app', userId: user.id, serverId: server.id, gitUrl: 'https://github.com/a/b', branch: 'main' } });
  const exec = await db.deploymentExecution.create({ data: { deploymentId: dep.id, status: 'BUILDING' } });
  const token = createHmac('sha256', process.env.ENCRYPTION_KEY!).update(exec.id).digest('hex');

  const app = express(); app.use(express.json({ limit: '50mb' }));
  app.use('/api/builds', require('../src/routes/build.routes').default);
  const srv = http.createServer(app); initSocket(srv);
  await new Promise<void>((r) => srv.listen(0, r));
  const port = (srv.address() as any).port;
  const post = (body: any, tok = token) => new Promise<number>((resolve) => {
    const data = JSON.stringify(body);
    const req = http.request({ port, path: '/api/builds/log', method: 'POST', headers: { 'Content-Type': 'application/json', 'x-build-token': tok, 'Content-Length': Buffer.byteLength(data) } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode || 0)); });
    req.write(data); req.end();
  });
  const lines = () => db.deploymentLog.findMany({ where: { executionId: exec.id }, orderBy: [{ timestamp: 'asc' }, { id: 'asc' }] });

  check('a single line still works, for builders that send one at a time', (await post({ executionId: exec.id, message: 'one', level: 'info' })) === 200);
  const batch = Array.from({ length: 200 }, (_, i) => ({ message: `line ${i}`, level: i === 7 ? 'error' : 'info' }));
  check('a batch is accepted', (await post({ executionId: exec.id, messages: batch })) === 200);
  const saved = await lines();
  check('every line is kept', saved.length === 201, String(saved.length));
  check('in the order it was sent', saved.slice(1).every((l: any, i: number) => l.message === `line ${i}`));
  check('with its level', saved[8].level === 'error' && saved.filter((l: any) => l.level === 'error').length === 1);
  check('a later batch sorts after an earlier one', (await post({ executionId: exec.id, messages: [{ message: 'last' }] })) === 200 && (await lines()).at(-1).message === 'last');
  check('a wrong token is refused', (await post({ executionId: exec.id, messages: [{ message: 'x' }] }, 'ab'.repeat(32))) === 401);
  await post({ executionId: exec.id, messages: Array.from({ length: 900 }, () => ({ message: 'flood' })) });
  check('a batch is capped', (await db.deploymentLog.count({ where: { executionId: exec.id, message: 'flood' } })) === 500);
  check('an empty batch is fine', (await post({ executionId: exec.id, messages: [] })) === 200);

  srv.close();
  for (const t of ['deploymentLog', 'deploymentExecution', 'deployment', 'server', 'user']) await db[t].deleteMany({}).catch(() => {});
  await db.$disconnect();
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
