import { ENGINE_CONFIG, nearestEngineVersion } from './db-engines';
import { normalizeRootPath } from './root-path';
import {
  getProjectExtras,
  type RailwayProjectExtras,
  getProject,
  getServiceInstance,
  getTcpProxies,
  getVariables,
  type RailwayTcpProxy,
} from './railway-api';

/**
 * Turn a Railway project into a list of things Symplax can create, plus an
 * honest account of what it will not.
 *
 * This is the same job `compose-plan.ts` does for a docker-compose file, and it
 * deliberately produces the same kind of answer: every service is either
 * something we will build, something we will provision, or something named in
 * a list of what is being left behind. A service quietly dropped from an import
 * is the worst outcome available, because the project looks like it moved and
 * then behaves as though half of it did not.
 *
 * ## Where it differs from the compose importer
 *
 * The compose importer refuses a file with two app services, because one
 * compose file becomes one deployment and there is no way to express two. A
 * Railway project is not one deployment: it is a container for several, and a
 * repo with an `api/` service and a `web/` service is the ordinary shape rather
 * than an edge case. So each app service here becomes its own Symplax app, and
 * several apps is a normal plan, not a refusal.
 *
 * ## What is read, and what it costs
 *
 * One query for the project, then two per service (its configuration and its
 * TCP proxies). Railway's free tier allows 100 requests an hour, so a planning
 * pass over a six-service project spends roughly an eighth of the budget. That
 * is affordable when someone asks for it and ruinous on a timer, which is why
 * nothing here runs on a schedule.
 */

/** Railway's database images, mapped to the engine key provisioning wants. */
const DATABASE_IMAGES: Record<string, keyof typeof ENGINE_CONFIG> = {
  postgres: 'POSTGRES',
  postgresql: 'POSTGRES',
  postgis: 'POSTGRES',
  // Railway's own Postgres template ships as ghcr.io/railwayapp-templates/
  // postgres-ssl, which is a Postgres with TLS switched on rather than a
  // different engine. Matching only the bare "postgres" would classify the
  // most common database on the platform as an app and try to build it.
  'postgres-ssl': 'POSTGRES',
  mysql: 'MYSQL',
  mariadb: 'MARIADB',
  mongo: 'MONGODB',
  mongodb: 'MONGODB',
  redis: 'REDIS',
  'redis-ssl': 'REDIS',
  valkey: 'VALKEY',
  clickhouse: 'CLICKHOUSE',
  'clickhouse-server': 'CLICKHOUSE',
};

/**
 * How many databases one import may provision.
 *
 * The same reasoning as the compose importer: an import is a single click that
 * can create an unbounded number of containers on someone's server, and four
 * covers every real shape while leaving anything larger to a conversation.
 */
const MAX_DATABASES = 4;

/**
 * What a Railway service is called once it is a Symplax database.
 *
 * Namespaced by project, because "Postgres" is a fine name inside a Railway
 * project and a useless one in a list of every database you own, and because
 * two projects both called their database Postgres is the normal case rather
 * than the odd one.
 *
 * Computed here rather than at import time so the review screen can show the
 * name that will actually exist. It previously showed the Railway service
 * name, so a review promising "Postgres" produced "blissful-warmth-postgres".
 */
export function databaseImportName(projectName: string, serviceName: string): string {
  return `${projectName}-${serviceName}`.toLowerCase().replace(/[^a-z0-9-]/g, '-');
}

export interface RailwayDatabasePlan {
  serviceId: string;
  serviceName: string;
  /** The name Symplax will give it. See databaseImportName. */
  importName: string;
  engine: keyof typeof ENGINE_CONFIG;
  image: string;
  /** What the image tag says Railway runs, or null for latest and untagged images. */
  version: string | null;
  /** The version Symplax will create: the nearest it offers at or above `version`. */
  symplaxVersion: string;
  /** Said on the review screen when `symplaxVersion` is not what Railway runs. */
  versionNote: string | null;
  /**
   * The public endpoint Railway exposes for this database, if it has one.
   *
   * Null is the blocking case for moving data across. Railway has a
   * `tcpProxies` query and a `tcpProxyDelete` mutation and, across all 253
   * mutations in their schema, nothing that creates one. So when this is null
   * there is no API route to opening it and the person has to do it in
   * Railway's dashboard.
   */
  publicEndpoint: RailwayTcpProxy | null;
  /** Set when there is no public endpoint. Shown as-is. */
  blocker: string | null;
}

/** A variable reading from another Railway service, e.g. `${{Postgres.DATABASE_URL}}`. */
export interface RailwayServiceReference {
  key: string;
  service: string;
  variable: string;
  /** Set when the service it reads from is not part of this import. */
  dangling?: boolean;
}

