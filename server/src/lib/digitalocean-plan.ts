import { ENGINE_CONFIG, nearestEngineVersion } from './db-engines';
import { normalizeRootPath } from './root-path';
import type { DoAppSpec } from './digitalocean-api';
import {
  getApp,
  listDatabaseClusters,
  getDatabaseCluster,
  getDatabaseFirewallRules,
  type DoApp,
  type DoComponent,
  type DoEnvVar,
} from './digitalocean-api';

/**
 * What a DigitalOcean App Platform app would become in Symplax.
 *
 * Same contract as the Railway planner: read-only, creates nothing, and every
 * component of the app is accounted for exactly once, either as something to
 * build, something to provision, or an entry in `skipped` with a reason. A
 * component that quietly disappears from an import is the failure this shape
 * exists to prevent, because the app looks like it moved and then behaves as
 * though half of it did not.
 *
 * Two things differ from Railway, both because of what App Platform is.
 *
 * The first is that component type is declared rather than guessed. Railway
 * gives a service an image and the planner works out from the image name
 * whether it is a database; DigitalOcean puts services, workers, jobs, static
 * sites, functions and databases in separate arrays. That removes a whole class
 * of mistake, and replaces it with the need to say honestly which of those
 * arrays Symplax can run at all.
 *
 * The second is secrets. Railway returns environment variable values; App
 * Platform returns `EV[1:...]` ciphertext for anything marked SECRET and holds
 * the key itself. Importing those verbatim produces an app that builds, starts
 * and fails on its first authenticated call, which is the single worst outcome
 * an import can produce because it looks like it worked. So they are not
 * imported: they are listed, by key, for the person to supply.
 */

/** DigitalOcean's engine enum, in Symplax's vocabulary. */
const ENGINES: Record<string, keyof typeof ENGINE_CONFIG> = {
  PG: 'POSTGRES',
  MYSQL: 'MYSQL',
  REDIS: 'REDIS',
  VALKEY: 'VALKEY',
  MONGODB: 'MONGODB',
};

