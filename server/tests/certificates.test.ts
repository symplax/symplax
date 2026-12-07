/**
 * HTTPS for a domain and its www: the three faults a customer hit together on 2026-12-01.
 *
 *  1. The agent got both certificate requests at once, each saw certbot free, and certbot refused one.
 *  2. The www certificate arriving marked the whole app secured, with the www certificate's expiry,
 *     and cleared the domain's own error.
 *  3. The Domains card accepted any certificate at all, so it said "Valid" for a self-signed one.
 *
 *   DATABASE_URL=postgresql://.../symplax_scratch npx tsx tests/certificates.test.ts
 */
import { execFileSync } from 'child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import tls from 'tls';

process.env.ENCRYPTION_KEY ||= '0'.repeat(64);
const dbName = (process.env.DATABASE_URL || '').split('?')[0].split('/').pop() || '';
if (!dbName.includes('scratch')) {
  console.error(`refusing to run: the database "${dbName}" is not a scratch database, and this test deletes rows it makes`);
  process.exit(1);
}

let passed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail = '') {
  if (ok) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'sx-cert-'));
  const agent: string = (await import('../src/lib/agent-template')).agentScript;

  // ── 1. two requests at once, run through the agent's own code ──
  const code = agent.slice(agent.indexOf('# This agent runs each action on its own thread'), agent.indexOf('def write_app_nginx('));
  const script = `import threading, time, subprocess
def api_post(*a, **k): pass
${code}
# Stand-in for certbot: refuses a second run while one is going, as the real one does.
running = []
refused = []
def pgrep(*a, **k):
    class R: returncode = 0 if running else 1
    time.sleep(0.2)   # both threads can look before either starts
    return R()
subprocess.run = pgrep
def certbot():
    if running: refused.append(1)
    running.append(1); time.sleep(0.3); running.pop()
def attempt(use_turns):
    refused.clear()
    def one():
        if use_turns: run_certbot_in_turn(certbot)
        else:
            wait_for_certbot(); certbot()
    t = [threading.Thread(target=one) for _ in range(2)]
    [x.start() for x in t]; [x.join() for x in t]
    return len(refused)
print('check-then-run', attempt(False))
print('in-turn', attempt(True))
`;
  writeFileSync(join(dir, 't.py'), script);
  const out = execFileSync('python3', ['-I', join(dir, 't.py')], { encoding: 'utf8' });
  check('the old way really does collide when two arrive together', /check-then-run [1-9]/.test(out), out);
  check('taking turns, neither is refused', /in-turn 0/.test(out), out);
  const uses = [...agent.matchAll(/\[?'certbot', '(--nginx|enhance)'/g)].length;
  const turns = [...agent.matchAll(/run_certbot_in_turn\(lambda/g)].length;
  check('every certbot run that changes a certificate or nginx takes a turn', uses === 2 && turns === 2, `certbot commands ${uses}, turns ${turns}`);

  // ── 3. only a certificate a browser would accept is HTTPS ──
  const { servesHttps, recordIssuedCertificate } = await import('../src/services/ssl-retry.service');
  const makeCert = (name: string, cn: string) => {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', `/CN=${cn}`, '-addext', `subjectAltName=DNS:${cn}`,
      '-keyout', join(dir, `${name}.key`), '-out', join(dir, `${name}.crt`)], { stdio: 'ignore' });
    return { key: readFileSync(join(dir, `${name}.key`)), cert: readFileSync(join(dir, `${name}.crt`)) };
  };
  const serve = async (pair: { key: Buffer; cert: Buffer }) => {
    const s = tls.createServer(pair, (c) => c.end());
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    return { port: (s.address() as any).port as number, close: () => s.close() };
  };
  const right = makeCert('right', 'localhost');
  const wrong = makeCert('wrong', '*.other.example');
  const a = await serve(right);
  const b = await serve(wrong);
  check('a self-signed certificate nobody trusts is not HTTPS', (await servesHttps('localhost', { port: a.port })) === false);
  check('a trusted certificate for this name is', (await servesHttps('localhost', { port: a.port, ca: right.cert.toString() })) === true);
  check('a trusted certificate for another name is not', (await servesHttps('localhost', { port: b.port, ca: wrong.cert.toString() })) === false);
  a.close(); b.close();
  const routes = readFileSync(join(__dirname, '../src/routes/deployment.routes.ts'), 'utf8');
  check('the Domains card uses that same check, for the domain and its www',
    routes.includes('await servesHttps(domain)') && routes.includes('await servesHttps(aliasName)') && !routes.includes('rejectUnauthorized: false'));

  // ── 2. the www certificate says nothing about the domain ──
  const { prisma } = await import('../src/lib/prisma');
  const tag = `${Date.now()}`;
  const user = await prisma.user.create({ data: { email: `cert-${tag}@example.test`, password: 'x', name: 'C' } as any });
  const server = await (prisma.server as any).create({ data: { name: `c-${tag}`, ipAddress: '198.51.100.8', port: 22, username: 'root', status: 'online', user: { connect: { id: user.id } } } });
  const app = await (prisma.deployment as any).create({ data: {
    name: `c-${tag}`, gitUrl: 'external', branch: 'main', status: 'deployed', serverId: server.id, userId: user.id,
    domain: 'shop.example.test', subdomain: 'shop.symplax.app', envVars: {}, sslLastError: 'Another instance of Certbot is already running.',
  } });
  try {
    const www = await recordIssuedCertificate(app.id, 'www.shop.example.test', '2027-02-28');
    const after1 = await prisma.deployment.findUnique({ where: { id: app.id } }) as any;
    check('the www certificate does not mark the app secured', !www && after1.sslEnabled === false && after1.sslExpiresAt === null);
    check('and does not wipe the error of the domain that failed', after1.sslLastError === 'Another instance of Certbot is already running.');
    const own = await recordIssuedCertificate(app.id, 'shop.example.test', '2027-03-01');
    const after2 = await prisma.deployment.findUnique({ where: { id: app.id } }) as any;
    check("the domain's own certificate does, with its own expiry", own && after2.sslEnabled === true && after2.sslLastError === null && after2.sslExpiresAt?.toISOString().startsWith('2027-03-01'));
    await recordIssuedCertificate(app.id, 'shop.example.test', 'not a date');
    check('an unreadable expiry keeps the one already known', (await prisma.deployment.findUnique({ where: { id: app.id } }) as any).sslExpiresAt?.toISOString().startsWith('2027-03-01'));
  } finally {
    await prisma.deployment.delete({ where: { id: app.id } });
    await prisma.server.delete({ where: { id: server.id } });
    await prisma.user.delete({ where: { id: user.id } });
    await prisma.$disconnect();
    rmSync(dir, { recursive: true, force: true });
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
