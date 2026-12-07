/**
 * Where a custom domain points, asked before it is saved (lib/domain-check.ts and
 * POST /deployments/check-domain).
 *
 * A domain was accepted with no look at its DNS: one still pointing at the old host
 * was set up, never got a certificate, and nothing said why. The new-app form now
 * asks while the domain is typed. Cloudflare's proxy hides the real address, so it
 * must not read as "points elsewhere".
 *
 * Needs a THROWAWAY database; refuses unless its name contains "scratch".
 *
 *     DATABASE_URL=postgres://.../symplax_scratch npx tsx tests/domain-check.test.ts
 */
import http from 'http';

const dbName = (process.env.DATABASE_URL || '').split('?')[0].split('/').pop() || '';
if (!dbName.includes('scratch')) {
  console.error(`refusing to run: the database "${dbName}" is not a scratch database, and this test deletes every row it touches`);
  process.exit(1);
}
process.env.JWT_SECRET ||= 'scratch-jwt-secret-for-domain-check-tests';
process.env.ENCRYPTION_KEY ||= 'a'.repeat(64);

let passed = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

async function main() {
  const dc = await import('../src/lib/domain-check');

  // ── where it points ─────────────────────────────────────────────────────
  check('its A record is the server: here', dc.classifyPointing(['5.6.7.8', '65.21.62.5'], '65.21.62.5') === 'here');
  check('no A record: missing', dc.classifyPointing([], '65.21.62.5') === 'missing');
  check('another host (the one being left): elsewhere', dc.classifyPointing(['216.24.57.1'], '65.21.62.5') === 'elsewhere');
  check('Cloudflare\'s proxy: cloudflare, not elsewhere', dc.classifyPointing(['104.21.32.1', '172.67.140.2'], '65.21.62.5') === 'cloudflare');
  check('Cloudflare edge ranges are recognised', ['173.245.48.1', '188.114.97.3', '162.159.1.1', '104.16.0.1'].every(dc.isCloudflareIp));
  check('neighbouring addresses are not', !['104.15.255.255', '172.63.0.1', '8.8.8.8', '65.21.62.5', 'not-an-ip'].some(dc.isCloudflareIp));
  check('part Cloudflare, part not: elsewhere', dc.classifyPointing(['104.21.32.1', '9.9.9.9'], '65.21.62.5') === 'elsewhere');

  // ── what was typed ──────────────────────────────────────────────────────
  check('a pasted URL becomes the domain', dc.normaliseDomain(' https://API.Example.com/path?x=1 ') === 'api.example.com');
  check('a trailing dot is dropped', dc.normaliseDomain('example.com.') === 'example.com');
  check('valid domains pass', ['example.com', 'api.example.co.uk', 'a-b.example.io'].every(dc.isValidDomain));
  check('invalid ones do not', !['example', '-a.com', 'a..com', 'exa mple.com', 'a-.example.com'].some(dc.isValidDomain));

  // ── the endpoint ────────────────────────────────────────────────────────
  const express = (await import('express')).default;
  const { prisma } = await import('../src/lib/prisma');
  const db = prisma as any;
  const { generateToken } = await import('../src/lib/jwt');
  const { initSocket } = await import('../src/lib/socket');
  const wipe = async () => { for (const t of ['deployment', 'server', 'session', 'user']) await db[t].deleteMany({}).catch(() => {}); };
  await wipe();
  const mk = (n: string) => db.user.create({ data: { email: `${n}@scratch.test`, password: 'x', name: n, emailVerified: true } });
  const alice = await mk('alice'), mallory = await mk('mallory');
  const box = await db.server.create({ data: { name: 'box', ipAddress: '10.20.30.40', userId: alice.id, status: 'online' } });
  const tok: Record<string, string> = {};
  for (const u of [alice, mallory]) { tok[u.name] = generateToken({ userId: u.id, email: u.email }); await db.session.create({ data: { userId: u.id, token: tok[u.name] } }); }

  const app = express(); app.use(express.json());
  app.use('/api/deployments', require('../src/routes/deployment.routes').default);
  const server = http.createServer(app); initSocket(server);
  await new Promise<void>((res) => server.listen(0, res));
  const port = (server.address() as any).port;
  const call = (who: string, body: any) => new Promise<{ status: number; body: any }>((resolve) => {
    const data = JSON.stringify(body);
    const req = http.request({ port, path: '/api/deployments/check-domain', method: 'POST', headers: { Authorization: `Bearer ${tok[who]}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, (res) => {
      let s = ''; res.on('data', (c) => (s += c)); res.on('end', () => { let b: any = s; try { b = JSON.parse(s); } catch { /* text */ } resolve({ status: res.statusCode || 0, body: b }); });
    });
    req.write(data); req.end();
  });

  const missing = await call('alice', { domain: 'Nothing-Here.invalid', serverId: box.id });
  check('a domain with no record says so, with the record to add', missing.status === 200 && missing.body.pointing === 'missing'
    && missing.body.requiredRecord?.type === 'A' && missing.body.requiredRecord?.value === '10.20.30.40' && missing.body.domain === 'nothing-here.invalid', JSON.stringify(missing.body));
  const ours = await call('alice', { domain: 'myapp.symplax.app', serverId: box.id });
  check('our own subdomains are not checked', ours.status === 200 && ours.body.pointing === 'ours', JSON.stringify(ours.body));
  const bad = await call('alice', { domain: 'not a domain', serverId: box.id });
  check('a malformed domain is refused with what to type', bad.status === 400 && /valid domain/.test(bad.body.error ?? ''));
  const other = await call('mallory', { domain: 'example.invalid', serverId: box.id });
  check('someone else\'s server is not found, and its address not shown', other.status === 404 && !JSON.stringify(other.body).includes('10.20.30.40'), JSON.stringify(other.body));

  server.close();
  await wipe();
  await prisma.$disconnect();
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
