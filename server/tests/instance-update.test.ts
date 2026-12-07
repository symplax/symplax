/**
 * Updating a self-hosted install: knowing a newer Symplax exists, updating Symplax itself through
 * the install's own server, and keeping the agents on its servers current.
 *
 * Runs against a scratch database; the image registry is replaced by a stand-in:
 *   DATABASE_URL=postgresql://.../symplax_scratch npx tsx tests/instance-update.test.ts
 */
import http from 'http';
import express from 'express';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

process.env.JWT_SECRET ||= 'scratch-jwt-secret-for-update-tests';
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
  const rc = await import('../src/lib/release-check');
  const au = await import('../src/services/agent-auto-update.service');
  const { buildUpdateCommand } = await import('../src/routes/instance-update.routes');

  // ── knowing which release is newest ──
  check('versions compare as numbers, not text', rc.compareSemver('0.10.0', '0.9.0') > 0 && rc.compareSemver('1.0.0', '0.99.99') > 0 && rc.compareSemver('0.1.1', '0.1.1') === 0);
  check('the newest is the highest x.y.z; latest, sha and pre-release tags are not releases',
    rc.latestOf(['latest', '0.1.0', '0.1.10', '0.1.2', 'sha-abc1234', '0.2.0-rc1', '0.1']) === '0.1.10');
  check('no release tags means nothing to say', rc.latestOf(['latest', 'sha-1']) === null);
  check('an update is offered only for a newer numbered release',
    rc.updateAvailable('0.1.1', '0.1.2') && !rc.updateAvailable('0.1.2', '0.1.2') && !rc.updateAvailable('0.2.0', '0.1.9'));
  check('a local build ("dev") or an unknown version never claims an update', !rc.updateAvailable('dev', '0.1.2') && !rc.updateAvailable('0.1.1', null));
  check('only ghcr.io images are looked up, from the tag-less repository name',
    rc.ghcrRepo('ghcr.io/lazy-code-x01/symplax-api:0.1.1') === 'lazy-code-x01/symplax-api' && rc.ghcrRepo('docker.io/x/y:1') === null && rc.ghcrRepo(undefined) === null);
  check('the images live at ghcr.io/symplax now, and an install still on the old place keeps looking there',
    rc.DEFAULT_IMAGE === 'ghcr.io/symplax/symplax-api' && rc.ghcrRepo('ghcr.io/symplax/symplax-web:0.1.16') === 'symplax/symplax-web'
    && rc.webRepoFor('lazy-code-x01/symplax-api') === 'lazy-code-x01/symplax-web' && rc.webRepoFor('symplax/symplax-api') === 'symplax/symplax-web');

  const calls: string[] = [];
  const registry = (tags: string[] | 'down') => async (url: string) => {
    calls.push(url);
    if (tags === 'down') throw new Error('network down');
    if (url.includes('/token')) return { ok: true, json: async () => ({ token: 't0k' }) };
    return { ok: true, json: async () => ({ name: 'x', tags }) };
  };
  check('it reads the registry for the newest release', (await rc.fetchLatestRelease('o/r', registry(['latest', '0.1.1', '0.1.2']) as any)) === '0.1.2');
  check('a registry that cannot be reached is null, not an error', (await rc.fetchLatestRelease('o/r', registry('down') as any)) === null);

  rc.resetReleaseCache(); calls.length = 0;
  const env = { SYMPLAX_API_IMAGE: 'ghcr.io/o/r:0.1.1' } as any;
  const a = await rc.latestRelease({ env, fetchImpl: registry(['0.1.2']) as any });
  const before = calls.length;
  await rc.latestRelease({ env, fetchImpl: registry(['0.1.3']) as any });
  check('it looks once, then remembers for hours', a.latest === '0.1.2' && calls.length === before);
  const forced = await rc.latestRelease({ env, force: true, fetchImpl: registry(['0.1.2', '0.1.3']) as any });
  check('"check again" looks right now', forced.latest === '0.1.3');
  const failed = await rc.latestRelease({ env, force: true, fetchImpl: registry('down') as any });
  check('a failed look keeps the last answer instead of forgetting it', failed.latest === '0.1.3');
  rc.resetReleaseCache();

  // ── a release is two images ──
  const byImage = (api: string[], web: string[] | 'down') => async (url: string) => {
    if (url.includes('/token')) return { ok: true, json: async () => ({ token: 't0k' }) };
    const tags = url.includes('symplax-web') ? web : api;
    if (tags === 'down') throw new Error('network down');
    return { ok: true, json: async () => ({ tags }) };
  };
  const both = ['o/symplax-api', 'o/symplax-web'];
  check('a version is offered only once both images have it',
    (await rc.fetchLatestRelease(both, byImage(['0.1.2', '0.1.3'], ['0.1.2']) as any)) === '0.1.2'
    && (await rc.fetchLatestRelease(both, byImage(['0.1.2', '0.1.3'], ['0.1.2', '0.1.3']) as any)) === '0.1.3');
  check('and if one image cannot be read, nothing is claimed', (await rc.fetchLatestRelease(both, byImage(['0.1.3'], 'down') as any)) === null);
  rc.resetReleaseCache();
  const half = await rc.latestRelease({ force: true, env: { SYMPLAX_API_IMAGE: 'ghcr.io/o/symplax-api:0.1.2' } as any, fetchImpl: byImage(['0.1.2', '0.1.3'], ['0.1.2']) as any });
  check('the dashboard image is looked at beside the API image', half.latest === '0.1.2');
  rc.resetReleaseCache();

  // ── Symplax's own containers are never offered for adoption ──
  const { isSymplaxOwnContainer } = await import('../src/lib/own-containers');
  const selfEnv = { SYMPLAX_MODE: 'selfhosted' } as any;
  check('the install\'s API, dashboard and database are ours, by the names compose gives them',
    ['symplax-api-1', 'symplax-web-1', 'symplax-postgres-1'].every((n) => isSymplaxOwnContainer(n, 'whatever', selfEnv)));
  check('so is the image builder, and our images under any name',
    isSymplaxOwnContainer('buildx_buildkit_sx-local-10240', 'moby/buildkit:buildx-stable-1', {} as any)
    && isSymplaxOwnContainer('renamed', 'ghcr.io/lazy-code-x01/symplax-web:0.1.3', {} as any)
    && isSymplaxOwnContainer('renamed', 'ghcr.io/symplax/symplax-api:0.1.16', {} as any));
  check('another account\'s image with our name is not ours',
    !isSymplaxOwnContainer('x', 'ghcr.io/someone-else/symplax-api:1.0.0', {} as any) && !isSymplaxOwnContainer('x', 'ghcr.io/symplax-fans/symplax-api:1', {} as any));
  check('someone\'s own containers are not',
    !isSymplaxOwnContainer('symplax-website', 'nginx:alpine', selfEnv) && !isSymplaxOwnContainer('my-api-1', 'node:20', selfEnv)
    && !isSymplaxOwnContainer('buildx_buildkit_default0', 'moby/buildkit', selfEnv) && !isSymplaxOwnContainer('symplax-api-1', 'node:20', {} as any));

  // ── the command that updates Symplax ──
  const cmd = buildUpdateCommand('0.1.2');
  check('it runs the installer for exactly that version, detached from the agent',
    cmd.includes('SYMPLAX_VERSION=0.1.2') && cmd.includes('systemd-run --no-block') && cmd.includes('https://symplax.com/install.sh') && cmd.includes('setsid'));
  check('only a release number and a plain https address can reach the shell',
    ['0.1.2; rm -rf /', '$(id)', '0.1', 'latest', '', "0.1.2'"].every((v) => { try { buildUpdateCommand(v); return false; } catch { return true; } })
    && ['http://x.test/i.sh', "https://x.test/i.sh'; id; '", 'https://x test/a'].every((u) => { try { buildUpdateCommand('0.1.2', u); return false; } catch { return true; } }));
  check('and nothing else is in it', /^[\w\s./:=>&|'\-;]+$/.test(cmd) && !/[`$\\]/.test(cmd));

  // ── which agents are asked to update by themselves ──
  const now = Date.now();
  const mk = (id: string, over: Partial<au.CandidateServer> = {}): au.CandidateServer =>
    ({ id, agentVersion: '2.1.60', lastSeen: new Date(now - 10_000), lastAgentUpdateAt: null, ...over });
  const pick = (s: au.CandidateServer[]) => au.serversToAutoUpdate(s, '2.1.67', now);
  check('an agent behind the API, reporting, not tried lately: asked', pick([mk('a', { agentVersion: '2.1.66' })]).join() === 'a');
  check('one already current or newer is left alone', pick([mk('a', { agentVersion: '2.1.67' }), mk('b', { agentVersion: '2.2.0' })]).length === 0);
  check('one that cannot update itself (before 2.1.64) is left for the button', pick([mk('a', { agentVersion: '2.1.60' })]).length === 0);
  check('one that is not reporting is left alone', pick([mk('a', { agentVersion: '2.1.66', lastSeen: new Date(now - 10 * 60_000) }), mk('b', { agentVersion: '2.1.66', lastSeen: null })]).length === 0);
  check('one asked in the last six hours is not asked again, after six it is',
    pick([mk('a', { agentVersion: '2.1.66', lastAgentUpdateAt: new Date(now - 3600_000) })]).length === 0
    && pick([mk('a', { agentVersion: '2.1.66', lastAgentUpdateAt: new Date(now - 7 * 3600_000) })]).join() === 'a');
  check('an agent with no version is not guessed at', pick([mk('a', { agentVersion: null })]).length === 0);
  check('SYMPLAX_AGENT_AUTO_UPDATE=off turns it off', au.autoUpdateDisabled({ SYMPLAX_AGENT_AUTO_UPDATE: 'off' } as any) && !au.autoUpdateDisabled({} as any));

  // ── the routes, over HTTP, with real rows ──
  const { prisma } = await import('../src/lib/prisma');
  const { generateToken } = await import('../src/lib/jwt');
  const { encrypt } = await import('../src/services/encryption.service');
  const updateRoutes = (await import('../src/routes/instance-update.routes')).default;
  const { bundledAgentVersion } = await import('../src/lib/agent-self-update');
  const { checkForRelease } = await import('../src/services/release-notify.service');

  const app = express();
  app.use(express.json());
  app.use('/api/instance/update', updateRoutes);
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;

  // The registry stand-in: only ghcr.io is intercepted.
  const realFetch = globalThis.fetch;
  let registryTags: string[] = ['latest', '0.1.1', '0.1.2'];
  (globalThis as any).fetch = (url: any, init?: any) => {
    const u = String(url);
    if (u.startsWith('https://ghcr.io/token')) return Promise.resolve(new Response(JSON.stringify({ token: 't' })));
    if (u.startsWith('https://ghcr.io/v2/')) return Promise.resolve(new Response(JSON.stringify({ tags: registryTags })));
    return realFetch(url, init);
  };

  const keyFile = join(mkdtempSync(join(tmpdir(), 'sx-upd-')), 'host_key');
  writeFileSync(keyFile, 'not a real key');
  const HOST_IP = '203.0.113.77';
  Object.assign(process.env, { SYMPLAX_MODE: 'selfhosted', SYMPLAX_VERSION: '0.1.1', SYMPLAX_API_IMAGE: 'ghcr.io/lazy-code-x01/symplax-api:0.1.1', SYMPLAX_HOST_IP: HOST_IP, SYMPLAX_HOST_KEY_FILE: keyFile });
  rc.resetReleaseCache();

  const tag = `${Date.now()}`;
  const mkUser = async (isAdmin: boolean, name: string) => {
    const u = await prisma.user.create({ data: { email: `${name}-${tag}@example.test`, password: 'x', name, isAdmin } as any });
    const token = generateToken({ userId: u.id, email: u.email, isAdmin });
    await (prisma as any).session.create({ data: { userId: u.id, token, ua: 'test', ip: '127.0.0.1' } });
    return { u, h: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } };
  };
  const admin = await mkUser(true, 'admin');
  const member = await mkUser(false, 'member');
  const mkServer = (userId: string, over: Record<string, unknown>) =>
    (prisma.server as any).create({ data: { name: `s-${Math.random().toString(36).slice(2, 7)}`, ipAddress: '198.51.100.9', port: 1, username: 'root', privateKey: encrypt('not a key'), status: 'online', user: { connect: { id: userId } }, ...over } });
  const rows: string[] = [];
  const call = (method: string, path: string, h: Record<string, string>, body?: unknown) =>
    fetch(base + '/api/instance/update' + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });

  try {
    check('someone who is not the admin is refused', (await call('GET', '', member.h)).status === 403 && (await call('POST', '/apply', member.h)).status === 403);
    const i1 = await (await call('GET', '', admin.h)).json() as any;
    check('the admin sees what runs, what is newest, and that an update is available',
      i1.current === '0.1.1' && i1.latest === '0.1.2' && i1.available === true && i1.checked === true && i1.agent.bundled === bundledAgentVersion, JSON.stringify(i1));
    check('and that the install\'s own server is not connected yet', i1.host.connected === false);

    const noHost = await call('POST', '/apply', admin.h);
    check('it will not update without its own server connected, and says why', noHost.status === 409 && ((await noHost.json()) as any).code === 'HOST_NOT_CONNECTED');

    const host = await mkServer(admin.u.id, { ipAddress: HOST_IP, status: 'online', lastSeen: new Date() });
    rows.push(host.id);
    const applied = await call('POST', '/apply', admin.h);
    const body = await applied.json() as any;
    const action = await prisma.serverAction.findFirst({ where: { serverId: host.id, type: 'shell_exec' }, orderBy: { createdAt: 'desc' } });
    check('with it connected, the update is queued on that server', applied.status === 202 && body.target === '0.1.2' && body.queued === true);
    check('as exactly the detached installer command for that version', (action?.payload as any)?.command === buildUpdateCommand('0.1.2'));

    await prisma.server.update({ where: { id: host.id }, data: { lastSeen: new Date(Date.now() - 10 * 60_000) } });
    check('a server that is not reporting is not asked, and it says to wait', (await call('POST', '/apply', admin.h)).status === 409);
    await prisma.server.update({ where: { id: host.id }, data: { lastSeen: new Date() } });

    process.env.SYMPLAX_VERSION = '0.1.2';
    check('already on the newest: nothing to apply', (await call('POST', '/apply', admin.h)).status === 409);
    process.env.SYMPLAX_VERSION = '0.1.1';

    registryTags = ['latest', '0.1.1', '0.1.2', '0.1.3'];
    const again = await (await call('POST', '/check', admin.h)).json() as any;
    check('"check again" picks up a release made since', again.latest === '0.1.3');

    // ── the agents ──
    const behind = await mkServer(admin.u.id, { agentVersion: '2.1.60', lastSeen: new Date() });
    const current = await mkServer(admin.u.id, { agentVersion: bundledAgentVersion, lastSeen: new Date() });
    const others = await mkServer(member.u.id, { agentVersion: '2.1.60', lastSeen: new Date() });
    rows.push(behind.id, current.id, others.id);
    const upToDate = await (await call('POST', `/agents/${current.id}`, admin.h)).json() as any;
    check('an agent already current is not touched', upToDate.upToDate === true);
    check('someone else\'s server is not found', (await call('POST', `/agents/${others.id}`, admin.h)).status === 404);
    // SSH to this server cannot work (the key is not one), so a live agent is asked to replace itself.
    const via = await call('POST', `/agents/${behind.id}`, admin.h);
    const viaBody = await via.json() as any;
    const queued = await prisma.serverAction.findFirst({ where: { serverId: behind.id, type: 'agent_self_update' } });
    check('when SSH fails, a live agent is asked to update itself', via.status === 200 && viaBody.via === 'agent_self_update' && !!queued, JSON.stringify(viaBody));
    check('and the server records how it went', (await prisma.server.findUnique({ where: { id: behind.id } }) as any)?.lastAgentUpdateStatus === 'queued_self_update');

    // ── the automatic path ──
    const auto = await mkServer(admin.u.id, { agentVersion: '2.1.66', lastSeen: new Date() });
    rows.push(auto.id);
    const n1 = await au.runAgentAutoUpdate();
    const n2 = await au.runAgentAutoUpdate();
    const autoQueued = await prisma.serverAction.count({ where: { serverId: auto.id, type: 'agent_self_update' } });
    check('a behind agent is asked to update by itself, once', n1 >= 1 && autoQueued === 1 && n2 === 0);
    process.env.SYMPLAX_AGENT_AUTO_UPDATE = 'off';
    await prisma.server.update({ where: { id: auto.id }, data: { lastAgentUpdateAt: null } });
    await prisma.serverAction.deleteMany({ where: { serverId: auto.id } });
    check('and not when switched off', (await au.runAgentAutoUpdate()) === 0);
    delete process.env.SYMPLAX_AGENT_AUTO_UPDATE;

    // ── telling the admin ──
    await prisma.instanceSetting.deleteMany({ where: { key: 'release_notified' } });
    await prisma.notification.deleteMany({ where: { userId: admin.u.id } });
    rc.resetReleaseCache();
    const told = await checkForRelease();
    const notes = await prisma.notification.findMany({ where: { userId: admin.u.id } });
    check('the admin is told about the new release, in the bell', told === '0.1.3' && notes.length === 1 && notes[0].title.includes('0.1.3'));
    check('only once per release', (await checkForRelease()) === null && (await prisma.notification.count({ where: { userId: admin.u.id } })) === 1);
    check('and not at all for someone who is not an admin', (await prisma.notification.count({ where: { userId: member.u.id } })) === 0);

    process.env.SYMPLAX_MODE = '';
    check('hosted has none of this', (await call('GET', '', admin.h)).status === 404 && (await call('POST', `/agents/${behind.id}`, admin.h)).status === 404);
  } finally {
    (globalThis as any).fetch = realFetch;
    await prisma.serverAction.deleteMany({ where: { serverId: { in: rows } } });
    await prisma.server.deleteMany({ where: { id: { in: rows } } });
    await prisma.notification.deleteMany({ where: { userId: { in: [admin.u.id, member.u.id] } } });
    await prisma.instanceSetting.deleteMany({ where: { key: 'release_notified' } });
    await (prisma as any).session.deleteMany({ where: { userId: { in: [admin.u.id, member.u.id] } } });
    await prisma.user.deleteMany({ where: { id: { in: [admin.u.id, member.u.id] } } });
    server.close();
    await prisma.$disconnect();
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
