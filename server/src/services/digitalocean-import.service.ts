import { prisma } from '../lib/prisma';
import { encryptEnvVars } from './encryption.service';
import { provisionManagedDatabase } from './database-provision.service';
import { INTERNAL_PORTS } from '../lib/db-engines';
import { getEffectivePlan } from '../lib/effective-plan';
import { PLAN_LIMITS } from '../lib/plan-limits';
import { rollbackImport } from './import-rollback.service';
import { deployWhenDatabasesReady } from './import-deploy.service';
import { DeploymentService } from './deployment.service';
import { importableVariables } from '../lib/digitalocean-plan';
import { getApp } from '../lib/digitalocean-api';
import type { DoPlan } from '../lib/digitalocean-plan';
import { serverWhereForDeveloper } from '../lib/team-access';

/**
 * Creating everything a DigitalOcean plan described.
 *
 * Structurally the Railway importer: refuse anything blocked, check the plan
 * limit for the whole import at once, provision databases first, create the
 * apps with their references repointed, and roll the lot back if any of it
 * fails. Those decisions were argued out once and are not re-argued here.
 *
 * Two things are genuinely different.
 *
 * Variables come from the plan rather than a second API call. DigitalOcean
 * puts them in the app spec, so by the time a plan exists they have already
 * been read, except for the ones it will not reveal.
 *
 * And those are the second difference. A SECRET variable reads back as
 * `EV[1:...]` ciphertext that only DigitalOcean can decrypt, so its value can
 * only come from the person doing the import. Whatever they supplied is used;
 * whatever they left blank is reported, by key, exactly as a reference to
 * something that was not imported is. Never the ciphertext, which would
 * produce an app that builds, starts, and fails on its first authenticated
 * call.
 */

export class DigitalOceanImportError extends Error {
  planLimit?: {
    resource: string; currentPlan: string; limit: number;
    current: number; upgradeRequired: string;
  };
  constructor(message: string, readonly code: string, readonly status = 400) {
    super(message);
    this.name = 'DigitalOceanImportError';
  }
}

export interface DoImportResult {
  apps: { id: string; name: string }[];
  databases: { id: string; name: string; engine: string }[];
  /** Keys that arrived with no value, and why there was none to give them. */
  unresolved: { app: string; keys: string[] }[];
}

/** What a provisioned Symplax database can answer, in DigitalOcean's vocabulary. */
function connectionValueFor(
  variable: string,
  db: { engine: string; host: string; port: number; user: string; password: string; name: string },
): string | null {
  const scheme = ({
    POSTGRES: 'postgresql', MYSQL: 'mysql', MARIADB: 'mysql',
    MONGODB: 'mongodb', REDIS: 'redis', VALKEY: 'redis',
  } as Record<string, string>)[db.engine];

  const url = scheme
    ? `${scheme}://${db.user}:${encodeURIComponent(db.password)}@${db.host}:${db.port}/${db.name}`
    : null;

  switch (variable) {
    // DigitalOcean's binding names, which are its own rather than the
    // engine-flavoured ones Railway uses.
    case 'DATABASE_URL':
    case 'DATABASE_PRIVATE_URL':
      return url;
    case 'REDIS_URL':
      return db.engine === 'REDIS' || db.engine === 'VALKEY' ? url : null;
    case 'HOSTNAME':
      return db.host;
    case 'PORT':
      return String(db.port);
    case 'USERNAME':
      return db.user;
    case 'PASSWORD':
      return db.password;
    case 'DATABASE':
      return db.name;
    // JDBC_DATABASE_URL and CA_CERT are deliberately absent. A JDBC string is
    // a different format and a certificate belongs to a cluster that is being
    // left behind, so inventing either would be worse than reporting it unset.
    default:
      return null;
  }
}

