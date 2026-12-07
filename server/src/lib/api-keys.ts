import crypto from 'crypto';

/**
 * Scoped API keys: the key format, the scopes, and the lifetimes on offer.
 *
 * Kept free of the database so the rules can be tested on their own. The request
 * path is in middleware/auth.ts, the routes a key may call in api-key-routes.ts, and
 * the reasoning in API_KEYS_DESIGN.md.
 */

export const API_KEY_PREFIX = 'sk_live_';

/** Every scope a key can hold. A route needs exactly one of these (api-key-routes.ts). */
export const API_KEY_SCOPES = [
  'apps:read',
  'apps:deploy',
  'apps:write',
  'logs:read',
  'databases:read',
  'databases:write',
  'servers:read',
  'secrets:read',
] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export function isApiKeyScope(value: unknown): value is ApiKeyScope {
  return typeof value === 'string' && (API_KEY_SCOPES as readonly string[]).includes(value);
}

/** Lifetimes the create form offers, in days. null is no expiry. 90 is the default. */
export const API_KEY_LIFETIMES_DAYS = [30, 90, 365, null] as const;
export const DEFAULT_API_KEY_LIFETIME_DAYS = 90;

export function isApiKeyToken(token: string): boolean {
  return token.startsWith(API_KEY_PREFIX);
}

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/**
 * A new key: 32 random bytes as base62 after the prefix, about 51 characters.
 *
 * Rejection sampling, not `byte % 62`, so every character is equally likely.
 */
export function generateApiKey(): { key: string; prefix: string; hash: string } {
  let body = '';
  while (body.length < 43) {
    for (const byte of crypto.randomBytes(64)) {
      if (byte < 248 && body.length < 43) body += BASE62[byte % 62];
    }
  }
  const key = API_KEY_PREFIX + body;
  return { key, prefix: key.slice(0, 12), hash: hashApiKey(key) };
}

/**
 * SHA-256, not a password hash. The key carries 256 bits of randomness, so there is
 * nothing to brute force and no salt to need, and a lookup stays one indexed query.
 */
export function hashApiKey(key: string): string {
  return crypto.createHash('sha256').update(key).digest('hex');
}
