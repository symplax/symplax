/**
 * The live log socket, driven for real: a real socket server, a real session, and a stand-in SSH server that writes
 * down every command it is asked to run.
 *
 * Two things once went wrong here. The container name a browser sent went into a shell command unchecked, and a message
 * with nothing in it threw inside a handler, which takes the whole API down.
 *
 * Needs a THROWAWAY database; refuses unless its name contains "scratch".
 *
 *     DATABASE_URL=postgres://.../symplax_scratch npx tsx tests/log-stream-socket.test.ts
 */
import http from 'http';
import { generateKeyPairSync, randomBytes } from 'crypto';

const dbName = (process.env.DATABASE_URL || '').split('?')[0].split('/').pop() || '';
if (!dbName.includes('scratch')) {
  console.error(`refusing to run: the database "${dbName}" is not a scratch database`);
  process.exit(1);
}
process.env.JWT_SECRET ||= 'scratch-jwt-secret-for-the-log-socket';
process.env.ENCRYPTION_KEY ||= 'a'.repeat(64);

// What would have stopped the API. Collected instead, so the test can say so.
const fatal: string[] = [];
process.on('uncaughtException', (e: Error) => fatal.push(e.message));
process.on('unhandledRejection', (e: any) => fatal.push(String(e?.message ?? e)));

let passed = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail: unknown = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}  ${JSON.stringify(detail)?.slice(0, 300)}`); }
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(done: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (!done() && Date.now() < end) await wait(50);
  return done();
}

async function main() {
  const { Server: SshServer } = require('ssh2');
  const WebSocket = require('ws');
  const { prisma } = await import('../src/lib/prisma');
  const { encrypt } = await import('../src/lib/encryption');
  const { generateToken } = await import('../src/lib/jwt');
  const { initSocket } = await import('../src/lib/socket');

  // ── a server that only writes down what it is told to run ─────────────
  const ran: string[] = [];
  const hostKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' });
  const ssh = new SshServer({ hostKeys: [hostKey] }, (client: any) => {
    client.on('authentication', (ctx: any) => ctx.accept());
    client.on('ready', () => client.on('session', (accept: any) => accept().on('exec', (ok: any, _no: any, info: any) => {
      ran.push(info.command);
      const stream = ok();
      stream.write('2026-01-01T00:00:00Z hello\n');
      stream.exit(0);
      stream.end();
    })));
    client.on('error', () => {});
  });
  await new Promise<void>((r) => ssh.listen(0, '127.0.0.1', r));

  const tag = randomBytes(4).toString('hex');
  const user = await (prisma.user as any).create({ data: { email: `socket-${tag}@scratch.test`, password: 'x', name: 'Socket', emailVerified: true } });
  const token = generateToken({ userId: user.id, email: user.email } as any);
  await prisma.session.create({ data: { userId: user.id, token } });
  const server = await prisma.server.create({
    data: { name: 'fake', ipAddress: '127.0.0.1', port: ssh.address().port, username: 'root', password: encrypt('x'), userId: user.id, status: 'online' },
  });

  const web = http.createServer();
  initSocket(web);
  await new Promise<void>((r) => web.listen(0, '127.0.0.1', r));

  // ── a client speaking the socket.io protocol by hand ──────────────────
  const heard: [string, any][] = [];
  const ws = new WebSocket(`ws://127.0.0.1:${(web.address() as any).port}/socket.io/?EIO=4&transport=websocket`);
  let joined = false;
  ws.on('message', (raw: Buffer) => {
    const text = raw.toString();
    if (text[0] === '0') ws.send(`40${JSON.stringify({ token })}`);
    else if (text === '2') ws.send('3');
    else if (text.startsWith('40')) joined = true;
    else if (text.startsWith('42')) heard.push(JSON.parse(text.slice(2)));
  });
  const send = (...message: unknown[]) => ws.send(`42${JSON.stringify(message)}`);
  check('the socket connects with a session', await until(() => joined));

  const stream = (container: unknown) => send('start-log-stream', { serverId: server.id, container, tail: 0 });
  stream('symplax_app_abc');
  check('a real container is streamed', await until(() => ran.length === 1) && ran[0] === 'docker logs -f --tail 0 --timestamps symplax_app_abc 2>&1', ran);

  for (const hostile of ['x; touch /tmp/sx-owned', 'x && id', '$(id)', '`id`', 'x | id', 'x\nid']) {
    const before = ran.length;
    heard.length = 0;
    stream(hostile);
    const refused = await until(() => heard.some(([name]) => name === 'log-stream-error'), 3000);
    await wait(150);
    check(`nothing runs for ${JSON.stringify(hostile)}`, refused && ran.length === before, ran.slice(before));
  }

  for (const event of ['start-log-stream', 'stop-log-stream', 'console:open', 'console:input', 'console:resize', 'console:close', 'console:reattach', 'subscribe', 'unsubscribe']) {
    const before = fatal.length;
    send(event);
    send(event, null);
    await wait(250);
    check(`an empty "${event}" message does not stop the API`, fatal.length === before, fatal.slice(before));
  }

  const before = ran.length;
  stream('symplax_app_abc');
  check('and the socket still works afterwards', await until(() => ran.length === before + 1), ran);

  ws.close();
  await prisma.user.delete({ where: { id: user.id } }).catch(async () => {
    await prisma.server.delete({ where: { id: server.id } });
    await prisma.user.delete({ where: { id: user.id } });
  });
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
