/**
 * A self-hosted Symplax backing itself up.
 *
 * Once an admin turns it on (and has been shown the recovery key), a backup is made every night
 * and before every update: the database, the settings file and the key for the install's own
 * server, in one encrypted file (lib/instance-backup-format.ts). The last seven are kept on this
 * server, and also in the connected backup storage when there is one. A server that dies takes
 * its own disk with it, so the copy in storage is the one that matters; the dashboard says so.
 *
 * Hosted has its own, older job (system-backup.service.ts) and does not use this.
 */
import cron from 'node-cron';
import { spawn } from 'child_process';
import { createGzip } from 'zlib';
import { existsSync } from 'fs';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'fs/promises';
import { join } from 'path';
import { PutObjectCommand, ListObjectsV2Command, DeleteObjectsCommand } from '@aws-sdk/client-s3';
import { prisma } from '../lib/prisma';
import { isSelfHosted } from '../lib/instance';
import { createNotification } from '../lib/notify';
import { encrypt, decrypt } from './encryption.service';
import { activeStorage } from '../lib/backup-storage-config';
import { s3ClientFor } from '../lib/s3-client';
import { newRecoveryKey, packBackup } from '../lib/instance-backup-format';

const KEEP = 7;
const MAX_DATABASE_BYTES = 512 * 1024 * 1024;
const SETTING = 'instance_backup';
const REMOTE_PREFIX = 'symplax-backups/';
const FILE_NAME = /^symplax-backup-\d{4}-\d{2}-\d{2}-\d{4}\.symbak$/;

const dir = () => process.env.SYMPLAX_BACKUP_DIR || '/var/lib/symplax/instance-backups';
const envFile = () => process.env.SYMPLAX_ENV_FILE || '/run/symplax/env';
const hostKeyFile = () => process.env.SYMPLAX_HOST_KEY_FILE || '/run/symplax/host_key';

type Stored = {
  recoveryKey: string;
  enabled: boolean;
  lastAt?: string;
  lastOk?: boolean;
  lastError?: string | null;
  lastSize?: number;
  /** Whether the last copy also reached the connected storage. */
  lastStorage?: 'saved' | 'none' | 'failed';
};

async function read(): Promise<Stored | null> {
  const row = await prisma.instanceSetting.findUnique({ where: { key: SETTING } });
  if (!row) return null;
  try { return JSON.parse(decrypt(row.value)); } catch { return null; }
}
async function write(s: Stored) {
  const value = encrypt(JSON.stringify(s));
  await prisma.instanceSetting.upsert({ where: { key: SETTING }, create: { key: SETTING, value }, update: { value } });
}

/** Turns backups on. The key is made the first time and kept, so it never changes under a saved copy. */
export async function enableInstanceBackup(): Promise<string> {
  const current = await read();
  const next: Stored = { ...(current ?? {}), recoveryKey: current?.recoveryKey ?? newRecoveryKey(), enabled: true };
  await write(next);
  return next.recoveryKey;
}
export async function disableInstanceBackup() {
  const current = await read();
  if (current) await write({ ...current, enabled: false });
}
export async function recoveryKey(): Promise<string | null> { return (await read())?.recoveryKey ?? null; }
export async function instanceBackupEnabled(): Promise<boolean> { return !!(await read())?.enabled; }

function dumpBinary(): string {
  const versioned = '/usr/lib/postgresql/16/bin/pg_dump';
  return process.env.PG_DUMP_BIN || (existsSync(versioned) ? versioned : 'pg_dump');
}

