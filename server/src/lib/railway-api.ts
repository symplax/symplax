/**
 * A thin client for Railway's public GraphQL API.
 *
 * Everything here was checked against Railway's live schema rather than their
 * guides, which document creating resources far better than reading them back.
 * The two facts that decide the import both came from introspection:
 *
 *  - ServiceInstance really does expose `source { image repo }`, which is how a
 *    Postgres is told apart from an app. No guide shows that query.
 *  - There is a `tcpProxies` query and a `tcpProxyDelete` mutation, and across
 *    all 253 mutations there is no way to CREATE one. So a database with no
 *    public endpoint cannot be opened from here; the import has to detect that
 *    and ask the person to do it in Railway.
 *
 * Introspection needs no token, so any of this can be re-checked cheaply when
 * Railway changes something.
 */

const RAILWAY_API = 'https://backboard.railway.com/graphql/v2';

/**
 * Railway's free tier allows 100 requests an hour.
 *
 * A plan for one project costs roughly 2 + 2 per service, so a six-service
 * project is about fourteen. That is comfortable once, and ruinous in a poll
 * loop, which is why nothing here retries on a schedule or walks every
 * environment. Budget is spent only when a person asks for something.
 */
export const RAILWAY_RATE_LIMIT_PER_HOUR = 100;

export class RailwayApiError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = 'RailwayApiError';
  }
}

async function gql<T>(token: string, query: string, variables: Record<string, unknown> = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(RAILWAY_API, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        // Sent explicitly because Railway filters on it. An introspection
        // request that worked from a browser agent came back 403 under
        // Python's default `Python-urllib/3.14`, so a client that sends
        // nothing identifiable is one edge-proxy rule away from failing for
        // reasons no error message would explain.
        'User-Agent': 'Symplax/1.0 (+https://symplax.app)',
        Accept: 'application/json',
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err: any) {
    throw new RailwayApiError(
      err?.name === 'TimeoutError' ? 'Railway did not respond in time.' : 'Could not reach Railway.'
    );
  }

  if (res.status === 401 || res.status === 403) {
    throw new RailwayApiError('That Railway token was rejected. Check it has not been revoked.', res.status);
  }
  if (res.status === 429) {
    // Railway sends Retry-After; surfacing it means someone on the free tier
    // is told to wait rather than left guessing why the page is empty.
    const retry = res.headers.get('Retry-After');
    throw new RailwayApiError(
      `Railway's rate limit was reached${retry ? `, try again in ${retry}s` : ''}. Free accounts allow ${RAILWAY_RATE_LIMIT_PER_HOUR} requests an hour.`,
      429
    );
  }
  if (!res.ok) throw new RailwayApiError(`Railway returned HTTP ${res.status}.`, res.status);

  const body: any = await res.json().catch(() => null);
  if (!body) throw new RailwayApiError('Railway returned a response that could not be read.');
  if (body.errors?.length) {
    throw new RailwayApiError(body.errors[0]?.message || 'Railway rejected the query.');
  }
  return body.data as T;
}

export interface RailwayProjectSummary {
  id: string;
  name: string;
  description: string | null;
  serviceCount: number;
}

export interface RailwayServiceDetail {
  id: string;
  name: string;
  source: { image: string | null; repo: string | null } | null;
  startCommand: string | null;
  buildCommand: string | null;
  rootDirectory: string | null;
  healthcheckPath: string | null;
  cronSchedule: string | null;
}

export interface RailwayTcpProxy {
  domain: string;
  proxyPort: number;
  applicationPort: number;
}

/**
 * Confirm a token can do the thing we need it for.
 *
 * Checked by listing projects rather than by asking who the token belongs to.
 * That is not a style preference: a real workspace token tested against this
 * returns "Not Authorized" for `me` while listing its projects perfectly well,
 * so verifying identity would have rejected a token that works. Railway issues
 * personal, workspace and project tokens, and only the first resolves `me`.
 *
 * So the check is the capability the import actually depends on. A token that
 * can list projects is useful to us whatever kind it is, and one that cannot
 * is useless even if it can name its owner.
 */