export interface RailwayAppPlan {
  /** Railway's id for the service, needed to read its variables at import. */
  serviceId: string;
  serviceName: string;
  /**
   * The name the Symplax app will get, which defaults to the Railway one.
   *
   * Separate from serviceName because the two stop agreeing the moment someone
   * renames to clear a collision, and the import still has to know which
   * Railway service a variable reference pointed at.
   */
  importName: string;
  /** The GitHub repo this service builds from, e.g. "Joshyvibe/Event-Ticketing". */
  repo: string;
  /** Subdirectory within the repo, for monorepos. Maps to our rootPath. */
  rootDirectory: string | null;
  /**
   * The port Railway serves this on, where it says so.
   *
   * Null is common and not a problem: Railway only knows a port for a service
   * with a generated domain, and exposes it nowhere else. ServiceSource
   * carries only `image` and `repo`, and ServiceInstance has no port field at
   * all, which introspection confirms. What this prevents is the importer
   * assuming 3000, which is right for most Node apps and wrong for the rest.
   */
  port: number | null;
  startCommand: string | null;
  buildCommand: string | null;
  healthcheckPath: string | null;
  /** Variables this app reads from another service, and whether that service is coming too. */
  references: RailwayServiceReference[];
  /** Set when this app cannot be imported as-is. Shown as-is. */
  blocker: string | null;
  /**
   * The service's variables, resolved to real values.
   *
   * Read at import rather than here, by `getImportableVariables`, which keeps
   * the user's own variables and discards Railway's injected RAILWAY_* ones.
   *
   * TODO(railway-postgres): a variable pointing at a Railway database arrives
   * as a `ServiceReference` naming the service and the key it reads, for
   * example `${{Postgres.DATABASE_URL}}`. Repointing it at the database
   * Symplax provisions is the remaining piece, and it does not need the key
   * name guessed: the reference carries it. What is still unconfirmed is which
   * keys Railway's own Postgres template publishes, since the one real project
   * tested had no database service. Nothing here hardcodes DATABASE_URL.
   */
  env: Record<string, string>;
}

/** A service we are not importing, and the reason, for the confirmation screen. */
export interface RailwaySkippedService {
  serviceName: string;
  reason: string;
}

export interface RailwayPlan {
  projectId: string;
  projectName: string;
  environmentId: string;
  environmentName: string;
  databases: RailwayDatabasePlan[];
  apps: RailwayAppPlan[];
  skipped: RailwaySkippedService[];
  /** Things Railway does that Symplax does not, named rather than discovered later. */
  notImported: string[];
}

export class RailwayPlanError extends Error {}

/** The bare image name, without registry, tag or digest. */
function imageBaseName(image: string): string {
  const withoutDigest = image.split('@')[0];
  const lastSlash = withoutDigest.lastIndexOf('/');
  const nameAndTag = lastSlash === -1 ? withoutDigest : withoutDigest.slice(lastSlash + 1);
  return nameAndTag.split(':')[0].toLowerCase();
}

/** The version in an image tag: postgres:16-alpine gives 16, mysql:8.0.34 gives 8.0.34, latest gives null. */
export function imageVersion(image: string): string | null {
  const withoutDigest = image.split('@')[0];
  const lastSlash = withoutDigest.lastIndexOf('/');
  const nameAndTag = lastSlash === -1 ? withoutDigest : withoutDigest.slice(lastSlash + 1);
  const tag = nameAndTag.split(':')[1];
  const m = tag ? /^v?(\d+(?:\.\d+){0,2})/.exec(tag) : null;
  return m ? m[1] : null;
}

function engineForImage(image: string): keyof typeof ENGINE_CONFIG | null {
  return DATABASE_IMAGES[imageBaseName(image)] ?? null;
}

/**
 * Pick the environment to plan against.
 *
 * Every other Railway query is scoped to an environment, and a service has
 * different variables in each, so there is no environment-less reading of a
 * project. Production is the intended one when it exists; otherwise the only
 * one, and an explicit refusal when the choice is genuinely ambiguous rather
 * than a silent guess at someone's staging data.
 */
function chooseEnvironment(
  environments: { id: string; name: string }[],
  requested?: string,
): { id: string; name: string } {
  if (environments.length === 0) {
    throw new RailwayPlanError('That Railway project has no environments.');
  }
  if (requested) {
    const match = environments.find((e) => e.id === requested || e.name === requested);
    if (!match) {
      throw new RailwayPlanError(
        `No environment called "${requested}". This project has: ${environments.map((e) => e.name).join(', ')}.`,
      );
    }
    return match;
  }
  const production = environments.find((e) => e.name.toLowerCase() === 'production');
  if (production) return production;
  if (environments.length === 1) return environments[0];
  throw new RailwayPlanError(
    `This project has several environments and no "production". Choose one: ${environments
      .map((e) => e.name)
      .join(', ')}.`,
  );
}