/** pg_dump, gzipped, held in memory. Plain SQL, so a restore needs nothing but psql. */
export function dumpDatabase(databaseUrl = process.env.DATABASE_URL || ''): Promise<Buffer> {
  let url: URL;
  try { url = new URL(databaseUrl); } catch { return Promise.reject(new Error('DATABASE_URL is not set.')); }
  const args = ['-h', url.hostname, '-p', url.port || '5432', '-U', decodeURIComponent(url.username), '-d', url.pathname.slice(1), '--no-owner', '--no-privileges'];
  const child = spawn(dumpBinary(), args, { env: { ...process.env, PGPASSWORD: decodeURIComponent(url.password) } });
  const gz = createGzip();
  const chunks: Buffer[] = [];
  let size = 0, stderr = '', tooBig = false;
  gz.on('data', (c: Buffer) => { size += c.length; chunks.push(c); if (size > MAX_DATABASE_BYTES && !tooBig) { tooBig = true; child.kill(); } });
  child.stdout.pipe(gz);
  child.stderr.on('data', (c) => { stderr = (stderr + c).slice(-600); });
  // Both are watched from the start: either can finish first.
  const compressed = new Promise<void>((resolve) => gz.on('end', () => resolve()));
  const exited = new Promise<number | null>((resolve, reject) => {
    child.on('error', (e) => reject(new Error(`Could not run pg_dump: ${e.message}`)));
    child.on('close', (code) => resolve(code));
  });
  return Promise.all([compressed, exited]).then(([, code]) => {
    if (tooBig) throw new Error('The database is larger than 512 MB, which is more than this backup can hold.');
    if (code !== 0) throw new Error(`pg_dump failed: ${stderr.trim() || `exit ${code}`}`);
    return Buffer.concat(chunks);
  });
}

