import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { ENGINE_CONFIG, INTERNAL_PORTS, ENGINE_VERSIONS, resolveEngineVersion, minAgentFor } from '../lib/db-engines';
import { meetsMinimumVersion } from '../lib/marketplace-catalog';
import { provisionManagedDatabase } from '../services/database-provision.service';
import { authenticate, AuthRequest } from '../middleware/auth';
import { encrypt, decrypt } from '../services/encryption.service';
import { encryptEnvVars } from '../services/encryption.service';
import { getIO } from '../lib/socket';
import { PLAN_LIMITS } from '../lib/plan-limits';
import crypto from 'crypto';
import net from 'net';
import { cacheGet, cacheSet, cacheDel, cacheDelPattern } from '../lib/cache';
import { isTeamMember, databaseWhereForUser, databaseWhereForDeveloper, mayViewDatabaseSecretsFor, serverAccessOr, resourceAccessOr, DEVELOPER_ROLES } from '../lib/team-access';
import { stripDatabaseSecrets } from '../lib/server-sanitize';
import { audit } from '../lib/audit';
import { waitForServerAction } from '../lib/server-actions';
import { withoutStatusLine } from '../lib/psql-output';
import {
  mongoListCollections,
  mongoGetDocuments,
  mongoDeleteDocument,
  mongoInsertDocument,
  mongoUpdateDocument,
  mongoDropCollection,
  mongoCreateCollection,
  mongoRunCommand,
} from '../lib/mongo-agent';
import { awsService } from '../services/aws.service';
import { checkPlanLimit } from '../middleware/premium.middleware';
import { getEffectivePlan } from '../lib/effective-plan';
import { assertDatabaseServerNotLocked } from '../middleware/locked-server.middleware';
import { getConnectionString, getInternalConnectionString, linkBlocker, linkEnvFor, linkProblem } from '../lib/db-connection';
import { backupBucketFor, backupUploadUrl, backupDownloadUrl, backupRestoreUrl, deleteBackupObject, assertRestorableOn } from '../lib/backup-store';

const router = Router();
router.use(authenticate);

// ── GET /databases ─────────────────────────────────────────────────────────────
router.get('/', async (req: AuthRequest, res) => {
  try {
    const userId = req.user!.userId;
    const teamId = (req.headers['x-team-id'] as string) || null;
    if (teamId && !(await isTeamMember(userId, teamId))) {
      return res.status(403).json({ error: 'Access denied' });
    }
    const serverFilter = teamId ? { teamId } : { userId, teamId: null };

    const databases = await prisma.database.findMany({
      // Same rule as the deployments list: a row mid-removal is kept so a
      // failed cleanup is recoverable, but not shown, because the user has
      // already deleted it. The sweeper moves a genuinely failed removal to
      // 'error', which does show.
      where: { server: serverFilter, status: { not: 'deleting' } },
      include: { server: { select: { id: true, name: true, ipAddress: true, status: true, os: true } } },
      orderBy: { createdAt: 'desc' },
    });
    // The list never needs a password. Owners and admins read it on the detail page.
    res.json({ databases: databases.map((d) => stripDatabaseSecrets(d)) });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch databases' });
  }
});

// ── GET /databases/my-ip - requester's own public IP, for the "use my ────────
// current IP" allowlist button. Registered before /:id so Express doesn't
// match "my-ip" as an :id param instead.
router.get('/my-ip', async (req: AuthRequest, res) => {
  res.json({ ip: req.ip });
});

// ── GET /databases/:id ─────────────────────────────────────────────────────────
/**
 * Whether this person may open the data in a database: its tables, keys and documents,
 * its console, its variables and its backups. DEVELOPER and up, never a VIEWER.
 * Asked fresh on every request, never cached, so a demotion takes effect at once.
 */
async function mayOpenDatabaseData(databaseId: string, userId: string): Promise<boolean> {
  return (await prisma.database.count({ where: databaseWhereForDeveloper(databaseId, userId) })) > 0;
}

router.get('/:id', async (req: AuthRequest, res) => {
  const cacheKey = `db:${req.user!.userId}:${req.params.id}`;
  try {
    const canOpenData = await mayOpenDatabaseData(req.params.id, req.user!.userId);
    const cached = await cacheGet<any>(cacheKey);
    if (cached) {
      // The cached answer is only as current as the viewer's standing when it was
      // made. Someone demoted, removed, or promoted since then must get a fresh
      // answer, not the one that still carries a password (or still withholds one).
      // The audience check is one small query; what the cache saves is the rest.
      const mayViewNow = await mayViewDatabaseSecretsFor(req.user!.userId, { serverId: cached.serverId, userId: cached.userId });
      if (mayViewNow === !cached.credentialsHidden) return res.json({ database: { ...cached, canOpenData } });
    }

    const db = await prisma.database.findFirst({
      where: databaseWhereForUser(req.params.id, req.user!.userId),
      include: { server: { select: { id: true, name: true, ipAddress: true, status: true, os: true } } },
    });
    if (!db) return res.status(404).json({ error: 'Database not found' });

    const username = db.username ? decrypt(db.username) : '';

    // The password, and both connection strings that embed it, go to the owner, the
    // admins and the person who created the database (while they can still manage it). Anyone else with access to the database still sees where it is
    // and can use it through the dashboard, which holds the credentials server-side.
    // The cache key carries the viewer, so one person's answer is never served to
    // another.
    const mayView = await mayViewDatabaseSecretsFor(req.user!.userId, { serverId: db.serverId, userId: db.userId });
    const password = mayView && db.password ? decrypt(db.password) : '';
    const connectionString = mayView
      ? getConnectionString(db.engine, db.server.ipAddress, db.port, db.databaseName || '', username, password)
      : '';
    const internalConnectionString = mayView
      ? getInternalConnectionString(db.engine, db.containerName, db.databaseName || '', username, password)
      : '';

    const result = { ...stripDatabaseSecrets(db), password, username, connectionString, internalConnectionString, credentialsHidden: !mayView };
    await cacheSet(cacheKey, result, 30);
    res.json({ database: { ...result, canOpenData } });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch database' });
  }
});

// ── POST /databases ────────────────────────────────────────────────────────────
router.post('/', async (req: AuthRequest, res) => {
  try {
    const { serverId, engine, name, version } = req.body;

    if (!serverId || !engine || !name) {
      return res.status(400).json({ error: 'serverId, engine and name are required' });
    }
    if (!ENGINE_CONFIG[engine as keyof typeof ENGINE_CONFIG]) {
      return res
        .status(400)
        .json({
          error:
            'Unsupported engine. Use POSTGRES, REDIS, MYSQL, MARIADB, VALKEY, RABBITMQ, CLICKHOUSE or MONGODB',
        });
    }

    const resolvedVersion = resolveEngineVersion(engine, version);
    if (!resolvedVersion) {
      return res.status(400).json({
        error: `Version ${String(version)} is not available for ${engine}. Choose one of: ${(ENGINE_VERSIONS[engine] ?? []).join(', ')}.`,
      });
    }

    // Verify server is accessible - owned personally, or a team server the
    // user is an ADMIN/DEVELOPER member of (not just the literal team owner).
    const server = await prisma.server.findFirst({
      where: {
        id: serverId,
        OR: serverAccessOr(req.user!.userId, DEVELOPER_ROLES),
      },
    });
    if (!server) return res.status(404).json({ error: 'Server not found' });

    // Some versions only run correctly on a newer agent. See MIN_AGENT_FOR_VERSION.
    const neededAgent = minAgentFor(engine, resolvedVersion);
    if (neededAgent && !meetsMinimumVersion(server.agentVersion, neededAgent)) {
      return res.status(409).json({
        error: `${engine} ${resolvedVersion} needs agent ${neededAgent} or newer, and this server is on ${server.agentVersion ?? 'an unknown version'}. Update the agent on this server first, or choose an older version.`,
      });
    }

    // Plan limit check - getEffectivePlan, not a raw user.plan read, since a
    // VPS purchase's Pro/Team management grants access without ever touching
    // user.plan (see effective-plan.ts). Reading it directly here is exactly
    // what let a VPS-derived Team user still get capped at Free's 1-database
    // limit.
    const plan = (await getEffectivePlan(req.user!.userId)) as keyof typeof PLAN_LIMITS;
    const limit = (PLAN_LIMITS[plan] as any).maxDatabases;
    const count = await prisma.database.count({ where: { userId: req.user!.userId } });
    if (count >= limit) {
      return res.status(403).json({
        error: 'PLAN_LIMIT_REACHED',
        resource: 'maxDatabases',
        currentPlan: plan,
        limit,
        current: count,
        upgradeRequired: plan === 'FREE' ? 'PRO' : 'TEAM',
      });
    }

    // Generate credentials
    // Provisioning lives in a service so the marketplace can reuse it for apps
    // that declare requiresDatabase, rather than keeping a second copy of the
    // credential generation and per-engine username rules.
    const { database: db } = await provisionManagedDatabase({
      serverId,
      userId: req.user!.userId,
      engine,
      name,
      version: resolvedVersion,
    });

    audit({
      userId: req.user!.userId,
      action: 'database_created',
      status: 'success',
      message: `${engine} database "${name}" provisioning started on ${server.name}`,
      ipAddress: req.ip,
      serverId,
    });

    res.json({ database: stripDatabaseSecrets(db) });
  } catch (err) {
    console.error('[Databases] create error:', err);
    res.status(500).json({ error: 'Failed to provision database' });
  }
});

// ── DELETE /databases/:id ──────────────────────────────────────────────────────
router.delete('/:id', assertDatabaseServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const { deleteData } = req.query;

    const db = await prisma.database.findFirst({
      where: databaseWhereForDeveloper(req.params.id, req.user!.userId),
      include: { server: { select: { id: true } } },
    });
    if (!db) return res.status(404).json({ error: 'Database not found' });

    // Create removal action for agent
    await prisma.serverAction.create({
      data: {
        serverId: db.serverId,
        type: 'remove_database',
        performedBy: req.user!.userId,
        payload: {
          databaseId: db.id,
          containerName: db.containerName,
          deleteVolume: deleteData === 'true',
          // So the agent can clear this port's firewall rule as well. Without
          // it the DROP rule outlives the database and keeps blocking every
          // container on that server from reaching any external database on the
          // same port.
          port: db.port,
        },
        status: 'pending',
      },
    });

    // Marked, not deleted. The row is the only thing that remembers this
    // container exists, so removing it before the agent confirms means a
    // failed cleanup leaves a container nothing can find: not in the list, not
    // deletable, still holding memory. That happened on a server under load,
    // where the agent could not keep up and the removal silently never ran.
    //
    // The agent's result handler deletes the row for real once the container is
    // actually gone. Until then it stays visible in a deleting state, which is
    // both honest and retryable.
    await prisma.database.update({ where: { id: db.id }, data: { status: 'deleting' } });
    await cacheDelPattern(`db*:${req.user!.userId}:${db.id}*`);

    audit({
      userId: req.user!.userId,
      action: 'database_deleted',
      status: 'success',
      message: `${db.engine} database "${db.name}" deleted`,
      ipAddress: req.ip,
      serverId: db.serverId,
    });

    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to remove database' });
  }
});