export async function verifyToken(token: string): Promise<{ label: string | null; projectCount: number }> {
  const projects = await listProjects(token);

  // Best-effort, purely for showing which account is connected. Workspace
  // tokens fail this, which is not an error worth surfacing.
  let label: string | null = null;
  try {
    const data = await gql<{ me: { email: string | null; name: string | null } }>(
      token,
      `query { me { email name } }`
    );
    label = data?.me?.email ?? data?.me?.name ?? null;
  } catch {
    label = null;
  }

  // A workspace token cannot answer `me`, but the projects it can reach still
  // name the workspace they live in, and that name is what the person sees in
  // Railway's own sidebar. Asked as its own query rather than folded into
  // listProjects: an unauthorised field is a whole-query error in GraphQL, so
  // sharing a query would mean a token that cannot read this field also cannot
  // list projects, which is the one thing the import genuinely needs.
  if (!label) {
    try {
      const data = await gql<{
        projects: { edges: { node: { workspace: { name: string | null } | null } }[] };
      }>(token, `query { projects { edges { node { workspace { name } } } } }`);

      const names = new Set(
        (data?.projects?.edges ?? [])
          .map((e) => e.node?.workspace?.name)
          .filter((n): n is string => !!n)
      );
      // Only when they agree. A token spanning two workspaces has no single
      // name, and picking one of them would be a confident lie.
      if (names.size === 1) label = [...names][0];
    } catch {
      // Leave it null and let the caller describe the token instead.
    }
  }

  return { label, projectCount: projects.length };
}

export async function listProjects(token: string): Promise<RailwayProjectSummary[]> {
  const data = await gql<any>(
    token,
    `query {
      projects {
        edges { node { id name description services { edges { node { id } } } } }
      }
    }`
  );
  const edges = data?.projects?.edges ?? [];
  return edges.map((e: any) => ({
    id: e.node.id,
    name: e.node.name,
    description: e.node.description ?? null,
    serviceCount: (e.node.services?.edges ?? []).length,
  }));
}

/**
 * A project's services and environments.
 *
 * Environments matter because every other query is scoped to one: a service
 * has different variables and a different deployment per environment, so
 * reading "the" service without choosing one is meaningless.
 */
export async function getProject(token: string, projectId: string): Promise<{
  id: string;
  name: string;
  services: { id: string; name: string }[];
  environments: { id: string; name: string }[];
}> {
  const data = await gql<any>(
    token,
    `query project($id: String!) {
      project(id: $id) {
        id
        name
        services { edges { node { id name } } }
        environments { edges { node { id name } } }
      }
    }`,
    { id: projectId }
  );
  const p = data?.project;
  if (!p) throw new RailwayApiError('That project was not found on this Railway account.');
  return {
    id: p.id,
    name: p.name,
    services: (p.services?.edges ?? []).map((e: any) => ({ id: e.node.id, name: e.node.name })),
    environments: (p.environments?.edges ?? []).map((e: any) => ({ id: e.node.id, name: e.node.name })),
  };
}

/** Configuration for one service in one environment, including its source. */
export async function getServiceInstance(
  token: string,
  serviceId: string,
  environmentId: string
): Promise<Omit<RailwayServiceDetail, 'id' | 'name'>> {
  const data = await gql<any>(
    token,
    `query serviceInstance($serviceId: String!, $environmentId: String!) {
      serviceInstance(serviceId: $serviceId, environmentId: $environmentId) {
        source { image repo }
        startCommand
        buildCommand
        rootDirectory
        healthcheckPath
        cronSchedule
      }
    }`,
    { serviceId, environmentId }
  );
  const si = data?.serviceInstance ?? {};
  return {
    source: si.source ? { image: si.source.image ?? null, repo: si.source.repo ?? null } : null,
    startCommand: si.startCommand ?? null,
    buildCommand: si.buildCommand ?? null,
    rootDirectory: si.rootDirectory ?? null,
    healthcheckPath: si.healthcheckPath ?? null,
    cronSchedule: si.cronSchedule ?? null,
  };
}

