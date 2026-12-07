/**
 * Backup storage connected from Settings > Storage on a self-hosted install: what the form becomes,
 * the check before it is saved, that backups already taken can never be stranded, and that the
 * agent's own upload and download code works with the links the API signs.
 *
 * Runs against a scratch database and a small stand-in store. Against a real one (MinIO), set
 * SX_TEST_S3_ENDPOINT, SX_TEST_S3_KEY and SX_TEST_S3_SECRET.
 *
 *   DATABASE_URL=postgresql://.../symplax_scratch npx tsx tests/backup-storage.test.ts
 */
import http from 'http';
import express from 'express';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { mkdtempSync, writeFileSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { randomBytes } from 'crypto';

process.env.JWT_SECRET ||= 'scratch-jwt-secret-for-storage-tests';
process.env.ENCRYPTION_KEY ||= '0'.repeat(64);
for (const k of Object.keys(process.env)) if (k.startsWith('BACKUP_S3_')) delete process.env[k];

const dbName = (process.env.DATABASE_URL || '').split('?')[0].split('/').pop() || '';
if (!dbName.includes('scratch')) {
  console.error(`refusing to run: the database "${dbName}" is not a scratch database, and this test deletes rows`);
  process.exit(1);
}

let passed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail = '') {
  if (ok) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

/** Enough of S3 for path-style signed requests. It knows one access key and the buckets given. */
function standIn(buckets: string[], key: string) {
  const objects = new Map<string, Buffer>();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://x');
    const [bucket] = url.pathname.slice(1).split('/');
    const fail = (status: number, code: string) => { res.writeHead(status, { 'Content-Type': 'application/xml' }); res.end(req.method === 'HEAD' ? undefined : `<Error><Code>${code}</Code></Error>`); };
    const used = (url.searchParams.get('X-Amz-Credential') || req.headers.authorization || '');
    if (!used.includes(key)) return fail(403, 'InvalidAccessKeyId');
    if (!buckets.includes(bucket)) return fail(404, 'NoSuchBucket');
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const id = url.pathname;
      if (req.method === 'PUT') { objects.set(id, Buffer.concat(chunks)); return res.end(); }
      if (req.method === 'DELETE') { objects.delete(id); res.writeHead(204); return res.end(); }
      const found = objects.get(id);
      if (!found) return fail(404, 'NoSuchKey');
      res.writeHead(200, { 'Content-Length': String(found.length) });
      res.end(req.method === 'HEAD' ? undefined : found);
    });
  });
  return { server, objects };
}

