/**
 * Anonymous usage reporting from a self-hosted install (lib/telemetry.ts, services/telemetry.service.ts,
 * routes/telemetry.routes.ts). On by default; what is sent is a short, fixed list of fields and
 * nothing else; and one switch turns it off.
 *
 * Runs against a scratch database (it makes and removes its own rows):
 *   DATABASE_URL=postgresql://.../symplax_scratch npx tsx tests/telemetry.test.ts
 */
import http from 'http';
import express from 'express';

process.env.JWT_SECRET ||= 'scratch-jwt-secret-for-telemetry-tests';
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

const ALLOWED = ['apps', 'arch', 'databases', 'installId', 'os', 'servers', 'users', 'v', 'version'];

async function main() {
  const { buildPing, parsePing, telemetryForcedOff } = await import('../src/lib/telemetry');
  const { prisma } = await import('../src/lib/prisma');
  const { generateToken } = await import('../src/lib/jwt');
  const { pingRouter } = await import('../src/routes/telemetry.routes');
  const { telemetryState, sendPing } = await import('../src/services/telemetry.service');
  const { cloud } = await import('../src/cloud'); // does nothing in the public copy

  // ── what is sent ──
  const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
  const ping = buildPing(id, { users: 3, servers: 2, apps: 7, databases: 1 }, { SYMPLAX_VERSION: '0.1.2', SYMPLAX_HOST_OS: 'ubuntu 26.04' } as any);
  check('exactly the documented fields, and no others', JSON.stringify(Object.keys(ping).sort()) === JSON.stringify(ALLOWED), Object.keys(ping).join(','));
  check('carries the version and the system the installer recorded', ping.version === '0.1.2' && ping.os === 'ubuntu 26.04');
  check('a plain build says dev, a box the installer did not describe says unknown',
    buildPing(id, { users: 0, servers: 0, apps: 0, databases: 0 }, {} as any).version === 'dev' && buildPing(id, { users: 0, servers: 0, apps: 0, databases: 0 }, {} as any).os === 'unknown');
  check('what it builds, the receiver accepts', parsePing(ping) !== null);

  // ── the receiver is strict ──
  check('an extra field (an email) is refused', parsePing({ ...ping, email: 'a@b.co' }) === null);
  check('an id that is not a random uuid is refused', parsePing({ ...ping, installId: 'my-company-server' }) === null);
  check('a negative or fractional count is refused', parsePing({ ...ping, apps: -1 }) === null && parsePing({ ...ping, apps: 1.5 }) === null);
  check('an absurd count is refused', parsePing({ ...ping, users: 99_999_999 }) === null);
  check('a version that is really free text is refused', parsePing({ ...ping, version: 'see https://evil.example/?q=1' }) === null);
  check('an over-long system is refused', parsePing({ ...ping, os: 'x'.repeat(200) }) === null);
  check('not an object at all is refused', parsePing('hello') === null && parsePing(null) === null);

  // ── the switch ──
  check('SYMPLAX_TELEMETRY=off, false, 0 and no all mean off; unset means on',
    ['off', 'OFF', 'false', '0', 'no'].every((v) => telemetryForcedOff({ SYMPLAX_TELEMETRY: v } as any)) && !telemetryForcedOff({} as any) && !telemetryForcedOff({ SYMPLAX_TELEMETRY: 'on' } as any));

  // ── the receiving side, over HTTP, as hosted ──
  const app = express();
  app.use(express.json());
  app.use('/api/telemetry', pingRouter);
  cloud.mountRoutes(app, (_req, _res, next) => next());
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

  delete process.env.SYMPLAX_MODE; // hosted
  const rid = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
  await prisma.selfHostedInstall.deleteMany({ where: { id: rid } });
  const ok1 = await post('/api/telemetry/ping', buildPing(rid, { users: 1, servers: 1, apps: 2, databases: 0 }, { SYMPLAX_VERSION: '0.1.1' } as any));
  const row1 = await prisma.selfHostedInstall.findUnique({ where: { id: rid } });
  check('a valid ping is accepted and recorded', ok1.status === 204 && row1?.apps === 2 && row1?.version === '0.1.1' && row1?.pings === 1);
  const ok2 = await post('/api/telemetry/ping', buildPing(rid, { users: 1, servers: 2, apps: 5, databases: 1 }, { SYMPLAX_VERSION: '0.1.2' } as any));
  const row2 = await prisma.selfHostedInstall.findUnique({ where: { id: rid } });
  check('the same install again updates its row, it does not add one', ok2.status === 204 && row2?.pings === 2 && row2?.apps === 5 && row2?.version === '0.1.2'
    && (await prisma.selfHostedInstall.count({ where: { id: rid } })) === 1);
  check('and keeps when it first appeared', row1?.firstSeenAt.getTime() === row2?.firstSeenAt.getTime() && row2!.lastSeenAt >= row1!.lastSeenAt);
  const bad = await post('/api/telemetry/ping', { ...buildPing(rid, { users: 1, servers: 1, apps: 1, databases: 1 }), email: 'x@y.co' });
  check('a ping with anything extra is refused, and changes nothing', bad.status === 400 && (await prisma.selfHostedInstall.findUnique({ where: { id: rid } }))?.pings === 2);
  const cols = (await prisma.$queryRawUnsafe<{ column_name: string }[]>(`select column_name from information_schema.columns where table_name = 'selfhosted_installs'`)).map((c) => c.column_name);
  check('the table has no column for an address, email or domain', !cols.some((c) => /ip|mail|domain|host|name$/i.test(c.replace(/^os$/, ''))), cols.join(','));

  // ── the hosted admin's view of them ──
  if (cloud.available) {
    const sid = ['a1', 'b2'].map((x) => `00000000-0000-4000-8000-0000000000${x}`);
    await prisma.selfHostedInstall.deleteMany({ where: { id: { in: sid } } });
    await post('/api/telemetry/ping', buildPing(sid[0], { users: 2, servers: 1, apps: 3, databases: 1 }, { SYMPLAX_VERSION: '0.1.2', SYMPLAX_HOST_OS: 'ubuntu 26.04' } as any));
    await post('/api/telemetry/ping', buildPing(sid[1], { users: 1, servers: 1, apps: 1, databases: 0 }, { SYMPLAX_VERSION: '0.1.1', SYMPLAX_HOST_OS: 'debian 12' } as any));
    await prisma.selfHostedInstall.update({ where: { id: sid[1] }, data: { lastSeenAt: new Date(Date.now() - 10 * 86_400_000), firstSeenAt: new Date(Date.now() - 20 * 86_400_000) } });
    const viewer = await prisma.user.create({ data: { email: `viewer-${Date.now()}@example.test`, password: 'x', name: 'V', isAdmin: true } as any });
    const viewerToken = generateToken({ userId: viewer.id, email: viewer.email, isAdmin: true });
    await (prisma as any).session.create({ data: { userId: viewer.id, token: viewerToken, ua: 'test', ip: '127.0.0.1' } });
    const summary = await (await fetch(base + '/api/admin/selfhosted-installs', { headers: { Authorization: `Bearer ${viewerToken}` } })).json() as any;
    const mine = (summary.recent as any[]).filter((r) => sid.some((i) => i.startsWith(r.id)));
    check('the admin summary counts installs, this week and this month', summary.totals.installs >= 3 && summary.totals.active7 >= 2 && summary.totals.active30 >= summary.totals.active7 && summary.totals.new7 >= 2, JSON.stringify(summary.totals));
    check('and breaks them down by version and by system', summary.versions.some((v: any) => v.version === '0.1.2') && summary.systems.some((o: any) => o.os === 'debian 12'));
    check('each row shows only a short id, never the whole one', mine.length === 2 && mine.every((r) => r.id.length === 8));
    await (prisma as any).session.deleteMany({ where: { userId: viewer.id } });
    await prisma.user.delete({ where: { id: viewer.id } });
    await prisma.selfHostedInstall.deleteMany({ where: { id: { in: sid } } });
  }

  process.env.SYMPLAX_MODE = 'selfhosted';
  const selfHostedRefuses = await post('/api/telemetry/ping', buildPing(rid, { users: 1, servers: 1, apps: 1, databases: 1 }));
  check('a self-hosted install is not a place to report to', selfHostedRefuses.status === 404);

  // ── a self-hosted install: on by default, off with the environment setting ──
  await prisma.instanceSetting.deleteMany({ where: { key: 'telemetry' } });
  delete process.env.SYMPLAX_TELEMETRY;
  const state0 = await telemetryState();
  check('on by default, with an id made for this install', state0.enabled === true && /^[0-9a-f-]{36}$/.test(state0.installId));
  check('the id is kept from one look to the next', (await telemetryState()).installId === state0.installId);

  try {
    // What really goes over the wire: a local server standing in for Symplax.
    const got: any[] = [];
    const sink = http.createServer((req, res) => {
      let b = ''; req.on('data', (c) => (b += c));
      req.on('end', () => { got.push({ body: JSON.parse(b), ua: req.headers['user-agent'] }); res.statusCode = 204; res.end(); });
    });
    await new Promise<void>((r) => sink.listen(0, r));
    process.env.SYMPLAX_TELEMETRY_URL = `http://127.0.0.1:${(sink.address() as any).port}/ping`;

    const sent = await sendPing();
    check('on: a ping goes out, carrying the documented fields only', sent && got.length === 1 && JSON.stringify(Object.keys(got[0].body).sort()) === JSON.stringify(ALLOWED), JSON.stringify(got[0]?.body));
    check('under the id made for this install', got[0]?.body.installId === state0.installId);

    const before = got.length;
    process.env.SYMPLAX_TELEMETRY = 'off';
    check('SYMPLAX_TELEMETRY=off: nothing is sent', (await sendPing()) === false && got.length === before);
    delete process.env.SYMPLAX_TELEMETRY;

    // Someone who used the switch that 0.1.2 and 0.1.3 had stays off.
    await prisma.instanceSetting.update({ where: { key: 'telemetry' }, data: { value: JSON.stringify({ installId: state0.installId, enabled: false }) } });
    check('an install that was switched off before stays off', (await sendPing()) === false && got.length === before);

    delete process.env.SYMPLAX_MODE;
    check('hosted never reports anywhere', (await sendPing()) === false && got.length === before);
    sink.close();
  } finally {
    await prisma.selfHostedInstall.deleteMany({ where: { id: rid } });
    await prisma.instanceSetting.deleteMany({ where: { key: 'telemetry' } });
    server.close();
    await prisma.$disconnect();
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
