import cron from 'node-cron';
import { cacheGet, cacheSet } from '../lib/cache';
import { MARKETPLACE_APPS, type MarketplaceApp } from '../lib/marketplace-catalog';

/**
 * What a catalog image tag points at right now.
 *
 * The second half of update detection. The first half is the digest the agent
 * reports after `docker pull`, stored on the deployment; this is what the same
 * tag resolves to today. Different digest, newer build available.
 *
 * Comparing tags cannot do this job. Catalog tags are floating majors -
 * `ghost:5`, `n8n:1` - so the stored tag and the catalog tag are the same
 * string forever while the image behind them is rebuilt every few weeks. A tag
 * comparison is true by definition and would never show a badge, which is
 * exactly the bug this avoids.
 *
 * ## Cost
 *
 * Looked up per catalog entry, never per deployment. Every Ghost install on the
 * platform follows the same `ghost:5`, so one request answers for all of them.
 * Three entries today means three requests a day whether there are ten
 * customers or ten thousand, and each deployment then compares its own stored
 * digest against the cached answer with no network at all.
 */

export interface RegistryTagInfo {
  /** Manifest-list digest, `sha256:…`, directly comparable to RepoDigests. */
  digest: string;
  /** When this build was published, so the UI can say "6 days ago". */
  lastPushed: string | null;
  /** When we asked, so a stale cache is visible rather than silent. */
  checkedAt: string;
}

/** A day. The upstream images publish every few weeks; hourly polling would be waste. */
const TTL_SECONDS = 24 * 60 * 60;
const TIMEOUT_MS = 10_000;

const cacheKey = (image: string, tag: string) => `registry:tag:${image}:${tag}`;

/**
 * Docker Hub's repository API, not the registry v2 API.
 *
 * v2 would need an anonymous token round-trip before every manifest HEAD, and
 * returns the digest in a header. This endpoint is a single unauthenticated GET
 * and includes `last_updated`, which is worth having: "a new build, 6 days ago"
 * is a much better prompt than an unexplained badge.
 */
function hubUrl(image: string, tag: string): string | null {
  // Catalog images are fully qualified: docker.io/library/ghost,
  // docker.io/louislam/uptime-kuma. Anything not on Docker Hub is not
  // something this can answer for, and says so rather than guessing.
  const withoutHost = image.startsWith('docker.io/') ? image.slice('docker.io/'.length) : null;
  if (!withoutHost) return null;

  const parts = withoutHost.split('/');
  // A bare name is an official image, which lives under the `library` namespace.
  const [namespace, repo] = parts.length === 1 ? ['library', parts[0]] : [parts[0], parts.slice(1).join('/')];
  if (!namespace || !repo) return null;

  return `https://hub.docker.com/v2/repositories/${encodeURIComponent(namespace)}/${encodeURIComponent(repo)}/tags/${encodeURIComponent(tag)}`;
}

/**
 * Current digest for an image tag, or null when it cannot be determined.
 *
 * Null covers a non-Docker-Hub image, a network failure, and a rate limit
 * alike, and every caller treats it the same way: show nothing. An unknown
 * answer must never render as "up to date", since a false reassurance is worse
 * than no badge at all - it is the failure mode the tag comparison would have
 * had.
 */
