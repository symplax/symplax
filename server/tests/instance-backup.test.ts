/**
 * Symplax backing itself up, and being rebuilt from the file: a real pg_dump of a real database,
 * the encrypted file, the copy in storage, pruning, a failure being announced, the routes, and
 * the restore tool opening the file and loading it into a different, empty database.
 *
 * Runs against a scratch database (and a stand-in store):
 *   DATABASE_URL=postgresql://.../symplax_scratch npx tsx tests/instance-backup.test.ts
 * It needs pg_dump and psql (PostgreSQL 16 or newer): PG_DUMP_BIN and PSQL_BIN name them.
 */
import http from 'http';
import express from 'express';
import { execFile, execFileSync } from 'child_process';
import { promisify } from 'util';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, readdirSync } from 'fs';
import { gunzipSync } from 'zlib';
import { tmpdir } from 'os';
import { join } from 'path';

process.env.JWT_SECRET ||= 'scratch-jwt-secret-for-backup-tests';
process.env.ENCRYPTION_KEY ||= '0'.repeat(64);
for (const k of Object.keys(process.env)) if (k.startsWith('BACKUP_S3_')) delete process.env[k];

const dbName = (process.env.DATABASE_URL || '').split('?')[0].split('/').pop() || '';
if (!dbName.includes('scratch')) {
  console.error(`refusing to run: the database "${dbName}" is not a scratch database, and this test deletes rows it makes`);
  process.exit(1);
}
const first = (...paths: string[]) => paths.find((p) => existsSync(p));
process.env.PG_DUMP_BIN ||= first('/usr/lib/postgresql/16/bin/pg_dump', '/opt/homebrew/opt/libpq/bin/pg_dump') || 'pg_dump';
const PSQL = process.env.PSQL_BIN || first('/usr/lib/postgresql/16/bin/psql', '/opt/homebrew/opt/libpq/bin/psql') || 'psql';