const stamp = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}`;
};

async function prune() {
  const names = (await readdir(dir()).catch(() => [])).filter((n) => FILE_NAME.test(n)).sort();
  for (const old of names.slice(0, Math.max(0, names.length - KEEP))) await rm(join(dir(), old), { force: true });
}

async function sendToStorage(name: string, file: Buffer): Promise<'saved' | 'none'> {
  const config = activeStorage();
  if (!config) return 'none';
  const client = s3ClientFor(config);
  try {
    await client.send(new PutObjectCommand({ Bucket: config.bucket, Key: REMOTE_PREFIX + name, Body: file, ContentType: 'application/octet-stream' }));
    const listed = await client.send(new ListObjectsV2Command({ Bucket: config.bucket, Prefix: REMOTE_PREFIX }));
    const keys = (listed.Contents ?? []).map((o) => o.Key!).filter((k) => FILE_NAME.test(k.slice(REMOTE_PREFIX.length))).sort();
    const old = keys.slice(0, Math.max(0, keys.length - KEEP));
    if (old.length) await client.send(new DeleteObjectsCommand({ Bucket: config.bucket, Delete: { Objects: old.map((Key) => ({ Key })) } }));
    return 'saved';
  } finally {
    client.destroy();
  }
}

async function tellAdmins(title: string, message: string) {
  const admins = await prisma.user.findMany({ where: { isAdmin: true }, select: { id: true } });
  for (const a of admins) await createNotification(a.id, { title, message, type: 'error', category: 'System' });
}

export type BackupResult = { name: string; size: number; storage: 'saved' | 'none' };

/** Makes one backup now. Throws, after recording and announcing why, when it cannot. */
export async function runInstanceBackup(): Promise<BackupResult> {
  const state = await read();
  if (!state?.enabled) throw new Error('Backups are not turned on.');
  const now = new Date();
  try {
    const [env, hostKey, database] = await Promise.all([
      readFile(envFile()).catch(() => { throw new Error('The settings file is not available to Symplax. Run the installer again to update it.'); }),
      readFile(hostKeyFile()).catch(() => Buffer.alloc(0)),
      dumpDatabase(),
    ]);
    const file = packBackup(
      { version: (process.env.SYMPLAX_VERSION || 'dev').trim(), createdAt: now.toISOString(), frontendUrl: process.env.FRONTEND_URL || '', hostIp: process.env.SYMPLAX_HOST_IP || '' },
      { env, hostKey, database },
      state.recoveryKey,
    );
    const name = `symplax-backup-${stamp(now)}.symbak`;
    await mkdir(dir(), { recursive: true, mode: 0o700 });
    await writeFile(join(dir(), name), file, { mode: 0o600 });
    await prune();
    let storage: 'saved' | 'none' | 'failed' = 'none';
    let storageError: string | null = null;
    try { storage = await sendToStorage(name, file); } catch (e: any) { storage = 'failed'; storageError = e?.message || 'unknown error'; }
    await write({ ...state, lastAt: now.toISOString(), lastOk: storage !== 'failed', lastError: storageError && `Saved on this server, but not in your storage: ${storageError}`, lastSize: file.length, lastStorage: storage });
    if (storage === 'failed') await tellAdmins('Symplax backup is only on this server', `The backup could not be saved to your storage (${storageError}). Check Settings, then Storage.`);
    return { name, size: file.length, storage: storage === 'failed' ? 'none' : storage };
  } catch (e: any) {
    const message = String(e?.message || e).slice(0, 300);
    await write({ ...state, lastAt: now.toISOString(), lastOk: false, lastError: message, lastStorage: undefined });
    await tellAdmins('Symplax could not back itself up', message);
    throw e;
  }
}

export async function listInstanceBackups() {
  const names = (await readdir(dir()).catch(() => [])).filter((n) => FILE_NAME.test(n)).sort().reverse();
  return Promise.all(names.map(async (name) => ({ name, size: (await stat(join(dir(), name))).size })));
}

/** The file for a name from the list, or null. Only names the list can contain: never a path. */
export async function backupFile(name: string): Promise<Buffer | null> {
  if (!FILE_NAME.test(name)) return null;
  return readFile(join(dir(), name)).catch(() => null);
}

export async function instanceBackupState() {
  const s = await read();
  return {
    enabled: !!s?.enabled,
    storageConnected: !!activeStorage(),
    movedFrom: await movedFrom(),
    last: s?.lastAt ? { at: s.lastAt, ok: !!s.lastOk, error: s.lastError ?? null, size: s.lastSize ?? 0, storage: s.lastStorage ?? 'none' } : null,
    copies: await listInstanceBackups(),
  };
}

/**
 * Set by a restore onto a server with a new address (SYMPLAX_MOVED_FROM, the old one). Until the
 * admin has reconnected the servers it is offered on the Storage tab and announced once in the bell.
 */
const MOVE_SETTING = 'moved_acknowledged';
export async function movedFrom(): Promise<string | null> {
  const from = (process.env.SYMPLAX_MOVED_FROM || '').trim();
  if (!from) return null;
  const done = await prisma.instanceSetting.findUnique({ where: { key: MOVE_SETTING } });
  return done?.value === from ? null : from;
}
export async function acknowledgeMove() {
  const from = (process.env.SYMPLAX_MOVED_FROM || '').trim();
  if (from) await prisma.instanceSetting.upsert({ where: { key: MOVE_SETTING }, create: { key: MOVE_SETTING, value: from }, update: { value: from } });
}
async function announceMove() {
  const from = await movedFrom();
  if (!from) return;
  const told = await prisma.instanceSetting.findUnique({ where: { key: 'moved_announced' } });
  if (told?.value === from) return;
  await prisma.instanceSetting.upsert({ where: { key: 'moved_announced' }, create: { key: 'moved_announced', value: from }, update: { value: from } });
  const admins = await prisma.user.findMany({ where: { isAdmin: true }, select: { id: true } });
  for (const a of admins) {
    await createNotification(a.id, { title: 'Symplax has a new address', message: 'Your servers still look for the old one. Open Settings, then Storage, and reconnect them.', type: 'warning', category: 'System' });
  }
}

export function startInstanceBackupScheduler(): void {
  if (!isSelfHosted()) return;
  const soon = setTimeout(() => { announceMove().catch(() => {}); }, 60_000);
  soon.unref?.();
  // Half past three, server time: quiet, and after most people's own jobs.
  cron.schedule('30 3 * * *', () => {
    runInstanceBackup().catch((e) => console.error('[instance-backup] failed:', e?.message || e));
  });
}