/**
 * Read a Railway project and say what importing it would create.
 *
 * Reads only. Nothing is provisioned here, because the point of a plan is that
 * someone sees it before anything exists.
 */
export async function planFromRailway(
  token: string,
  projectId: string,
  opts: {
    environment?: string;
    /**
     * Whether Symplax can read a given GitHub repo, as "owner/name".
     *
     * Injected rather than imported so this stays a pure reading of a Railway
     * project, testable without a database or a GitHub installation behind it.
     * Omitted means "assume yes", which is the right default for a caller that
     * has no way to check rather than one that checked and found nothing.
     */
    canAccessRepo?: (repo: string) => Promise<boolean>;
  } = {},
): Promise<RailwayPlan> {
  const { canAccessRepo } = opts;
  const project = await getProject(token, projectId);
  const environment = chooseEnvironment(project.environments, opts.environment);

  const databases: RailwayDatabasePlan[] = [];
  const apps: RailwayAppPlan[] = [];
  const skipped: RailwaySkippedService[] = [];

  for (const service of project.services) {
    let instance;
    try {
      instance = await getServiceInstance(token, service.id, environment.id);
    } catch {
      // One unreadable service must not lose the other nine. Naming it keeps
      // the promise that nothing disappears silently.
      skipped.push({
        serviceName: service.name,
        reason: 'Railway would not return this service\'s configuration.',
      });
      continue;
    }

    const image = instance.source?.image ?? null;
    const repo = instance.source?.repo ?? null;
    const engine = image ? engineForImage(image) : null;

    // A scheduled job is not a web service, whatever it is built from.
    //
    // Checked before anything else because it cuts across the rest: Railway
    // runs these on a schedule and stops them, while Symplax would import one
    // as a long-running container, restart it every time it exited, and report
    // it as an unhealthy app. Symplax does have cron, on its own tab, so the
    // honest answer is to name it rather than import something that will look
    // broken from the first minute.
    if (instance.cronSchedule) {
      skipped.push({
        serviceName: service.name,
        reason: `Runs on a schedule (${instance.cronSchedule}). Recreate it on the app's Cron tab after importing.`,
      });
      continue;
    }

    // Engine first, then repo, then image. The order matters when a service
    // has both a repo and an image, which Railway permits: asking "is this a
    // database we know" first means a repo-built database template is still
    // provisioned rather than built, and a repo-built app is still built
    // rather than mistaken for an unsupported image.
    if (engine) {
      if (databases.length >= MAX_DATABASES) {
        skipped.push({
          serviceName: service.name,
          reason: `Past the limit of ${MAX_DATABASES} databases per import. Provision this one separately.`,
        });
        continue;
      }

      let publicEndpoint: RailwayTcpProxy | null = null;
      try {
        const proxies = await getTcpProxies(token, service.id, environment.id);
        publicEndpoint = proxies[0] ?? null;
      } catch {
        publicEndpoint = null;
      }

      const version = imageVersion(image as string);
      const chosen = nearestEngineVersion(engine, version, 'Railway');

      databases.push({
        serviceId: service.id,
        serviceName: service.name,
        importName: databaseImportName(project.name, service.name),
        engine,
        // Non-null whenever engine is: engineForImage only runs on an image.
        image: image as string,
        version,
        symplaxVersion: chosen?.version ?? ENGINE_CONFIG[engine].defaultVersion,
        versionNote: chosen?.note ?? null,
        publicEndpoint,
        blocker: publicEndpoint
          ? null
          : 'This database has no public endpoint. In Railway open it, then Settings, Networking, Add Public Access, and refresh here.',
      });
      continue;
    }

    if (repo) {
      // Can Symplax actually reach this repo?
      //
      // Asked now, because the alternative is an app that imports cleanly and
      // then fails its first build with a git error. Railway's connection to
      // GitHub is not ours: a private repo they can read is one Symplax can
      // only read if this user has connected the GitHub account that owns it.
      // That is the single most likely reason an import looks fine and does
      // not work.
      const access = canAccessRepo ? await canAccessRepo(repo) : true;

      // Only the references, never the values.
      //
      // A plan is read repeatedly before anyone commits to anything, so it
      // must not become a way to page through someone's secrets. The
      // unrendered call is scanned for `${{Service.KEY}}` and everything else
      // is discarded without leaving this function, which is enough to show
      // what depends on what.
      let references: RailwayServiceReference[] = [];
      try {
        const unrendered = await getVariables(token, project.id, environment.id, service.id, true);
        references = Object.entries(unrendered)
          .map(([key, value]) => {
            const m = /\$\{\{\s*([A-Za-z0-9_-]+)\s*\.\s*([A-Za-z0-9_]+)\s*\}\}/.exec(value);
            return m ? { key, service: m[1], variable: m[2] } : null;
          })
          .filter((r): r is RailwayServiceReference => r !== null);
      } catch {
        references = [];
      }

      apps.push({
        serviceId: service.id,
        serviceName: service.name,
        importName: service.name,
        repo,
        // Railway writes this with a leading slash, as /railway-app-postgres.
        // Stored raw it becomes an absolute path in the builder's `cd`, which
        // fails, leaves the build at the repo root, and reports that the
        // language could not be detected. Every other path into rootPath is
        // normalised; this one was not.
        rootDirectory: instance.rootDirectory ? normalizeRootPath(instance.rootDirectory) || null : null,
        // Filled in below, once the project-wide extras have been read.
        port: null,
        startCommand: instance.startCommand,
        buildCommand: instance.buildCommand,
        healthcheckPath: instance.healthcheckPath,
        references,
        blocker: access
          ? null
          : `Symplax cannot read ${repo}. Give it access: in Apps, New app, click "Adjust GitHub App permissions" under the repository list and include this repository, then refresh.`,
        env: {},
      });
      continue;
    }

    if (image) {
      skipped.push({
        serviceName: service.name,
        reason: `Runs the image ${image}, which is not a database Symplax provisions. Deploy it separately as an app from an image.`,
      });
      continue;
    }

    skipped.push({
      serviceName: service.name,
      reason: 'Has neither a repo nor an image, so there is nothing to build or provision.',
    });
  }

  // A reference pointing at something that is not being created.
  //
  // This is the quiet one. An app whose DATABASE_URL reads from a service we
  // skipped will import, start, and fail at runtime against a variable that
  // cannot be filled, and nothing earlier in the process would have said so.
  const creating = new Set([
    ...databases.map((d) => d.serviceName.toLowerCase()),
    ...apps.map((a) => a.serviceName.toLowerCase()),
  ]);
  for (const app of apps) {
    for (const ref of app.references) {
      if (!creating.has(ref.service.toLowerCase())) {
        ref.dangling = true;
      }
    }
  }

  // What this project in particular loses, and nothing else.
  //
  // This was five fixed lines shown to everyone, which is a list nobody reads.
  // Two of them repeated things said better elsewhere: cron services are
  // already named individually in `skipped`, with their schedule, and the
  // empty-database warning sits on the databases themselves in the UI. The
  // rest named things that may well not exist in the project being looked at.
  //
  // Nothing generic is left, deliberately. A line like "private networking and
  // replicas are not imported" is true of every import ever run, so it teaches
  // nobody anything about theirs and costs the real entries their attention.
  // An empty list means the section does not render at all.
  //
  // Best-effort: if Railway will not answer, extras comes back empty and the
  // section says less rather than saying something untrue.
  let extras: RailwayProjectExtras = { volumes: [], customDomains: [], ports: [] };
  try {
    extras = await getProjectExtras(token, projectId, environment.id);
  } catch {
    // Nothing to say beyond the generic line.
  }

  // Railway keeps the port on the generated domain rather than on the service,
  // so it can only be matched up once the project-wide read has happened.
  for (const app of apps) {
    app.port = extras.ports.find((p) => p.serviceId === app.serviceId)?.port ?? null;
  }

  const notImported: string[] = [];

  // Only volumes on services becoming apps. A database's volume is its data,
  // which is a different warning and already has one; telling someone to
  // "attach storage to the app" about their Postgres volume is just wrong.
  const appServiceIds = new Set(apps.map((a) => a.serviceId));
  const appVolumes = extras.volumes.filter((v) => appServiceIds.has(v.serviceId));
  if (appVolumes.length > 0) {
    const named = appVolumes
      .map((v) => (v.mountPath ? `${v.name} (${v.mountPath})` : v.name))
      .join(', ');
    notImported.push(
      `Volumes: ${named}. Attach storage to the app after it is created.`,
    );
  }

  if (extras.customDomains.length > 0) {
    const domains = [...new Set(extras.customDomains.map((d) => d.domain))].join(', ');
    notImported.push(
      `Custom domains: ${domains}. Point DNS at the new server, then add the domain.`,
    );
  }
  if (project.environments.length > 1) {
    notImported.push(
      `Other environments. Only "${environment.name}" is being imported.`,
    );
  }

  return {
    projectId: project.id,
    projectName: project.name,
    environmentId: environment.id,
    environmentName: environment.name,
    databases,
    apps,
    skipped,
    notImported,
  };
}
