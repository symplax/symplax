import { prisma } from '../lib/prisma';
import { decrypt, decryptEnvVars, encryptEnvVars } from './encryption.service';
import { getMarketplaceApp, resolveDomainEnv, resolveDbEnv, resolveMailEnv, mailEnvKeys } from '../lib/marketplace-catalog';
import { getMailCredential } from './mail-credential.service';

/**
 * Bring a marketplace install back in line with its catalog entry.
 *
 * Env is materialised once at install time and stored on the deployment, so a
 * correction to a catalog entry never reached the installs that already exist.
 * That was not a theoretical gap: n8n shipped without N8N_PROXY_HOPS, which
 * meant its login rate limiting was keyed on nginx rather than on the caller,
 * and the fix could not reach the one install that had the problem.
 *
 * Run before a redeploy, so an existing app picks up an entry that has since
 * been improved.
 *
 * ## What it will and will not touch
 *
 * **Adds** keys the catalog declares and the deployment does not have.
 *
 * **Never overwrites** a key that is already set. A user can edit env in the
 * Variables tab, and there is no way to tell their deliberate change from a
 * stale catalog value without storing a snapshot of what the catalog last set.
 * Given the choice, silently reverting someone's edit is the worse failure.
 *
 * The cost of that rule is that a *changed* catalog value does not propagate,
 * only a new key does. That is the right trade for now: new keys are the case
 * that actually came up, and a changed value can be edited or reinstalled.
 *
 * **Never touches a generated secret at all**, not even a missing one. Rotating
 * N8N_ENCRYPTION_KEY would leave every credential the user has saved
 * undecryptable while the database still holds them, which is worse than any
 * misconfiguration this fixes - and a missing one is more likely to mean the
 * user deleted the variable than that the app has none, since apps that use
 * such a key keep their own copy on disk.
 */
