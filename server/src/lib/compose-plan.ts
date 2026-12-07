import { parse as parseYaml } from 'yaml';
import { ENGINE_CONFIG } from './db-engines';

/**
 * Turn a docker-compose file into something Symplax can actually do, or an
 * honest refusal saying why not.
 *
 * Symplax is not an orchestrator and this does not make it one. The model is
 * one app per deployment, and that is architectural rather than a gap. What a
 * compose file usually describes, though, is exactly one app plus the
 * databases it talks to, and all of that already exists here: the app is a
 * normal build-and-deploy, and each database is a managed one with backups and
 * a page of its own. So this is a translation layer, not new capability.
 *
 * ## The one real constraint
 *
 * Exactly one service that is not a database. Two app services mean two things
 * to run, and there is no way to express that as one deployment. Everything
 * else about the file is either mapped or reported as unsupported.
 *
 * Databases are deliberately not limited to one: app-plus-Postgres-plus-Redis
 * is one of the most common shapes there is, and Symplax can provision eight
 * engines. An earlier version of this capped it at one database by copying the
 * marketplace's mysql-or-postgres limit, which would have refused files it can
 * handle perfectly well.
 *
 * ## Why refusals matter as much as the happy path
 *
 * A compose file that is half understood and deploys anyway is worse than one
 * that does not deploy: the user gets a running app quietly missing its
 * worker, and finds out in production. So every refusal names the services or
 * the keys responsible, rather than saying the file is unsupported.
 */

/** Images we can map onto a managed database, by the engine key provisioning wants. */
const DATABASE_IMAGES: Record<string, keyof typeof ENGINE_CONFIG> = {
  postgres: 'POSTGRES',
  // What bitnami/postgresql and a few Helm-derived files call it.
  postgresql: 'POSTGRES',
  postgis: 'POSTGRES',
  mysql: 'MYSQL',
  mariadb: 'MARIADB',
  mongo: 'MONGODB',
  mongodb: 'MONGODB',
  redis: 'REDIS',
  valkey: 'VALKEY',
  clickhouse: 'CLICKHOUSE',
  // ClickHouse's own published image is clickhouse/clickhouse-server, so the
  // bare "clickhouse" above never matched the image people actually write.
  // Missing it did not fail gracefully: an unrecognised image is treated as an
  // app, so a file with ClickHouse in it was refused as "two apps", naming a
  // service the user would not think of as one.
  'clickhouse-server': 'CLICKHOUSE',
};

/**
 * How many databases one import may provision.
 *
 * Databases are not plan-limited anywhere in Symplax, because until now they
 * were created one at a time by someone who meant it. An import is the first
 * path where a single click can provision an unbounded number of them: a file
 * listing twelve database services would put twelve containers on the user's
 * server, and they would find out from their memory graph.
 *
 * Four covers every real shape this is for (app plus Postgres plus Redis, with
 * room to spare). Past that it is worth a conversation rather than a click.
 */
const MAX_DATABASES = 4;

export interface ComposeDatabasePlan {
  /** The compose service name, e.g. "db". Referenced by the app's env. */
  serviceName: string;
  /** Engine key for provisionManagedDatabase, e.g. "POSTGRES". */
  engine: keyof typeof ENGINE_CONFIG;
  image: string;
}

export interface ComposeAppPlan {
  serviceName: string;
  /** Set when the service builds from the repo rather than using an image. */
  build: boolean;
  /** Set when it runs a prebuilt image instead. */
  image: string | null;
  /** From `ports:` - the container side, which is what Symplax needs. */
  port: number | null;
  /** Literal `environment:` entries. Values referencing a database are rewritten later. */
  env: Record<string, string>;
}

export interface ComposePlan {
  app: ComposeAppPlan;
  databases: ComposeDatabasePlan[];
}

export class ComposeUnsupportedError extends Error {}

const asRecord = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** The bare image name, without registry, tag or digest: "postgres:16" -> "postgres". */
function imageBaseName(image: string): string {
  const withoutDigest = image.split('@')[0];
  const lastSlash = withoutDigest.lastIndexOf('/');
  const nameAndTag = lastSlash === -1 ? withoutDigest : withoutDigest.slice(lastSlash + 1);
  return nameAndTag.split(':')[0].toLowerCase();
}

function engineForImage(image: string): keyof typeof ENGINE_CONFIG | null {
  return DATABASE_IMAGES[imageBaseName(image)] ?? null;
}

/**
 * The container port from a compose `ports:` entry.
 *
 * Compose writes "8080:3000" as host:container, and the container side is the
 * one that matters: Symplax reaches an app over its own network by container
 * name, where the published host port is irrelevant. Taking the left-hand side
 * would point the health check at a port nothing inside the container is on.
 */
