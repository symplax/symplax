/**
 * Reading a DigitalOcean account.
 *
 * The Railway equivalent of this file is a GraphQL client with eight queries.
 * DigitalOcean is REST and far less chatty: one `GET /v2/apps/{id}` returns the
 * whole app, every component, every environment variable and every attached
 * database, where Railway needed two calls plus two more per service. The
 * budget is 5,000 requests an hour rather than 100, so rate limiting stops
 * being something the planner has to be designed around.
 *
 * Everything here is read-only. Nothing in this file can change anything in a
 * DigitalOcean account, which is the same promise the Railway client makes and
 * the reason an import can be planned before anyone commits to it.
 */

const DO_API = 'https://api.digitalocean.com/v2';

/** Published as 5,000/hour with a 250/minute burst. Bursting is the real limit. */
export const DO_RATE_LIMIT_PER_HOUR = 5000;

export class DigitalOceanApiError extends Error {
  constructor(message: string, readonly status = 0) {
    super(message);
    this.name = 'DigitalOceanApiError';
  }
}

async function api<T>(token: string, path: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${DO_API}${path}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        // Sent for the same reason the Railway client sends one: a client that
        // identifies itself is one edge-proxy rule further from failing for
        // reasons no error message would explain.
        'User-Agent': 'Symplax/1.0 (+https://symplax.app)',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err: any) {
    throw new DigitalOceanApiError(
      err?.name === 'TimeoutError'
        ? 'DigitalOcean did not respond in time.'
        : 'Could not reach DigitalOcean.',
    );
  }

  if (res.status === 401) {
    throw new DigitalOceanApiError('That token was rejected by DigitalOcean.', 401);
  }
  if (res.status === 403) {
    // Worth separating from 401. A token can be perfectly valid and still be
    // missing one scope, and "your token is wrong" sends someone to regenerate
    // a token that was fine.
    throw new DigitalOceanApiError(
      'That token is missing a permission this needs. It wants app:read, database:read '
        + 'and database:view_credentials.',
      403,
    );
  }
  if (res.status === 429) {
    // The minute burst is what anyone actually hits, not the hourly cap, and
    // retry-after is only sent for the burst.
    const retry = res.headers.get('retry-after');
    throw new DigitalOceanApiError(
      retry
        ? `DigitalOcean is rate limiting this. Try again in ${retry} seconds.`
        : 'DigitalOcean is rate limiting this. Try again shortly.',
      429,
    );
  }

  const body = await res.json().catch(() => null);
  if (!res.ok) {
    const message = (body as any)?.message;
    throw new DigitalOceanApiError(
      typeof message === 'string' && message ? message : `DigitalOcean returned ${res.status}.`,
      res.status,
    );
  }
  return body as T;
}

// ── Apps ───────────────────────────────────────────────────────────────────

/** One environment variable, exactly as the app spec carries it. */
export interface DoEnvVar {
  key: string;
  value?: string;
  /** GENERAL is readable. SECRET comes back as `EV[1:...]` ciphertext. */
  type?: 'GENERAL' | 'SECRET';
  scope?: 'UNSET' | 'RUN_TIME' | 'BUILD_TIME' | 'RUN_AND_BUILD_TIME';
}

export interface DoGitSource {
  repo?: string;
  branch?: string;
  deploy_on_push?: boolean;
}

export interface DoImageSource {
  registry_type?: 'DOCKER_HUB' | 'DOCR' | 'GHCR';
  registry?: string;
  repository?: string;
  tag?: string;
  digest?: string;
}

/** The fields every component type shares, plus the ones that tell them apart. */
export interface DoComponent {
  name: string;
  github?: DoGitSource;
  gitlab?: DoGitSource;
  bitbucket?: DoGitSource;
  git?: { repo_clone_url?: string; branch?: string };
  image?: DoImageSource;
  source_dir?: string;
  dockerfile_path?: string;
  build_command?: string;
  run_command?: string;
  envs?: DoEnvVar[];
  instance_count?: number;
  autoscaling?: unknown;
  // services only
  http_port?: number;
  health_check?: { http_path?: string; port?: number };
  // jobs only
  kind?: 'UNSPECIFIED' | 'PRE_DEPLOY' | 'POST_DEPLOY' | 'FAILED_DEPLOY' | 'SCHEDULED';
  schedule?: { cron?: string; time_zone?: string };
  // static sites only
  output_dir?: string;
  index_document?: string;
}

export interface DoAppDatabase {
  name: string;
  engine?: 'UNSET' | 'MYSQL' | 'PG' | 'REDIS' | 'MONGODB' | 'KAFKA' | 'OPENSEARCH' | 'VALKEY';
  version?: string;
  /** The discriminator. False or absent means a dev database, which has no cluster id. */
  production?: boolean;
  cluster_name?: string;
  db_name?: string;
  db_user?: string;
}