async function main() {
  const cfg = await import('../src/lib/backup-storage-config');
  const store = await import('../src/lib/backup-store');
  const { testStorage, s3ClientFor } = await import('../src/lib/s3-client');
  const keys = { accessKeyId: 'AKIDSCRATCH', secretAccessKey: 'scratch-secret-value' };

  // ── what the form becomes ──
  const ok = (body: any) => { const r = cfg.resolveStorageInput({ bucket: 'sx-backups', ...keys, ...body }); return r.ok ? r.config : null; };
  const no = (body: any) => !cfg.resolveStorageInput({ bucket: 'sx-backups', ...keys, ...body }).ok;
  check('AWS: a region and no endpoint', ok({ provider: 'aws', region: 'EU-central-1' })?.region === 'eu-central-1' && ok({ provider: 'aws', region: 'eu-central-1' })?.endpoint === undefined);
  check('R2: the endpoint comes from the account id', ok({ provider: 'r2', accountId: 'A'.repeat(32) })?.endpoint === `https://${'a'.repeat(32)}.r2.cloudflarestorage.com`);
  check('B2, Wasabi, Spaces and Hetzner: the endpoint comes from the region',
    ok({ provider: 'b2', region: 'us-west-004' })?.endpoint === 'https://s3.us-west-004.backblazeb2.com'
    && ok({ provider: 'wasabi', region: 'eu-central-1' })?.endpoint === 'https://s3.eu-central-1.wasabisys.com'
    && ok({ provider: 'spaces', region: 'fra1' })?.endpoint === 'https://fra1.digitaloceanspaces.com'
    && ok({ provider: 'hetzner', region: 'fsn1' })?.endpoint === 'https://fsn1.your-objectstorage.com');
  check('another service: the endpoint as typed', ok({ provider: 'other', endpoint: 'https://s3.example.test/' })?.endpoint === 'https://s3.example.test');
  check('a region cannot smuggle in another address', no({ provider: 'b2', region: 'x.evil.test/' }) && no({ provider: 'aws', region: 'a@b' }));
  check('an endpoint with a password, a query or another protocol is refused',
    no({ provider: 'other', endpoint: 'https://u:p@host.test' }) && no({ provider: 'other', endpoint: 'https://host.test/?a=1' }) && no({ provider: 'other', endpoint: 'file:///etc' }) && no({ provider: 'other', endpoint: 'not a url' }));
  check('missing fields and odd bucket names are refused', no({ provider: 'aws' }) && no({ provider: 'aws', region: 'eu-west-1', bucket: 'a/b' }) && no({ provider: 'aws', region: 'eu-west-1', secretAccessKey: '' }));

  // ── the store: a real one if given, otherwise the stand-in ──
  const real = process.env.SX_TEST_S3_ENDPOINT;
  const stand = standIn(['sx-backups', 'sx-other'], keys.accessKeyId);
  await new Promise<void>((r) => stand.server.listen(0, '127.0.0.1', r));
  const endpoint = real || `http://127.0.0.1:${(stand.server.address() as any).port}`;
  if (real) {
    keys.accessKeyId = process.env.SX_TEST_S3_KEY!;
    keys.secretAccessKey = process.env.SX_TEST_S3_SECRET!;
    const { CreateBucketCommand } = await import('@aws-sdk/client-s3');
    for (const Bucket of ['sx-backups', 'sx-other']) {
      await s3ClientFor(ok({ provider: 'other', endpoint })!).send(new CreateBucketCommand({ Bucket })).catch(() => {});
    }
  }
  console.log(`      (store: ${real ? 'a real S3-compatible server' : 'the stand-in'})`);
  const good = ok({ provider: 'other', endpoint })!;

  const worked = await testStorage(good);
  check('the check passes for good settings', worked === null, String(worked));
  check('and says there is no such bucket', /no bucket/i.test(String(await testStorage({ ...good, bucket: 'sx-missing' }))), String(await testStorage({ ...good, bucket: 'sx-missing' })));
  check('and that the access key was not recognised', /access key/i.test(String(await testStorage({ ...good, accessKeyId: 'AKIDWRONG' }))), String(await testStorage({ ...good, accessKeyId: 'AKIDWRONG' })));
  if (real) check('and that the secret does not match', /secret key/i.test(String(await testStorage({ ...good, secretAccessKey: 'wrong' }))), String(await testStorage({ ...good, secretAccessKey: 'wrong' })));
  check('and that an address cannot be reached', /could not be reached/i.test(String(await testStorage({ ...good, endpoint: 'http://127.0.0.1:1' }))));

  // ── the routes, over HTTP, with real rows ──
  const { prisma } = await import('../src/lib/prisma');
  const { generateToken } = await import('../src/lib/jwt');
  const routes = (await import('../src/routes/instance-storage.routes')).default;
  const app = express();
  app.use(express.json());
  app.use('/api/instance/storage', routes);
  const api = http.createServer(app);
  await new Promise<void>((r) => api.listen(0, r));
  const base = `http://127.0.0.1:${(api.address() as any).port}/api/instance/storage`;

  process.env.SYMPLAX_MODE = 'selfhosted';
  await prisma.instanceSetting.deleteMany({ where: { key: 'backup_storage' } });
  const tag = `${Date.now()}`;
  const mkUser = async (isAdmin: boolean, name: string) => {
    const u = await prisma.user.create({ data: { email: `${name}-${tag}@example.test`, password: 'x', name, isAdmin } as any });
    const token = generateToken({ userId: u.id, email: u.email, isAdmin });
    await (prisma as any).session.create({ data: { userId: u.id, token, ua: 'test', ip: '127.0.0.1' } });
    return { u, h: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } };
  };
  const admin = await mkUser(true, 'storage-admin');
  const member = await mkUser(false, 'storage-member');
  const call = async (method: string, h: Record<string, string>, body?: unknown) => {
    const res = await fetch(base, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
  };
  const form = (over: Record<string, string> = {}) => ({ provider: 'other', endpoint, bucket: 'sx-backups', ...keys, ...over });

  const srv = await (prisma.server as any).create({ data: { name: `st-${tag}`, ipAddress: '198.51.100.7', port: 22, username: 'root', status: 'online', user: { connect: { id: admin.u.id } } } });
  const db = await (prisma.database as any).create({ data: { name: `st-${tag}`, engine: 'POSTGRES', version: '16', containerName: `st-${tag}`, status: 'running', port: 5433, username: 'u', password: 'p', server: { connect: { id: srv.id } }, user: { connect: { id: admin.u.id } } } });
  const mkBackup = (bucketName: string, s3Key: string) => prisma.databaseBackup.create({ data: { databaseId: db.id, serverId: srv.id, bucketName, s3Key, status: 'completed', engine: 'POSTGRES' } });

  try {
    check('someone who is not the admin is refused', (await call('GET', member.h)).status === 403 && (await call('POST', member.h, form())).status === 403 && (await call('DELETE', member.h)).status === 403);
    const start = await call('GET', admin.h);
    check('nothing connected: the servers\' own disks', start.body.storage === null && start.body.source === null && store.backupStoreKind() === 'local');

    const bad = await call('POST', admin.h, form({ bucket: 'sx-missing' }));
    check('settings that fail the check are not saved', bad.status === 400 && /no bucket/i.test(bad.body.error) && cfg.activeStorage() === null);

    await mkBackup(`local:${srv.id}`, 'database-backups/old/disk.sql.gz');
    const connected = await call('POST', admin.h, form());
    check('connecting works with backups already on a server\'s disk', connected.status === 200 && connected.body.source === 'dashboard' && connected.body.storage.bucket === 'sx-backups', JSON.stringify(connected.body));
    check('the secret never comes back, only the end of the access key', !JSON.stringify(connected.body).includes(keys.secretAccessKey) && connected.body.storage.accessKeyHint === keys.accessKeyId.slice(-4));
    const row = await prisma.instanceSetting.findUnique({ where: { key: 'backup_storage' } });
    check('it is stored encrypted', !!row && row.value.startsWith('enc:') && !row.value.includes(keys.secretAccessKey));
    await cfg.loadStorageConfig();
    check('and is read back after a restart', cfg.activeStorage()?.bucket === 'sx-backups' && store.backupStoreKind() === 's3' && (await store.backupBucketFor(srv.id)) === 'sx-backups');

    // ── a backup through the agent's own code, with the links the API signs ──
    const agent: string = (await import('../src/lib/agent-template')).agentScript;
    const code = agent.slice(agent.indexOf("LOCAL_BACKUP_DIR = '/var/lib/symplax/backups'"), agent.indexOf('def get_storage_id'));
    const dir = mkdtempSync(join(tmpdir(), 'sx-st-'));
    const dump = randomBytes(3 * 1024 * 1024);
    writeFileSync(join(dir, 'in.gz'), dump);
    const key = `database-backups/${db.id}/${tag}.sql.gz`;
    const run = async (body: string) => {
      writeFileSync(join(dir, 't.py'), 'import os, sys, shutil, urllib.request\n' + code + '\n' + body);
      await promisify(execFile)('python3', ['-I', join(dir, 't.py')]);
    };
    await run(`assert upload_file(${JSON.stringify(await store.backupUploadUrl('sx-backups', key))}, ${JSON.stringify(join(dir, 'in.gz'))}) == 200`);
    await run(`fetch_backup(${JSON.stringify(await store.backupRestoreUrl('sx-backups', key))}, ${JSON.stringify(join(dir, 'out.gz'))})`);
    check('the agent uploads a 3 MB backup and restores exactly the same bytes', readFileSync(join(dir, 'out.gz')).equals(dump));
    const download = await fetch(await store.backupDownloadUrl('sx-backups', key, 60, 'backup.sql.gz'));
    check('the download link gives the same file', download.ok && Buffer.from(await download.arrayBuffer()).equals(dump), String(download.status));
    const saved = await mkBackup('sx-backups', key);

    // ── backups already taken are never stranded ──
    const refusedOff = await call('DELETE', admin.h);
    check('disconnecting is refused while a cloud backup exists', refusedOff.status === 409 && /1 backup/.test(refusedOff.body.error) && cfg.activeStorage() !== null);
    const moved = await call('POST', admin.h, form({ bucket: 'sx-other' }));
    check('so is moving to another bucket', moved.status === 400 && /another bucket/i.test(moved.body.error) && cfg.activeStorage()?.bucket === 'sx-backups', JSON.stringify(moved.body));
    check('saving the same storage again (new keys) is allowed', (await call('POST', admin.h, form())).status === 200);
    await prisma.databaseBackup.update({ where: { id: saved.id }, data: { s3Key: 'database-backups/elsewhere/missing.sql.gz' } });
    const blind = await call('POST', admin.h, form());
    check('the same bucket name where the backup cannot be seen (another account) is refused', blind.status === 400 && /cannot see/i.test(blind.body.error), JSON.stringify(blind.body));
    await prisma.databaseBackup.update({ where: { id: saved.id }, data: { s3Key: key } });

    await store.deleteBackupObject('sx-backups', key);
    check('deleting a backup removes it from the store', !(await fetch(await store.backupDownloadUrl('sx-backups', key, 60))).ok);
    await prisma.databaseBackup.delete({ where: { id: saved.id } });
    const off = await call('DELETE', admin.h);
    check('with no cloud backups left, it disconnects', off.status === 200 && off.body.storage === null && store.backupStoreKind() === 'local');
    let message = '';
    try { await store.backupDownloadUrl('sx-backups', key); } catch (e: any) { message = `${e.status} ${e.message}`; }
    check('a cloud backup with nothing connected says so, and never reaches for Symplax\'s own storage', /^409 .*no longer connected/.test(message), message);

    // ── the environment file still wins ──
    Object.assign(process.env, { BACKUP_S3_BUCKET: 'from-env', BACKUP_S3_ACCESS_KEY_ID: 'AKIDENV1234', BACKUP_S3_SECRET_ACCESS_KEY: 'env-secret' });
    const env = await call('GET', admin.h);
    check('set in the environment: shown as such', env.body.source === 'env' && env.body.storage.bucket === 'from-env' && !JSON.stringify(env.body).includes('env-secret'));
    check('and cannot be changed from the dashboard', (await call('POST', admin.h, form())).status === 409 && (await call('DELETE', admin.h)).status === 409);
    for (const k of ['BACKUP_S3_BUCKET', 'BACKUP_S3_ACCESS_KEY_ID', 'BACKUP_S3_SECRET_ACCESS_KEY']) delete process.env[k];

    delete process.env.SYMPLAX_MODE;
    check('hosted has none of this', (await call('GET', admin.h)).status === 404 && (await call('POST', admin.h, form())).status === 404);
  } finally {
    await prisma.databaseBackup.deleteMany({ where: { databaseId: db.id } });
    await prisma.database.delete({ where: { id: db.id } });
    await prisma.server.delete({ where: { id: srv.id } });
    await prisma.instanceSetting.deleteMany({ where: { key: 'backup_storage' } });
    await (prisma as any).session.deleteMany({ where: { userId: { in: [admin.u.id, member.u.id] } } });
    await prisma.user.deleteMany({ where: { id: { in: [admin.u.id, member.u.id] } } });
    api.close();
    stand.server.close();
    await prisma.$disconnect();
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
