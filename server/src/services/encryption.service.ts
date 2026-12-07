import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import { ENV_MASK } from '../lib/env-mask';

const ALGORITHM = 'aes-256-gcm';
const ENC_PREFIX = 'enc:';

function getKey(): Buffer {
  const hex = process.env.ENCRYPTION_KEY;
  if (!hex || hex.length !== 64) {
    throw new Error('ENCRYPTION_KEY must be a 64-character hex string. Generate one with: openssl rand -hex 32');
  }
  return Buffer.from(hex, 'hex');
}

/**
 * Encrypt a plaintext string using AES-256-GCM.
 * Returns a self-contained string: enc:<iv_b64>:<authTag_b64>:<ciphertext_b64>
 */
export function encrypt(plaintext: string): string {
  const key = getKey();
  const iv = randomBytes(12); // 96-bit IV - optimal for GCM
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag(); // 16 bytes
  return `${ENC_PREFIX}${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

/**
 * Decrypt a value produced by encrypt().
 * If the value doesn't start with "enc:" it's treated as legacy plain text and returned as-is.
 */
export function decrypt(ciphertext: string): string {
  if (!ciphertext.startsWith(ENC_PREFIX)) {
    return ciphertext; // Legacy plain text - pass through
  }
  const key = getKey();
  const inner = ciphertext.slice(ENC_PREFIX.length);
  const parts = inner.split(':');
  if (parts.length !== 3) throw new Error('Invalid encrypted value format');
  const [ivB64, authTagB64, encB64] = parts;
  const iv = Buffer.from(ivB64, 'base64');
  const authTag = Buffer.from(authTagB64, 'base64');
  const enc = Buffer.from(encB64, 'base64');
  const decipher = createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

export function isEncrypted(value: string): boolean {
  return typeof value === 'string' && value.startsWith(ENC_PREFIX);
}

/** Encrypt all values in an env var map. Skips already-encrypted or empty values. */
export function encryptEnvVars(vars: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(vars)) {
    if (!value || isEncrypted(value)) {
      result[key] = value;
    } else {
      result[key] = encrypt(value);
    }
  }
  return result;
}

/** Decrypt all values in an env var map. Falls back to '[decryption-error]' on failure. */
export function decryptEnvVars(vars: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(vars)) {
    if (!value) {
      result[key] = value;
    } else {
      try {
        result[key] = decrypt(value);
      } catch {
        console.warn(`[Encryption] Failed to decrypt env var "${key}" — returning placeholder`);
        result[key] = '[decryption-error]';
      }
    }
  }
  return result;
}

/** Return a map with all values masked for safe display. */
export function maskEnvVars(vars: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const key of Object.keys(vars)) {
    result[key] = ENV_MASK;
  }
  return result;
}