export async function getCurrentTagDigest(
  image: string,
  tag: string,
  opts: { force?: boolean } = {}
): Promise<RegistryTagInfo | null> {
  const key = cacheKey(image, tag);

  if (!opts.force) {
    const cached = await cacheGet<RegistryTagInfo>(key);
    if (cached?.digest) return cached;
  }

  const url = hubUrl(image, tag);
  if (!url) {
    console.warn(`[Registry] ${image} is not a Docker Hub image, cannot resolve ${tag}`);
    return null;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) {
      console.warn(`[Registry] ${image}:${tag} lookup failed with ${res.status}`);
      return null;
    }
    const body = (await res.json()) as { digest?: string; last_updated?: string };
    if (!body.digest) {
      console.warn(`[Registry] ${image}:${tag} returned no digest`);
      return null;
    }

    const info: RegistryTagInfo = {
      digest: body.digest,
      lastPushed: body.last_updated ?? null,
      checkedAt: new Date().toISOString(),
    };
    await cacheSet(key, info, TTL_SECONDS);
    return info;
  } catch (err) {
    // Includes the abort. Deliberately quiet-ish: this runs on a schedule and a
    // transient registry failure is not an incident, it just means no badge
    // until the next sweep.
    console.warn(`[Registry] ${image}:${tag} lookup error:`, (err as Error).message);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Convenience for a catalog entry, which already knows its own image and tag. */
export async function getCatalogTagDigest(
  app: MarketplaceApp,
  opts: { force?: boolean } = {}
): Promise<RegistryTagInfo | null> {
  return getCurrentTagDigest(app.image, app.tag, opts);
}

/**
 * Warm the cache for every catalog entry.
 *
 * Called on a daily schedule so a page load never waits on Docker Hub. Runs the
 * entries sequentially rather than in parallel: the catalog is small and there
 * is no deadline here, so there is no reason to arrive at a public API as a
 * burst.
 */
export async function refreshCatalogDigests(): Promise<{ checked: number; resolved: number }> {
  let resolved = 0;
  for (const app of MARKETPLACE_APPS) {
    const info = await getCatalogTagDigest(app, { force: true });
    if (info) resolved += 1;
  }
  console.log(`[Registry] Refreshed ${resolved}/${MARKETPLACE_APPS.length} catalog digests`);
  return { checked: MARKETPLACE_APPS.length, resolved };
}

/**
 * Whether this deployment has a newer image waiting, and why.
 *
 * `updateAvailable` is only ever true on real evidence: a digest we recorded at
 * deploy time and a different one from the registry now. Everything else -
 * an agent too old to report a digest, an unreachable registry, an image that
 * is not on Docker Hub - resolves to false with a `reason`, so the UI can stay
 * silent instead of asserting either answer.
 */
export async function getUpdateStatus(deployment: {
  originType?: string | null;
  marketplaceApp?: string | null;
  imageDigest?: string | null;
}): Promise<{
  updateAvailable: boolean;
  reason?: 'not_marketplace' | 'unknown_app' | 'no_recorded_digest' | 'registry_unavailable' | 'current';
  currentDigest?: string | null;
  latestDigest?: string | null;
  lastPushed?: string | null;
}> {
  if (deployment.originType !== 'marketplace' || !deployment.marketplaceApp) {
    return { updateAvailable: false, reason: 'not_marketplace' };
  }

  const app = MARKETPLACE_APPS.find((a) => a.key === deployment.marketplaceApp);
  if (!app) return { updateAvailable: false, reason: 'unknown_app' };

  // Deployed before agent 2.1.21, so there is nothing to compare. Silent by
  // design: it starts working after this app's next deploy.
  if (!deployment.imageDigest) {
    return { updateAvailable: false, reason: 'no_recorded_digest' };
  }

  const info = await getCatalogTagDigest(app);
  if (!info) {
    return {
      updateAvailable: false,
      reason: 'registry_unavailable',
      currentDigest: deployment.imageDigest,
    };
  }

  // The stored value is `repo@sha256:…` from RepoDigests; the registry returns
  // the bare `sha256:…`. Compare the digest part only, so the repository prefix
  // - which differs harmlessly between the two - cannot produce a permanent
  // false positive.
  const runningDigest = deployment.imageDigest.includes('@')
    ? deployment.imageDigest.split('@').pop()!
    : deployment.imageDigest;

  const updateAvailable = runningDigest !== info.digest;
  return {
    updateAvailable,
    reason: updateAvailable ? undefined : 'current',
    currentDigest: runningDigest,
    latestDigest: info.digest,
    lastPushed: info.lastPushed,
  };
}

/**
 * Keep the catalog's digests warm so no page load waits on Docker Hub.
 *
 * 04:20 UTC, deliberately off the hour and away from the other schedulers'
 * slots (03:00 backups, 03:15 retention, 06:00 grace) so a slow registry cannot
 * delay anything that matters. Runs once at startup too, otherwise a fresh
 * deploy shows no update badges until the next morning.
 */
export function startRegistryDigestScheduler(): void {
  cron.schedule('20 4 * * *', () => {
    refreshCatalogDigests().catch((err) => console.error('[Registry] Refresh failed:', err));
  });
  // Detached: an unreachable registry must not hold up API startup.
  refreshCatalogDigests().catch((err) => console.error('[Registry] Startup refresh failed:', err));
  console.log('[Registry] Scheduler started — catalog image digests refresh daily at 04:20 UTC');
}
