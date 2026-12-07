/**
 * An app's workers: the API around the agent's sync_workers.
 *
 * The agent is played by answering its jobs in the database, so the routes, the
 * rows and the jobs sent are real. The containers themselves are exercised on
 * real Docker by tests/run_workers_tests.py.
 *
 * Needs a THROWAWAY database; refuses unless its name contains "scratch".
 *
 *     DATABASE_URL=postgres://.../symplax_scratch npx tsx tests/workers.test.ts
 */
import http from 'http';

const dbName = (process.env.DATABASE_URL || '').split('?')[0].split('/').pop() || '';
if (!dbName.includes('scratch')) {
  console.error(`refusing to run: the database "${dbName}" is not a scratch database, and this test deletes every row it touches`);
  process.exit(1);
}
process.env.JWT_SECRET ||= 'scratch-jwt-secret-for-worker-tests';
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
  const { encrypt } = await import('../src/services/encryption.service');

  for (const t of ['appWorker', 'auditLog', 'serverActionLog', 'serverAction', 'teamMember', 'team', 'deployment', 'session', 'server', 'user']) await db[t].deleteMany({}).catch(() => {});
  const mk = (n: string) => db.user.create({ data: { email: `${n}@scratch.test`, password: 'x', name: n, emailVerified: true, plan: 'PRO', subscriptionStatus: 'active' } });
  const ada = await mk('ada'), bob = await mk('bob');
  const box = await db.server.create({ data: { name: 'box', ipAddress: '10.13.0.1', userId: ada.id, status: 'online', agentVersion: '2.1.55', password: encrypt('x') } });
  const app = await db.deployment.create({ data: { name: 'queue-app', status: 'deployed', serverId: box.id, userId: ada.id, port: 8000 } });
  const tok: Record<string, string> = {};
  for (const u of [ada, bob]) { tok[u.id] = generateToken({ userId: u.id, email: u.email }); await db.session.create({ data: { userId: u.id, token: tok[u.id] } }); }

  const server = http.createServer(express().use(express.json()).use('/api', require('../src/routes/workers.routes').default));
  await new Promise<void>((r) => server.listen(0, r));
  const port = (server.address() as any).port;
  const call = (u: any, method: string, path: string, body?: unknown) => new Promise<{ status: number; body: any }>((resolve) => {
    const data = body === undefined ? '' : JSON.stringify(body);
    const req = http.request({ port, path: `/api${path}`, method, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), Authorization: `Bearer ${tok[u.id]}` } }, (res) => {
      let s = ''; res.on('data', (c) => (s += c)); res.on('end', () => resolve({ status: res.statusCode || 0, body: s ? JSON.parse(s) : null }));
    });
    req.end(data);
  });
  // Answer the next job of a type as the agent would.
  const sent: any[] = [];
  const agent = (type: string, answer: (p: any) => any) => (async () => {
    for (let i = 0; i < 100; i++) {
      const a = await db.serverAction.findFirst({ where: { type, status: 'pending' }, orderBy: { createdAt: 'asc' } });
      if (a) { sent.push(a); await db.serverAction.update({ where: { id: a.id }, data: { status: 'completed', result: answer(a.payload) } }); return; }
      await new Promise((r) => setTimeout(r, 100));
    }
  })();
  const running = (p: any) => ({ workers: p.workers.map((w: any) => ({ id: w.id, status: 'running', restarts: 0 })) });
  const base = `/deployments/${app.id}/workers`;

  // ── refused ───────────────────────────────────────────────────────────
  check('someone with no access to the app gets nothing', (await call(bob, 'GET', base)).status === 404 && (await call(bob, 'POST', base, { name: 'queue', command: 'x' })).status === 404);
  check('a name that is not plain is refused', (await call(ada, 'POST', base, { name: 'Queue Worker!', command: 'php artisan queue:work' })).status === 400);
  check('so is no command', (await call(ada, 'POST', base, { name: 'queue', command: '  ' })).status === 400);
  await db.server.update({ where: { id: box.id }, data: { agentVersion: '2.1.54' } });
  const old = await call(ada, 'POST', base, { name: 'queue', command: 'php artisan queue:work' });
  check('an agent older than 2.1.55 is asked to update first', old.status === 409 && /agent 2\.1\.55/.test(old.body.error), JSON.stringify(old.body));
  await db.server.update({ where: { id: box.id }, data: { agentVersion: '2.1.55' } });
  await db.deployment.update({ where: { id: app.id }, data: { status: 'failed' } });
  check('an app that never deployed is asked to deploy first', (await call(ada, 'POST', base, { name: 'queue', command: 'x' })).status === 409);
  await db.deployment.update({ where: { id: app.id }, data: { status: 'deployed' } });
  check('none of that left a worker or a job', (await db.appWorker.count()) === 0 && (await db.serverAction.count()) === 0);

  // ── adding ────────────────────────────────────────────────────────────
  let answered = agent('workers_sync', running);
  const made = await call(ada, 'POST', base, { name: 'queue', command: 'php artisan queue:work --tries=3' });
  await answered;
  check('adding a worker saves it and starts it on the server', made.status === 201 && made.body.states?.[0]?.status === 'running', JSON.stringify(made.body));
  check('the agent is sent the whole list, with ids, names and commands', JSON.stringify(sent.at(-1).payload) === JSON.stringify({ appId: app.id, workers: [{ id: made.body.worker.id, name: 'queue', command: 'php artisan queue:work --tries=3' }] }));
  check('a second worker with the same name is refused', (await call(ada, 'POST', base, { name: 'queue', command: 'x' })).status === 409);
  answered = agent('workers_sync', running);
  const second = await call(ada, 'POST', base, { name: 'horizon', command: 'php artisan horizon' });
  await answered;
  check('the next sync carries both, oldest first', sent.at(-1).payload.workers.map((w: any) => w.name).join() === 'queue,horizon' && second.status === 201);

  // ── the deploy path ───────────────────────────────────────────────────
  const { workersFor } = await import('../src/lib/workers');
  check('every deploy and rollback is given the same list', (await workersFor(app.id)).map((w) => w.name).join() === 'queue,horizon');
  const fs = await import('fs');
  const sources = ['src/routes/build.routes.ts', 'src/services/deployment.service.ts', 'src/routes/deployment.routes.ts'].map((f) => fs.readFileSync(`${__dirname}/../${f}`, 'utf8')).join('\n');
  check('both deploy paths and rollback send it', (sources.match(/workers: await workersFor\(deployment\.id\)/g) || []).length === 4);

  // ── status, a failure, editing, restarting, logs ──────────────────────
  answered = agent('workers_status', (p) => ({ workers: p.workers.map((w: any, i: number) => ({ id: w.id, status: i ? 'crashing' : 'running', restarts: i ? 7 : 0, logTail: i ? 'Redis connection refused' : undefined })) }));
  const listed = await call(ada, 'GET', `${base}?status=1`);
  await answered;
  check('the tab gets each worker\'s live state, a crashing one with its last lines', listed.body.states?.[1]?.status === 'crashing' && /refused/.test(listed.body.states[1].logTail), JSON.stringify(listed.body));
  check('without asking for status, no job is sent', (await call(ada, 'GET', base)).body.states === null);

  await db.serverAction.deleteMany({});
  const failing = (async () => {
    for (let i = 0; i < 100; i++) {
      const a = await db.serverAction.findFirst({ where: { type: 'workers_sync', status: 'pending' } });
      if (a) { await db.serverAction.update({ where: { id: a.id }, data: { status: 'failed', result: { message: 'Could not start worker queue: no such image' } } }); return; }
      await new Promise((r) => setTimeout(r, 100));
    }
  })();
  const edited = await call(ada, 'PATCH', `${base}/${made.body.worker.id}`, { command: 'php artisan queue:work --tries=5' });
  await failing;
  check('an edit is saved even when the server cannot start it, and says why', edited.status === 200 && edited.body.worker.command.endsWith('--tries=5') && /no such image/.test(edited.body.error), JSON.stringify(edited.body));

  answered = agent('worker_restart', (p) => ({ workers: [{ id: p.worker.id, status: 'running', restarts: 1 }] }));
  const restarted = await call(ada, 'POST', `${base}/${made.body.worker.id}/restart`);
  await answered;
  check('restart restarts just that worker', restarted.status === 200 && sent.at(-1).payload.worker.name === 'queue');

  answered = agent('logs', () => ({ logs: 'Processing: App\\Jobs\\SendWelcomeEmail\nProcessed' }));
  const logs = await call(ada, 'GET', `${base}/${made.body.worker.id}/logs`);
  await answered;
  check('logs come from that worker\'s own container', logs.body.lines?.length === 2 && sent.at(-1).payload.container === `symplax_worker_${app.id}_${made.body.worker.id}`);

  // ── team ──────────────────────────────────────────────────────────────
  const team = await db.team.create({ data: { name: 't', slug: 'workers-test', ownerId: ada.id } });
  await db.server.update({ where: { id: box.id }, data: { teamId: team.id } });
  await db.teamMember.create({ data: { teamId: team.id, userId: bob.id, role: 'VIEWER' } });
  check('a viewer can see the workers', (await call(bob, 'GET', base)).status === 200);
  check('but cannot add, change, restart or delete one',
    (await call(bob, 'POST', base, { name: 'x', command: 'x' })).status === 404
    && (await call(bob, 'PATCH', `${base}/${made.body.worker.id}`, { command: 'x' })).status === 404
    && (await call(bob, 'POST', `${base}/${made.body.worker.id}/restart`)).status === 404
    && (await call(bob, 'DELETE', `${base}/${made.body.worker.id}`)).status === 404);

  // ── removing ──────────────────────────────────────────────────────────
  answered = agent('workers_sync', running);
  const gone = await call(ada, 'DELETE', `${base}/${second.body.worker.id}`);
  await answered;
  check('deleting one removes it and syncs the rest', gone.status === 200 && sent.at(-1).payload.workers.map((w: any) => w.name).join() === 'queue');
  check('every change is audited', (await db.auditLog.count({ where: { action: { startsWith: 'worker_' } } })) >= 5);
  await db.deployment.delete({ where: { id: app.id } });
  check('deleting the app deletes its workers', (await db.appWorker.count()) === 0);

  const { scopeForRequest } = await import('../src/lib/api-key-routes');
  check('API keys cannot manage workers yet: it is the dashboard\'s', scopeForRequest('POST', `/api/deployments/x/workers`) === null);

  server.close();
  console.log(`\n${passed} passed, ${failures.length} failed`);
  await prisma.$disconnect();
  process.exit(failures.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