// ── POST /databases/:id/link-app ───────────────────────────────────────────────
router.post('/:id/link-app', assertDatabaseServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const { deploymentId } = req.body;
    if (!deploymentId) return res.status(400).json({ error: 'deploymentId is required' });

    const db = await prisma.database.findFirst({
      where: databaseWhereForDeveloper(req.params.id, req.user!.userId),
      include: { server: { select: { ipAddress: true } } },
    });
    if (!db) return res.status(404).json({ error: 'Database not found' });

    const deployment = await (prisma.deployment as any).findFirst({
      where: {
        id: deploymentId,
        OR: resourceAccessOr(req.user!.userId),
      },
    });
    if (!deployment) return res.status(404).json({ error: 'App not found' });

    const blocked = linkBlocker(db, deployment.serverId);
    if (blocked) return res.status(409).json({ error: blocked });

    const { envKey, connStr } = linkEnvFor(db, deployment.serverId);

    const existing = (deployment.envVars as Record<string, string>) || {};
    const updated = encryptEnvVars({ ...existing, [envKey]: connStr });

    await prisma.deployment.update({
      where: { id: deploymentId },
      data: { envVars: updated },
    });
    await cacheDel(`db-linked:${req.user!.userId}:${db.id}`);

    res.json({
      ok: true,
      envKey,
      message: `${envKey} set on ${deployment.name}. Redeploy the app to apply.`,
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to link database' });
  }
});


// ── Query infrastructure ──────────────────────────────────────────────────────

// In-memory rate limiter: 60 queries/min per user
const queryRateMap = new Map<string, { count: number; resetAt: number }>();
function checkQueryRate(userId: string, limit = 60): boolean {
  const now = Date.now();
  const entry = queryRateMap.get(userId);
  if (!entry || now > entry.resetAt) {
    queryRateMap.set(userId, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (entry.count >= limit) return false;
  entry.count++;
  return true;
}

// Poll for a ServerAction result - agent writes result within ~1-2s
async function waitForActionResult(actionId: string, timeoutMs = 30_000): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 300));
    const action = await prisma.serverAction.findUnique({
      where: { id: actionId },
      select: { status: true, result: true },
    });
    if (action?.status === 'completed') return { ok: true, result: action.result };
    if (action?.status === 'failed')
      return { ok: false, error: (action.result as any)?.message || 'Action failed' };
  }
  // Timeout - mark action as failed so it doesn't get picked up again
  await prisma.serverAction.update({
    where: { id: actionId },
    data: { status: 'failed', completedAt: new Date() },
  });
  return { ok: false, error: 'Query timed out after 30 seconds' };
}

/**
 * Run a read query against a Postgres database, through the agent.
 *
 * The direct pgQuery path this replaces connected to the server's public IP and
 * mapped port, which only ever worked because Docker was bypassing UFW and every
 * managed database was reachable from the internet. Closing that hole (the
 * loopback-bind fix, 2026-08-14) silently broke every one of these views for any
 * database created since - the two that still worked were provisioned before the
 * fix and are, to this day, listening to the world.
 *
 * The agent runs `docker exec … psql` inside the container instead, so this works
 * with no port open at all. Public access becomes what it should always have
 * been: a thing you turn on to reach a database from your own laptop, never
 * something Symplax needs to show you your own tables.
 *
 * Same `query_database` action the slow-query monitor has been using all along;
 * this is not new machinery, it is the table browser finally using it.
 */
async function pgQueryViaAgent(
  db: { id: string; serverId: string; containerName: string; databaseName: string | null },
  username: string,
  password: string,
  query: string
): Promise<{ ok: true; rows: any[]; columns: string[]; commandTag?: string } | { ok: false; error: string }> {
  const action = await prisma.serverAction.create({
    data: {
      serverId: db.serverId,
      type: 'query_database',
      payload: {
        containerName: db.containerName,
        databaseName: db.databaseName || 'postgres',
        username,
        password,
        query,
      },
      status: 'pending',
    },
  });

  const outcome = await waitForActionResult(action.id);
  if (!outcome.ok) return { ok: false, error: outcome.error };

  const result = outcome.result || {};
  const { rows, columns, status } = withoutStatusLine(query, result.rows ?? [], result.columns ?? []);
  return { ok: true, rows, columns, commandTag: status };
}

/**
 * Translate the agent's rejection of an action it does not know about.
 *
 * query_mysql and redis_list_keys arrived in agent 2.1.25. A server running
 * anything older answers "Unknown action type: query_mysql", which is true and
 * useless to the person looking at a blank table list. This says what to do
 * instead.
 */
function explainAgentError(error: string, minVersion = '2.1.25'): string {
  if (/unknown action type/i.test(error)) {
    return `This server's agent is too old to browse databases without opening a port. Update it to ${minVersion} or newer from the server's page, then try again.`;
  }
  return error;
}

/**
 * Run a query against a MySQL/MariaDB database, through the agent.
 *
 * Same story as pgQueryViaAgent: the direct path connected to the mapped port
 * over the public internet and stopped working the day databases were bound to
 * loopback. Needs agent 2.1.25 or newer for the query_mysql action.
 */
async function mysqlQueryViaAgent(
  db: { serverId: string; containerName: string; databaseName: string | null },
  username: string,
  password: string,
  query: string
): Promise<{ ok: true; rows: any[]; columns: string[] } | { ok: false; error: string }> {
  const action = await prisma.serverAction.create({
    data: {
      serverId: db.serverId,
      type: 'query_mysql',
      payload: {
        containerName: db.containerName,
        databaseName: db.databaseName || 'mysql',
        username,
        password,
        query,
      },
      status: 'pending',
    },
  });
  const outcome = await waitForActionResult(action.id);
  if (!outcome.ok) return { ok: false, error: explainAgentError(outcome.error) };
  const r = outcome.result || {};
  return { ok: true, rows: r.rows ?? [], columns: r.columns ?? [] };
}

/** One Redis command, through the agent. Returns redis-cli's raw stdout. */
async function redisCommandViaAgent(
  db: { serverId: string; containerName: string },
  password: string,
  command: string[],
  dbIndex = 0
): Promise<{ ok: true; raw: string } | { ok: false; error: string }> {
  const action = await prisma.serverAction.create({
    data: {
      serverId: db.serverId,
      type: 'redis_command',
      payload: { containerName: db.containerName, password, command, dbIndex },
      status: 'pending',
    },
  });
  const outcome = await waitForActionResult(action.id);
  if (!outcome.ok) return { ok: false, error: outcome.error };
  const r = outcome.result || {};
  // redis-cli reports a rejected command on stderr with exit 0, so a non-empty
  // error here is a real failure even though the action "completed".
  if (r.error) return { ok: false, error: String(r.error) };
  return { ok: true, raw: String(r.raw ?? '') };
}

/**
 * Every key with its type and TTL, through the agent.
 *
 * The SCAN loop and the per-key TYPE/TTL lookups happen inside the agent, where
 * they are local. Doing it from here would be one HTTP round trip per key.
 */
async function redisListKeysViaAgent(
  db: { serverId: string; containerName: string },
  password: string,
  dbIndex = 0
): Promise<{ ok: true; keys: any[]; truncated: boolean } | { ok: false; error: string }> {
  const action = await prisma.serverAction.create({
    data: {
      serverId: db.serverId,
      type: 'redis_list_keys',
      payload: { containerName: db.containerName, password, dbIndex, limit: 500 },
      status: 'pending',
    },
  });
  const outcome = await waitForActionResult(action.id);
  if (!outcome.ok) return { ok: false, error: explainAgentError(outcome.error) };
  const r = outcome.result || {};
  return { ok: true, keys: r.keys ?? [], truncated: Boolean(r.truncated) };
}

// Helper: get DB and verify ownership, decrypt credentials
/**
 * A database to run something against: a query, a command, a browse of its tables,
 * keys or documents. DEVELOPER and up. It was any member, so a VIEWER could read every
 * row and run DELETE, UPDATE or DROP from the console.
 */
async function resolveDatabase(id: string, userId: string) {
  const db = await prisma.database.findFirst({
    where: databaseWhereForDeveloper(id, userId),
    include: { server: { select: { id: true, ipAddress: true, status: true } } },
  });
  if (!db) return null;
  return {
    db,
    password: decrypt(db.password),
    username: db.username ? decrypt(db.username) : null,
  };
}

function buildClickHouseUrl(
  ip: string,
  database: string,
  username: string,
  password: string
): string {
  const url = new URL(`http://${ip}:8123/`);
  url.searchParams.set('database', database || 'default');
  url.searchParams.set('user', username || 'default');
  url.searchParams.set('password', password || '');
  return url.toString();
}

function ensureFormatJson(query: string): string {
  const trimmed = query.trim();
  if (!trimmed) return trimmed;
  const formatted = trimmed.replace(/;+$/, '');
  if (/\bFORMAT\s+\w+/i.test(formatted)) return formatted;
  // INSERT ... VALUES (...) carries its own inline data - appending a FORMAT clause
  // after the closing paren breaks the VALUES block parser (it expects another tuple).
  if (/^\s*INSERT\b/i.test(formatted)) return formatted;
  // JSONCompact skips repeating column names on every row (unlike FORMAT JSON),
  // cutting ClickHouse's own serialization time and the response payload size.
  return `${formatted} FORMAT JSONCompact`;
}

