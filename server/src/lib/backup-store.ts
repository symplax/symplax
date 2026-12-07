/**
 * Where app and database backups are kept.
 *
 * Hosted: Symplax's own S3 bucket, as it always was.
 *
 * Self-hosted, one of two:
 * - Any S3-compatible store (AWS S3, Cloudflare R2, Backblaze B2, Wasabi,
 *   MinIO...) connected from Settings > Storage or named in the environment
 *   (lib/backup-storage-config.ts). Nothing else changes: the agent is handed
 *   short-lived signed links exactly as it is on hosted, and never sees the
 *   store's keys.
 * - Nothing configured: the server's own disk, under /var/lib/symplax/backups.
 *   A backup there dies with the server, so the dashboard says so. The agent
 *   is handed `local:<key>` instead of a link.
 *
 * Every backup row records its store in bucketName. A local one is
 * `local:<serverId>`, so deleting or restoring it later goes to the right
 * server without looking anything else up.
 */
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { prisma } from './prisma';
import { isSelfHosted } from './instance';
import { awsService } from '../services/aws.service';
import { atLeast, queueAgentSelfUpdate } from './agent-self-update';
import { createLocalDownload } from './local-backup-stream';
import { activeStorage } from './backup-storage-config';
import { s3ClientFor } from './s3-client';

export const LOCAL_BACKUP_DIR = '/var/lib/symplax/backups';
const LOCAL_PREFIX = 'local:';
const LOCAL_MIN_AGENT = '2.1.60';
/** The agent that can send a backup on its disk to the API, for a download. */
const LOCAL_DOWNLOAD_MIN_AGENT = '2.1.62';

export type BackupStoreKind = 'aws' | 's3' | 'local';

export function backupStoreKind(env: NodeJS.ProcessEnv = process.env): BackupStoreKind {
  if (!isSelfHosted(env)) return 'aws';
  return activeStorage(env) ? 's3' : 'local';
}

export function isLocalBucket(bucketName: string | null | undefined): boolean {
  return !!bucketName && bucketName.startsWith(LOCAL_PREFIX);
}

/** The server a local backup sits on. */
export function localBackupServer(bucketName: string): string {
  return bucketName.slice(LOCAL_PREFIX.length);
}

/**
 * The operator's store, for a backup that is not on a server's disk. A self-hosted install never
 * falls back to Symplax's hosted storage: with nothing connected, such a backup cannot be reached.
 */
let cached: { key: string; client: S3Client } | null = null;
function operatorS3(): S3Client {
  const config = activeStorage();
  if (!config) throw new StorageNotConnectedError('This backup is in cloud storage that is no longer connected. Connect it again in Settings, then Storage.');
  const key = JSON.stringify(config);
  if (cached?.key !== key) cached = { key, client: s3ClientFor(config) };
  return cached.client;
}

async function hostedBucket(): Promise<string> {
  if (process.env.BACKUP_BUCKET_NAME) return process.env.BACKUP_BUCKET_NAME;
  const buckets = await awsService.listBuckets();
  if (buckets.length === 0) throw new Error('No S3 buckets configured');
  const backupBucket = buckets.find((b) => b.Name?.toLowerCase().includes('backup'));
  return (backupBucket?.Name || buckets[0].Name)!;
}

/**
 * The store a new backup of something on `serverId` goes to. For the server's
 * own disk, an agent too old to write there is brought up to date first and
 * the backup is refused for now, rather than queued to fail.
 */
export async function backupBucketFor(serverId: string): Promise<string> {
  const kind = backupStoreKind();
  if (kind === 'aws') return hostedBucket();
  if (kind === 's3') return activeStorage()!.bucket;

  const server = await prisma.server.findUnique({ where: { id: serverId }, select: { agentVersion: true } });
  if (!atLeast(server?.agentVersion, LOCAL_MIN_AGENT)) {
    const update = await queueAgentSelfUpdate(serverId).catch(() => ({ queued: false as const }));
    throw new Error(update.queued
      ? 'This server is being updated so it can keep backups. Try again in a minute.'
      : `This server's agent (${server?.agentVersion ?? 'unknown'}) cannot keep backups on its own disk. It needs ${LOCAL_MIN_AGENT} or newer.`);
  }
  return `${LOCAL_PREFIX}${serverId}`;
}

