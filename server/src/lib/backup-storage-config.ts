/**
 * The S3-compatible store a self-hosted install keeps backups in.
 *
 * Connected from Settings > Storage and kept here, encrypted, in instance_settings. An install that
 * sets BACKUP_S3_BUCKET in its environment uses that instead, all of it: half of one account's
 * settings mixed with half of another's would be worse than either. With neither, backups stay on
 * each server's own disk. Read at start-up and again after a save, so callers read it directly.
 */
import { z } from 'zod';
import { prisma } from './prisma';
import { encrypt, decrypt } from '../services/encryption.service';

export const PROVIDERS = ['aws', 'r2', 'b2', 'wasabi', 'spaces', 'hetzner', 'other'] as const;
export type Provider = (typeof PROVIDERS)[number];

export type StorageConfig = {
  provider: Provider;
  bucket: string;
  /** Absent for AWS itself. */
  endpoint?: string;
  region: string;
  pathStyle: boolean;
  accessKeyId: string;
  secretAccessKey: string;
};

const text = (max: number) => z.string().trim().min(1).max(max);
const regionName = z.string().trim().toLowerCase().regex(/^[a-z0-9-]{2,40}$/, 'That does not look like a region, for example eu-central-1.');

const inputSchema = z.object({
  provider: z.enum(PROVIDERS),
  bucket: z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,62}$/, 'That does not look like a bucket name.'),
  region: z.string().trim().max(40).optional(),
  accountId: z.string().trim().max(64).optional(),
  endpoint: z.string().trim().max(300).optional(),
  accessKeyId: text(200),
  secretAccessKey: text(300),
});

/** Where each service answers, from the one thing a person knows about their account there. */
const ENDPOINT_BY_REGION: Partial<Record<Provider, (region: string) => string>> = {
  b2: (r) => `https://s3.${r}.backblazeb2.com`,
  wasabi: (r) => `https://s3.${r}.wasabisys.com`,
  spaces: (r) => `https://${r}.digitaloceanspaces.com`,
  hetzner: (r) => `https://${r}.your-objectstorage.com`,
};

export type Resolved = { ok: true; config: StorageConfig } | { ok: false; error: string };

/** What the form sends, turned into what the S3 client needs. */
export function resolveStorageInput(body: unknown): Resolved {
  const parsed = inputSchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = String(issue?.path[0] ?? '');
    return { ok: false, error: field === 'bucket' ? issue.message : 'Fill in every field.' };
  }
  const { provider, bucket, accessKeyId, secretAccessKey } = parsed.data;
  const base = { provider, bucket, accessKeyId, secretAccessKey };

  if (provider === 'r2') {
    const account = (parsed.data.accountId ?? '').toLowerCase();
    if (!/^[a-f0-9]{32}$/.test(account)) return { ok: false, error: 'The Cloudflare account ID is 32 letters and numbers.' };
    return { ok: true, config: { ...base, endpoint: `https://${account}.r2.cloudflarestorage.com`, region: 'auto', pathStyle: true } };
  }
  if (provider === 'other') {
    let url: URL;
    try { url = new URL(parsed.data.endpoint ?? ''); } catch { return { ok: false, error: 'Enter the endpoint as a full address, starting with https://' }; }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      return { ok: false, error: 'Enter the endpoint as a plain https:// address.' };
    }
    return { ok: true, config: { ...base, endpoint: url.toString().replace(/\/+$/, ''), region: parsed.data.region || 'auto', pathStyle: true } };
  }
  const region = regionName.safeParse(parsed.data.region ?? '');
  if (!region.success) return { ok: false, error: 'Enter the region, for example eu-central-1.' };
  if (provider === 'aws') return { ok: true, config: { ...base, region: region.data, pathStyle: false } };
  return { ok: true, config: { ...base, endpoint: ENDPOINT_BY_REGION[provider]!(region.data), region: region.data, pathStyle: true } };
}

const KEY = 'backup_storage';
let stored: StorageConfig | null = null;

function fromEnv(env: NodeJS.ProcessEnv): StorageConfig | null {
  if (!env.BACKUP_S3_BUCKET) return null;
  const endpoint = env.BACKUP_S3_ENDPOINT || undefined;
  return {
    provider: endpoint ? 'other' : 'aws',
    bucket: env.BACKUP_S3_BUCKET,
    endpoint,
    region: env.BACKUP_S3_REGION || (endpoint ? 'auto' : 'us-east-1'),
    // Most S3-compatible stores (MinIO above all) only answer path-style URLs.
    pathStyle: endpoint ? env.BACKUP_S3_PATH_STYLE !== 'false' : false,
    accessKeyId: env.BACKUP_S3_ACCESS_KEY_ID || '',
    secretAccessKey: env.BACKUP_S3_SECRET_ACCESS_KEY || '',
  };
}

/** The store in use, or null for the servers' own disks. The environment wins as a whole. */
export function activeStorage(env: NodeJS.ProcessEnv = process.env): StorageConfig | null {
  return fromEnv(env) ?? stored;
}

export function storageSource(env: NodeJS.ProcessEnv = process.env): 'env' | 'dashboard' | null {
  if (fromEnv(env)) return 'env';
  return stored ? 'dashboard' : null;
}

export async function loadStorageConfig(): Promise<void> {
  try {
    const row = await prisma.instanceSetting.findUnique({ where: { key: KEY } });
    stored = row ? JSON.parse(decrypt(row.value)) : null;
  } catch (e) {
    console.error('[Backups] could not read the saved storage settings:', (e as Error).message);
    stored = null;
  }
}

export async function saveStorageConfig(config: StorageConfig): Promise<void> {
  const value = encrypt(JSON.stringify(config));
  await prisma.instanceSetting.upsert({ where: { key: KEY }, create: { key: KEY, value }, update: { value } });
  stored = config;
}

export async function clearStorageConfig(): Promise<void> {
  await prisma.instanceSetting.deleteMany({ where: { key: KEY } });
  stored = null;
}