/**
 * Run a ClickHouse query through the agent.
 *
 * Was an HTTP POST to port 8123 on the server's public IP, which only worked
 * while every managed database was exposed to the internet. The agent runs
 * clickhouse-client inside the container instead - the image ships no curl, so
 * the CLI is the only way in, and its --format output is byte-identical to the
 * HTTP interface's, which is why none of the parsing below had to change.
 *
 * Needs agent 2.1.27 or newer.
 */
async function queryClickHouse(
  db: { serverId: string; containerName: string },
  database: string,
  username: string,
  password: string,
  query: string
) {
  const formattedQuery = ensureFormatJson(query);

  const action = await prisma.serverAction.create({
    data: {
      serverId: db.serverId,
      type: 'query_clickhouse',
      payload: {
        containerName: db.containerName,
        databaseName: database,
        username,
        password,
        query: formattedQuery,
      },
      status: 'pending',
    },
  });

  const outcome = await waitForActionResult(action.id);
  if (!outcome.ok) {
    if (/unknown action type/i.test(outcome.error)) {
      throw new Error(
        "This server's agent is too old to query ClickHouse without opening a port. Update it to 2.1.27 or newer from the server's page, then try again."
      );
    }
    throw new Error(outcome.error);
  }

  const r = outcome.result || {};
  const text = String(r.stdout ?? '');
  // clickhouse-client writes diagnostics to stderr and exits non-zero, where the
  // HTTP interface returned a non-2xx with the message in the body. Both end up
  // as a thrown Error carrying ClickHouse's own words.
  const ok = Number(r.exitCode ?? 0) === 0;
  if (!ok) throw new Error(String(r.stderr || text || 'ClickHouse query failed').slice(0, 500));

  const wantsJson = /\bFORMAT\s+JSON(Compact)?\b/i.test(formattedQuery);

  if (!wantsJson) {
    return { raw: text, rows: [], columns: [], rowCount: 0, durationMs: 0 };
  }

  let payload: any = null;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = text;
  }

  // A non-zero exit already threw above, so there is no separate transport-level
  // failure left to check here.

  if (
    payload &&
    typeof payload === 'object' &&
    Array.isArray(payload.data) &&
    Array.isArray(payload.meta)
  ) {
    const columns = payload.meta.map((m: any) => m.name);
    // JSONCompact rows are plain arrays - rehydrate into {column: value} objects
    // so downstream consumers can keep doing row[columnName] unchanged.
    const rows = Array.isArray(payload.data[0])
      ? payload.data.map((arr: any[]) => Object.fromEntries(arr.map((v, i) => [columns[i], v])))
      : payload.data;
    return {
      rows,
      columns,
      rowCount: payload.rows ?? payload.data.length,
      durationMs: Math.round((payload.statistics?.elapsed ?? 0) * 1000),
    };
  }

  if (payload && typeof payload === 'object' && Array.isArray(payload.rows)) {
    return {
      rows: payload.rows,
      columns: payload.columns || [],
      rowCount: payload.rowCount ?? payload.rows.length,
      durationMs: payload.durationMs ?? 0,
    };
  }

  return { rows: [], columns: [], rowCount: 0, durationMs: 0 };
}

// Dangerous SQL patterns - blocked unless force:true
const DANGER_PATTERNS = [/\bDROP\s+TABLE\b/i, /\bTRUNCATE\b/i, /\bDROP\s+SCHEMA\b/i];
// Always blocked regardless of force flag
const ALWAYS_BLOCKED = [
  /\bDROP\s+DATABASE\b/i,
  /\bFLUSHALL\b/i,
  /\bSHUTDOWN\b/i,
  /\bCONFIG\s+SET\b/i,
];

function detectDanger(sql: string): { blocked: boolean; always: boolean; pattern?: string } {
  for (const p of ALWAYS_BLOCKED) {
    if (p.test(sql)) return { blocked: true, always: true, pattern: p.source };
  }
  for (const p of DANGER_PATTERNS) {
    if (p.test(sql)) return { blocked: true, always: false, pattern: p.source };
  }
  return { blocked: false, always: false };
}

// ── POST /:id/query - SQL proxy ───────────────────────────────────────────────
router.post('/:id/query', assertDatabaseServerNotLocked, async (req: AuthRequest, res) => {
  try {
    if (!checkQueryRate(req.user!.userId)) {
      return res.status(429).json({ error: 'Rate limit: 60 queries per minute' });
    }

    const { query, force } = req.body;
    if (!query?.trim()) return res.status(400).json({ error: 'query is required' });

    const resolved = await resolveDatabase(req.params.id, req.user!.userId);
    if (!resolved) return res.status(404).json({ error: 'Database not found' });
    const { db, password, username } = resolved;

    if (db.engine !== 'POSTGRES')
      return res.status(400).json({ error: 'This endpoint is for PostgreSQL databases' });

    const danger = detectDanger(query);
    if (danger.blocked && danger.always) {
      return res.status(403).json({ error: `This operation is not permitted: ${danger.pattern}` });
    }
    if (danger.blocked && !force) {
      return res.status(400).json({
        error: 'Potentially destructive query detected. Send { force: true } to confirm.',
        dangerous: true,
        pattern: danger.pattern,
      });
    }

    const outcome = await pgQueryViaAgent(db, username!, password, query.trim());
    if (!outcome.ok) {
      return res.status(502).json({ error: outcome.error });
    }

    // Bust table/schema cache on DDL that changes the schema
    const upperQuery = query.trim().toUpperCase();
    if (/\b(DROP|CREATE|ALTER)\s+TABLE\b/.test(upperQuery)) {
      await cacheDel(`db-tables:${req.user!.userId}:${req.params.id}`);
      await cacheDelPattern(`db-schema:${req.user!.userId}:${req.params.id}:*`);
    }

    // commandTag only for a write that returned nothing to show. durationMs is left out: psql --csv reports none.
    return res.json({
      rows: outcome.rows,
      columns: outcome.columns,
      commandTag: outcome.columns.length ? undefined : outcome.commandTag,
      rowCount: outcome.rows.length,
    });
  } catch (err: any) {
    console.error('[DB Query]', err);
    res.status(500).json({ error: err.message || 'Query execution failed' });
  }
});

// ── POST /:id/redis/command - Redis proxy ─────────────────────────────────────
router.post('/:id/redis/command', assertDatabaseServerNotLocked, async (req: AuthRequest, res) => {
  try {
    if (!checkQueryRate(req.user!.userId)) {
      return res.status(429).json({ error: 'Rate limit: 60 queries per minute' });
    }

    const { command, dbIndex = 0 } = req.body;
    if (!command) return res.status(400).json({ error: 'command is required' });

    const resolved = await resolveDatabase(req.params.id, req.user!.userId);
    if (!resolved) return res.status(404).json({ error: 'Database not found' });
    const { db, password } = resolved;

    if (db.engine !== 'REDIS' && db.engine !== 'VALKEY')
      return res.status(400).json({ error: 'This endpoint is for Redis/Valkey databases' });

    // Block dangerous Redis commands
    const cmdUpper = (Array.isArray(command) ? command[0] : command.split(' ')[0]).toUpperCase();
    if (['FLUSHALL', 'SHUTDOWN', 'CONFIG'].includes(cmdUpper)) {
      return res.status(403).json({ error: `Command ${cmdUpper} is not permitted` });
    }

    const outcome = await redisCommandViaAgent(
      db,
      password,
      Array.isArray(command) ? command : command.split(' '),
      dbIndex
    );
    if (!outcome.ok) {
      return res.status(502).json({ error: outcome.error });
    }
    // redis-cli already returns one line per element, so no joining is needed -
    // the direct client returned an array and this returns the raw text.
    return res.json({ raw: outcome.raw });
  } catch (err) {
    console.error('[Redis Command]', err);
    res.status(500).json({ error: 'Command execution failed' });
  }
});

// ── GET /:id/postgres/tables ──────────────────────────────────────────────────
router.get('/:id/postgres/tables', async (req: AuthRequest, res) => {
  const cacheKey = `db-tables:${req.user!.userId}:${req.params.id}`;
  try {
    const cached = await cacheGet<any[]>(cacheKey);
    if (cached) return res.json({ tables: cached });

    const resolved = await resolveDatabase(req.params.id, req.user!.userId);
    if (!resolved) return res.status(404).json({ error: 'Database not found' });
    const { db, password, username } = resolved;

    const outcome = await pgQueryViaAgent(
      db,
      username!,
      password,
      `SELECT
        t.table_name, t.table_schema,
        COALESCE(s.n_live_tup, 0)::bigint AS row_estimate,
        pg_size_pretty(pg_total_relation_size(quote_ident(t.table_schema)||'.'||quote_ident(t.table_name))) AS total_size
       FROM information_schema.tables t
       LEFT JOIN pg_stat_user_tables s ON s.relname = t.table_name AND s.schemaname = t.table_schema
       WHERE t.table_schema NOT IN ('pg_catalog','information_schema','pg_toast')
         AND t.table_type = 'BASE TABLE'
       ORDER BY t.table_schema, t.table_name`
    );
    if (!outcome.ok) {
      // The real reason, not a blanket failure string. Every error used to
      // collapse into one message, which is why a firewalled database and a
      // wrong password were indistinguishable for two weeks.
      console.error(`[DB Tables] ${req.params.id}: ${outcome.error}`);
      return res.status(502).json({ error: outcome.error });
    }
    const tables = outcome.rows;
    await cacheSet(cacheKey, tables, 60);
    return res.json({ tables });
  } catch (err) {
    res.status(500).json({ error: 'Failed to list tables' });
  }
});

