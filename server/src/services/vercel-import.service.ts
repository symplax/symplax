import { prisma } from '../lib/prisma';
import { encryptEnvVars } from './encryption.service';
import { rollbackImport } from './import-rollback.service';
import { DeploymentService } from './deployment.service';
import { importableVariables } from '../lib/vercel-plan';
import { readEnvValue } from '../lib/vercel-api';
import type { VercelPlan } from '../lib/vercel-plan';
import { serverWhereForDeveloper } from '../lib/team-access';

/**
 * Creating what a Vercel plan described.
 *
 * The shortest of the three importers, because there is nothing to provision.
 * Vercel has no first-party database any more, so there is no database loop,
 * no plan-limit check and no references to repoint: one project becomes one
 * app, or it was refused during planning.
 *
 * What it does carry over from the other two is the part that matters: values
 * are read here rather than during planning, secrets come only from the
 * person, and anything that could not be read is reported by key instead of
 * arriving wrong.
 */

export class VercelImportError extends Error {
  planLimit?: {
    resource: string; currentPlan: string; limit: number;
    current: number; upgradeRequired: string;
  };
  constructor(message: string, readonly code: string, readonly status = 400) {
    super(message);
    this.name = 'VercelImportError';
  }
}

export interface VercelImportResult {
  /**
   * `framework` is carried so the screen that confirms an import can draw the
   * same mark the screen that proposed it did. Without it the confirmation
   * fell back to a Docker glyph for a Next.js app, which is the review and
   * the result disagreeing about the same thing.
   */
  apps: { id: string; name: string; framework: string | null }[];
  databases: never[];
  unresolved: { app: string; keys: string[] }[];
}

export async function runVercelImport(params: {
  userId: string;
  token: string;
  plan: VercelPlan;
  serverId: string;
  secrets?: Record<string, string>;
  ipAddress?: string;
}): Promise<VercelImportResult> {
  const { userId, token, plan, serverId } = params;
  const secrets = params.secrets ?? {};
  const app = plan.app;

  if (!app) {
    throw new VercelImportError(
      'There is nothing in this project to import.',
      'VERCEL_IMPORT_EMPTY',
    );
  }
  if (app.blocker) {
    // The review refuses to enable its button for this, but the check belongs
    // here too: that screen is a convenience and this is the boundary.
    throw new VercelImportError(`Resolve this first: ${app.blocker}`, 'VERCEL_IMPORT_BLOCKED');
  }

  const server = await prisma.server.findFirst({
    // The account that connected it, and only while it still has developer standing: a
    // server in a team is the team's, so someone removed from it cannot import into it.
    where: { ...serverWhereForDeveloper(serverId, userId), userId },
    select: { id: true, name: true, status: true },
  });
  if (!server) throw new VercelImportError('Server not found.', 'SERVER_NOT_FOUND', 404);
  if (server.status !== 'online') {
    throw new VercelImportError(
      `${server.name} is not online, so nothing can be created on it right now.`,
      'SERVER_OFFLINE',
    );
  }

  const createdDeploymentIds: string[] = [];

  try {
    // Read now, not during planning: a plan is looked at repeatedly and
    // travels to the browser, so it carries the shape of an environment and
    // never its contents. Failing to read is not fatal, and is better than
    // refusing an import over it: the keys are reported unset instead.
    const { variables, unreadable } = await importableVariables(token, app.projectId, readEnvValue)
      .catch(() => ({ variables: {} as Record<string, string>, unreadable: app.plainKeys }));

    const env: Record<string, string> = { ...variables };

    // Secrets can only come from the person. Vercel will not reveal them to
    // anyone, including whoever set them, which its own dialog says.
    for (const key of app.secretKeys) {
      const supplied = (secrets[key] ?? '').trim();
      if (supplied) env[key] = supplied;
    }

    // Unresolved is what is NOT set, computed after the secrets are in, not
    // before. `unreadable` already lists every secret key, because Vercel
    // would not give us one, so seeding from it and appending left a key
    // somebody had just typed sitting in the "left unset" list.
    const unresolved = [...new Set(unreadable)].filter((key) => !env[key]);

    const deployment = await (prisma.deployment as any).create({
      data: {
        name: app.importName,
        gitUrl: `https://github.com/${app.repo}.git`,
        // Vercel states the production branch, so it is never assumed.
        branch: app.branch,
        rootPath: app.rootDirectory || null,
        serverId: server.id,
        userId,
        // Vercel never states a port, because nothing there is a long-running
        // process with one. The builder detects it from the repository, which
        // is the same path an ordinary dashboard deploy takes.
        port: 3000,
        envVars: encryptEnvVars(env),
        originType: 'native',
        status: 'pending',
        // Vercel states which variables the build needs only indirectly, so
        // the names it gives are passed on and the prefix rule still applies
        // to the rest. See build-args.
        buildTimeKeys: app.plainKeys.filter((k) => k.startsWith('NEXT_PUBLIC_') || k.startsWith('VITE_')),
        ...(app.buildCommand ? { buildCommand: app.buildCommand } : {}),
      },
    });
    createdDeploymentIds.push(deployment.id);

    await DeploymentService.triggerDeployment(deployment.id, 'deploy', userId);

    return {
      apps: [{ id: deployment.id, name: app.importName, framework: app.framework }],
      databases: [],
      unresolved: unresolved.length ? [{ app: app.importName, keys: unresolved }] : [],
    };
  } catch (err: any) {
    if (err instanceof VercelImportError) throw err;
    await rollbackImport(createdDeploymentIds, [], userId, 'Vercel');
    throw new VercelImportError(
      `Could not finish the import: ${err?.message || 'unknown error'}. Nothing was left behind.`,
      'VERCEL_IMPORT_FAILED',
      502,
    );
  }
}
