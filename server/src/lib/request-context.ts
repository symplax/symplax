import { AsyncLocalStorage } from 'async_hooks';
import type { ApiKeyScope } from './api-keys';

/**
 * Which API key, if any, the current request came in with.
 *
 * Carried in AsyncLocalStorage so code far from the route, the secret rule in
 * particular, can tell a key from a signed-in person without every caller passing it
 * down. Set by `authenticate` for key requests only; a session request has none.
 */
export interface ApiKeyContext {
  keyId: string;
  scopes: readonly ApiKeyScope[];
}

const storage = new AsyncLocalStorage<ApiKeyContext>();

export function runWithApiKey<T>(ctx: ApiKeyContext, fn: () => T): T {
  return storage.run(ctx, fn);
}

export function currentApiKey(): ApiKeyContext | undefined {
  return storage.getStore();
}

/**
 * Whether the current caller may be shown secrets at all, before the secret rule asks
 * whose they are. A person always may; a key only with the secrets:read scope, so a
 * leaked deploy key does not hand out every password its owner could read.
 */
export function callerMaySeeSecrets(): boolean {
  const key = storage.getStore();
  return !key || key.scopes.includes('secrets:read');
}
