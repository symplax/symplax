/**
 * Managed database engine facts, shared by the databases API and anything else
 * that has to talk about a managed DB.
 *
 * Extracted from database.routes.ts when the marketplace needed the internal
 * ports: a marketplace app with `requiresDatabase` has to build its own
 * connection env from the provisioned DB, and re-declaring the port map next to
 * the catalog would be two lists that silently disagree the first time an
 * engine's port changed.
 */

export const ENGINE_CONFIG = {
  POSTGRES: { defaultPort: 5432, defaultVersion: '15' },
  REDIS: { defaultPort: 6379, defaultVersion: '7' },
  MYSQL: { defaultPort: 3306, defaultVersion: '8.4' },
  MARIADB: { defaultPort: 3306, defaultVersion: '11' },
  VALKEY: { defaultPort: 6379, defaultVersion: '8' },
  RABBITMQ: { defaultPort: 5672, defaultVersion: '3' },
  CLICKHOUSE: { defaultPort: 8123, defaultVersion: '24' },
  MONGODB: { defaultPort: 27017, defaultVersion: '7' },
};

/**
 * The versions a customer may choose for each engine.
 *
 * An allowlist, not free text. The version becomes part of a Docker image tag
 * on the customer's server, and the route used to pass whatever the request
 * said straight through to it.
 *
 * Postgres 18 needs the agent to set PGDATA (2.1.46 and later): the 18 image moved
 * its data directory outside the volume the agent mounts, so without it the data
 * is lost when the container is recreated. MySQL 9 needs the agent to stop
 * passing --mysql-native-password=ON, which 9 removed. Both are guarded by tests
 * that read the agent, so neither can be offered ahead of the agent that runs it.
 * ClickHouse and RabbitMQ stay on their one current version.
 *
 * The first entry for an engine is the newest. Each one was started with the
 * agent's own flags and health probe before it was listed.
 */
export const ENGINE_VERSIONS: Record<string, string[]> = {
  POSTGRES: ['18', '17', '16', '15'],
  REDIS: ['8', '7'],
  MYSQL: ['9', '8.4', '8.0'],
  MARIADB: ['12', '11', '10'],
  VALKEY: ['9', '8', '7'],
  RABBITMQ: ['3'],
  CLICKHOUSE: ['24'],
  MONGODB: ['8', '7', '6'],
};

/**
 * The oldest agent that can run a version safely. Not every offered version works
 * on every agent: an agent from before 2.1.46 would start Postgres 18 with its
 * data outside the volume, and MySQL 9 with an option 9 removed. The server
 * refuses to queue those for an agent that is too old, rather than leaving a
 * customer's database to find out.
 */
export const MIN_AGENT_FOR_VERSION: Record<string, Record<string, string>> = {
  POSTGRES: { '18': '2.1.46' },
  MYSQL: { '9': '2.1.46' },
};

export function minAgentFor(engine: string, version: string): string | null {
  return MIN_AGENT_FOR_VERSION[engine]?.[version] ?? null;
}

/**
 * The version to create, or null if the one asked for is not offered.
 * Nothing asked for means the engine's default.
 */
export function resolveEngineVersion(engine: string, requested?: unknown): string | null {
  const cfg = ENGINE_CONFIG[engine as keyof typeof ENGINE_CONFIG];
  if (!cfg) return null;
  if (requested === undefined || requested === null || requested === '') return cfg.defaultVersion;
  const v = String(requested);
  return (ENGINE_VERSIONS[engine] ?? [cfg.defaultVersion]).includes(v) ? v : null;
}

/** "17.2" -> [17, 2]. Null when the text does not start with a number. */
function versionParts(text: string): number[] | null {
  const m = /^v?(\d+(?:\.\d+){0,2})/.exec(text.trim());
  return m ? m[1].split('.').map(Number) : null;
}

/** Compares the first `n` parts, treating a missing part as 0. */
function compareParts(a: number[], b: number[], n: number): number {
  for (let i = 0; i < n; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export interface VersionChoice {
  /** Always one the engine offers, so it can go straight into provisioning. */
  version: string;
  /** Set when this is not the version the source runs. Null when it is, or when there was no source. */
  note: string | null;
}

/**
 * The version to create for a database that already exists somewhere else.
 *
 * The nearest offered version at or above what the source runs. Never below:
 * a dump from a newer server does not restore into an older one, while the
 * other direction is what every upgrade does. When the source is newer than
 * anything offered the newest is used and the note says so, since that is the
 * one case where moving the data across may fail.
 *
 * Offered versions are compared at their own precision, so a source of 8.0.35
 * lands on MySQL 8.0, a source of 17.2 on Postgres 17, and a bare 8 on 8.0.
 */
export function nearestEngineVersion(
  engine: string,
  source: string | null | undefined,
  sourceLabel = 'The source'
): VersionChoice | null {
  const cfg = ENGINE_CONFIG[engine as keyof typeof ENGINE_CONFIG];
  if (!cfg) return null;
  const offered = [...(ENGINE_VERSIONS[engine] ?? [cfg.defaultVersion])]
    .map((v) => ({ v, parts: versionParts(v) as number[] }))
    .sort((x, y) => compareParts(x.parts, y.parts, Math.max(x.parts.length, y.parts.length)));
  const wanted = source ? versionParts(source) : null;

  if (!wanted) {
    const hasChoice = offered.length > 1;
    return {
      version: cfg.defaultVersion,
      note: hasChoice
        ? `${sourceLabel}'s version could not be read, so this starts on ${cfg.defaultVersion}.`
        : null,
    };
  }

  const shown = wanted.join('.');
  for (const o of offered) {
    const cmp = compareParts(o.parts, wanted, o.parts.length);
    if (cmp === 0) return { version: o.v, note: null };
    if (cmp > 0) {
      return {
        version: o.v,
        note: `${sourceLabel} runs ${shown}, which Symplax does not offer. This starts on ${o.v}, the nearest above it.`,
      };
    }
  }
  const newest = offered[offered.length - 1].v;
  return {
    version: newest,
    note: `${sourceLabel} runs ${shown}, newer than the ${newest} Symplax offers. This starts on ${newest}, and moving data from a newer version may fail.`,
  };
}

/**
 * The port each engine listens on *inside* its container.
 *
 * Not the same as the published port in ENGINE_CONFIG: an app on the same
 * server reaches the DB by container name over symplax_net, where the internal
 * port applies. The public IP and published port do not work from inside
 * symplax_net at all, there is no hairpin NAT.
 */
export const INTERNAL_PORTS: Record<string, number> = {
  POSTGRES: 5432, REDIS: 6379, VALKEY: 6379, MYSQL: 3306, MARIADB: 3306,
  RABBITMQ: 5672, CLICKHOUSE: 8123, MONGODB: 27017,
};