// ── GET /:id/postgres/schema/:table ──────────────────────────────────────────
router.get('/:id/postgres/schema/:table', async (req: AuthRequest, res) => {
  const cacheKey = `db-schema:${req.user!.userId}:${req.params.id}:${req.params.table}`;
  try {
    const cached = await cacheGet<any[]>(cacheKey);
    if (cached) return res.json({ columns: cached });

    const resolved = await resolveDatabase(req.params.id, req.user!.userId);
    if (!resolved) return res.status(404).json({ error: 'Database not found' });
    const { db, password, username } = resolved;
    const tableName = req.params.table.replace(/[^a-zA-Z0-9_]/g, '');

    const outcome = await pgQueryViaAgent(
      db,
      username!,
      password,
      `SELECT
        c.column_name, c.data_type, c.udt_name, c.is_nullable, c.column_default,
        c.character_maximum_length, c.numeric_precision,
        EXISTS (
          SELECT 1 FROM information_schema.table_constraints tc
          JOIN information_schema.key_column_usage kcu
            ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
          WHERE tc.constraint_type = 'PRIMARY KEY'
            AND tc.table_schema = c.table_schema
            AND tc.table_name = '${tableName}' AND kcu.column_name = c.column_name
        ) AS is_primary_key,
        EXISTS (
          SELECT 1 FROM information_schema.table_constraints tc
          JOIN information_schema.key_column_usage kcu
            ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
          WHERE tc.constraint_type = 'FOREIGN KEY'
            AND tc.table_schema = c.table_schema
            AND tc.table_name = '${tableName}' AND kcu.column_name = c.column_name
        ) AS is_foreign_key
       FROM information_schema.columns c
       WHERE c.table_name = '${tableName}'
         AND c.table_schema NOT IN ('pg_catalog','information_schema')
       ORDER BY c.ordinal_position`
    );
    if (!outcome.ok) {
      // The real reason, not a blanket failure string. Every error used to
      // collapse into one message, which is why a firewalled database and a
      // wrong password were indistinguishable for two weeks.
      console.error(`[DB Schema] ${req.params.id}: ${outcome.error}`);
      return res.status(502).json({ error: outcome.error });
    }
    const columns = outcome.rows;
    await cacheSet(cacheKey, columns, 300);
    return res.json({ columns });
  } catch (err) {
    res.status(500).json({ error: 'Failed to get table schema' });
  }
});

// ── GET /:id/redis/keys ───────────────────────────────────────────────────────
router.get('/:id/redis/keys', async (req: AuthRequest, res) => {
  try {
    const resolved = await resolveDatabase(req.params.id, req.user!.userId);
    if (!resolved) return res.status(404).json({ error: 'Database not found' });
    const { db, password } = resolved;
    const dbIndex = Number(req.query.dbIndex || 0);

    const outcome = await redisListKeysViaAgent(db, password, dbIndex);
    if (!outcome.ok) {
      console.error(`[Redis Keys] ${req.params.id}: ${outcome.error}`);
      return res.status(502).json({ error: outcome.error });
    }
    // truncated says the database has more than the agent returned, so the UI
    // can say so rather than quietly showing a partial list as if it were all.
    return res.json({ keys: outcome.keys, truncated: outcome.truncated });
  } catch (err) {
    console.error('[Redis Keys]', err);
    res.status(500).json({ error: 'Failed to list keys' });
  }
});

// ── PATCH /:id ────────────────────────────────────────────────────────────────
router.patch('/:id', assertDatabaseServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const { name } = req.body;
    if (!name?.trim()) return res.status(400).json({ error: 'name is required' });

    const db = await prisma.database.findFirst({
      where: databaseWhereForDeveloper(req.params.id, req.user!.userId),
    });
    if (!db) return res.status(404).json({ error: 'Database not found' });

    const updated = await prisma.database.update({
      where: { id: req.params.id },
      data: { name: name.trim() },
    });

    await cacheDel(`db:${req.user!.userId}:${req.params.id}`);
    return res.json({ database: stripDatabaseSecrets(updated) });
  } catch (err) {
    res.status(500).json({ error: 'Failed to rename database' });
  }
});

// ── GET /:id/linked-apps ──────────────────────────────────────────────────────
// Find all apps that have this database's connection string in their env vars
router.get('/:id/linked-apps', async (req: AuthRequest, res) => {
  const cacheKey = `db-linked:${req.user!.userId}:${req.params.id}`;
  try {
    const cached = await cacheGet<any[]>(cacheKey);
    if (cached) return res.json({ apps: cached });

    const db = await prisma.database.findFirst({
      where: databaseWhereForUser(req.params.id, req.user!.userId),
      include: { server: { select: { ipAddress: true } } },
    });
    if (!db) return res.status(404).json({ error: 'Database not found' });

    const password = decrypt(db.password);
    const username = db.username ? decrypt(db.username) : '';
    const envKey =
      {
        REDIS: 'REDIS_URL',
        VALKEY: 'REDIS_URL',
        POSTGRES: 'DATABASE_URL',
        MYSQL: 'MYSQL_URL',
        MARIADB: 'MYSQL_URL',
        MONGODB: 'MONGODB_URL',
        RABBITMQ: 'AMQP_URL',
        CLICKHOUSE: 'CLICKHOUSE_URL',
      }[db.engine] ?? 'DATABASE_URL';
    const connStr = getConnectionString(
      db.engine,
      db.server.ipAddress,
      db.port,
      db.databaseName || '',
      username,
      password
    );

    // An app on the same server is linked by the internal address, never the public one.
    const internalConnStr = getInternalConnectionString(
      db.engine,
      db.containerName,
      db.databaseName || '',
      username,
      password
    );
    const addresses = { publicUrl: connStr, internalUrl: internalConnStr };

    // Find deployments whose env vars hold either address
    const deployments = await (prisma.deployment as any).findMany({
      where: {
        OR: resourceAccessOr(req.user!.userId),
      },
      select: { id: true, name: true, envVars: true, serverId: true, server: { select: { name: true } } },
    });

    const linked = deployments.flatMap((d: any) => {
      const sameServer = d.serverId === db.serverId;
      const problems = Object.values((d.envVars as Record<string, string>) || {}).map((v) => {
        let value = v;
        try { value = decrypt(v); } catch { /* stored plain */ }
        return linkProblem(value, addresses, sameServer, db.publicAccess);
      }).filter((p) => p !== undefined);
      if (problems.length === 0) return [];
      return [{
        id: d.id,
        name: d.name,
        serverName: d.server?.name || '',
        envKey,
        sameServer,
        // Fine if any of its variables can reach the database.
        problem: problems.includes(null) ? null : problems[0],
      }];
    });

    await cacheSet(cacheKey, linked, 30);
    return res.json({ apps: linked });
  } catch (err) {
    res.status(500).json({ error: 'Failed to find linked apps' });
  }
});

// ── POST /:id/stop ─────────────────────────────────────────────────────────────
router.post('/:id/stop', assertDatabaseServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const db = await prisma.database.findFirst({
      where: databaseWhereForDeveloper(req.params.id, req.user!.userId),
    });
    if (!db) return res.status(404).json({ error: 'Database not found' });

    await prisma.serverAction.create({
      data: {
        serverId: db.serverId,
        type: 'stop_database',
        performedBy: req.user!.userId,
        payload: { databaseId: db.id, containerName: db.containerName },
        status: 'pending',
      },
    });

    await prisma.database.update({ where: { id: db.id }, data: { status: 'stopped' } });
    await cacheDel(`db:${req.user!.userId}:${db.id}`);

    const io = getIO();
    io.to(`user-${req.user!.userId}`).emit('database-updated', { id: db.id, status: 'stopped' });

    return res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to stop database' });
  }
});

// ── POST /:id/start ─────────────────────────────────────────────────────────────
router.post('/:id/start', assertDatabaseServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const db = await prisma.database.findFirst({
      where: databaseWhereForDeveloper(req.params.id, req.user!.userId),
    });
    if (!db) return res.status(404).json({ error: 'Database not found' });
    if (db.status === 'running')
      return res.status(400).json({ error: 'Database is already running' });

    await prisma.serverAction.create({
      data: {
        serverId: db.serverId,
        type: 'start_database',
        performedBy: req.user!.userId,
        payload: { databaseId: db.id, containerName: db.containerName },
        status: 'pending',
      },
    });

    await prisma.database.update({ where: { id: db.id }, data: { status: 'running' } });
    await cacheDel(`db:${req.user!.userId}:${db.id}`);

    const io = getIO();
    io.to(`user-${req.user!.userId}`).emit('database-updated', { id: db.id, status: 'running' });

    return res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to start database' });
  }
});

// Off = never; anything else is a duration to add to Date.now().
const PUBLIC_ACCESS_DURATIONS_MS: Record<string, number | null> = {
  '1h': 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  never: null,
};

const MAX_ALLOWED_IPS = 10;

interface AllowedIpEntry {
  ip: string;
  label: string | null;
}

function parseAllowedIps(value: unknown): AllowedIpEntry[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((e): e is { ip?: unknown; label?: unknown } => !!e && typeof e === 'object')
    .filter((e) => typeof e.ip === 'string')
    .map((e) => ({ ip: e.ip as string, label: typeof e.label === 'string' ? e.label : null }));
}

// Shared by the enable/disable toggle and the allowlist add/remove
// endpoints - all three end up needing the agent to re-apply the exact
// same firewall state (set_db_port_access in agent-template.ts), just
// triggered from different places. The agent only ever needs the raw IPs -
// labels are a display-only concern, never sent over the wire to a server.
async function dispatchPublicAccessRule(
  db: { id: string; serverId: string; port: number; userId: string },
  publicAccess: boolean,
  allowedIps: AllowedIpEntry[]
) {
  await prisma.serverAction.create({
    data: {
      serverId: db.serverId,
      type: 'set_database_public_access',
      performedBy: db.userId,
      payload: { databaseId: db.id, port: db.port, publicAccess, allowedIps: allowedIps.map((e) => e.ip) },
      status: 'pending',
    },
  });
}