function containerPortFrom(ports: unknown): number | null {
  if (!Array.isArray(ports) || ports.length === 0) return null;
  const first = ports[0];
  if (typeof first === 'number') return first;
  if (typeof first === 'object' && first !== null) {
    const target = (first as Record<string, unknown>).target;
    return typeof target === 'number' ? target : null;
  }
  if (typeof first !== 'string') return null;
  // Strip an optional protocol suffix, then take the last colon-separated
  // field: "127.0.0.1:8080:3000/tcp" is a legal binding and 3000 is the answer.
  const fields = first.split('/')[0].split(':');
  const parsed = Number.parseInt(fields[fields.length - 1], 10);
  return Number.isFinite(parsed) ? parsed : null;
}

/** `environment:` accepts a map or a "KEY=value" list; normalise both. */
function normaliseEnv(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (typeof entry !== 'string') continue;
      const eq = entry.indexOf('=');
      if (eq > 0) out[entry.slice(0, eq)] = entry.slice(eq + 1);
    }
    return out;
  }
  for (const [k, v] of Object.entries(asRecord(raw))) {
    if (v === null || typeof v === 'object') continue;
    out[k] = String(v);
  }
  return out;
}

export function planFromCompose(source: string): ComposePlan {
  let doc: unknown;
  try {
    doc = parseYaml(source);
  } catch (err: any) {
    throw new ComposeUnsupportedError(
      `That file is not valid YAML: ${String(err?.message || err).split('\n')[0]}`
    );
  }

  const services = asRecord(asRecord(doc).services);
  const names = Object.keys(services);
  if (names.length === 0) {
    throw new ComposeUnsupportedError('That compose file has no services in it.');
  }

  const apps: string[] = [];
  const databases: ComposeDatabasePlan[] = [];

  for (const name of names) {
    const svc = asRecord(services[name]);
    const image = typeof svc.image === 'string' ? svc.image : null;
    const engine = image ? engineForImage(image) : null;
    if (engine) {
      databases.push({ serviceName: name, engine, image: image! });
    } else {
      apps.push(name);
    }
  }

  if (apps.length === 0) {
    throw new ComposeUnsupportedError(
      `Every service in that file is a database (${databases.map((d) => d.serviceName).join(', ')}), so there is nothing to deploy. Provision them from the Databases page instead.`
    );
  }

  if (databases.length > MAX_DATABASES) {
    throw new ComposeUnsupportedError(
      `That file describes ${databases.length} databases (${databases.map((d) => d.serviceName).join(', ')}), and an import will provision at most ${MAX_DATABASES}. ` +
        `Provision the extras from the Databases page and add their details in the Environment step.`
    );
  }

  if (apps.length > 1) {
    throw new ComposeUnsupportedError(
      `Symplax runs one app per deployment, and that file has ${apps.length}: ${apps.join(', ')}. ` +
        `Deploy one of them here, then add the others as their own apps pointing at the same database.`
    );
  }

  const appName = apps[0];
  const svc = asRecord(services[appName]);

  // An app service that only names an image is a different deployment entirely:
  // nothing is built, the image is pulled. The import path builds from the
  // repository, so accepting this would clone the repo and build a Dockerfile
  // the file never asked for, then run something other than what compose
  // describes. Refused rather than approximated, and pointed at the source that
  // does do this.
  //
  // `build` alongside `image` is not this case: that is the ordinary pattern of
  // building and tagging, and building is correct there.
  if (svc.build === undefined && typeof svc.image === 'string') {
    throw new ComposeUnsupportedError(
      `"${appName}" runs the prebuilt image ${svc.image} rather than building from this repository. ` +
        `Deploy it with the "Docker image" source instead, then add its databases from the Databases page.`
    );
  }

  const env = normaliseEnv(svc.environment);
  // Interpolation is not resolved: ${DB_PASSWORD} means a value from the user's
  // shell or a .env file, neither of which Symplax has. Passing it through
  // literally would set the variable to the string "${DB_PASSWORD}", which
  // fails at runtime somewhere far from here.
  const interpolated = Object.entries(env)
    .filter(([, v]) => /\$\{[^}]+\}|\$[A-Za-z_]\w*/.test(v))
    .map(([k]) => k);
  for (const key of interpolated) delete env[key];

  return {
    app: {
      serviceName: appName,
      build: svc.build !== undefined,
      image: typeof svc.image === 'string' ? svc.image : null,
      port: containerPortFrom(svc.ports),
      env,
    },
    databases,
  };
}

/** URL scheme each engine speaks, for rebuilding a connection string. */
const URL_SCHEME: Partial<Record<keyof typeof ENGINE_CONFIG, string>> = {
  POSTGRES: 'postgresql',
  MYSQL: 'mysql',
  MARIADB: 'mysql',
  MONGODB: 'mongodb',
  REDIS: 'redis',
  VALKEY: 'redis',
  CLICKHOUSE: 'clickhouse',
};


