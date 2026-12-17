/**
 * The real routes on a real port, with a signed-in user, a server of theirs, and a stand-in for its agent that
 * answers whatever the route asks it to do.
 *
 * Needs a THROWAWAY database; refuses unless its name contains "scratch". Only the rows it made are removed.
 */
import http from 'http';
import { randomBytes } from 'crypto';

const dbName = (process.env.DATABASE_URL || '').split('?')[0].split('/').pop() || '';
if (!dbName.includes('scratch')) {
  console.error(`refusing to run: the database "${dbName}" is not a scratch database`);
  process.exit(1);
}
process.env.JWT_SECRET ||= 'scratch-jwt-secret-for-route-tests';
process.env.ENCRYPTION_KEY ||= 'a'.repeat(64);

let passed = 0;
const failures: string[] = [];
export function check(name: string, condition: boolean, detail: unknown = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}\n        ${JSON.stringify(detail)?.slice(0, 400)}`); }
}

export async function harness(mounts: Record<string, string>) {
  const express = (await import('express')).default;
  const { prisma } = await import('../src/lib/prisma');
  const { generateToken } = await import('../src/lib/jwt');
  const { initSocket } = await import('../src/lib/socket');
  const { encrypt } = await import('../src/lib/encryption');
  const db = prisma as any;

  const tag = randomBytes(4).toString('hex');
  const user = await db.user.create({ data: { email: `route-${tag}@scratch.test`, password: 'x', name: 'Route', emailVerified: true, plan: 'TEAM', subscriptionStatus: 'active', subscriptionEndsAt: new Date(Date.now() + 30 * 864e5) } });
  const token = generateToken({ userId: user.id, email: user.email } as any);
  await db.session.create({ data: { userId: user.id, token } });
  const box = await db.server.create({ data: { name: 'box', ipAddress: '10.8.0.1', userId: user.id, status: 'online', agentVersion: '9.0.0', password: encrypt('x'), agentSecret: encrypt('secret') } });

  const app = express();
  app.use(express.json());
  for (const [at, route] of Object.entries(mounts)) app.use(at, require(route).default);
  const server = http.createServer(app);
  initSocket(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as any).port;

  const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    new Promise<{ status: number; body: any }>((resolve) => {
      const data = body === undefined ? '' : JSON.stringify(body);
      const req = http.request({ host: '127.0.0.1', port, path, method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), ...headers } }, (res) => {
        let text = '';
        res.on('data', (c) => (text += c));
        res.on('end', () => { let parsed: any = text; try { parsed = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode || 0, body: parsed }); });
      });
      req.end(data);
    });

  // The agent: takes each pending action and answers it.
  let reply: (action: any) => any = () => ({});
  const asked: any[] = [];
  const agent = setInterval(async () => {
    const waiting = await db.serverAction.findMany({ where: { serverId: box.id, status: 'pending' } }).catch(() => []);
    for (const action of waiting) {
      if (asked.some((a) => a.id === action.id)) continue;
      asked.push(action);
      await db.serverAction.update({ where: { id: action.id }, data: { status: 'completed', result: reply(action), completedAt: new Date() } }).catch(() => {});
    }
  }, 100);

  const done = async () => {
    clearInterval(agent);
    await db.serverAction.deleteMany({ where: { serverId: box.id } }).catch(() => {});
    await db.database.deleteMany({ where: { userId: user.id } }).catch(() => {});
    await db.deployment.deleteMany({ where: { userId: user.id } }).catch(() => {});
    await db.server.deleteMany({ where: { id: box.id } }).catch(() => {});
    await db.user.deleteMany({ where: { id: user.id } }).catch(() => {});
    console.log(`\n${passed} passed, ${failures.length} failed`);
    process.exit(failures.length ? 1 : 0);
  };

  return { db, user, box, call, asked, answer: (with_: typeof reply) => { reply = with_; }, done };
}