// ── POST /:id/public-access - toggle public internet access to a database ────
// Off by default (see the loopback-bind fix in agent-template.ts). Enabling
// defaults to a 24h auto-expiry so this can't be silently left on
// indefinitely, the exact failure mode that bit Dokploy in the wild - the
// caller can pick a longer duration or 'never' for a legitimate long-running
// need, in which case there's no auto-off at all (a deliberate, informed
// choice rather than a forgotten default). Deliberately does NOT rotate the
// password on enable - confirmed live that doing so doesn't actually work:
// POSTGRES_PASSWORD (and the equivalent for other engines) only applies on
// the data volume's first initialization. Neither Coolify nor Dokploy rotate
// credentials for this either, existing credentials are reused as-is.
//
// This is a firewall-rule flip on the already-running container
// (set_database_public_access), not a container recreate. An earlier
// version dispatched a full provision_database here, which meant every
// toggle briefly stopped the database (status flipped to 'provisioning')
// for no real reason - the container's port binding never needs to change,
// only the iptables rule guarding it, so there's nothing to rebuild.
router.post('/:id/public-access', assertDatabaseServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const { enabled, duration } = req.body as { enabled?: boolean; duration?: string };
    if (typeof enabled !== 'boolean') {
      return res.status(400).json({ error: 'enabled (boolean) is required' });
    }
    const durationKey = duration && duration in PUBLIC_ACCESS_DURATIONS_MS ? duration : '24h';

    const db = await prisma.database.findFirst({
      where: databaseWhereForDeveloper(req.params.id, req.user!.userId),
    });
    if (!db) return res.status(404).json({ error: 'Database not found' });

    const durationMs = PUBLIC_ACCESS_DURATIONS_MS[durationKey];
    const expiresAt = enabled && durationMs !== null ? new Date(Date.now() + durationMs) : null;

    // db.allowedIps carries through so re-enabling after a disable doesn't
    // silently drop an allowlist someone already configured.
    await dispatchPublicAccessRule(db, enabled, parseAllowedIps(db.allowedIps));

    await prisma.database.update({
      where: { id: db.id },
      data: {
        publicAccess: enabled,
        publicAccessExpiresAt: expiresAt,
        publicAccessExpiryWarnedAt: null,
        // Explicitly preserved - Prisma's @updatedAt auto-touches this on
        // any update otherwise, and the UI's uptime display treats it as
        // "when did the container last (re)start". That was a reasonable
        // proxy back when toggling always recreated the container; now
        // that it's a firewall-only flip, bumping it made a database's
        // uptime jump to 0 (visibly negative for a moment) every time
        // someone toggled public access, even though nothing restarted.
        updatedAt: db.updatedAt,
      },
    });
    await cacheDel(`db:${req.user!.userId}:${db.id}`);
    await cacheDel(`db-linked:${req.user!.userId}:${db.id}`);

    audit({
      userId: req.user!.userId,
      action: enabled ? 'database_public_access_enabled' : 'database_public_access_disabled',
      status: 'success',
      message: `Public access ${enabled ? 'enabled' : 'disabled'} for database "${db.name}"`,
      ipAddress: req.ip,
      serverId: db.serverId,
    });

    const io = getIO();
    io.to(`user-${req.user!.userId}`).emit('database-updated', { id: db.id, status: db.status });

    return res.json({ ok: true, publicAccessExpiresAt: expiresAt });
  } catch (err) {
    console.error('[Databases] public-access toggle error:', err);
    res.status(500).json({ error: 'Failed to update public access' });
  }
});

// ── GET /:id/allowed-ips - list the current allowlist ──────────────────────────
router.get('/:id/allowed-ips', async (req: AuthRequest, res) => {
  try {
    const db = await prisma.database.findFirst({
      where: databaseWhereForDeveloper(req.params.id, req.user!.userId),
      select: { allowedIps: true },
    });
    if (!db) return res.status(404).json({ error: 'Database not found' });
    return res.json({ allowedIps: parseAllowedIps(db.allowedIps) });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch allowed IPs' });
  }
});

// ── POST /:id/allowed-ips - add an IP to the allowlist ─────────────────────────
// An empty allowlist with public access on means open to everyone (today's
// existing behavior, unchanged); adding even one IP here switches that
// database over to allowlist-only - see set_db_port_access in
// agent-template.ts for how that's actually enforced. label is purely
// cosmetic (e.g. "Sarah's laptop") - never touches the actual firewall rule.
router.post('/:id/allowed-ips', assertDatabaseServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const { ip, label } = req.body as { ip?: string; label?: string };
    if (typeof ip !== 'string' || !ip.trim()) {
      return res.status(400).json({ error: 'ip is required' });
    }
    const trimmed = ip.trim();
    if (net.isIP(trimmed) === 0) {
      return res.status(400).json({ error: 'Not a valid IPv4 or IPv6 address' });
    }

    const db = await prisma.database.findFirst({
      where: databaseWhereForDeveloper(req.params.id, req.user!.userId),
    });
    if (!db) return res.status(404).json({ error: 'Database not found' });

    const existing = parseAllowedIps(db.allowedIps);
    if (existing.some((e) => e.ip === trimmed)) {
      return res.status(400).json({ error: 'That IP is already on the allowlist' });
    }
    if (existing.length >= MAX_ALLOWED_IPS) {
      return res.status(400).json({ error: `Maximum of ${MAX_ALLOWED_IPS} IPs per database` });
    }

    const allowedIps = [...existing, { ip: trimmed, label: label?.trim() || null }];
    await prisma.database.update({
      where: { id: db.id },
      data: { allowedIps: allowedIps as any, updatedAt: db.updatedAt },
    });

    if (db.publicAccess) {
      await dispatchPublicAccessRule(db, true, allowedIps);
    }
    await cacheDel(`db:${req.user!.userId}:${db.id}`);

    audit({
      userId: req.user!.userId,
      action: 'database_allowed_ip_added',
      status: 'success',
      message: `Added ${trimmed} to the allowlist for database "${db.name}"`,
      ipAddress: req.ip,
      serverId: db.serverId,
    });

    return res.json({ ok: true, allowedIps });
  } catch (err) {
    console.error('[Databases] add allowed IP error:', err);
    res.status(500).json({ error: 'Failed to add IP' });
  }
});

// ── DELETE /:id/allowed-ips/:ip - remove an IP from the allowlist ──────────────
router.delete('/:id/allowed-ips/:ip', assertDatabaseServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const db = await prisma.database.findFirst({
      where: databaseWhereForDeveloper(req.params.id, req.user!.userId),
    });
    if (!db) return res.status(404).json({ error: 'Database not found' });

    const target = decodeURIComponent(req.params.ip);
    const existing = parseAllowedIps(db.allowedIps);
    const allowedIps = existing.filter((e) => e.ip !== target);
    if (allowedIps.length === existing.length) {
      return res.status(404).json({ error: 'That IP is not on the allowlist' });
    }

    await prisma.database.update({
      where: { id: db.id },
      data: { allowedIps: allowedIps as any, updatedAt: db.updatedAt },
    });

    if (db.publicAccess) {
      await dispatchPublicAccessRule(db, true, allowedIps);
    }
    await cacheDel(`db:${req.user!.userId}:${db.id}`);

    audit({
      userId: req.user!.userId,
      action: 'database_allowed_ip_removed',
      status: 'success',
      message: `Removed ${target} from the allowlist for database "${db.name}"`,
      ipAddress: req.ip,
      serverId: db.serverId,
    });

    return res.json({ ok: true, allowedIps });
  } catch (err) {
    console.error('[Databases] remove allowed IP error:', err);
    res.status(500).json({ error: 'Failed to remove IP' });
  }
});

// ── GET /:id/variables - Redis CONFIG GET * ───────────────────────────────────
router.get('/:id/variables', authenticate, async (req: AuthRequest, res) => {
  try {
    const resolved = await resolveDatabase(req.params.id, req.user!.userId);
    if (!resolved) return res.status(404).json({ error: 'Database not found' });
    const { db, password } = resolved;
    if (db.engine !== 'REDIS' && db.engine !== 'VALKEY')
      return res.status(400).json({ error: 'Variables only available for Redis/Valkey' });

    // CONFIG GET * through the agent, like every other database read. The
    // route-level block on CONFIG applies to the command console, where it stops
    // a customer reconfiguring the server by hand; reading the values back is
    // what this endpoint is for.
    const outcome = await redisCommandViaAgent(db, password, ['CONFIG', 'GET', '*']);
    if (!outcome.ok) {
      console.error(`[Redis Variables] ${req.params.id}: ${outcome.error}`);
      return res.status(502).json({ error: outcome.error });
    }
    // redis-cli prints one line per element, so the flat key/value stream comes
    // back as alternating lines rather than the array the driver returned.
    //
    // Empty lines are kept deliberately. Plenty of Redis settings have an empty
    // value - bio-cpulist, unixsocket, the various *-cpulist options - and
    // dropping those blank lines shifted every pair after them by one, so
    // bio-cpulist was reported as holding the *name* of the next setting.
    const lines = outcome.raw.split('\n').map((l) => l.replace(/\r$/, ''));
    const variables: { key: string; value: string }[] = [];
    // CONFIG GET * includes the password itself (requirepass, and masterauth for a
    // replica), so this page was a way round the rule for who may see a database's
    // password. The settings stay listed; their values go only to that audience.
    const SECRET_SETTINGS = new Set(['requirepass', 'masterauth', 'masteruser']);
    const maySeeSecrets = await mayViewDatabaseSecretsFor(req.user!.userId, { serverId: db.serverId, userId: db.userId });
    for (let i = 0; i < lines.length - 1; i += 2) {
      const hidden = !maySeeSecrets && SECRET_SETTINGS.has(lines[i].toLowerCase()) && lines[i + 1] !== '';
      variables.push({ key: lines[i], value: hidden ? '••••••••' : lines[i + 1] });
    }
    return res.json({ variables });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch variables' });
  }
});

// ── GET /:id/logs - fetch container logs via agent ────────────────────────────
router.get('/:id/logs', authenticate, async (req: AuthRequest, res) => {
  try {
    const tail = Math.min(parseInt(req.query.tail as string) || 200, 2000);
    const db = await prisma.database.findFirst({
      where: databaseWhereForUser(req.params.id, req.user!.userId),
    });
    if (!db) return res.status(404).json({ error: 'Database not found' });

    const action = await prisma.serverAction.create({
      data: {
        serverId: db.serverId,
        type: 'logs',
        payload: { type: 'docker', container: db.containerName, tail },
        status: 'pending',
        performedBy: req.user!.userId,
      },
    });

    return res.json({ success: true, actionId: action.id });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch logs' });
  }
});

// ── POST /:id/backups - trigger a database backup ─────────────────────────────
router.post('/:id/backups', assertDatabaseServerNotLocked, checkPlanLimit('backups'), async (req: AuthRequest, res) => {
  try {
    const db = await prisma.database.findFirst({
      where: databaseWhereForDeveloper(req.params.id, req.user!.userId),
      include: { server: true },
    });
    if (!db) return res.status(404).json({ error: 'Database not found' });

    const password = decrypt(db.password);
    const username = db.username ? decrypt(db.username) : '';
    const bucketName = await backupBucketFor(db.serverId);
    const timestamp = Date.now();
    const ext =
      db.engine === 'POSTGRES'
        ? 'sql.gz'
        : db.engine === 'MONGODB'
          ? 'archive.gz'
          : db.engine === 'MYSQL' || db.engine === 'MARIADB'
            ? 'sql.gz'
            : db.engine === 'CLICKHOUSE'
              ? 'zip'
              : 'rdb.gz';
    const s3Key = `database-backups/${db.id}/${timestamp}.${ext}`;
    const uploadUrl = await backupUploadUrl(bucketName, s3Key);

    const { note } = req.body;
    const backup = await (prisma.databaseBackup as any).create({
      data: {
        databaseId: db.id,
        serverId: db.serverId,
        bucketName,
        s3Key,
        engine: db.engine,
        status: 'pending',
        note: note?.trim() || null,
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      },
    });

    await prisma.serverAction.create({
      data: {
        serverId: db.serverId,
        type: 'database_backup',
        payload: {
          databaseId: db.id,
          backupId: backup.id,
          uploadUrl,
          engine: db.engine,
          containerName: db.containerName,
          databaseName: db.databaseName,
          username,
          password,
        },
        performedBy: req.user!.userId,
      },
    });

    res.json({ success: true, backup: { ...backup, size: null } });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to trigger backup' });
  }
});