/** What the agent writes the backup to: a signed link, or `local:<key>`. */
export async function backupUploadUrl(bucketName: string, key: string, expiresIn = 3600): Promise<string> {
  if (isLocalBucket(bucketName)) return `${LOCAL_PREFIX}${key}`;
  if (isSelfHosted()) {
    return getSignedUrl(operatorS3(), new PutObjectCommand({ Bucket: bucketName, Key: key, ContentType: 'application/x-tar' }), { expiresIn });
  }
  return awsService.getSignedUploadUrl(bucketName, key, expiresIn);
}

/** What the agent restores from: a signed link, or `local:<key>`. */
export async function backupRestoreUrl(bucketName: string, key: string): Promise<string> {
  if (isLocalBucket(bucketName)) return `${LOCAL_PREFIX}${key}`;
  return backupDownloadUrl(bucketName, key);
}

/**
 * A link a person can download the backup from. For a backup on the server's
 * own disk it is the API's relay, `/api/backup-stream/<token>`, a path the
 * dashboard puts its API address in front of; the agent is asked to send the
 * file there.
 */
export async function backupDownloadUrl(bucketName: string, key: string, expiresIn = 3600, filename?: string): Promise<string> {
  if (isLocalBucket(bucketName)) {
    const serverId = localBackupServer(bucketName);
    const server = await prisma.server.findUnique({ where: { id: serverId }, select: { agentVersion: true, status: true } });
    if (server?.status !== 'online') {
      throw new LocalBackupError(`This backup is kept on its server's disk, and the server is offline. It is at ${LOCAL_BACKUP_DIR}/${key}.`);
    }
    if (!atLeast(server.agentVersion, LOCAL_DOWNLOAD_MIN_AGENT)) {
      const update = await queueAgentSelfUpdate(serverId).catch(() => ({ queued: false as const }));
      throw new LocalBackupError(update.queued
        ? 'This server is being updated so it can send its backups. Try again in a minute.'
        : `This backup is at ${LOCAL_BACKUP_DIR}/${key} on its server, whose agent is too old to send it.`);
    }
    const token = createLocalDownload(serverId, filename || key.split('/').pop() || 'backup');
    await prisma.serverAction.create({
      data: { serverId, type: 'backup_send_local', payload: { key, token, path: `/backup-stream/${token}/upload` } },
    });
    return `/api/backup-stream/${token}`;
  }
  if (isSelfHosted()) {
    return getSignedUrl(operatorS3(), new GetObjectCommand({
      Bucket: bucketName,
      Key: key,
      ...(filename ? { ResponseContentDisposition: `attachment; filename="${filename}"` } : {}),
    }), { expiresIn });
  }
  return awsService.getSignedDownloadUrl(bucketName, key, expiresIn, filename);
}

export async function deleteBackupObject(bucketName: string, key: string): Promise<void> {
  if (isLocalBucket(bucketName)) {
    await prisma.serverAction.create({
      data: { serverId: localBackupServer(bucketName), type: 'backup_delete_local', payload: { key } },
    });
    return;
  }
  if (isSelfHosted()) {
    await operatorS3().send(new DeleteObjectCommand({ Bucket: bucketName, Key: key }));
    return;
  }
  await awsService.deleteObject(bucketName, key);
}

export class StorageNotConnectedError extends Error {
  readonly status = 409;
}

/** A backup that can only be used on the server it was taken on. */
export class LocalBackupError extends Error {
  readonly status = 409;
}

/** Refuses to restore a local backup anywhere but the server that holds it. */
export function assertRestorableOn(bucketName: string, serverId: string): void {
  if (isLocalBucket(bucketName) && localBackupServer(bucketName) !== serverId) {
    throw new LocalBackupError('This backup is kept on a different server\'s disk, so it can only be restored there.');
  }
}