export async function reconcileMarketplaceDeployment(
  deploymentId: string
): Promise<{ addedEnv: string[]; syncedTimeout: boolean; syncedHealth: boolean; syncedMail: boolean }> {
  const deployment = await (prisma.deployment as any).findUnique({
    where: { id: deploymentId },
    select: {
      id: true,
      originType: true,
      marketplaceApp: true,
      domain: true,
      envVars: true,
      healthTimeoutSeconds: true,
      healthCheckPath: true,
      healthCheckStatus: true,
      linkedDatabaseId: true,
    },
  });

  if (!deployment || deployment.originType !== 'marketplace') {
    return { addedEnv: [], syncedTimeout: false, syncedHealth: false, syncedMail: false };
  }

  const app = deployment.marketplaceApp ? getMarketplaceApp(deployment.marketplaceApp) : undefined;
  if (!app) {
    // The entry was renamed or removed from the catalog. Nothing to reconcile
    // against, and the app keeps running on what it has.
    return { addedEnv: [], syncedTimeout: false, syncedHealth: false, syncedMail: false };
  }

  const current = decryptEnvVars((deployment.envVars as Record<string, string>) || {});

  // Everything the catalog says this app should have. Domain-derived values are
  // resolved against the domain it already has, not a fresh one.
  const expected: Record<string, string> = {
    ...(app.env ?? {}),
    ...(deployment.domain ? resolveDomainEnv(app, deployment.domain) : {}),
  };

  // Database credentials can be rebuilt now that the app records which database
  // is its own. Before that link existed these keys were the one thing
  // reconciliation could not restore - they come from the provisioned database,
  // not the catalog, and the connection between the two lived only in a naming
  // convention. Deleting one broke the app permanently as far as this function
  // was concerned.
  if (app.requiresDatabase && deployment.linkedDatabaseId) {
    const db = await prisma.database.findUnique({
      where: { id: deployment.linkedDatabaseId },
      select: { containerName: true, databaseName: true, username: true, password: true },
    });
    if (db) {
      Object.assign(
        expected,
        resolveDbEnv(app, {
          host: db.containerName,
          databaseName: db.databaseName ?? '',
          username: db.username ? decrypt(db.username) : '',
          password: db.password ? decrypt(db.password) : '',
        })
      );
    }
  }
  // SMTP credentials, resolved fresh from whatever the user currently has saved.
  //
  // These are the one part of an app's env that Symplax owns rather than the
  // user, and they are handled separately below because of it: when someone
  // rotates an SMTP password, every app has to pick up the new value, and the
  // "never overwrite" rule that protects the rest of this env would leave them
  // all sending through dead credentials with no error anywhere.
  const managedMail: Record<string, string> = {};
  if (app.requiresMail) {
    const creds = await getMailCredential(deploymentId);
    if (creds) Object.assign(managedMail, resolveMailEnv(app, creds));
  }

  // Deliberately does NOT create a missing generated secret.
  //
  // These are only ever created at install. If one is absent here the user has
  // deleted it from the Variables tab, and injecting a fresh value would be the
  // worst possible response: apps that use such a key also persist it in their
  // own data directory, so a new one silently replaces a working key and every
  // credential the user has saved stops decrypting while still sitting in the
  // database. n8n, for one, falls back to the copy in /home/node/.n8n/config
  // and keeps working - so doing nothing recovers, and "helping" destroys.
  for (const key of app.generatedSecrets ?? []) {
    if (!(key in current)) {
      console.warn(
        `[Marketplace] ${deploymentId} is missing generated secret ${key}. Leaving it unset: the app may hold its own copy, and injecting a new value would make anything encrypted with the old one unreadable.`
      );
    }
  }

  const addedEnv = Object.keys({ ...expected, ...managedMail }).filter((k) => !(k in current));

  // Changed, not merely missing. Every other key here is only ever added, so a
  // key-presence check was enough; a rotated password is a *different value*
  // under a key that already exists, which that check cannot see.
  const syncedMail = Object.entries(managedMail).some(([k, v]) => current[k] !== v);

  // A stale key whose name the mapping no longer uses. Left alone rather than
  // deleted: the app may still read it, and reconciliation removing env has
  // never been part of its job.
  const staleMailKeys = mailEnvKeys(app).filter((k) => k in current && !(k in managedMail));
  if (staleMailKeys.length > 0) {
    console.log(`[Marketplace] ${deploymentId}: mail keys no longer mapped, left as-is — ${staleMailKeys.join(', ')}`);
  }
  const syncedTimeout =
    (app.bootTimeoutSeconds ?? null) !== (deployment.healthTimeoutSeconds ?? null);

  // The health contract is synced too, unlike env, and for a specific reason:
  // since deploys are now checked strictly, a declared path and status that
  // disagree with the app will fail a deployment of something that works. The
  // catalog's values are the tested ones - Uptime Kuma's entry said 200 when it
  // actually answers 302, and correcting the catalog alone would have left every
  // existing install about to break on its next deploy.
  //
  // The user is not the author of these apps, so their readiness contract is not
  // theirs to tune; the fields are read-only for marketplace apps in Settings to
  // match.
  const syncedHealth =
    app.healthCheckPath !== deployment.healthCheckPath ||
    app.healthCheckStatus !== deployment.healthCheckStatus;

  if (addedEnv.length === 0 && !syncedTimeout && !syncedHealth) {
    return { addedEnv: [], syncedTimeout: false, syncedHealth: false, syncedMail: false };
  }

  await prisma.deployment.update({
    where: { id: deploymentId },
    data: {
      ...(addedEnv.length > 0 || syncedMail
        ? {
            envVars: encryptEnvVars({
              // `current` over `expected` is the "never overwrite" rule in one
              // line: a value the user may have edited by hand always wins.
              ...expected,
              ...current,
              // ...and `managedMail` over both, which is the deliberate
              // exception. These keys are Symplax-managed, not user-authored,
              // and are read-only in the Variables tab to match. Without this a
              // rotated password would never reach a single running app.
              ...managedMail,
            }),
          }
        : {}),
      // Not user-editable anywhere, so the catalog is authoritative and this can
      // be taken as-is rather than only filled in when missing.
      ...(syncedTimeout ? { healthTimeoutSeconds: app.bootTimeoutSeconds ?? null } : {}),
      ...(syncedHealth
        ? { healthCheckPath: app.healthCheckPath, healthCheckStatus: app.healthCheckStatus }
        : {}),
    },
  });

  if (addedEnv.length > 0) {
    console.log(`[Marketplace] ${deploymentId}: added env from catalog — ${addedEnv.join(', ')}`);
  }

  if (syncedHealth) {
    console.log(
      `[Marketplace] ${deploymentId}: health contract synced to ${app.healthCheckPath} / ${app.healthCheckStatus}`
    );
  }

  if (syncedMail) {
    console.log(`[Marketplace] ${deploymentId}: SMTP settings synced (${Object.keys(managedMail).length} keys)`);
  }

  return { addedEnv, syncedTimeout, syncedHealth, syncedMail };
}