// ── GET /:id/backups - list backups for a database ────────────────────────────
router.get('/:id/backups', authenticate, async (req: AuthRequest, res) => {
  try {
    const db = await prisma.database.findFirst({
      where: databaseWhereForUser(req.params.id, req.user!.userId),
    });
    if (!db) return res.status(404).json({ error: 'Database not found' });

    const backups = await (prisma.databaseBackup as any).findMany({
      where: { databaseId: db.id },
      orderBy: { createdAt: 'desc' },
    });

    const safe = backups.map((b: any) => ({ ...b, size: b.size ? b.size.toString() : null }));
    res.json({ success: true, backups: safe });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to list backups' });
  }
});

// ── GET /:id/backups/:backupId/download - presigned download URL ──────────────
router.get('/:id/backups/:backupId/download', authenticate, async (req: AuthRequest, res) => {
  try {
    // A backup is a full copy of the data, so the same audience as the console:
    // DEVELOPER and up, never a VIEWER.
    const backup = await (prisma.databaseBackup as any).findFirst({
      where: {
        id: req.params.backupId,
        databaseId: req.params.id,
        database: {
          OR: resourceAccessOr(req.user!.userId, DEVELOPER_ROLES),
        },
      },
    });
    if (!backup) return res.status(404).json({ error: 'Backup not found' });

    const ext = backup.engine === 'MONGODB' ? 'archive.gz'
      : backup.engine === 'REDIS' || backup.engine === 'VALKEY' ? 'rdb.gz'
      : backup.engine === 'CLICKHOUSE' ? 'zip'
      : 'sql.gz';
    const filename = `${backup.id}.${ext}`;
    const url = await backupDownloadUrl(backup.bucketName, backup.s3Key, 3600, filename);
    res.json({ success: true, url });
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || 'Failed to get download URL' });
  }
});

// ── DELETE /:id/backups/:backupId - delete a backup ──────────────────────────
router.delete('/:id/backups/:backupId', assertDatabaseServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const backup = await (prisma.databaseBackup as any).findFirst({
      where: {
        id: req.params.backupId,
        databaseId: req.params.id,
        database: {
          OR: resourceAccessOr(req.user!.userId, DEVELOPER_ROLES),
        },
      },
    });
    if (!backup) return res.status(404).json({ error: 'Backup not found' });

    await deleteBackupObject(backup.bucketName, backup.s3Key).catch(() => {});
    await (prisma.databaseBackup as any).delete({ where: { id: backup.id } });

    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to delete backup' });
  }
});

// ── Importing data from a database elsewhere ─────────────────────────────────
// The person pastes the old database's address; the agent checks it, then copies
// it in with the new database's own tools (agent IMPORT_MIN_AGENT_VERSION and
// later). The address, password included, goes to the agent in the action and is
// wiped from it as soon as the agent answers. It is never stored or logged here.

const IMPORT_MIN_AGENT_VERSION = '2.1.54';
const IMPORT_SCHEMES: Record<string, RegExp> = {
  POSTGRES: /^postgres(ql)?:\/\//i,
  MYSQL: /^(mysql|mariadb):\/\//i,
  MARIADB: /^(mysql|mariadb):\/\//i,
  MONGODB: /^mongodb(\+srv)?:\/\//i,
  REDIS: /^(rediss?|valkey):\/\//i,
  VALKEY: /^(rediss?|valkey):\/\//i,
};
const SCHEME_HINT: Record<string, string> = {
  POSTGRES: 'postgresql://user:password@host:5432/database', MYSQL: 'mysql://user:password@host:3306/database', MARIADB: 'mysql://user:password@host:3306/database',
  MONGODB: 'mongodb://user:password@host:27017/database', REDIS: 'redis://default:password@host:6379', VALKEY: 'redis://default:password@host:6379',
};

/** The database, its server, and the address to copy from, or the reason not to. */
async function importTarget(req: AuthRequest): Promise<{ error: string; status: number } | { db: any; sourceUrl: string }> {
  const db = await prisma.database.findFirst({ where: databaseWhereForDeveloper(req.params.id, req.user!.userId), include: { server: { select: { name: true, status: true, agentVersion: true } } } });
  if (!db) return { error: 'Database not found', status: 404 };
  const scheme = IMPORT_SCHEMES[db.engine];
  if (!scheme) return { error: `Importing into ${db.engine.toLowerCase()} is not supported yet.`, status: 400 };
  if (db.status !== 'running') return { error: 'Start this database first: the copy runs inside it.', status: 409 };
  if (db.server?.status !== 'online') return { error: 'This database\'s server is offline.', status: 409 };
  if (!meetsMinimumVersion(db.server?.agentVersion, IMPORT_MIN_AGENT_VERSION)) {
    return { error: `Importing needs agent ${IMPORT_MIN_AGENT_VERSION} or later on ${db.server?.name}. Update it from the server's Settings.`, status: 409 };
  }
  const raw = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
  if (!scheme.test(raw)) return { error: `That is not a ${db.engine.toLowerCase()} address. It looks like ${SCHEME_HINT[db.engine]}.`, status: 400 };
  let parsed: URL;
  try { parsed = new URL(raw.replace(/^mongodb\+srv:/i, 'mongodb:')); } catch { return { error: 'That address could not be read. Check it for spaces or a missing part.', status: 400 }; }
  if (!parsed.hostname) return { error: 'The address has no host.', status: 400 };
  // Copying a database onto itself drops each table and then copies what is left. Its own password is the sign:
  // no other database was given it.
  let given = parsed.password;
  try { given = decodeURIComponent(given); } catch { /* a bare % in it: compare it as typed */ }
  if (given === decrypt(db.password)) {
    return { error: "That is this database's own address. Paste the address of your old database.", status: 400 };
  }
  // redis-cli only knows redis:// and rediss://.
  const sourceUrl = raw.replace(/^valkey:\/\//i, 'redis://');
  return { db, sourceUrl };
}

function importPayload(db: any, sourceUrl: string) {
  return {
    databaseId: db.id, engine: db.engine, containerName: db.containerName, databaseName: db.databaseName,
    username: db.username ? decrypt(db.username) : '', password: decrypt(db.password), sourceUrl,
  };
}

/** Where the address points, without its password, for the audit log and the screen. */
const hostOf = (url: string) => { try { const u = new URL(url.replace(/^mongodb\+srv:/i, 'mongodb:')); return `${u.hostname}${u.port ? `:${u.port}` : ''}`; } catch { return 'unknown'; } };

// ── POST /:id/import/check - can it be reached, what is in it ────────────────
router.post('/:id/import/check', assertDatabaseServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const t = await importTarget(req);
    if ('error' in t) return res.status(t.status).json({ error: t.error });
    const action = await prisma.serverAction.create({
      data: { serverId: t.db.serverId, type: 'db_migrate_probe', payload: importPayload(t.db, t.sourceUrl), performedBy: req.user!.userId },
    });
    const r = await waitForServerAction(action.id, 90_000);
    // A timeout never reaches the agent's answer, which is what wipes the address.
    if (!r.ok) await prisma.serverAction.update({ where: { id: action.id }, data: { payload: { databaseId: t.db.id, engine: t.db.engine } } }).catch(() => {});
    if (!r.ok) return res.status(400).json({ error: `Could not read the old database: ${r.error}` });
    res.json({ host: hostOf(t.sourceUrl), ...r.result });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to check the database' });
  }
});

// ── POST /:id/import - copy it in ────────────────────────────────────────────
router.post('/:id/import', assertDatabaseServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const t = await importTarget(req);
    if ('error' in t) return res.status(t.status).json({ error: t.error });
    // The agent stops a copy at six hours; an older row is one whose agent went away.
    const running = await prisma.serverAction.findFirst({ where: { type: 'db_migrate_copy', status: { in: ['pending', 'running'] }, createdAt: { gt: new Date(Date.now() - 7 * 3600_000) }, payload: { path: ['databaseId'], equals: t.db.id } } });
    if (running) return res.status(409).json({ error: 'An import into this database is already running.', actionId: running.id });
    const action = await prisma.serverAction.create({
      data: { serverId: t.db.serverId, type: 'db_migrate_copy', payload: importPayload(t.db, t.sourceUrl), performedBy: req.user!.userId },
    });
    audit({ userId: req.user!.userId, action: 'database_import_started', status: 'success', message: `Importing into ${t.db.name} from ${hostOf(t.sourceUrl)}`, ipAddress: req.ip });
    res.json({ actionId: action.id });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to start the import' });
  }
});

// ── GET /:id/import/:actionId - how it is going ──────────────────────────────
router.get('/:id/import/:actionId', async (req: AuthRequest, res) => {
  try {
    const db = await prisma.database.findFirst({ where: databaseWhereForDeveloper(req.params.id, req.user!.userId), select: { id: true, serverId: true } });
    if (!db) return res.status(404).json({ error: 'Database not found' });
    const action = await prisma.serverAction.findFirst({
      where: { id: req.params.actionId, serverId: db.serverId, type: 'db_migrate_copy', payload: { path: ['databaseId'], equals: db.id } },
      select: { status: true, result: true, createdAt: true, completedAt: true, logs: { orderBy: { timestamp: 'asc' }, take: 500, select: { message: true, timestamp: true } } },
    });
    if (!action) return res.status(404).json({ error: 'Import not found' });
    const status = action.status === 'completed' ? 'completed' : action.status === 'failed' ? 'failed' : 'running';
    res.json({ status, startedAt: action.createdAt, finishedAt: action.completedAt, log: action.logs.map((l) => l.message), result: action.result ?? null });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to read the import' });
  }
});

