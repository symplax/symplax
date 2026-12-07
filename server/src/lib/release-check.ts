/**
 * Is there a newer Symplax than the one this install runs?
 *
 * An install asks the public image registry itself, so it needs nothing from Symplax's own
 * servers and works with usage reporting switched off. The release workflow publishes every
 * version as an image tag (`0.1.2`), so the highest x.y.z tag is the newest release.
 *
 * Pure parts here; the one network call takes its `fetch` as a parameter so it can be tested.
 */
export type Semver = [number, number, number];

export function parseSemver(v: string | null | undefined): Semver | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec((v ?? '').trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** Negative when a is older than b, 0 when equal, positive when newer. Anything unparseable sorts lowest. */
export function compareSemver(a: string | null | undefined, b: string | null | undefined): number {
  const x = parseSemver(a);
  const y = parseSemver(b);
  if (!x && !y) return 0;
  if (!x) return -1;
  if (!y) return 1;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

/** The highest plain x.y.z among image tags; `latest`, `sha-...` and pre-releases are ignored. */
export function latestOf(tags: readonly string[]): string | null {
  const versions = tags.filter((t) => /^\d+\.\d+\.\d+$/.test(t));
  if (!versions.length) return null;
  return versions.reduce((best, t) => (compareSemver(t, best) > 0 ? t : best));
}

/** A running image that is not a numbered release (a local build says `dev`) never reports an update. */
export function updateAvailable(current: string | null | undefined, latest: string | null | undefined): boolean {
  return !!parseSemver(current) && !!parseSemver(latest) && compareSemver(latest, current) > 0;
}

/** `ghcr.io/owner/name[:tag]` -> `owner/name`, or null for any other registry. */
export function ghcrRepo(image: string | undefined): string | null {
  const m = /^ghcr\.io\/([a-z0-9._-]+\/[a-z0-9._/-]+?)(?::[\w.-]+)?$/i.exec((image ?? '').trim());
  return m ? m[1].toLowerCase() : null;
}

export const DEFAULT_IMAGE = 'ghcr.io/symplax/symplax-api';

type FetchLike = (url: string, init?: any) => Promise<{ ok: boolean; json(): Promise<any> }>;

/** The dashboard image that is released beside this API image, when the name says which it is. */
export function webRepoFor(apiRepo: string): string | null {
  return /symplax-api$/.test(apiRepo) ? apiRepo.replace(/api$/, 'web') : null;
}

async function fetchTags(repo: string, fetchImpl: FetchLike): Promise<string[] | null> {
  const t = await fetchImpl(`https://ghcr.io/token?service=ghcr.io&scope=repository:${repo}:pull`, { signal: AbortSignal.timeout(10_000) });
  if (!t.ok) return null;
  const token = (await t.json())?.token;
  if (!token) return null;
  const r = await fetchImpl(`https://ghcr.io/v2/${repo}/tags/list?n=1000`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (!r.ok) return null;
  const tags = (await r.json())?.tags;
  return Array.isArray(tags) ? tags : null;
}

/**
 * The newest release that every one of these images has, or null when the registry cannot be read.
 * Never throws. A release is two images that finish at different times; offering it when only one
 * exists would start an update that cannot download the other.
 */
export async function fetchLatestRelease(repos: string | string[], fetchImpl: FetchLike = fetch as any): Promise<string | null> {
  try {
    const lists = await Promise.all((Array.isArray(repos) ? repos : [repos]).map((repo) => fetchTags(repo, fetchImpl)));
    let common: string[] | null = null;
    for (const tags of lists) {
      if (!tags) return null;
      common = common === null ? tags : common.filter((tag) => tags.includes(tag));
    }
    return latestOf(common ?? []);
  } catch {
    return null;
  }
}

const TTL_MS = 6 * 60 * 60_000;
let cache: { at: number; latest: string | null } | null = null;

/** What the install last learned, looking again at most every six hours unless forced. */
export async function latestRelease(opts: { force?: boolean; env?: NodeJS.ProcessEnv; fetchImpl?: FetchLike } = {}) {
  const now = Date.now();
  if (!opts.force && cache && now - cache.at < TTL_MS) return { latest: cache.latest, checkedAt: new Date(cache.at) };
  const env = opts.env ?? process.env;
  const apiRepo = ghcrRepo(env.SYMPLAX_API_IMAGE) ?? ghcrRepo(DEFAULT_IMAGE)!;
  const webRepo = ghcrRepo(env.SYMPLAX_WEB_IMAGE) ?? webRepoFor(apiRepo);
  const latest = await fetchLatestRelease(webRepo ? [apiRepo, webRepo] : apiRepo, opts.fetchImpl);
  // A failed look keeps the last good answer, and is tried again in a few minutes, not six hours.
  if (latest === null && cache?.latest) {
    cache = { at: now - TTL_MS + 5 * 60_000, latest: cache.latest };
  } else {
    cache = { at: latest === null ? now - TTL_MS + 5 * 60_000 : now, latest };
  }
  return { latest: cache.latest, checkedAt: new Date(now) };
}

export function resetReleaseCache() { cache = null; }