/**
 * The other variables that belong to a `PREFIX_HOST` pointing at a database.
 *
 * A compose file addresses a database in one of two shapes: a single URL, or a
 * set of variables sharing a prefix (DB_HOST, DB_USER, DB_PASSWORD, DB_NAME).
 * Rebuilding the URL was already handled; the split shape was not, and it fails
 * worse. The host gets swapped to the provisioned database while the username
 * and password stay as the file wrote them, describing a container that is
 * never created, so the app reaches the right server and is refused by it.
 *
 * Keyed off the prefix of a host variable already confirmed to name a database
 * service, so this never guesses from a variable name alone. Only keys the file
 * actually set are touched: inventing new ones would put variables into the
 * app's environment that its own code never reads.
 */
const CREDENTIAL_SUFFIXES = ['USER', 'USERNAME', 'PASSWORD', 'PASS', 'NAME', 'DB', 'DATABASE', 'PORT'] as const;

/** Splits DB_HOST into "DB", or returns null when the key is not a host. */
function hostPrefix(key: string): string | null {
  const m = key.match(/^(.*?)_?(HOSTNAME|HOST|SERVER|ADDR|ADDRESS)$/i);
  if (!m) return null;
  return m[1] ?? '';
}

/** Anything that looks like it carries a credential, for the warning below. */
const CREDENTIAL_KEY = /(PASSWORD|PASSWD|PASS|USERNAME|USER|DBNAME|DB_NAME|DATABASE_NAME)$/i;

export interface ResolvedDatabase extends ComposeDatabasePlan {
  credentials: { host: string; databaseName: string; username: string; password: string };
  /** The port the app reaches it on, inside the network. */
  port: number;
}

/**
 * Rewrite the app's env so it points at the databases Symplax provisioned.
 *
 * This is the whole reason compose import is not just "read a file". A compose
 * file addresses its database by the service name -- `DATABASE_HOST: db`,
 * `DATABASE_URL: postgres://u:p@db:5432/app` -- because in compose that name
 * resolves on its private network. Symplax provisions a real managed database
 * with a different host and, importantly, different credentials: the username
 * and password in the compose file describe a container that is never created.
 *
 * So a host-only substitution is not enough. A URL has to be rebuilt whole,
 * otherwise the app connects to the right server with the wrong password,
 * which fails at runtime looking nothing like a configuration problem.
 *
 * Only values that actually name a database service are touched. Anything else
 * is the user's own configuration and is passed through untouched.
 */
export function applyDatabaseCredentials(
  env: Record<string, string>,
  databases: ResolvedDatabase[]
): { env: Record<string, string>; rewritten: string[] } {
  const out = { ...env };
  const rewritten: string[] = [];

  for (const db of databases) {
    const { serviceName, credentials: c } = db;
    const scheme = URL_SCHEME[db.engine] ?? 'tcp';
    // Keyed on the password, not the username. Redis and Valkey are provisioned
    // with an empty username and a real password (the agent starts them with
    // --requirepass), so keying on the username dropped the password from the
    // URL entirely and every Redis-shaped import came up against NOAUTH.
    // "redis://:password@host" is the standard form for exactly this case.
    const auth = c.password
      ? `${encodeURIComponent(c.username || '')}:${encodeURIComponent(c.password)}@`
      : c.username
        ? `${encodeURIComponent(c.username)}@`
        : '';
    const path = c.databaseName ? `/${c.databaseName}` : '';
    const url = `${scheme}://${auth}${c.host}:${db.port}${path}`;

    // A service name is a bare DNS label in compose, so an exact match is the
    // only safe host test: a value of "db" is the database, a value of
    // "dbadmin" is not.
    const hostPattern = new RegExp(`(^|[@/])${serviceName}(:\\d+)?($|[/?])`);

    for (const [key, value] of Object.entries(out)) {
      if (value === serviceName) {
        out[key] = c.host;
        rewritten.push(key);

        // The rest of this database's settings, when the file used the split
        // shape. Without these the host alone points at a database that will
        // reject the credentials sitting next to it.
        const prefix = hostPrefix(key);
        if (prefix !== null) {
          const sibling: Record<string, string> = {
            USER: c.username,
            USERNAME: c.username,
            PASSWORD: c.password,
            PASS: c.password,
            NAME: c.databaseName,
            DB: c.databaseName,
            DATABASE: c.databaseName,
            PORT: String(db.port),
          };
          for (const suffix of CREDENTIAL_SUFFIXES) {
            const candidate = prefix ? `${prefix}_${suffix}` : suffix;
            // Case-insensitive, because a file may write Db_Password.
            const actual = Object.keys(out).find((k) => k.toUpperCase() === candidate.toUpperCase());
            // Only replace what the file already set, and never blank a value
            // out: an engine with no username (Redis) must not overwrite a
            // variable the app reads with an empty string.
            if (actual && sibling[suffix]) {
              out[actual] = sibling[suffix]!;
              rewritten.push(actual);
            }
          }
        }
        continue;
      }
      // A connection string pointing at this service: rebuild it entirely,
      // because the credentials in the file belong to a container that will
      // never exist.
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value) && hostPattern.test(value)) {
        out[key] = url;
        rewritten.push(key);
      }
    }
  }

  return { env: out, rewritten };
}
