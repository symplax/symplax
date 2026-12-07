/**
 * The S3 client for a self-hosted install's own store, and the check run before its settings are
 * saved: a small file is written, read back and removed, through signed links like the ones the
 * agents are given.
 */
import { randomUUID } from 'crypto';
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { StorageConfig } from './backup-storage-config';

export function s3ClientFor(config: StorageConfig): S3Client {
  return new S3Client({
    region: config.region,
    ...(config.endpoint ? { endpoint: config.endpoint } : {}),
    forcePathStyle: config.pathStyle,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    // Otherwise a signed upload link carries the checksum of an empty file, which a store that
    // checks it refuses, and several S3-compatible stores do not know the parameters at all.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
}

/** What went wrong, in words a person can act on. */
export function explainStorageError(code: string): string {
  if (/NoSuchBucket/i.test(code)) return 'There is no bucket with that name.';
  if (/InvalidAccessKeyId|InvalidArgument.*credential|Unauthorized/i.test(code)) return 'The access key was not recognised.';
  if (/SignatureDoesNotMatch/i.test(code)) return 'The secret key does not match the access key.';
  if (/AccessDenied|Forbidden|403/i.test(code)) return 'Those keys are not allowed to read and write this bucket.';
  if (/PermanentRedirect|AuthorizationHeaderMalformed|301|region/i.test(code)) return 'The bucket is in a different region.';
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|TimeoutError|aborted|fetch failed|certificate/i.test(code)) {
    return 'The storage address could not be reached. Check the region or endpoint.';
  }
  return `The storage refused the test (${code.slice(0, 80) || 'no reason given'}).`;
}

async function refusal(res: Response): Promise<string> {
  const body = await res.text().catch(() => '');
  return /<Code>([^<]+)<\/Code>/.exec(body)?.[1] || String(res.status);
}

/** Null when the store works, otherwise why not. Never throws. */
export async function testStorage(config: StorageConfig): Promise<string | null> {
  const client = s3ClientFor(config);
  const Key = `symplax-connection-test/${randomUUID()}.txt`;
  const Bucket = config.bucket;
  const content = `symplax ${randomUUID()}`;
  const wait = () => AbortSignal.timeout(15_000);
  const sign = (command: any) => getSignedUrl(client, command, { expiresIn: 120 });
  try {
    const put = await fetch(await sign(new PutObjectCommand({ Bucket, Key, ContentType: 'application/x-tar' })), {
      method: 'PUT', body: content, headers: { 'Content-Type': 'application/x-tar' }, redirect: 'manual', signal: wait(),
    });
    if (!put.ok) return explainStorageError(await refusal(put));
    const get = await fetch(await sign(new GetObjectCommand({ Bucket, Key })), { redirect: 'manual', signal: wait() });
    if (!get.ok) return explainStorageError(await refusal(get));
    if ((await get.text()) !== content) return 'The test file came back different from what was sent.';
    await client.send(new DeleteObjectCommand({ Bucket, Key }), { abortSignal: wait() });
    return null;
  } catch (e: any) {
    return explainStorageError([e?.name, e?.Code, e?.message, e?.cause?.code].filter(Boolean).join(' '));
  } finally {
    client.destroy();
  }
}

/** Whether a backup already taken can be seen with these settings. */
export async function canSeeObject(config: StorageConfig, Key: string): Promise<boolean> {
  const client = s3ClientFor(config);
  try {
    await client.send(new HeadObjectCommand({ Bucket: config.bucket, Key }), { abortSignal: AbortSignal.timeout(15_000) });
    return true;
  } catch {
    return false;
  } finally {
    client.destroy();
  }
}