export interface DoAppSpec {
  name: string;
  region?: string;
  domains?: { domain: string; type?: 'DEFAULT' | 'PRIMARY' | 'ALIAS' }[];
  services?: DoComponent[];
  workers?: DoComponent[];
  jobs?: DoComponent[];
  static_sites?: DoComponent[];
  functions?: DoComponent[];
  databases?: DoAppDatabase[];
  envs?: DoEnvVar[];
  ingress?: { rules?: { match?: { path?: { prefix?: string } }; component?: { name?: string } }[] };
}

export interface DoApp {
  id: string;
  spec: DoAppSpec;
  default_ingress?: string;
  live_url?: string;
  region?: { slug?: string };
  updated_at?: string;
}

/**
 * Prove a token works, and say what it reaches.
 *
 * Checks `GET /v2/apps`, not `GET /v2/account`, for the same reason the Railway
 * client checks `projects` rather than `me`: account reads need their own
 * scope, so a token scoped exactly right for this feature would fail the
 * account check and pass the real one. Verifying with the wrong call sends
 * someone to regenerate a token that was never the problem.
 */
export async function verifyToken(token: string): Promise<{ appCount: number }> {
  const data = await api<{ apps: DoApp[] | null; meta?: { total?: number } }>(
    token,
    '/apps?per_page=1',
  );
  return { appCount: data.meta?.total ?? (data.apps ?? []).length };
}

/**
 * Every app on the account.
 *
 * Each element already carries its full spec, so a listing is also everything
 * needed to plan any of them. Paged at the documented maximum because the
 * alternative is several round trips for an account with thirty apps.
 */
export async function listApps(token: string): Promise<DoApp[]> {
  const apps: DoApp[] = [];
  for (let page = 1; page <= 10; page++) {
    const data = await api<{ apps: DoApp[] | null; links?: { pages?: { next?: string } } }>(
      token,
      `/apps?page=${page}&per_page=200`,
    );
    apps.push(...(data.apps ?? []));
    // Pagination links are only present when a response exceeds 20 objects, so
    // their absence means "that was all of it", not "something went wrong".
    if (!data.links?.pages?.next) break;
  }
  return apps;
}

export async function getApp(token: string, appId: string): Promise<DoApp> {
  const data = await api<{ app: DoApp | null }>(token, `/apps/${encodeURIComponent(appId)}`);
  if (!data.app) throw new DigitalOceanApiError('That app was not found on this account.');
  return data.app;
}

// ── Managed databases ──────────────────────────────────────────────────────

export interface DoDatabaseCluster {
  id: string;
  name: string;
  engine: string;
  version?: string;
  status?: string;
  connection?: {
    uri?: string;
    database?: string;
    host?: string;
    port?: number;
    user?: string;
    password?: string;
    ssl?: boolean;
  };
}

/**
 * Managed clusters, listed so an app's `cluster_name` can be resolved to an id.
 *
 * Matched client-side on purpose: this endpoint takes only `tag_name`, with no
 * name filter and no documented pagination, so there is nothing to filter with
 * server-side.
 */
export async function listDatabaseClusters(token: string): Promise<DoDatabaseCluster[]> {
  const data = await api<{ databases: DoDatabaseCluster[] | null }>(token, '/databases');
  return data.databases ?? [];
}

/**
 * One cluster, with credentials.
 *
 * `connection.user` and `connection.password` need the `database:view_credentials`
 * scope specifically. Without it the cluster still comes back, with a host and
 * no way in, which is a confusing enough failure to be worth naming in the
 * plan rather than discovering at migration time.
 */
export async function getDatabaseCluster(
  token: string,
  clusterId: string,
): Promise<DoDatabaseCluster> {
  const data = await api<{ database: DoDatabaseCluster | null }>(
    token,
    `/databases/${encodeURIComponent(clusterId)}`,
  );
  if (!data.database) throw new DigitalOceanApiError('That database cluster was not found.');
  return data.database;
}

/**
 * A cluster's trusted sources.
 *
 * DigitalOcean's analogue of Railway's missing TCP proxy, and a milder one: a
 * cluster with no rules is reachable from anywhere, so the common case needs
 * nothing. When rules do exist the Symplax server's address is not among them,
 * and a migration that looks fine in the plan fails at connect time. Read-only
 * here; fixing it is a write the person makes in DigitalOcean.
 */
export async function getDatabaseFirewallRules(
  token: string,
  clusterId: string,
): Promise<{ type: string; value: string }[]> {
  const data = await api<{ rules: { type: string; value: string }[] | null }>(
    token,
    `/databases/${encodeURIComponent(clusterId)}/firewall`,
  );
  return data.rules ?? [];
}