export async function runDigitalOceanImport(params: {
  userId: string;
  /** Needed to read the variable values, which the plan deliberately omits. */
  token: string;
  plan: DoPlan;
  serverId: string;
  /** Values for the SECRET keys, by key. Whatever the person chose to supply. */
  secrets?: Record<string, string>;
  ipAddress?: string;
}): Promise<DoImportResult> {
  const { userId, token, plan, serverId } = params;
  const secrets = params.secrets ?? {};

  // The review screen refuses to enable its button for these, but the check
  // belongs here too: that screen is a convenience and this is the boundary.
  const blocked = [
    ...plan.apps.filter((a) => a.blocker).map((a) => a.componentName),
    ...plan.databases.filter((d) => d.blocker).map((d) => d.componentName),
  ];
  if (blocked.length) {
    throw new DigitalOceanImportError(
      `Resolve these first: ${blocked.join(', ')}.`,
      'DO_IMPORT_BLOCKED',
    );
  }
  if (plan.apps.length === 0 && plan.databases.length === 0) {
    throw new DigitalOceanImportError('There is nothing in this app to import.', 'DO_IMPORT_EMPTY');
  }

  const server = await prisma.server.findFirst({
    // The account that connected it, and only while it still has developer standing: a
    // server in a team is the team's, so someone removed from it cannot import into it.
    where: { ...serverWhereForDeveloper(serverId, userId), userId },
    select: { id: true, name: true, status: true },
  });
  if (!server) throw new DigitalOceanImportError('Server not found.', 'SERVER_NOT_FOUND', 404);
  if (server.status !== 'online') {
    throw new DigitalOceanImportError(
      `${server.name} is not online, so nothing can be created on it right now.`,
      'SERVER_OFFLINE',
    );
  }

  // The whole import's databases checked once, before any of it exists, so the
  // failure this prevents is provisioning two of three and stopping.
  if (plan.databases.length > 0) {
    const effective = (await getEffectivePlan(userId)) as keyof typeof PLAN_LIMITS;
    const limit = (PLAN_LIMITS[effective] as any).maxDatabases as number;
    const existing = await prisma.database.count({ where: { userId } });
    if (existing + plan.databases.length > limit) {
      const err = new DigitalOceanImportError(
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
  /** Keyed by the DigitalOcean component name, which is what a binding names. */
  const provisioned = new Map<string, {
    id: string; engine: string; host: string; port: number;
    user: string; password: string; name: string;
  }>();

  // Read once, here, rather than during planning: these are the real values
  // and a plan is looked at repeatedly. Failing to read them is not fatal, and
  // is better than refusing an import over it: the apps arrive with their
  // bindings and secrets, and every plain variable is reported unset.
  const specEnv = await getApp(token, plan.appId)
    .then((a) => a.spec)
    .catch(() => null);

  try {
    for (const db of plan.databases) {
      const { database, credentials } = await provisionManagedDatabase({
        serverId: server.id,
        userId,
        engine: db.engine,
        // The exact name the review screen showed.
        name: db.importName,
        version: db.symplaxVersion,
      });
      createdDatabaseIds.push(database.id);
      provisioned.set(db.componentName.toLowerCase(), {
        id: database.id,
        engine: db.engine,
        // The container name on the shared network, not the public address:
        // an app on the same server reaches it over symplax_net, where the
        // internal port applies and the public one does not route.
        host: credentials.host,
        port: INTERNAL_PORTS[db.engine] ?? 0,
        user: credentials.username,
        password: credentials.password,
        name: credentials.databaseName,
      });
    }

    for (const app of plan.apps) {
      const plain = specEnv ? importableVariables(specEnv, app.componentName) : {};
      const env: Record<string, string> = { ...plain };
      const unresolved: string[] = [];
      if (!specEnv) {
        for (const key of app.plainKeys) unresolved.push(key);
      }

      // Secrets first, since a supplied value is the only way one can arrive.
      for (const key of app.secretKeys) {
        const supplied = (secrets[key] ?? '').trim();
        if (supplied) env[key] = supplied;
        else unresolved.push(key);
      }

      // DigitalOcean states the port in the app spec, and without passing it on
      // as PORT the build detector's guess wins: it writes EXPOSE 3000 for a
      // Node app, that outranks the deployment's own port in build.routes, and
      // the health check then dials a port nothing is listening on. Setting
      // PORT is both the highest-priority signal there and the thing the
      // container itself reads, so the two cannot disagree.
      //
      // Never over an explicit one. If the spec sets PORT, that is the answer.
      if (app.port && env.PORT === undefined) env.PORT = String(app.port);

      for (const ref of app.references) {
        const target = provisioned.get(ref.component.toLowerCase());
        if (!target) { unresolved.push(ref.key); continue; }
        const value = connectionValueFor(ref.variable, target);
        if (value === null) { unresolved.push(ref.key); continue; }
        env[ref.key] = value;
      }

      const deployment = await (prisma.deployment as any).create({
        data: {
          name: app.importName,
          gitUrl: `https://github.com/${app.repo}.git`,
          // Read from the spec rather than assumed. The Railway importer
          // hardcodes main, which is wrong for anyone who does not use it.
          branch: app.branch,
          rootPath: app.rootDirectory || null,
          serverId: server.id,
          userId,
          // A worker has no port by definition, and giving it one would have
          // uptime monitoring report a healthy queue as permanently down.
          port: app.port ?? 3000,
          envVars: encryptEnvVars(env),
          originType: 'native',
          status: 'pending',
          // DigitalOcean states which variables the build needs, and the
          // build pipeline would otherwise decide by name prefix alone and
          // drop anything not called NEXT_PUBLIC_ or VITE_. Passing the
          // declaration on is the whole reason the plan carries it.
          buildTimeKeys: app.buildTimeKeys,
          ...(app.startCommand ? { startCommand: app.startCommand } : {}),
          ...(app.buildCommand ? { buildCommand: app.buildCommand } : {}),
          ...(app.healthCheckPath ? { healthCheckPath: app.healthCheckPath } : {}),
        },
      });
      createdDeploymentIds.push(deployment.id);

      // The databases this app actually talks to, so the links reflect its
      // bindings rather than every database in the import.
      const linked = [...new Set(
        app.references
          .map((r) => provisioned.get(r.component.toLowerCase())?.id)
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
          buildEnv: () => env,
        }).catch((err) => console.error('[DigitalOcean] deferred deploy failed:', err));
      }
    }
  } catch (err: any) {
    await rollbackImport(createdDeploymentIds, createdDatabaseIds, userId, 'DigitalOcean');
    throw new DigitalOceanImportError(
      `Could not finish the import: ${err?.message || 'unknown error'}. Nothing was left behind.`,
      'DO_IMPORT_FAILED',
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