// ── POST /:id/backups/:backupId/restore - restore from backup ────────────────
router.post('/:id/backups/:backupId/restore', assertDatabaseServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const db = await prisma.database.findFirst({
      where: databaseWhereForDeveloper(req.params.id, req.user!.userId),
      include: { server: true },
    });
    if (!db) return res.status(404).json({ error: 'Database not found' });

    const backup = await (prisma.databaseBackup as any).findFirst({
      where: { id: req.params.backupId, databaseId: db.id },
    });
    if (!backup) return res.status(404).json({ error: 'Backup not found' });
    if (backup.status !== 'completed')
      return res.status(400).json({ error: 'Backup is not completed' });

    const password = decrypt(db.password);
    const username = db.username ? decrypt(db.username) : '';
    assertRestorableOn(backup.bucketName, db.serverId);
    const downloadUrl = await backupRestoreUrl(backup.bucketName, backup.s3Key);

    await prisma.serverAction.create({
      data: {
        serverId: db.serverId,
        type: 'database_restore',
        payload: {
          databaseId: db.id,
          backupId: backup.id,
          downloadUrl,
          engine: db.engine,
          containerName: db.containerName,
          databaseName: db.databaseName,
          username,
          password,
        },
        performedBy: req.user!.userId,
      },
    });

    res.json({ success: true, message: 'Restore started' });
  } catch (err: any) {
    res.status(err.status || 500).json({ error: err.message || 'Failed to start restore' });
  }
});

// ── PATCH /:id/backup-schedule - set automatic backup schedule ────────────────
router.patch('/:id/backup-schedule', assertDatabaseServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const { schedule } = req.body; // null | 'daily' | 'weekly' | 'monthly'
    const allowed = [null, 'daily', 'weekly', 'monthly'];
    if (!allowed.includes(schedule)) return res.status(400).json({ error: 'Invalid schedule' });

    const db = await prisma.database.findFirst({
      where: databaseWhereForDeveloper(req.params.id, req.user!.userId),
    });
    if (!db) return res.status(404).json({ error: 'Database not found' });

    const updated = await prisma.database.update({
      where: { id: db.id },
      data: { backupSchedule: schedule },
    });
    res.json({ backupSchedule: updated.backupSchedule });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to update schedule' });
  }
});

// ── ClickHouse routes ───────────────────────────────────────────────────────
router.post('/:id/clickhouse/query', async (req: AuthRequest, res) => {
  try {
    if (!checkQueryRate(req.user!.userId)) {
      return res.status(429).json({ error: 'Rate limit: 60 queries per minute' });
    }

    const { query, database } = req.body;
    if (!query?.trim()) return res.status(400).json({ error: 'query is required' });

    const resolved = await resolveDatabase(req.params.id, req.user!.userId);
    if (!resolved) return res.status(404).json({ error: 'Database not found' });
    const { db, password, username } = resolved;

    if (db.engine !== 'CLICKHOUSE')
      return res.status(400).json({ error: 'ClickHouse database required' });

    const result = await queryClickHouse(
      db,
      database || db.databaseName || 'default',
      username || 'default',
      password,
      query.trim()
    );

    return res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'ClickHouse query failed' });
  }
});

router.get('/:id/clickhouse/databases', async (req: AuthRequest, res) => {
  try {
    const resolved = await resolveDatabase(req.params.id, req.user!.userId);
    if (!resolved) return res.status(404).json({ error: 'Database not found' });
    const { db, password, username } = resolved;
    if (db.engine !== 'CLICKHOUSE')
      return res.status(400).json({ error: 'ClickHouse database required' });

    const result = await queryClickHouse(
      db,
      db.databaseName || 'default',
      username || 'default',
      password,
      'SHOW DATABASES'
    );
    return res.json({ databases: result.rows });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to list databases' });
  }
});

router.get('/:id/clickhouse/tables', async (req: AuthRequest, res) => {
  try {
    const resolved = await resolveDatabase(req.params.id, req.user!.userId);
    if (!resolved) return res.status(404).json({ error: 'Database not found' });
    const { db, password, username } = resolved;
    if (db.engine !== 'CLICKHOUSE')
      return res.status(400).json({ error: 'ClickHouse database required' });

    const result = await queryClickHouse(
      db,
      db.databaseName || 'default',
      username || 'default',
      password,
      `SELECT
  t.name,
  t.database,
  t.engine,
  coalesce(sum(p.rows), 0) AS total_rows,
  coalesce(sum(p.data_compressed_bytes), 0) AS data_compressed_bytes
FROM system.tables t
LEFT JOIN system.parts p
  ON p.table = t.name AND p.database = t.database AND p.active = 1
WHERE t.database NOT IN ('system', 'information_schema', 'INFORMATION_SCHEMA')
GROUP BY t.name, t.database, t.engine
ORDER BY t.database, t.name`
    );
    return res.json({ tables: result.rows });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to list tables' });
  }
});

router.get('/:id/clickhouse/schema/:table', async (req: AuthRequest, res) => {
  try {
    const resolved = await resolveDatabase(req.params.id, req.user!.userId);
    if (!resolved) return res.status(404).json({ error: 'Database not found' });
    const { db, password, username } = resolved;
    if (db.engine !== 'CLICKHOUSE')
      return res.status(400).json({ error: 'ClickHouse database required' });

    const tableRef = req.params.table.trim().replace(/[^a-zA-Z0-9_.-]/g, '');
    const result = await queryClickHouse(
      db,
      db.databaseName || 'default',
      username || 'default',
      password,
      `DESCRIBE TABLE ${tableRef}`
    );
    return res.json({ columns: result.rows });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to get schema' });
  }
});

router.get('/:id/clickhouse/query-log', async (req: AuthRequest, res) => {
  try {
    const resolved = await resolveDatabase(req.params.id, req.user!.userId);
    if (!resolved) return res.status(404).json({ error: 'Database not found' });
    const { db, password, username } = resolved;
    if (db.engine !== 'CLICKHOUSE')
      return res.status(400).json({ error: 'ClickHouse database required' });

    // Scope to requesting user - system.query_log stores the ClickHouse auth user in the `user` column.
    const chUser = username || 'default';
    const result = await queryClickHouse(
      db,
      db.databaseName || 'default',
      chUser,
      password,
      `SELECT * FROM system.query_log WHERE user = '${chUser}' ORDER BY event_time DESC LIMIT 50 FORMAT JSON`
    );
    return res.json({ logs: result.rows });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to fetch query log' });
  }
});

router.get('/:id/clickhouse/processes', async (req: AuthRequest, res) => {
  try {
    const resolved = await resolveDatabase(req.params.id, req.user!.userId);
    if (!resolved) return res.status(404).json({ error: 'Database not found' });
    const { db, password, username } = resolved;
    if (db.engine !== 'CLICKHOUSE')
      return res.status(400).json({ error: 'ClickHouse database required' });

    // Scope to requesting user - system.processes stores the ClickHouse auth user in the `user` column.
    const chUser = username || 'default';
    const result = await queryClickHouse(
      db,
      db.databaseName || 'default',
      chUser,
      password,
      `SELECT * FROM system.processes WHERE user = '${chUser}' FORMAT JSON`
    );
    return res.json({ processes: result.rows });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to fetch processes' });
  }
});

router.get('/:id/clickhouse/metrics', async (req: AuthRequest, res) => {
  try {
    const resolved = await resolveDatabase(req.params.id, req.user!.userId);
    if (!resolved) return res.status(404).json({ error: 'Database not found' });
    const { db, password, username } = resolved;
    if (db.engine !== 'CLICKHOUSE')
      return res.status(400).json({ error: 'ClickHouse database required' });

    // NOTE: system.metrics is server-wide, not per-user. It is intentionally kept as-is
    // so tenants can still inspect cluster health, but it does not provide tenant isolation.
    const result = await queryClickHouse(
      db,
      db.databaseName || 'default',
      username || 'default',
      password,
      'SELECT * FROM system.metrics FORMAT JSON'
    );
    return res.json({ metrics: result.rows });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to fetch metrics' });
  }
});

