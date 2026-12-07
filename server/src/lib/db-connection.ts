import { INTERNAL_PORTS } from './db-engines';
import { decrypt } from '../services/encryption.service';

export function getConnectionString(
  engine: string,
  ip: string,
  port: number,
  dbName: string,
  username: string,
  password: string
): string {
  if (engine === 'POSTGRES') {
    return `postgresql://${username}:${password}@${ip}:${port}/${dbName}`;
  }
  if (engine === 'REDIS') {
    return `redis://:${password}@${ip}:${port}`;
  }
  if (engine === 'MYSQL') {
    return `mysql://${username}:${password}@${ip}:${port}/${dbName}`;
  }
  if (engine === 'MARIADB') {
    return `mysql://root:${password}@${ip}:${port}/${dbName}`;
  }
  if (engine === 'VALKEY') {
    // Started with --requirepass like Redis, so it needs the password too. Without
    // it every linked app failed with NOAUTH on its first command.
    return `redis://:${password}@${ip}:${port}`;
  }
  if (engine === 'RABBITMQ') {
    return `amqp://admin:${password}@${ip}:${port}`;
  }
  if (engine === 'CLICKHOUSE') {
    return `http://default:${password}@${ip}:${port}/${dbName}`;
  }
  if (engine === 'MONGODB') {
    return `mongodb://${username}:${password}@${ip}:${port}/${dbName}?authSource=admin`;
  }
  return '';
}

// Connection string for apps deployed on the SAME server. Managed DBs and apps
// both run on the `symplax_net` Docker network, so apps reach the DB by its
// container name + internal port (the public IP + published port does NOT work
// from inside symplax_net - no hairpin NAT).
export function getInternalConnectionString(engine: string, containerName: string, dbName: string, username: string, password: string): string {
  const port = INTERNAL_PORTS[engine] || 5432;
  return getConnectionString(engine, containerName, port, dbName, username, password);
}

const LINK_ENV_KEYS: Record<string, string> = {
  REDIS: 'REDIS_URL', VALKEY: 'REDIS_URL',
  POSTGRES: 'DATABASE_URL',
  MYSQL: 'MYSQL_URL', MARIADB: 'MYSQL_URL',
  MONGODB: 'MONGODB_URL',
  RABBITMQ: 'AMQP_URL',
  CLICKHOUSE: 'CLICKHOUSE_URL',
};

type LinkableDatabase = {
  engine: string;
  serverId: string;
  containerName: string;
  databaseName: string | null;
  port: number;
  password: string;
  username: string | null;
  server: { ipAddress: string };
};

/**
 * Why this database cannot be linked to an app on that server, or null if it can.
 * With public access off the published port is loopback only, so an app on another
 * server would be handed an address that times out on its first query.
 */
export function linkBlocker(db: { name: string; status: string; serverId: string; publicAccess: boolean }, appServerId: string): string | null {
  if (db.status === 'error') return `The ${db.name} database failed to set up, so it cannot be linked. Remove it and create it again.`;
  if (db.serverId !== appServerId && !db.publicAccess) {
    return `The ${db.name} database is on another server and its public access is off, so this app could not reach it. Turn on public access, or use a database on the same server.`;
  }
  return null;
}

/** A connection address without its options, since people add ?sslmode=disable and the like. */
const withoutOptions = (url: string) => url.split('?')[0];

/**
 * Whether an app holding this address can actually reach the database, given where
 * each one runs. Null when it is fine. `undefined` when the value is not this
 * database's address at all.
 */
export function linkProblem(
  value: string,
  addresses: { publicUrl: string; internalUrl: string },
  sameServer: boolean,
  publicAccess: boolean,
): 'wrong-address' | 'public-access-off' | null | undefined {
  const base = withoutOptions(value);
  const isPublic = base === withoutOptions(addresses.publicUrl);
  const isInternal = base === withoutOptions(addresses.internalUrl);
  if (!isPublic && !isInternal) return undefined;
  if (sameServer) return isInternal ? null : 'wrong-address';
  if (!publicAccess) return 'public-access-off';
  return isPublic ? null : 'wrong-address';
}

/**
 * The variable an app gets when a database is linked to it, and its value.
 * Shared by linking an existing app and by creating an app with a database,
 * so both hand the app the same address.
 */
export function linkEnvFor(db: LinkableDatabase, appServerId: string): { envKey: string; connStr: string } {
  const password = decrypt(db.password);
  const username = db.username ? decrypt(db.username) : '';
  // Same-server app + DB share symplax_net → inject the INTERNAL string
  // (container name + internal port) so the app can actually reach the DB.
  // Only fall back to the public IP:port for a cross-server link.
  const connStr = appServerId === db.serverId
    ? getInternalConnectionString(db.engine, db.containerName, db.databaseName || '', username, password)
    : getConnectionString(db.engine, db.server.ipAddress, db.port, db.databaseName || '', username, password);
  return { envKey: LINK_ENV_KEYS[db.engine] ?? 'DATABASE_URL', connStr };
}