/**
 * Whether this service is reachable from outside Railway.
 *
 * Read-only by necessity. Railway exposes tcpProxyDelete but nothing to create
 * one, so when this comes back empty the only route forward is the person
 * enabling it in Railway's own dashboard.
 */
export async function getTcpProxies(
  token: string,
  serviceId: string,
  environmentId: string
): Promise<RailwayTcpProxy[]> {
  const data = await gql<any>(
    token,
    `query tcpProxies($serviceId: String!, $environmentId: String!) {
      tcpProxies(serviceId: $serviceId, environmentId: $environmentId) {
        domain
        proxyPort
        applicationPort
      }
    }`,
    { serviceId, environmentId }
  );
  return (data?.tcpProxies ?? []).map((p: any) => ({
    domain: p.domain,
    proxyPort: p.proxyPort,
    applicationPort: p.applicationPort,
  }));
}

/**
 * A service's environment variables.
 *
 * The `unrendered` flag does two things, and the second one is the important
 * one. Measured against a real service:
 *
 *   unrendered=false -> 15 keys, 11 of them RAILWAY_*
 *   unrendered=true  ->  4 keys, exactly what the user set
 *
 * So rendered output is not merely "the same keys with values filled in". It
 * also carries Railway's own injected variables: RAILWAY_PRIVATE_DOMAIN,
 * RAILWAY_PROJECT_ID, RAILWAY_SERVICE_<NAME>_URL and the rest. Importing those
 * would copy references to Railway infrastructure into an app that is no longer
 * on Railway, where they are at best meaningless and at worst point a running
 * service at its old home.
 *
 * Hence both calls. Unrendered says which variables are the user's own and
 * which reference another service, as `${{Postgres.DATABASE_URL}}`. Rendered
 * supplies the actual values. Intersecting them gives the user's variables with
 * real values and none of Railway's plumbing.
 */
export async function getVariables(
  token: string,
  projectId: string,
  environmentId: string,
  serviceId: string,
  unrendered = false
): Promise<Record<string, string>> {
  const data = await gql<any>(
    token,
    `query variables($projectId: String!, $environmentId: String!, $serviceId: String, $unrendered: Boolean) {
      variables(projectId: $projectId, environmentId: $environmentId, serviceId: $serviceId, unrendered: $unrendered)
    }`,
    { projectId, environmentId, serviceId, unrendered }
  );
  const vars = data?.variables ?? {};
  return Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v ?? '')]));
}

/** A variable whose value points at another Railway service, such as a database. */
export interface ServiceReference {
  key: string;
  /** The service named in `${{Postgres.DATABASE_URL}}`, here "Postgres". */
  service: string;
  /** The variable read from it, here "DATABASE_URL". */
  variable: string;
}

/** Railway writes cross-service references as `${{ServiceName.VARIABLE}}`. */
const SERVICE_REF = /\$\{\{\s*([A-Za-z0-9_-]+)\s*\.\s*([A-Za-z0-9_]+)\s*\}\}/;

/**
 * The variables worth carrying to Symplax, with their real values.
 *
 * Keys come from the unrendered call and values from the rendered one, which
 * drops every RAILWAY_* variable without anyone maintaining a list of them:
 * Railway's injected variables simply are not in the unrendered set, so the
 * filter stays correct as Railway adds more.
 *
 * References to another service are reported rather than resolved. A value like
 * `${{Postgres.DATABASE_URL}}` renders to Railway's own database, so importing
 * it as-is would leave the app quietly talking to its old database after the
 * move. The caller repoints those at whatever Symplax provisions instead.
 */
