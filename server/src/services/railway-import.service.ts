import { prisma } from '../lib/prisma';
import { encryptEnvVars } from './encryption.service';
import { provisionManagedDatabase } from './database-provision.service';
import { INTERNAL_PORTS } from '../lib/db-engines';
import { getEffectivePlan } from '../lib/effective-plan';
import { PLAN_LIMITS } from '../lib/plan-limits';
import { rollbackImport } from './import-rollback.service';
import { deployWhenDatabasesReady } from './import-deploy.service';
import { getImportableVariables } from '../lib/railway-api';
import { DeploymentService } from './deployment.service';
import type { RailwayPlan } from '../lib/railway-plan';
import { serverWhereForDeveloper } from '../lib/team-access';

/**
 * Actually create what a Railway plan described.
 *
 * The plan is re-read from Railway immediately before this runs and is never
 * accepted from the browser. A plan is a description of what will be created,
 * not an instruction the client gets to author: taking one over the wire would
 * let anyone post a list of databases to provision on a server they can reach.
 * The compose importer settled this question first and this follows it.
 *
 * ## All or nothing, up to the point of deploying
 *
 * Databases and app records are created as one unit, and any failure rolls the
 * whole thing back. A half-import is worse than none, because what exists is
 * unexplained clutter on someone's server and the apps cannot work without the
 * databases they were about to be wired to.
 *
 * Builds are the exception and deliberately so. Once the records exist the
 * import has succeeded; a build that then fails is an ordinary failed deploy
 * with logs and a retry button, and tearing down five imported apps because
 * the third one had a syntax error would be its own kind of damage.
 */

export class RailwayImportError extends Error {
  /** Set only for a plan refusal, in the shape the upgrade modal expects. */
  planLimit?: {
    resource: string;
    currentPlan: string;
    limit: number;
    current: number;
    upgradeRequired: 'PRO' | 'TEAM';
  };

  constructor(message: string, readonly code: string, readonly status = 400) {
    super(message);
  }
}

export interface RailwayImportResult {
  apps: { id: string; name: string }[];
  databases: { id: string; name: string; engine: string }[];
  /**
   * Variables left unset because what they referenced is not here.
   *
   * Returned rather than logged, because there is no execution to log against
   * yet and because this is something the person should read on the screen
   * that says the import worked, not discover later in a build log.
   */
  unresolved: { app: string; keys: string[] }[];
}

/**
 * Rewrite a Railway service reference to the database Symplax just created.
 *
 * Railway writes `${{Postgres.DATABASE_URL}}`, meaning "read DATABASE_URL from
 * the service called Postgres". Imported verbatim it renders to Railway's own
 * database, so the app would come up on the new server and quietly keep
 * reading and writing to the old one. That is the single worst outcome this
 * import can produce: it looks like a successful migration for as long as
 * Railway keeps the database alive, and loses whatever was written in between.
 *
 * The key name does not have to be guessed. The reference carries it, so a
 * project using DATABASE_URL and one using PGHOST are handled the same way.
 */
function connectionValueFor(
  variable: string,
  db: { engine: string; host: string; port: number; user: string; password: string; name: string },
): string | null {
  const scheme: Record<string, string> = {
    POSTGRES: 'postgresql', MYSQL: 'mysql', MARIADB: 'mysql',
    MONGODB: 'mongodb', REDIS: 'redis', VALKEY: 'redis',
  };
  const s = scheme[db.engine];
  const url = s ? `${s}://${db.user}:${encodeURIComponent(db.password)}@${db.host}:${db.port}/${db.name}` : null;

  // Matched on the key Railway itself published, rather than a guess at what
  // the app wants. Anything unrecognised is left for the caller to report
  // rather than filled with something plausible and wrong.
  switch (variable) {
    case 'DATABASE_URL':
    case 'DATABASE_PUBLIC_URL':
    case 'MONGO_URL':
    case 'MONGO_PUBLIC_URL':
    case 'REDIS_URL':
    case 'REDIS_PUBLIC_URL':
    case 'MYSQL_URL':
    case 'MYSQL_PUBLIC_URL':
      return url;
    case 'PGHOST': case 'MYSQLHOST': case 'REDISHOST': case 'MONGOHOST':
      return db.host;
    case 'PGPORT': case 'MYSQLPORT': case 'REDISPORT': case 'MONGOPORT':
      return String(db.port);
    case 'PGUSER': case 'MYSQLUSER': case 'MONGOUSER':
      return db.user;
    case 'PGPASSWORD': case 'MYSQLPASSWORD': case 'REDISPASSWORD': case 'MONGOPASSWORD':
      return db.password;
    case 'PGDATABASE': case 'MYSQLDATABASE':
      return db.name;
    default:
      return null;
  }
}

