/**
 * The file a self-hosted Symplax makes of itself, and how it is locked.
 *
 * One file holds everything a new server needs to become this install again: the database, the
 * settings file (with the keys that decrypt every stored secret) and the key Symplax uses to
 * connect its own server. Because it holds the keys, it is encrypted, and the key that opens it
 * (the recovery key) is shown to the admin to keep. Nothing here reads a database or a disk, so
 * the restore tool on a fresh server can use it alone.
 *
 *   "SYMBK1"  16 bytes salt  12 bytes iv  16 bytes tag  ciphertext (AES-256-GCM)
 *   plaintext: 4 bytes header length, header JSON, then the parts one after another
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'crypto';

const MAGIC = Buffer.from('SYMBK1');
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** 32 random bytes, written as 13 groups of 4 letters and digits so it can be copied or read out. */
export function newRecoveryKey(): string {
  return formatRecoveryKey(randomBytes(32));
}

function formatRecoveryKey(bytes: Buffer): string {
  let bits = 0, value = 0, out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out.match(/.{1,4}/g)!.join('-');
}

/** Tolerates what people do to a key they copied: case, spaces, dashes, 0 for O, 1 for I. */
export function parseRecoveryKey(text: string): Buffer | null {
  const clean = text.toUpperCase().replace(/[\s-]/g, '').replace(/0/g, 'O').replace(/1/g, 'I');
  if (clean.length !== 52 || [...clean].some((c) => !ALPHABET.includes(c))) return null;
  let bits = 0, value = 0;
  const bytes: number[] = [];
  for (const c of clean) {
    value = (value << 5) | ALPHABET.indexOf(c); bits += 5;
    if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(bytes.slice(0, 32));
}

export type BackupManifest = {
  /** The Symplax release that made it, so a restore never goes to an older one. */
  version: string;
  createdAt: string;
  /** The address the install had, for noticing a move to a new one. */
  frontendUrl: string;
  hostIp: string;
};
export type BackupParts = { env: Buffer; hostKey: Buffer; database: Buffer };

function aesKey(recovery: Buffer, salt: Buffer): Buffer {
  return Buffer.from(hkdfSync('sha256', recovery, salt, 'symplax-instance-backup-v1', 32));
}

export function packBackup(manifest: BackupManifest, parts: BackupParts, recoveryKey: string): Buffer {
  const recovery = parseRecoveryKey(recoveryKey);
  if (!recovery) throw new Error('The recovery key is not valid.');
  const header = Buffer.from(JSON.stringify({ manifest, sizes: [parts.env.length, parts.hostKey.length, parts.database.length] }));
  const lengthPrefix = Buffer.alloc(4);
  lengthPrefix.writeUInt32BE(header.length);
  const plain = Buffer.concat([lengthPrefix, header, parts.env, parts.hostKey, parts.database]);
  const salt = randomBytes(16), iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', aesKey(recovery, salt), iv);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([MAGIC, salt, iv, cipher.getAuthTag(), body]);
}

export class BackupError extends Error {}

export function unpackBackup(file: Buffer, recoveryKey: string): { manifest: BackupManifest; parts: BackupParts } {
  if (file.length < MAGIC.length + 44 || !file.subarray(0, MAGIC.length).equals(MAGIC)) throw new BackupError('This is not a Symplax backup file.');
  const recovery = parseRecoveryKey(recoveryKey);
  if (!recovery) throw new BackupError('That does not look like a recovery key. It is 13 groups of 4 letters and numbers.');
  const salt = file.subarray(6, 22), iv = file.subarray(22, 34), tag = file.subarray(34, 50);
  let plain: Buffer;
  try {
    const decipher = createDecipheriv('aes-256-gcm', aesKey(recovery, salt), iv);
    decipher.setAuthTag(tag);
    plain = Buffer.concat([decipher.update(file.subarray(50)), decipher.final()]);
  } catch {
    // GCM cannot tell a wrong key from a damaged file, and both are the same to the person.
    throw new BackupError('The recovery key does not open this backup, or the file is damaged.');
  }
  const headerLength = plain.readUInt32BE(0);
  const { manifest, sizes } = JSON.parse(plain.subarray(4, 4 + headerLength).toString());
  let at = 4 + headerLength;
  const [env, hostKey, database] = (sizes as number[]).map((n) => { const part = plain.subarray(at, at + n); at += n; return Buffer.from(part); });
  return { manifest, parts: { env, hostKey, database } };
}