let passed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail = '') {
  if (ok) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

/** Enough of S3 to hold, list and delete objects, path-style, any signature. */
function store() {
  const objects = new Map<string, Buffer>();
  let down = false;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://x');
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (down) { res.writeHead(503); return res.end('<Error><Code>ServiceUnavailable</Code></Error>'); }
      const body = Buffer.concat(chunks);
      if (req.method === 'PUT') { objects.set(url.pathname, body); return res.end(); }
      if (req.method === 'GET' && url.searchParams.get('list-type') === '2') {
        const prefix = url.searchParams.get('prefix') || '';
        const bucket = url.pathname.replace(/\/+$/, '');
        const keys = [...objects.keys()].filter((k) => k.startsWith(`${bucket}/`) && k.slice(bucket.length + 1).startsWith(prefix)).map((k) => k.slice(bucket.length + 1));
        res.writeHead(200, { 'Content-Type': 'application/xml' });
        return res.end(`<?xml version="1.0"?><ListBucketResult><IsTruncated>false</IsTruncated>${keys.map((k) => `<Contents><Key>${k}</Key></Contents>`).join('')}</ListBucketResult>`);
      }
      if (req.method === 'POST' && url.searchParams.has('delete')) {
        for (const m of body.toString().matchAll(/<Key>([^<]+)<\/Key>/g)) objects.delete(`${url.pathname.replace(/\/+$/, '')}/${m[1]}`);
        res.writeHead(200, { 'Content-Type': 'application/xml' });
        return res.end('<?xml version="1.0"?><DeleteResult></DeleteResult>');
      }
      res.writeHead(404); res.end();
    });
  });
  return { server, objects, setDown: (v: boolean) => { down = v; } };
}

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'sx-ib-'));
  process.env.SYMPLAX_BACKUP_DIR = join(dir, 'copies');
  process.env.SYMPLAX_ENV_FILE = join(dir, 'env');
  process.env.SYMPLAX_HOST_KEY_FILE = join(dir, 'host_key');
  writeFileSync(process.env.SYMPLAX_ENV_FILE, 'ENCRYPTION_KEY=feedface\nJWT_SECRET=cafe\n');
  writeFileSync(process.env.SYMPLAX_HOST_KEY_FILE, '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n');
  Object.assign(process.env, { SYMPLAX_VERSION: '0.1.6', FRONTEND_URL: 'https://symplax.1-2-3-4.sslip.io', SYMPLAX_HOST_IP: '1.2.3.4', SYMPLAX_MODE: 'selfhosted' });

  const svc = await import('../src/services/instance-backup.service');
  const { unpackBackup, parseRecoveryKey } = await import('../src/lib/instance-backup-format');
  const { prisma } = await import('../src/lib/prisma');
  const { generateToken } = await import('../src/lib/jwt');
  const routes = (await import('../src/routes/instance-backup.routes')).default;

  const tag = `${Date.now()}`;
  const mkUser = async (isAdmin: boolean, name: string) => {
    const u = await prisma.user.create({ data: { email: `${name}-${tag}@example.test`, password: 'x', name, isAdmin } as any });
    const token = generateToken({ userId: u.id, email: u.email, isAdmin });
    await (prisma as any).session.create({ data: { userId: u.id, token, ua: 'test', ip: '127.0.0.1' } });
    return { u, h: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } };
  };
  const admin = await mkUser(true, 'ib-admin');
  const member = await mkUser(false, 'ib-member');
  const marker = `marker-${tag}@example.test`;
  const s = store();
  await new Promise<void>((r) => s.server.listen(0, '127.0.0.1', r));
  const app = express();
  app.use(express.json());
  app.use('/api/instance/backup', routes);
  const api = http.createServer(app);
  await new Promise<void>((r) => api.listen(0, r));
  const base = `http://127.0.0.1:${(api.address() as any).port}/api/instance/backup`;
  const call = async (method: string, path: string, h: Record<string, string>) => {
    const res = await fetch(base + path, { method, headers: h });
    return { status: res.status, body: await res.json().catch(() => ({})) as any, res };
  };

  try {
    await prisma.instanceSetting.deleteMany({ where: { key: { in: ['instance_backup', 'moved_acknowledged', 'moved_announced', 'backup_storage'] } } });

    // ── off until turned on ──
    let refused = '';
    try { await svc.runInstanceBackup(); } catch (e: any) { refused = e.message; }
    check('nothing is made while backups are off', /not turned on/.test(refused) && !existsSync(process.env.SYMPLAX_BACKUP_DIR));
    check('the routes are the admin\'s alone', (await call('GET', '', member.h)).status === 403 && (await call('POST', '/enable', member.h)).status === 403 && (await call('GET', '/key', member.h)).status === 403);

    // ── turning on ──
    const turnedOn = await call('POST', '/enable', admin.h);
    const key: string = turnedOn.body.recoveryKey;
    check('turning on hands back a recovery key, and backups are on', turnedOn.status === 200 && !!parseRecoveryKey(key) && turnedOn.body.enabled === true, JSON.stringify(turnedOn.body).slice(0, 120));
    check('the key never changes under a copy someone saved', (await call('POST', '/enable', admin.h)).body.recoveryKey === key && (await call('GET', '/key', admin.h)).body.recoveryKey === key);
    const row = await prisma.instanceSetting.findUnique({ where: { key: 'instance_backup' } });
    check('and it is stored encrypted', !!row && row.value.startsWith('enc:') && !row.value.includes(key));

    // ── a real backup ──
    await prisma.user.create({ data: { email: marker, password: 'x', name: 'Marker' } as any });
    const made = await call('POST', '/run', admin.h);
    const copies = readdirSync(process.env.SYMPLAX_BACKUP_DIR!);
    check('a backup is made and kept on this server', made.status === 200 && copies.length === 1 && /^symplax-backup-\d{4}-\d{2}-\d{2}-\d{4}\.symbak$/.test(copies[0]), JSON.stringify(made.body).slice(0, 200));
    const path = join(process.env.SYMPLAX_BACKUP_DIR!, copies[0]);
    check('readable by Symplax only', (statSync(path).mode & 0o077) === 0);
    check('the state says when, how big, and that it is only on this server', made.body.last?.ok === true && made.body.last.size === statSync(path).size && made.body.last.storage === 'none' && made.body.storageConnected === false);
    const file = readFileSync(path);
    check('the file holds nothing readable', !file.includes('feedface') && !file.includes('CREATE TABLE') && !file.includes(marker));
    const opened = unpackBackup(file, key);
    const sql = gunzipSync(opened.parts.database).toString();
    check('opened with the key it holds the settings, the connection key and the whole database',
      opened.parts.env.toString().includes('ENCRYPTION_KEY=feedface') && opened.parts.hostKey.toString().includes('OPENSSH') && sql.includes('CREATE TABLE') && sql.includes(marker));
    check('and says which Symplax and which address made it', opened.manifest.version === '0.1.6' && opened.manifest.frontendUrl === 'https://symplax.1-2-3-4.sslip.io' && opened.manifest.hostIp === '1.2.3.4');
    const dl = await fetch(`${base}/download/${copies[0]}`, { headers: admin.h });
    const downloaded = Buffer.from(await dl.arrayBuffer());
    check('it can be downloaded, byte for byte', dl.status === 200 && downloaded.equals(file), `status ${dl.status}, ${downloaded.length} of ${file.length} bytes`);
    check('only a name from the list can be asked for, never a path', (await call('GET', '/download/..%2F..%2Fetc%2Fpasswd', admin.h)).status === 404 && (await call('GET', '/download/not-a-backup.symbak', admin.h)).status === 404);

    // ── only the last seven are kept ──
    for (let d = 1; d <= 8; d++) writeFileSync(join(process.env.SYMPLAX_BACKUP_DIR!, `symplax-backup-2026-01-0${d}-0300.symbak`), 'old');
    await svc.runInstanceBackup();
    const kept = readdirSync(process.env.SYMPLAX_BACKUP_DIR!).sort();
    check('only the newest seven stay on the server', kept.length === 7 && !kept.includes('symplax-backup-2026-01-01-0300.symbak') && kept.some((n) => !n.startsWith('symplax-backup-2026-01-0')), kept.join(' '));

    // ── a copy in connected storage ──
    Object.assign(process.env, { BACKUP_S3_BUCKET: 'sx-backups', BACKUP_S3_ENDPOINT: `http://127.0.0.1:${(s.server.address() as any).port}`, BACKUP_S3_ACCESS_KEY_ID: 'k', BACKUP_S3_SECRET_ACCESS_KEY: 's' });
    const withStorage = (await call('POST', '/run', admin.h)).body;
    const remote = () => [...s.objects.keys()].filter((k) => k.startsWith('/sx-backups/symplax-backups/'));
    check('with storage connected, the copy goes there too', withStorage.last?.storage === 'saved' && remote().length === 1 && withStorage.storageConnected === true);
    check('and what is in storage opens with the same key', unpackBackup(s.objects.get(remote()[0])!, key).parts.env.toString().includes('feedface'));
    for (let d = 1; d <= 8; d++) s.objects.set(`/sx-backups/symplax-backups/symplax-backup-2026-01-0${d}-0300.symbak`, Buffer.from('old'));
    await svc.runInstanceBackup();
    check('storage keeps the newest seven as well', remote().length === 7 && !remote().some((k) => k.includes('2026-01-01-0300')), remote().map((k) => k.replace('/sx-backups/symplax-backups/symplax-backup-', '')).sort().join(' '));

    // ── storage down: still saved here, and said so ──
    s.setDown(true);
    const partial = (await call('POST', '/run', admin.h)).body;
    s.setDown(false);
    const noted = await prisma.notification.findMany({ where: { userId: admin.u.id, title: { contains: 'only on this server' } } });
    check('storage that is down does not lose the backup: kept here, and the admin is told', partial.last?.ok === false && /not in your storage/.test(partial.last.error) && noted.length === 1 && readdirSync(process.env.SYMPLAX_BACKUP_DIR!).length >= 7);
    for (const k of ['BACKUP_S3_BUCKET', 'BACKUP_S3_ENDPOINT', 'BACKUP_S3_ACCESS_KEY_ID', 'BACKUP_S3_SECRET_ACCESS_KEY']) delete process.env[k];

    // ── a backup that cannot be made is announced ──
    const realUrl = process.env.DATABASE_URL!;
    process.env.DATABASE_URL = realUrl.replace(/:\d+\//, ':1/');
    const failed = await call('POST', '/run', admin.h);
    process.env.DATABASE_URL = realUrl;
    const state = (await call('GET', '', admin.h)).body;
    check('a backup that cannot be made says why', failed.status === 400 && /pg_dump failed|Could not run pg_dump/.test(failed.body.error), JSON.stringify(failed.body));
    check('it is remembered, and the admin is told in the bell', state.last?.ok === false && (await prisma.notification.count({ where: { userId: admin.u.id, title: 'Symplax could not back itself up' } })) >= 1);
    rmSync(process.env.SYMPLAX_ENV_FILE!);
    check('a missing settings file is explained, not a stack trace', /settings file/.test((await call('POST', '/run', admin.h)).body.error));
    writeFileSync(process.env.SYMPLAX_ENV_FILE!, 'ENCRYPTION_KEY=feedface\nJWT_SECRET=cafe\n');

    // ── rebuilt on another server: the restore tool, then psql into an empty database ──
    const run = promisify(execFile);
    const out = join(dir, 'restored');
    const tool = join(__dirname, '../src/scripts/instance-restore.ts');
    const good = await run('npx', ['tsx', tool, path, out], { env: { ...process.env, SYMPLAX_RECOVERY_KEY: key.toLowerCase().replace(/-/g, ' ') } });
    check('the restore tool opens it with a retyped key, and prints what it says about itself', JSON.parse(good.stdout).version === '0.1.6');
    check('and writes the settings, the connection key and the database', readFileSync(join(out, 'env'), 'utf8').includes('ENCRYPTION_KEY=feedface') && readFileSync(join(out, 'host_key'), 'utf8').includes('OPENSSH') && (statSync(join(out, 'env')).mode & 0o077) === 0 && existsSync(join(out, 'database.sql.gz')));
    let wrong = '';
    try { await run('npx', ['tsx', tool, path, join(dir, 'nope')], { env: { ...process.env, SYMPLAX_RECOVERY_KEY: 'AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA' } }); } catch (e: any) { wrong = e.stderr; }
    check('a wrong key writes nothing and says so', /does not open/.test(wrong) && !existsSync(join(dir, 'nope')), wrong);

    const url = new URL(realUrl);
    const psql = (db: string, ...args: string[]) => execFileSync(PSQL, ['-h', url.hostname, '-p', url.port || '5432', '-U', decodeURIComponent(url.username), '-d', db, '-v', 'ON_ERROR_STOP=1', '-q', '-At', ...args], { env: { ...process.env, PGPASSWORD: decodeURIComponent(url.password) }, encoding: 'utf8' });
    const target = `symplax_restore_scratch_${tag}`;
    psql('postgres', '-c', `CREATE DATABASE ${target}`);
    try {
      execFileSync(PSQL, ['-h', url.hostname, '-p', url.port || '5432', '-U', decodeURIComponent(url.username), '-d', target, '-v', 'ON_ERROR_STOP=1', '-q'], { env: { ...process.env, PGPASSWORD: decodeURIComponent(url.password) }, input: gunzipSync(readFileSync(join(out, 'database.sql.gz'))), stdio: ['pipe', 'ignore', 'pipe'] });
      check('the database loads into a new, empty one without a single error', true);
      check('and the new database has the data', psql(target, '-c', `SELECT count(*) FROM users WHERE email = '${marker}'`).trim() === '1');
      check('with the same number of accounts as the one it came from', psql(target, '-c', 'SELECT count(*) FROM users').trim() === psql(dbName, '-c', 'SELECT count(*) FROM users').trim());
    } finally {
      psql('postgres', '-c', `DROP DATABASE IF EXISTS ${target}`);
    }

    // ── a move to a new address ──
    delete process.env.SYMPLAX_MOVED_FROM;
    check('no move, nothing to reconnect', (await svc.movedFrom()) === null);
    process.env.SYMPLAX_MOVED_FROM = 'https://symplax.1-2-3-4.sslip.io';
    check('after a restore to a new address it is offered', (await svc.movedFrom()) === 'https://symplax.1-2-3-4.sslip.io' && (await call('GET', '', admin.h)).body.movedFrom === 'https://symplax.1-2-3-4.sslip.io');
    await svc.acknowledgeMove();
    check('and goes away once the servers are reconnected', (await svc.movedFrom()) === null);
    process.env.SYMPLAX_MOVED_FROM = 'https://symplax.9-9-9-9.sslip.io';
    check('but a later move is a new one', (await svc.movedFrom()) === 'https://symplax.9-9-9-9.sslip.io');
    delete process.env.SYMPLAX_MOVED_FROM;

    // ── off, and hosted has none of it ──
    check('it can be turned off, and keeps the key', (await call('POST', '/disable', admin.h)).body.enabled === false && (await call('GET', '/key', admin.h)).body.recoveryKey === key);
    let off = ''; try { await svc.runInstanceBackup(); } catch (e: any) { off = e.message; }
    check('and then makes nothing', /not turned on/.test(off));
    process.env.SYMPLAX_MODE = '';
    check('hosted has none of this', (await call('GET', '', admin.h)).status === 404 && (await call('POST', '/run', admin.h)).status === 404);
  } finally {
    await prisma.user.deleteMany({ where: { email: { in: [marker] } } });
    await prisma.notification.deleteMany({ where: { userId: { in: [admin.u.id, member.u.id] } } });
    await (prisma as any).session.deleteMany({ where: { userId: { in: [admin.u.id, member.u.id] } } });
    await prisma.user.deleteMany({ where: { id: { in: [admin.u.id, member.u.id] } } });
    await prisma.instanceSetting.deleteMany({ where: { key: { in: ['instance_backup', 'moved_acknowledged', 'moved_announced'] } } });
    api.close(); s.server.close();
    await prisma.$disconnect();
    rmSync(dir, { recursive: true, force: true });
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