export async function runRailwayImport(params: {
  userId: string;
  token: string;
  plan: RailwayPlan;
  serverId: string;
  ipAddress?: string;
}): Promise<RailwayImportResult> {
  const { userId, token, plan, serverId } = params;

  // Nothing with a blocker may be created. The review screen shows these and
  // refuses to enable its confirm button, but the check belongs here too: the
  // screen is a convenience and this is the boundary.
  const blocked = [
    ...plan.apps.filter((a) => a.blocker).map((a) => a.serviceName),
    ...plan.databases.filter((d) => d.blocker).map((d) => d.serviceName),
  ];
  if (blocked.length) {
    throw new RailwayImportError(
      `Resolve these first: ${blocked.join(', ')}.`,
      'RAILWAY_IMPORT_BLOCKED',
    );
  }
  if (plan.apps.length === 0 && plan.databases.length === 0) {
    throw new RailwayImportError('There is nothing in this project to import.', 'RAILWAY_IMPORT_EMPTY');
  }

  const server = await prisma.server.findFirst({
    // The account that connected it, and only while it still has developer standing: a
    // server in a team is the team's, so someone removed from it cannot import into it.
    where: { ...serverWhereForDeveloper(serverId, userId), userId },
    select: { id: true, name: true, status: true },
  });
  if (!server) throw new RailwayImportError('Server not found.', 'SERVER_NOT_FOUND', 404);
  if (server.status !== 'online') {
    throw new RailwayImportError(
      `${server.name} is not online, so nothing can be created on it right now.`,
      'SERVER_OFFLINE',
    );
  }

  // The whole import's worth of databases, checked once, before any of it
  // exists. Checked as a total rather than one at a time because the failure
  // this prevents is provisioning two of three and stopping: the per-database
  // route's own check would happily allow the first two.
  //
  // getEffectivePlan rather than user.plan: a VPS purchase grants Pro or Team
  // without ever writing user.plan, and reading it directly is what once
  // capped a VPS-derived Team user at Free's database limit.
  if (plan.databases.length > 0) {
    const effective = (await getEffectivePlan(userId)) as keyof typeof PLAN_LIMITS;
    const limit = (PLAN_LIMITS[effective] as any).maxDatabases as number;
    const existing = await prisma.database.count({ where: { userId } });
    if (existing + plan.databases.length > limit) {
      // Shaped like every other plan refusal in the product, so the upgrade
      // modal opens instead of a toast. A limit is a thing to act on, not a
      // thing to read and dismiss.
      const err = new RailwayImportError(
        `This import needs ${plan.databases.length} database${plan.databases.length === 1 ? '' : 's'} and you have ${existing} of ${limit} on the ${effective} plan.`,
        'PLAN_LIMIT_REACHED',
        403,
      );
      err.planLimit = {
        resource: 'maxDatabases',
        currentPlan: effective,
        limit,
        current: existing,
        upgradeRequired: effective === 'FREE' ? 'PRO' : 'TEAM',
      };
      throw err;
    }
  }

  const unresolvedByApp: { app: string; keys: string[] }[] = [];
  const createdDatabaseIds: string[] = [];
  const createdDeploymentIds: string[] = [];
  // Keyed by the Railway service name, which is what a reference names.
  const provisioned = new Map<string, {
    id: string; engine: string; host: string; port: number;
    user: string; password: string; name: string;
  }>();

  try {
    for (const db of plan.databases) {
      const { database, credentials } = await provisionManagedDatabase({
        serverId: server.id,
        userId,
        engine: db.engine,
        // The exact name the review screen showed. Deriving it a second time
        // here is how the two drifted apart in the first place.
        name: db.importName,
        version: db.symplaxVersion,
      });
      createdDatabaseIds.push(database.id);
      provisioned.set(db.serviceName.toLowerCase(), {
        id: database.id,
        engine: db.engine,
        // Read straight off credentials, untyped-cast free. The previous
        // version reached for `credentials.database`, which does not exist -
        // the field is `databaseName` - so every imported app got a
        // connection string ending in /undefined and failed on first query.
        // The `as any` is what stopped the compiler saying so.
        //
        // host is the container name on the shared network, not the public
        // address: an app on the same server reaches it over symplax_net,
        // where the internal port applies and the public one does not route.
        host: credentials.host,
        port: INTERNAL_PORTS[db.engine] ?? 0,
        user: credentials.username,
        password: credentials.password,
        name: credentials.databaseName,
      });
    }

    for (const app of plan.apps) {
      // Read now, not during planning. These are the real values and a plan is
      // viewed repeatedly, so this is the one moment they are needed.
      const { variables, references } = await getImportableVariables(
        token, plan.projectId, plan.environmentId, app.serviceId,
      ).catch(() => ({ variables: {} as Record<string, string>, references: [] as any[] }));

      const env: Record<string, string> = { ...variables };
      const unresolved: string[] = [];
      for (const ref of references.length ? references : app.references) {
        const target = provisioned.get(ref.service.toLowerCase());
        if (!target) { unresolved.push(ref.key); continue; }
        const value = connectionValueFor(ref.variable, target);
        if (value === null) { unresolved.push(ref.key); continue; }
        env[ref.key] = value;
      }

      // Said in the language the build pipeline listens to. Without it the
      // detector's EXPOSE guess outranks the deployment's own port, which is
      // how a DigitalOcean import served 8080 while the health check dialled
      // 3000 and failed. Never over a PORT the project already sets.
      if (app.port && env.PORT === undefined) env.PORT = String(app.port);

      const deployment = await (prisma.deployment as any).create({
        data: {
          name: app.importName,
          gitUrl: `https://github.com/${app.repo}.git`,
          branch: 'main',
          rootPath: app.rootDirectory || null,
          serverId: server.id,
          userId,
          // Railway's own port where it states one, rather than an assumption
          // that happens to be right for Node and wrong for everything else.
          port: app.port ?? 3000,
          envVars: encryptEnvVars(env),
          originType: 'native',
          status: 'pending',
          ...(app.startCommand ? { startCommand: app.startCommand } : {}),
          ...(app.buildCommand ? { buildCommand: app.buildCommand } : {}),
          ...(app.healthcheckPath ? { healthCheckPath: app.healthcheckPath } : {}),
        },
      });
      createdDeploymentIds.push(deployment.id);

      // Which databases this app actually talks to, so the links reflect the
      // references rather than every database in the import.
      const linked = [...new Set(
        (references.length ? references : app.references)
          .map((r: any) => provisioned.get(r.service.toLowerCase())?.id)
          .filter(Boolean) as string[],
      )];
      for (const databaseId of linked) {
        await (prisma as any).deploymentDatabaseLink.create({
          data: { deploymentId: deployment.id, databaseId, serviceName: app.importName },
        });
      }
      if (linked.length) {
        await prisma.deployment.update({
          where: { id: deployment.id },
          data: { linkedDatabaseId: linked[0] },
        });
      }

      if (unresolved.length) unresolvedByApp.push({ app: app.importName, keys: unresolved });

      if (linked.length === 0) {
        await DeploymentService.triggerDeployment(deployment.id, 'deploy', userId);
      } else {
        deployWhenDatabasesReady({
          deploymentId: deployment.id,
          name: app.importName,
          databaseIds: linked,
          userId,
          engines: linked.map((id) =>
            [...provisioned.values()].find((p) => p.id === id)?.engine ?? 'database'),
          // Already resolved above, so nothing more to do once they are up.
          buildEnv: () => env,
        }).catch((err) => console.error('[Railway] deferred deploy failed:', err));
      }
    }
  } catch (err: any) {
    await rollbackImport(createdDeploymentIds, createdDatabaseIds, userId, 'Railway');
    throw new RailwayImportError(
      `Could not finish the import: ${err?.message || 'unknown error'}. Nothing was left behind.`,
      'RAILWAY_IMPORT_FAILED',
      502,
    );
  }

  return {
    apps: createdDeploymentIds.map((id, i) => ({ id, name: plan.apps[i].importName })),
    databases: [...provisioned.entries()].map(([name, p]) => ({
      id: p.id, name, engine: p.engine,
    })),
    unresolved: unresolvedByApp,
  };
}
