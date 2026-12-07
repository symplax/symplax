import crypto from 'crypto';
import { prisma } from '../lib/prisma';
import { encrypt } from './encryption.service';
import { ENGINE_CONFIG, resolveEngineVersion, minAgentFor } from '../lib/db-engines';
import { meetsMinimumVersion } from '../lib/marketplace-catalog';

/**
 * Provisioning a managed database, as one call.
 *
 * Extracted from POST /databases when the marketplace needed it: an app with
 * `requiresDatabase` has to provision one before it can be deployed, and the
 * alternative was a second copy of the credential generation, username rules
 * per engine, port-conflict search and container naming. Two copies of
 * credential generation is not a thing worth having.
 *
 * The plaintext credentials are returned deliberately. They are needed twice -
 * once in the agent payload, once by the caller to build an app's connection env
 * - and the stored row only has the encrypted form.
 */

export function generateSecurePassword(length = 24): string {
  return crypto
    .randomBytes(length)
    .toString('base64')
    .replace(/[^a-zA-Z0-9]/g, '')
    .slice(0, length);
}

export function generateUsername(dbName: string): string {
  return `symplax_${dbName
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '_')
    .slice(0, 16)}`;
}

/**
 * First unused published port for this engine on this server. Managed DBs on one
 * box cannot share a published port, and the base differs per engine.
 */
export async function findAvailablePort(serverId: string, engine: string): Promise<number> {
  const base = ENGINE_CONFIG[engine as keyof typeof ENGINE_CONFIG]?.defaultPort || 5432;
  const taken = await prisma.database.findMany({
    where: { serverId },
    select: { port: true },
  });
  const usedPorts = new Set(taken.map((d) => d.port));
  let port = base;
  while (usedPorts.has(port)) port++;
  return port;
}

export interface ProvisionedDatabase {
  /** The stored row, credentials still encrypted. */
  database: any;
  /** Plaintext, for building an app's connection env. Never persisted as-is. */
  credentials: {
    host: string;
    databaseName: string;
    username: string;
    password: string;
  };
}

/**
 * Create the database row and queue the agent action that actually provisions
 * it. Returns as soon as the action is queued - the row stays `provisioning`
 * until the agent reports back, so a caller that needs a live database has to
 * wait for `status: 'running'` itself.
 */
export async function provisionManagedDatabase(params: {
  serverId: string;
  userId: string;
  engine: string;
  name: string;
  version?: string;
}): Promise<ProvisionedDatabase> {
  const { serverId, userId, engine, name } = params;

  const password = generateSecurePassword();

  // Each engine has its own idea of the superuser. Redis and Valkey have no
  // user at all, and RabbitMQ/MariaDB/ClickHouse expect specific names.
  const username =
    engine === 'REDIS' || engine === 'VALKEY'
      ? ''
      : engine === 'RABBITMQ'
        ? 'admin'
        : engine === 'MARIADB'
          ? 'root'
          : engine === 'CLICKHOUSE'
            ? 'default'
            : generateUsername(name);

  const dbName =
    engine === 'REDIS' || engine === 'VALKEY' || engine === 'RABBITMQ'
      ? ''
      : name.toLowerCase().replace(/[^a-z0-9_]/g, '_');

  const port = await findAvailablePort(serverId, engine);
  // The one place a version becomes an image tag, so it is checked here as well
  // as in the route: the marketplace and the importers reach this without going
  // through the route.
  const resolvedVersion = resolveEngineVersion(engine, params.version);
  if (!resolvedVersion) {
    throw new Error(`Version ${String(params.version)} is not available for ${engine}.`);
  }
  // The route checks this for a person creating a database. The importers and the
  // marketplace come through here instead, and an agent that is too old would
  // start the container wrongly rather than refuse, so it is checked again.
  const neededAgent = minAgentFor(engine, resolvedVersion);
  if (neededAgent) {
    const target = await prisma.server.findUnique({ where: { id: serverId }, select: { agentVersion: true } });
    if (!meetsMinimumVersion(target?.agentVersion, neededAgent)) {
      throw new Error(`${engine} ${resolvedVersion} needs agent ${neededAgent} or newer, and this server is on ${target?.agentVersion ?? 'an unknown version'}. Update the agent first, or choose an older version.`);
    }
  }
  const containerName = `symplax-db-${name.toLowerCase().replace(/[^a-z0-9]/g, '-')}-${crypto
    .randomBytes(3)
    .toString('hex')}`;

  const database = await prisma.database.create({
    data: {
      name,
      engine,
      version: resolvedVersion,
      status: 'provisioning',
      serverId,
      userId,
      containerName,
      port,
      databaseName: dbName || null,
      username: username ? encrypt(username) : null,
      password: encrypt(password),
    },
    include: { server: { select: { id: true, name: true, ipAddress: true } } },
  });

  await prisma.serverAction.create({
    data: {
      serverId,
      type: 'provision_database',
      performedBy: userId,
      payload: {
        databaseId: database.id,
        engine,
        version: resolvedVersion,
        containerName,
        port,
        databaseName: dbName || null,
        username,
        password,
      },
      status: 'pending',
    },
  });

  return {
    database,
    credentials: {
      // Container name, not the server's IP. An app on the same box reaches the
      // DB over symplax_net, where the public IP does not route back.
      host: containerName,
      databaseName: dbName,
      username,
      password,
    },
  };
}