// ── GET /:id/mysql/tables ─────────────────────────────────────────────────────
router.get('/:id/mysql/tables', async (req: AuthRequest, res) => {
  const cacheKey = `db-mysql-tables:${req.user!.userId}:${req.params.id}`;
  try {
    const cached = await cacheGet<any[]>(cacheKey);
    if (cached) return res.json({ tables: cached });

    const resolved = await resolveDatabase(req.params.id, req.user!.userId);
    if (!resolved) return res.status(404).json({ error: 'Database not found' });
    const { db, password, username } = resolved;
    if (db.engine !== 'MYSQL' && db.engine !== 'MARIADB')
      return res.status(400).json({ error: 'MySQL/MariaDB database required' });

    const outcome = await mysqlQueryViaAgent(
      db,
      username!,
      password,
      `SELECT TABLE_NAME, DATA_LENGTH
       FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = '${db.databaseName}'
         AND TABLE_TYPE = 'BASE TABLE'
       ORDER BY TABLE_NAME`
    );
    if (!outcome.ok) {
      console.error(`[MySQL Tables] ${req.params.id}: ${outcome.error}`);
      return res.status(502).json({ error: outcome.error });
    }

    // information_schema.TABLE_ROWS is an InnoDB estimate that is often 0 for
    // small tables, so real counts are still worth having. This used to fan out
    // one query per table in parallel, which was fine over a direct connection
    // and is not over the agent: each one would be a separate ServerAction and
    // its own round trip, so a 40-table database meant 40 of them. One UNION ALL
    // gets the same numbers in a single action.
    const tableNames: string[] = outcome.rows.map((r: any) => r.TABLE_NAME);
    const countMap: Record<string, number> = {};
    if (tableNames.length > 0) {
      // Names come from information_schema, so they are real identifiers rather
      // than user input; backticks are stripped anyway, as the previous version
      // did, so a name cannot break out of its quoting.
      const safe = tableNames.slice(0, 200).map((n) => n.replace(/`/g, ''));
      const unionSql = safe
        .map((n) => `SELECT '${n}' AS t, COUNT(*) AS cnt FROM \`${n}\``)
        .join(' UNION ALL ');
      const countOutcome = await mysqlQueryViaAgent(db, username!, password, unionSql);
      if (countOutcome.ok) {
        for (const row of countOutcome.rows) {
          countMap[String(row.t)] = Number(row.cnt ?? 0);
        }
      }
      // A failure here is deliberately not fatal: the table list is still
      // useful with estimated counts, and it was already best-effort before.
    }
    const tables = outcome.rows.map((r: any) => ({ ...r, TABLE_ROWS: countMap[r.TABLE_NAME] ?? Number(r.TABLE_ROWS ?? 0) }));
    await cacheSet(cacheKey, tables, 60);
    return res.json({ tables });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to list tables' });
  }
});

// ── GET /:id/mysql/schema/:table ──────────────────────────────────────────────
router.get('/:id/mysql/schema/:table', async (req: AuthRequest, res) => {
  const cacheKey = `db-mysql-schema:${req.user!.userId}:${req.params.id}:${req.params.table}`;
  try {
    const cached = await cacheGet<any[]>(cacheKey);
    if (cached) return res.json({ columns: cached });

    const resolved = await resolveDatabase(req.params.id, req.user!.userId);
    if (!resolved) return res.status(404).json({ error: 'Database not found' });
    const { db, password, username } = resolved;
    if (db.engine !== 'MYSQL' && db.engine !== 'MARIADB')
      return res.status(400).json({ error: 'MySQL/MariaDB database required' });

    const tableName = req.params.table.replace(/[^a-zA-Z0-9_]/g, '');
    const outcome = await mysqlQueryViaAgent(
      db,
      username!,
      password,
      `SELECT COLUMN_NAME, DATA_TYPE, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, COLUMN_KEY, EXTRA
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = '${db.databaseName}' AND TABLE_NAME = '${tableName}'
       ORDER BY ORDINAL_POSITION`
    );
    if (!outcome.ok) {
      console.error(`[MySQL Schema] ${req.params.id}: ${outcome.error}`);
      return res.status(502).json({ error: outcome.error });
    }
    await cacheSet(cacheKey, outcome.rows, 300);
    return res.json({ columns: outcome.rows });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to get schema' });
  }
});

// ── POST /:id/mysql/query - MySQL query proxy ─────────────────────────────────
router.post('/:id/mysql/query', assertDatabaseServerNotLocked, async (req: AuthRequest, res) => {
  try {
    if (!checkQueryRate(req.user!.userId)) {
      return res.status(429).json({ error: 'Rate limit: 60 queries per minute' });
    }
    const { query, force } = req.body;
    if (!query?.trim()) return res.status(400).json({ error: 'query is required' });

    const resolved = await resolveDatabase(req.params.id, req.user!.userId);
    if (!resolved) return res.status(404).json({ error: 'Database not found' });
    const { db, password, username } = resolved;
    if (db.engine !== 'MYSQL' && db.engine !== 'MARIADB')
      return res.status(400).json({ error: 'MySQL/MariaDB database required' });

    const danger = detectDanger(query);
    if (danger.blocked && danger.always) {
      return res.status(403).json({ error: `This operation is not permitted: ${danger.pattern}` });
    }
    if (danger.blocked && !force) {
      return res
        .status(400)
        .json({
          error: 'Potentially destructive query. Send { force: true } to confirm.',
          dangerous: true,
          pattern: danger.pattern,
        });
    }

    const outcome = await mysqlQueryViaAgent(db, username!, password, query.trim());
    if (!outcome.ok) {
      return res.status(502).json({ error: outcome.error });
    }

    const upperQuery = query.trim().toUpperCase();
    if (/\b(DROP|CREATE|ALTER)\s+TABLE\b/.test(upperQuery)) {
      await cacheDel(`db-mysql-tables:${req.user!.userId}:${req.params.id}`);
      await cacheDelPattern(`db-mysql-schema:${req.user!.userId}:${req.params.id}:*`);
    }

    // commandTag and durationMs are not reported by `mysql --batch`, so they
    // are omitted rather than invented - same as the Postgres runner.
    return res.json({
      rows: outcome.rows,
      columns: outcome.columns,
      rowCount: outcome.rows.length,
    });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Query execution failed' });
  }
});

// ── GET /:id/mongo/collections ────────────────────────────────────────────────
router.get('/:id/mongo/collections', async (req: AuthRequest, res) => {
  try {
    const resolved = await resolveDatabase(req.params.id, req.user!.userId);
    if (!resolved) return res.status(404).json({ error: 'Database not found' });
    const { db, password, username } = resolved;
    if (db.engine !== 'MONGODB')
      return res.status(400).json({ error: 'MongoDB database required' });

    const collections = await mongoListCollections(
      db,
      username!,
      password
    );
    return res.json({ collections });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to list collections' });
  }
});

// ── GET /:id/mongo/collection/:name ──────────────────────────────────────────
router.get('/:id/mongo/collection/:name', async (req: AuthRequest, res) => {
  try {
    const resolved = await resolveDatabase(req.params.id, req.user!.userId);
    if (!resolved) return res.status(404).json({ error: 'Database not found' });
    const { db, password, username } = resolved;
    if (db.engine !== 'MONGODB')
      return res.status(400).json({ error: 'MongoDB database required' });

    const page = Math.max(0, Number(req.query.page || 0));
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 20)));
    let filter: Record<string, any> = {};
    if (req.query.filter) {
      try {
        filter = JSON.parse(req.query.filter as string);
      } catch {
        return res.status(400).json({ error: 'Invalid filter JSON' });
      }
    }
    const result = await mongoGetDocuments(
      db,
      username!,
      password,
      req.params.name,
      page,
      limit,
      filter
    );
    return res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to fetch documents' });
  }
});

// ── POST /:id/mongo/document - insert document ────────────────────────────────
router.post('/:id/mongo/document', assertDatabaseServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const { collection, document } = req.body;
    if (!collection || !document)
      return res.status(400).json({ error: 'collection and document are required' });

    const resolved = await resolveDatabase(req.params.id, req.user!.userId);
    if (!resolved) return res.status(404).json({ error: 'Database not found' });
    const { db, password, username } = resolved;
    if (db.engine !== 'MONGODB')
      return res.status(400).json({ error: 'MongoDB database required' });

    await mongoInsertDocument(
      db,
      username!,
      password,
      collection,
      document
    );
    return res.json({ ok: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Insert failed' });
  }
});

// ── DELETE /:id/mongo/document/:docId ─────────────────────────────────────────
router.delete('/:id/mongo/document/:docId', assertDatabaseServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const { collection } = req.body;
    if (!collection) return res.status(400).json({ error: 'collection is required' });

    const resolved = await resolveDatabase(req.params.id, req.user!.userId);
    if (!resolved) return res.status(404).json({ error: 'Database not found' });
    const { db, password, username } = resolved;
    if (db.engine !== 'MONGODB')
      return res.status(400).json({ error: 'MongoDB database required' });

    await mongoDeleteDocument(
      db,
      username!,
      password,
      collection,
      req.params.docId
    );
    return res.json({ ok: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Delete failed' });
  }
});

// ── PUT /:id/mongo/document/:docId - replace document ─────────────────────────
router.put('/:id/mongo/document/:docId', assertDatabaseServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const { collection, document } = req.body;
    if (!collection || !document)
      return res.status(400).json({ error: 'collection and document are required' });

    const resolved = await resolveDatabase(req.params.id, req.user!.userId);
    if (!resolved) return res.status(404).json({ error: 'Database not found' });
    const { db, password, username } = resolved;
    if (db.engine !== 'MONGODB')
      return res.status(400).json({ error: 'MongoDB database required' });

    await mongoUpdateDocument(
      db,
      username!,
      password,
      collection,
      req.params.docId,
      document
    );
    return res.json({ ok: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Update failed' });
  }
});

// ── POST /:id/mongo/collection - create empty collection ──────────────────────
router.post('/:id/mongo/collection', assertDatabaseServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const { name } = req.body;
    if (!name) return res.status(400).json({ error: 'name is required' });

    const resolved = await resolveDatabase(req.params.id, req.user!.userId);
    if (!resolved) return res.status(404).json({ error: 'Database not found' });
    const { db, password, username } = resolved;
    if (db.engine !== 'MONGODB')
      return res.status(400).json({ error: 'MongoDB database required' });

    await mongoCreateCollection(
      db,
      username!,
      password,
      name
    );
    return res.json({ ok: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Create failed' });
  }
});

// Always blocked - no legitimate console use case, only ways to destroy data or the server.
const MONGO_ADMIN_BLOCKED_COMMANDS = ['dropDatabase', 'shutdown', 'dropAllUsersFromDatabase', 'dropAllRolesFromDatabase'];

// ── POST /:id/mongo/admin - run a db.runCommand() ──────────────────────────────
router.post('/:id/mongo/admin', assertDatabaseServerNotLocked, async (req: AuthRequest, res) => {
  try {
    if (!checkQueryRate(req.user!.userId)) {
      return res.status(429).json({ error: 'Rate limit: 60 queries per minute' });
    }

    const { command } = req.body;
    if (!command || typeof command !== 'object' || Array.isArray(command)) {
      return res.status(400).json({ error: 'command must be an object' });
    }
    const blocked = Object.keys(command).find((k) => MONGO_ADMIN_BLOCKED_COMMANDS.includes(k));
    if (blocked) {
      return res.status(403).json({ error: `Command "${blocked}" is not permitted from the console` });
    }

    const resolved = await resolveDatabase(req.params.id, req.user!.userId);
    if (!resolved) return res.status(404).json({ error: 'Database not found' });
    const { db, password, username } = resolved;
    if (db.engine !== 'MONGODB')
      return res.status(400).json({ error: 'MongoDB database required' });

    const result = await mongoRunCommand(
      db,
      username!,
      password,
      command
    );
    return res.json({ result });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Command failed' });
  }
});

// ── DELETE /:id/mongo/collection/:name - drop collection ──────────────────────
router.delete('/:id/mongo/collection/:name', assertDatabaseServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const resolved = await resolveDatabase(req.params.id, req.user!.userId);
    if (!resolved) return res.status(404).json({ error: 'Database not found' });
    const { db, password, username } = resolved;
    if (db.engine !== 'MONGODB')
      return res.status(400).json({ error: 'MongoDB database required' });

    await mongoDropCollection(
      db,
      username!,
      password,
      req.params.name
    );
    return res.json({ ok: true });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Drop failed' });
  }
});

export default router;