/** A secret value reads back as this, and only DigitalOcean can open it. */
const SEALED = /^EV\[1:/;

/**
 * `${component.VARIABLE}` and `${db.DATABASE_URL}`.
 *
 * Single braces, unlike Railway's double. The component part is DigitalOcean's
 * own name charset, lowercase and hyphens, capped at 32 characters.
 */
const BINDING = /\$\{\s*([a-z][a-z0-9-]{0,31})\.([A-Za-z0-9_]+)\s*\}/;

/** `${_self.PRIVATE_URL}` and friends, which name infrastructure being left behind. */
const SELF_BINDING = /\$\{\s*_self\.([A-Z_]+)\s*\}/;

export class DigitalOceanPlanError extends Error {}

export interface DoReference {
  key: string;
  /** The component or database named in `${db.DATABASE_URL}`, here "db". */
  component: string;
  variable: string;
  /** Set when the thing it reads from is not being created. */
  dangling?: boolean;
}

export interface DoAppPlan {
  componentName: string;
  importName: string;
  /**
   * Only services, for now.
   *
   * A worker serves nothing, and Symplax health-checks every app on a port:
   * build.routes, deployment.routes and the agent all default a missing port
   * to 3000 and then dial it. An imported worker would run perfectly and be
   * reported failed forever, which is worse than not importing it.
   */
  kind: 'service';
  repo: string;
  branch: string;
  rootDirectory: string | null;
  buildCommand: string | null;
  startCommand: string | null;
  healthCheckPath: string | null;
  port: number | null;
  references: DoReference[];
  /**
   * Keys that come across with their values, named but not valued.
   *
   * The plan carries the shape of an environment and never its contents, so a
   * review can say how many variables arrive and which ones without the values
   * ever reaching a browser.
   */
  plainKeys: string[];
  /** Keys whose values DigitalOcean will not reveal. The person supplies these. */
  secretKeys: string[];
  /** Build-time variables, which Symplax passes to `docker build` rather than the container. */
  buildTimeKeys: string[];
  blocker: string | null;
}

export interface DoDatabasePlan {
  componentName: string;
  importName: string;
  engine: keyof typeof ENGINE_CONFIG;
  version: string | null;
  /** The version Symplax will create: the nearest it offers at or above `version`. */
  symplaxVersion: string;
  /** Said on the review screen when `symplaxVersion` is not what DigitalOcean runs. */
  versionNote: string | null;
  clusterId: string | null;
  /** Null when credentials could not be read, which blocks moving the data. */
  connectionUri: string | null;
  /**
   * Whether the data in it could be moved, as opposed to the database merely
   * being recreated empty.
   *
   * False for every dev database, and that is settled rather than assumed:
   * a dev database appears nowhere in GET /v2/databases, verified against a
   * live one, so there is no cluster id, no credentials and no route to the
   * data. The person needs telling that before they import, not after.
   */
  dataMovable: boolean;
  blocker: string | null;
}

export interface DoSkipped {
  componentName: string;
  reason: string;
}

export interface DoPlan {
  appId: string;
  appName: string;
  region: string | null;
  apps: DoAppPlan[];
  databases: DoDatabasePlan[];
  skipped: DoSkipped[];
  notImported: string[];
}

/** What a database component is called once it is a Symplax database. */
export function databaseImportName(appName: string, componentName: string): string {
  return `${appName}-${componentName}`.toLowerCase().replace(/[^a-z0-9-]/g, '-');
}

/** The repo, in the only form Symplax can build from. */
function githubRepo(c: DoComponent): { repo: string | null; branch: string; other: string | null } {
  if (c.github?.repo) return { repo: c.github.repo, branch: c.github.branch || 'main', other: null };
  if (c.gitlab?.repo) return { repo: null, branch: 'main', other: 'GitLab' };
  if (c.bitbucket?.repo) return { repo: null, branch: 'main', other: 'Bitbucket' };
  if (c.git?.repo_clone_url) return { repo: null, branch: 'main', other: 'a plain Git URL' };
  return { repo: null, branch: 'main', other: null };
}

/** Split an env list into what can be imported, what must be asked for, and what it reads from. */
function readEnv(envs: DoEnvVar[] = []) {
  const variables: Record<string, string> = {};
  const references: DoReference[] = [];
  const secretKeys: string[] = [];
  const buildTimeKeys: string[] = [];
  const selfReferences: string[] = [];

  for (const env of envs) {
    if (!env.key) continue;
    if (env.scope === 'BUILD_TIME' || env.scope === 'RUN_AND_BUILD_TIME') {
      buildTimeKeys.push(env.key);
    }

    const value = env.value ?? '';
    if (env.type === 'SECRET' || SEALED.test(value)) {
      // Named rather than carried. The ciphertext is useless to the app and
      // worse than an absent variable, because it looks like a value.
      secretKeys.push(env.key);
      continue;
    }

    const binding = BINDING.exec(value);
    if (binding) {
      references.push({ key: env.key, component: binding[1], variable: binding[2] });
      continue;
    }
    if (SELF_BINDING.test(value)) {
      // Names the app's own address on DigitalOcean, which it will not have
      // here. Carrying it would point the app at infrastructure it has left.
      selfReferences.push(env.key);
      continue;
    }
    variables[env.key] = value;
  }

  return { variables, references, secretKeys, buildTimeKeys, selfReferences };
}

/**
 * The variables one component would be imported with, by key.
 *
 * Deliberately not part of the plan. A plan is viewed repeatedly and is sent
 * to the browser, so it describes the shape of an environment and never its
 * contents; the importer calls this at the one moment the values are needed.
 * Secrets are absent because DigitalOcean will not reveal them, and bindings
 * are absent because they are repointed rather than copied.
 */
export function importableVariables(
  spec: DoAppSpec,
  componentName: string,
): Record<string, string> {
  const component = [...(spec.services ?? []), ...(spec.workers ?? [])]
    .find((c) => c.name === componentName);
  if (!component) return {};
  return readEnv([...(spec.envs ?? []), ...(component.envs ?? [])]).variables;
}

/**
 * Read an App Platform app and say what importing it would create.
 *
 * `canAccessRepo` is injected rather than imported, so this stays a pure
 * reading of a DigitalOcean account that can be tested without a database or a
 * GitHub installation behind it. Omitted means "assume yes", which is right for
 * a caller with no way to check rather than one that checked and found nothing.
 */
export async function planFromDigitalOcean(
  token: string,
  appId: string,
  opts: { canAccessRepo?: (repo: string) => Promise<boolean> } = {},
): Promise<DoPlan> {
  const app: DoApp = await getApp(token, appId);
  const spec = app.spec;
  if (!spec) throw new DigitalOceanPlanError('DigitalOcean returned an app with no specification.');

  const apps: DoAppPlan[] = [];
  const databases: DoDatabasePlan[] = [];
  const skipped: DoSkipped[] = [];

  // Refused rather than imported, until Symplax can run an app that serves
  // nothing. Stated rather than silently dropped: a queue consumer is a real
  // part of someone's system and they need to know it is staying behind.
  for (const worker of spec.workers ?? []) {
    skipped.push({
      componentName: worker.name,
      reason: 'Is a worker, which serves no HTTP. Symplax health-checks every app on a port, so '
        + 'this would be reported as failed while running perfectly.',
    });
  }

  // ── Things that run from a repository ────────────────────────────────────
  {
    for (const c of spec.services ?? []) {
      const { repo, branch, other } = githubRepo(c);

      if (!repo && c.image) {
        skipped.push({
          componentName: c.name,
          reason: `Runs the image ${c.image.repository ?? 'it was given'}, which Symplax deploys `
            + 'separately as an app from an image rather than as part of an import.',
        });
        continue;
      }
      if (!repo) {
        skipped.push({
          componentName: c.name,
          reason: other
            ? `Builds from ${other}, and Symplax builds from GitHub.`
            : 'Has no source Symplax can build from.',
        });
        continue;
      }

      const access = opts.canAccessRepo ? await opts.canAccessRepo(repo) : true;
      const env = readEnv([...(spec.envs ?? []), ...(c.envs ?? [])]);

      apps.push({
        componentName: c.name,
        importName: c.name,
        kind: 'service',
        repo,
        branch,
        // DigitalOcean documents source_dir as relative, and then ships "/" in
        // its own examples. Normalised for the same reason Railway's was: an
        // absolute path becomes an absolute `cd` in the builder, which fails,
        // builds the repository root instead and reports that the language
        // could not be detected.
        rootDirectory: c.source_dir ? normalizeRootPath(c.source_dir) || null : null,
        buildCommand: c.build_command ?? null,
        startCommand: c.run_command ?? null,
        healthCheckPath: c.health_check?.http_path ?? null,
        // App Platform's own default when the spec omits one.
        port: c.http_port ?? 8080,
        references: env.references,
        plainKeys: Object.keys(env.variables),
        secretKeys: env.secretKeys,
        buildTimeKeys: env.buildTimeKeys,
        blocker: access
          ? null
          : `Symplax cannot read ${repo}. Give it access: in Apps, New app, click "Adjust GitHub App permissions" under the repository list and include this repository, then refresh.`,
      });
    }
  }

  // ── Jobs: never a Symplax app, but for two different reasons ─────────────
  for (const job of spec.jobs ?? []) {
    skipped.push({
      componentName: job.name,
      reason: job.kind === 'SCHEDULED'
        ? `Runs on a schedule (${job.schedule?.cron ?? 'cron'}). Recreate it on the app's Cron tab after importing.`
        : 'Is a deploy hook, which runs around a DigitalOcean deployment and has no equivalent here.',
    });
  }

  for (const site of spec.static_sites ?? []) {
    skipped.push({
      componentName: site.name,
      reason: 'Is a static site. Deploy it as its own app from the same repository, which Symplax '
        + 'serves with nginx.',
    });
  }

  for (const fn of spec.functions ?? []) {
    skipped.push({
      componentName: fn.name,
      reason: 'Is a serverless function. There is no container, port or start command to move, so '
        + 'it has to be rewritten as an app to run here.',
    });
  }

  // ── Databases ────────────────────────────────────────────────────────────
  const specDatabases = spec.databases ?? [];
  let clusters: Awaited<ReturnType<typeof listDatabaseClusters>> = [];
  if (specDatabases.some((d) => d.production)) {
    try {
      clusters = await listDatabaseClusters(token);
    } catch {
      // Named per database below rather than failing the plan.
      clusters = [];
    }
  }

  for (const db of specDatabases) {
    const engine = ENGINES[db.engine ?? ''];
    if (!engine) {
      skipped.push({
        componentName: db.name,
        reason: `Is ${db.engine ?? 'a database'}, which Symplax does not provision.`,
      });
      continue;
    }

    const chosen = nearestEngineVersion(engine, db.version ?? null, 'DigitalOcean');
    const plan: DoDatabasePlan = {
      componentName: db.name,
      importName: databaseImportName(spec.name, db.name),
      engine,
      version: db.version ?? null,
      symplaxVersion: chosen?.version ?? ENGINE_CONFIG[engine].defaultVersion,
      versionNote: chosen?.note ?? null,
      clusterId: null,
      connectionUri: null,
      dataMovable: false,
      blocker: null,
    };

    if (!db.production) {
      // A dev database has no cluster name and no id anywhere in the app, and
      // does not appear in GET /v2/databases either, which was checked against
      // a live one rather than assumed. So there is no route from here to its
      // credentials. The database is still created; what cannot happen is
      // moving what is in it, and that is said out loud below.
      databases.push(plan);
      continue;
    }

    const cluster = clusters.find((c) => c.name === db.cluster_name);
    if (!cluster) {
      plan.blocker = `Could not find the managed cluster ${db.cluster_name ?? db.name} on this `
        + 'account. The token may be missing the database:read permission.';
      databases.push(plan);
      continue;
    }

    plan.clusterId = cluster.id;
    try {
      const full = await getDatabaseCluster(token, cluster.id);
      plan.connectionUri = full.connection?.uri ?? null;
      plan.dataMovable = Boolean(full.connection?.uri && full.connection?.password);
      if (!full.connection?.password) {
        plan.blocker = 'DigitalOcean will not reveal this database\'s password to the token you '
          + 'connected, so its data cannot be moved. A Read Only token does not include that, '
          + 'despite the name. Make a token with Custom Scopes including database:view_credentials, '
          + 'reconnect, and refresh here.';
      }
    } catch {
      plan.blocker = 'Could not read this cluster\'s connection details.';
    }

    // Only worth asking once credentials exist, since a firewall is the next
    // thing to stop a connection that would otherwise work.
    if (!plan.blocker) {
      try {
        const rules = await getDatabaseFirewallRules(token, cluster.id);
        if (rules.length > 0) {
          plan.blocker = 'This cluster only accepts connections from its trusted sources. Add your '
            + 'Symplax server to them in DigitalOcean, then refresh.';
        }
      } catch {
        // A firewall that cannot be read is not a reason to block an import.
      }
    }

    databases.push(plan);
  }

  // ── References that point at something not being created ─────────────────
  const created = new Set([
    ...apps.map((a) => a.componentName.toLowerCase()),
    ...databases.map((d) => d.componentName.toLowerCase()),
  ]);
  for (const a of apps) {
    for (const ref of a.references) {
      if (!created.has(ref.component.toLowerCase())) ref.dangling = true;
    }
  }

  // ── What this app in particular loses ────────────────────────────────────
  const notImported: string[] = [];

  const devDatabases = databases.filter((d) => !d.dataMovable && !d.blocker);
  if (devDatabases.length > 0) {
    notImported.push(
      `The data in ${devDatabases.map((d) => d.componentName).join(', ')}. `
        + 'DigitalOcean does not expose a development database to its API at all, so there is no '
        + 'way to read it. The database is recreated empty.',
    );
  }

  const customDomains = (spec.domains ?? [])
    .filter((d) => d.type && d.type !== 'DEFAULT')
    .map((d) => d.domain);
  if (customDomains.length > 0) {
    notImported.push(
      `Custom domains: ${customDomains.join(', ')}. Point DNS at the new server, then add the domain.`,
    );
  }

  // The mismatch App Platform has and Railway did not. Several components
  // served from one hostname by path cannot survive being split into separate
  // apps: each gets its own domain, and a frontend fetching a relative /api
  // starts talking to itself.
  const rules = spec.ingress?.rules ?? [];
  const routed = rules.filter((r) => r.component?.name);
  if (routed.length > 1) {
    notImported.push(
      `Path routing: ${routed.map((r) => r.match?.path?.prefix || '/').join(', ')} are served from `
        + 'one domain here. Imported apps each get their own, so anything fetching a relative path '
        + 'will need its URL set explicitly.',
    );
  }

  const scaled = [...(spec.services ?? []), ...(spec.workers ?? [])]
    .filter((c) => (c.instance_count ?? 1) > 1 || c.autoscaling)
    .map((c) => c.name);
  if (scaled.length > 0) {
    notImported.push(
      `Extra instances: ${scaled.join(', ')} run on more than one. Symplax runs one container per app.`,
    );
  }

  return {
    appId: app.id,
    appName: spec.name,
    region: app.region?.slug ?? spec.region ?? null,
    apps,
    databases,
    skipped,
    notImported,
  };
}
