// In-process, in-memory TTL cache. Symplax runs as a single API instance on
// one box, so there's no need for a shared external cache (Upstash) - this
// removes that dependency (and its request-count ceiling) entirely. Lives in
// RAM only, never touches disk; a periodic sweep evicts expired entries so
// the map can't grow unbounded from write-once/read-never keys.

interface Entry {
  value: unknown;
  expiresAt: number;
}

const store = new Map<string, Entry>();

const SWEEP_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of store) {
    if (entry.expiresAt <= now) store.delete(key);
  }
}, SWEEP_INTERVAL_MS).unref();

export async function cacheGet<T>(key: string): Promise<T | null> {
  const entry = store.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    store.delete(key);
    return null;
  }
  return entry.value as T;
}

export async function cacheSet(key: string, value: unknown, ttlSeconds: number): Promise<void> {
  store.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
}

export async function cacheDel(...keys: string[]): Promise<void> {
  for (const key of keys) store.delete(key);
}

export async function cacheDelPattern(pattern: string): Promise<void> {
  // Only '*' wildcards are used anywhere in the codebase (no full glob syntax).
  const regex = new RegExp('^' + pattern.split('*').map(escapeRegExp).join('.*') + '$');
  for (const key of store.keys()) {
    if (regex.test(key)) store.delete(key);
  }
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