export async function getImportableVariables(
  token: string,
  projectId: string,
  environmentId: string,
  serviceId: string
): Promise<{ variables: Record<string, string>; references: ServiceReference[] }> {
  const [rendered, unrendered] = await Promise.all([
    getVariables(token, projectId, environmentId, serviceId, false),
    getVariables(token, projectId, environmentId, serviceId, true),
  ]);

  const variables: Record<string, string> = {};
  const references: ServiceReference[] = [];

  for (const key of Object.keys(unrendered)) {
    const match = SERVICE_REF.exec(unrendered[key] ?? '');
    if (match) {
      references.push({ key, service: match[1], variable: match[2] });
      continue;
    }
    // Falls back to the unrendered value when the rendered call omits a key, so
    // a variable is never silently dropped for being unresolvable.
    variables[key] = rendered[key] ?? unrendered[key] ?? '';
  }

  return { variables, references };
}

export interface RailwayProjectExtras {
  /** Volumes mounted in this environment, by the service they belong to. */
  volumes: { serviceId: string; name: string; mountPath: string }[];
  /** Custom domains in this environment. Railway's own *.up.railway.app are not included. */
  customDomains: { serviceId: string; domain: string }[];
  /**
   * The port each service is actually served on, where Railway knows it.
   *
   * Railway exposes this nowhere else: ServiceSource carries only `image` and
   * `repo`, and ServiceInstance has no port field at all, which introspection
   * confirms. It is on the generated domain instead, so it exists only for a
   * service with one. Nothing to read for a service with no public domain,
   * and an app that was never reachable has no port worth guessing at either.
   */
  ports: { serviceId: string; port: number }[];
}

/**
 * The things Railway has that an import does not carry across.
 *
 * Asked so the plan can say "you have a volume on `web`" instead of reciting
 * "volumes are not imported" at everyone. A list of disclaimers that is the
 * same for every project is a list nobody reads, and the two items here are
 * the ones that actually surprise people afterwards.
 *
 * One query for both, since both hang off the project, and best-effort by
 * contract: the caller gets empty lists if Railway will not answer, and says
 * the generic thing instead. Not folded into getServiceInstance, which runs
 * once per service, because this is project-wide and would otherwise be asked
 * N times and take every service down with it if the field were unavailable.
 */
export async function getProjectExtras(
  token: string,
  projectId: string,
  environmentId: string,
): Promise<RailwayProjectExtras> {
  const data = await gql<any>(
    token,
    `query($id: String!) {
      project(id: $id) {
        volumes { edges { node { name volumeInstances { edges { node {
          serviceId environmentId mountPath
        } } } } } }
        environments { edges { node { id serviceInstances { edges { node {
          serviceId domains { customDomains { domain } serviceDomains { targetPort } }
        } } } } } }
      }
    }`,
    { id: projectId },
  );

  const volumes: RailwayProjectExtras['volumes'] = [];
  for (const v of data?.project?.volumes?.edges ?? []) {
    for (const vi of v.node?.volumeInstances?.edges ?? []) {
      if (vi.node?.environmentId !== environmentId || !vi.node?.serviceId) continue;
      volumes.push({
        serviceId: vi.node.serviceId,
        name: v.node.name ?? 'volume',
        mountPath: vi.node.mountPath ?? '',
      });
    }
  }

  const customDomains: RailwayProjectExtras['customDomains'] = [];
  const ports: RailwayProjectExtras['ports'] = [];
  const env = (data?.project?.environments?.edges ?? [])
    .find((e: any) => e.node?.id === environmentId);
  for (const si of env?.node?.serviceInstances?.edges ?? []) {
    for (const d of si.node?.domains?.customDomains ?? []) {
      if (d?.domain) customDomains.push({ serviceId: si.node.serviceId, domain: d.domain });
    }
    for (const d of si.node?.domains?.serviceDomains ?? []) {
      const port = Number(d?.targetPort);
      if (Number.isFinite(port) && port > 0) {
        ports.push({ serviceId: si.node.serviceId, port });
        break;
      }
    }
  }

  return { volumes, customDomains, ports };
}
