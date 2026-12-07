/**
 * Reading a Vercel account.
 *
 * Two things here were settled by testing a live account rather than by
 * reading the documentation, and both would have been got wrong otherwise.
 *
 * Environment variable values do not come from the documented place. The list
 * endpoint's `decrypt=true` does nothing: values come back as ciphertext with
 * `decrypted: false`, on v9 and v10, with or without the `source` parameter
 * the CLI is said to use. `GET /v1/projects/{id}/env/{envId}` returns the real
 * plaintext. So reading an environment costs one request per variable rather
 * than one for all of them, which against a 500/60s limit is free.
 *
 * And pagination is not the shape the other two providers use. A projects
 * response may be a bare array OR an object with `pagination.next`, where
 * `next` is sometimes a timestamp and sometimes an opaque token, fed back as
 * `from`. Nothing here may assume a `links.pages.next`.
 */

const VERCEL_API = 'https://api.vercel.com';

/** Published as 500 per minute on the endpoints this uses. */
export const VERCEL_RATE_LIMIT_PER_MINUTE = 500;

export class VercelApiError extends Error {
  constructor(message: string, readonly status = 0) {
    super(message);
    this.name = 'VercelApiError';
  }
}

async function api<T>(token: string, path: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${VERCEL_API}${path}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'User-Agent': 'Symplax/1.0 (+https://symplax.app)',
      },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err: any) {
    throw new VercelApiError(
      err?.name === 'TimeoutError' ? 'Vercel did not respond in time.' : 'Could not reach Vercel.',
    );
  }

  if (res.status === 401 || res.status === 403) {
    throw new VercelApiError('That token was rejected by Vercel.', res.status);
  }
  if (res.status === 429) {
    throw new VercelApiError('Vercel is rate limiting this. Try again shortly.', 429);
  }

  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const message = (body as any)?.error?.message;
    throw new VercelApiError(
      typeof message === 'string' && message ? message : `Vercel returned ${res.status}.`,
      res.status,
    );
  }
  return body as T;
}

// ── Projects ───────────────────────────────────────────────────────────────

export interface VercelGitLink {
  type?: 'github' | 'gitlab' | 'bitbucket';
  org?: string;
  repo?: string;
  /** gitlab and bitbucket name their halves differently. */
  owner?: string;
  slug?: string;
  projectNameWithNamespace?: string;
  productionBranch?: string;
  /**
   * Meaning unverified, and deliberately not used for any decision.
   *
   * It reads as "deployed without a source", and it is true of 52 of 54
   * projects on a real account, including ones that deployed from GitHub the
   * same week. So it is not what it sounds like. See vercel-plan.
   */
  sourceless?: boolean;
}

export interface VercelProject {
  id: string;
  name: string;
  framework?: string | null;
  buildCommand?: string | null;
  installCommand?: string | null;
  outputDirectory?: string | null;
  rootDirectory?: string | null;
  nodeVersion?: string;
  link?: VercelGitLink | null;
  crons?: { definitions?: { path?: string; schedule?: string }[] } | null;
  /** Several components in one project, Vercel's 2026 multi-service shape. */
  services?: { serviceName?: string; serviceType?: string }[] | null;
  microfrontends?: { enabled?: boolean } | null;
  customEnvironments?: { slug?: string }[] | null;
  passwordProtection?: unknown;
  ssoProtection?: unknown;
  alias?: { domain?: string }[] | null;
  updatedAt?: number;
}

/**
 * Prove a token works, and say how much it reaches.
 *
 * Projects rather than `/v2/user`, the same choice the other two clients make:
 * the check should be the capability the import depends on, not a different
 * one that happens to be nearby.
 */
export async function verifyToken(token: string): Promise<{ projectCount: number }> {
  const data = await api<any>(token, '/v10/projects?limit=1');
  const pagination = data?.pagination;
  const projects = Array.isArray(data) ? data : (data?.projects ?? []);
  return { projectCount: pagination?.count ?? projects.length };
}

export async function listProjects(token: string): Promise<VercelProject[]> {
  const out: VercelProject[] = [];
  let from: string | number | undefined;

  // Bounded. An account with more than a thousand projects is not a case
  // worth paging through to render a picker.
  for (let page = 0; page < 10; page++) {
    const qs = from === undefined ? '' : `&from=${encodeURIComponent(String(from))}`;
    const data = await api<any>(token, `/v10/projects?limit=100${qs}`);
    const batch = Array.isArray(data) ? data : (data?.projects ?? []);
    out.push(...batch);
    const next = Array.isArray(data) ? null : data?.pagination?.next;
    if (!next) break;
    from = next;
  }
  return out;
}

export async function getProject(token: string, idOrName: string): Promise<VercelProject> {
  const p = await api<VercelProject>(token, `/v9/projects/${encodeURIComponent(idOrName)}`);
  if (!p?.id) throw new VercelApiError('That project was not found on this account.');
  return p;
}

// ── Environment variables ──────────────────────────────────────────────────

export interface VercelEnvVar {
  id: string;
  key: string;
  /** `encrypted` is the dashboard's Config and is readable. `sensitive` is its Secret and is not. */
  type?: 'plain' | 'encrypted' | 'secret' | 'sensitive' | 'system';
  target?: string | string[];
  gitBranch?: string | null;
  /** Names a marketplace store, e.g. a Neon Postgres, rather than guessing from the key. */
  contentHint?: { type?: string; storeId?: string } | null;
}

/**
 * Every variable's name and kind, without values.
 *
 * `decrypt=true` is deliberately not passed: it does nothing here, which was
 * confirmed against a live account on both v9 and v10. Values come one at a
 * time from readEnvValue.
 */
export async function listEnv(token: string, idOrName: string): Promise<VercelEnvVar[]> {
  const data = await api<any>(token, `/v10/projects/${encodeURIComponent(idOrName)}/env`);
  const envs = data?.envs ?? (Array.isArray(data) ? data : []);
  return envs.filter((e: any) => e?.key && e?.id);
}

/**
 * One variable's real value, or null when Vercel will not give it.
 *
 * The only route that works. A `sensitive` variable comes back with no
 * `value` field at all, which is Vercel saying what its own dialog says when
 * you create one: you cannot reveal this after saving.
 */
export async function readEnvValue(
  token: string,
  idOrName: string,
  envId: string,
): Promise<string | null> {
  try {
    const data = await api<any>(
      token,
      `/v1/projects/${encodeURIComponent(idOrName)}/env/${encodeURIComponent(envId)}`,
    );
    return typeof data?.value === 'string' && data.decrypted !== false ? data.value : null;
  } catch {
    // One unreadable variable must not lose the other twenty.
    return null;
  }
}

// ── Domains ────────────────────────────────────────────────────────────────

/** Custom domains on the production target. Vercel's own *.vercel.app are excluded. */
export async function listCustomDomains(token: string, idOrName: string): Promise<string[]> {
  try {
    const data = await api<any>(
      token,
      `/v9/projects/${encodeURIComponent(idOrName)}/domains?production=true&limit=100`,
    );
    return (data?.domains ?? [])
      .map((d: any) => d?.name)
      .filter((n: unknown): n is string => typeof n === 'string' && !n.endsWith('.vercel.app'));
  } catch {
    return [];
  }
}
