import { Router, Response } from 'express';
import { z } from 'zod';
import crypto from 'crypto';
import { prisma } from '../lib/prisma';
import { authenticate, AuthRequest } from '../middleware/auth';
import { checkPlanLimit } from '../middleware/premium.middleware';
import { serverWhereForDeveloper } from '../lib/team-access';
import { encryptEnvVars, decryptEnvVars } from '../services/encryption.service';
import { DeploymentService } from '../services/deployment.service';
import { createNotification } from '../lib/notify';
import { audit } from '../lib/audit';
import {
  MARKETPLACE_APPS,
  MIN_AGENT_VERSION,
  getMarketplaceApp,
  imageRef,
  meetsMinimumVersion,
  resolveDomainEnv,
  resolveDbEnv,
  DB_ENGINE_FOR,
  type MarketplaceApp,
} from '../lib/marketplace-catalog';
import { provisionManagedDatabase } from '../services/database-provision.service';
import { reconcileMarketplaceDeployment } from '../services/marketplace-sync.service';
import { getUpdateStatus } from '../services/registry.service';
import { triggerBackup } from '../services/backup.service';
import {
  getMailCredential,
  getMailCredentialSummary,
  saveMailCredential,
  deleteMailCredential,
  testMailCredential,
  markMailCredentialTested,
} from '../services/mail-credential.service';
import { deploymentWhereForUser } from '../lib/team-access';

const router = Router();
router.use(authenticate);

// ── GET / ─────────────────────────────────────────────────────────────────────
// The catalog. Static, so no per-user filtering - the install route is what
// enforces plan limits and server access.

router.get('/', async (_req: AuthRequest, res: Response) => {
  res.json({
    // Returned so the install UI can grey out servers it would be refused on,
    // rather than letting the user pick one and take a 409.
    minAgentVersion: MIN_AGENT_VERSION,
    apps: MARKETPLACE_APPS.map((a) => ({
      key: a.key,
      name: a.name,
      tagline: a.tagline,
      category: a.category,
      version: a.tag,
      // Surfaced deliberately: this is the image that gets pulled onto the
      // customer's own server, and they should be able to see exactly what it
      // is before agreeing to run it.
      image: imageRef(a),
      requiresDatabase: a.requiresDatabase ?? null,
      // Returned for the same reason minAgentVersion is: so the install UI can
      // warn before someone picks a server it would be refused on, rather than
      // letting them submit and take a 409.
      minMemoryMb: a.minMemoryMb ?? null,
      adminPath: a.adminPath ?? null,
      docsUrl: a.docsUrl,
    })),
  });
});

// ── POST /install ─────────────────────────────────────────────────────────────

const installSchema = z.object({
  appKey: z.string().min(1),
  serverId: z.string().min(1),
  // Becomes the container name and the auto-assigned subdomain, so it goes
  // through the same buildSubdomainName path a git deployment's name does.
  name: z.string().min(1).max(40),
});

/**
 * Deploy an app once the database it needs is actually live.
 *
 * Provisioning is asynchronous - the row stays `provisioning` until the agent
 * reports back - and an app like Ghost fails hard at boot if it cannot reach
 * MySQL. So the install route responds immediately and this runs detached, in
 * the same fire-and-forget shape triggerDeployment uses for the builder.
 *
 * On timeout or a provisioning error the deployment is marked failed rather
 * than left sitting in `pending` forever, because nothing else would ever move
 * it.
 */
async function deployWhenDatabaseReady(opts: {
  deploymentId: string;
  databaseId: string;
  app: MarketplaceApp;
  baseEnv: Record<string, string>;
  credentials: { host: string; databaseName: string; username: string; password: string };
  userId: string;
}): Promise<void> {
  const { deploymentId, databaseId, app, baseEnv, credentials, userId } = opts;

  // Generous: provisioning pulls a database image on a possibly busy server.
  const deadline = Date.now() + 5 * 60_000;

  const fail = async (reason: string) => {
    await prisma.deployment.update({ where: { id: deploymentId }, data: { status: 'failed' } });
    createNotification(userId, {
      title: `${app.name} could not be installed`,
      message: reason,
      type: 'error',
      category: 'Deployments',
    });
  };

  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 3000));
    const db = await prisma.database.findUnique({
      where: { id: databaseId },
      select: { status: true },
    });
    if (!db) return fail('Its database was removed before the app could start.');
    if (db.status === 'error') return fail('Its database failed to provision.');
    if (db.status !== 'running') continue;

    // Database is live: only now is the connection env knowable as correct.
    const envVars = { ...baseEnv, ...resolveDbEnv(app, credentials) };
    await prisma.deployment.update({
      where: { id: deploymentId },
      data: { envVars: encryptEnvVars(envVars) },
    });
    await DeploymentService.triggerImageDeployment(deploymentId, imageRef(app), userId);
    return;
  }

  return fail('Its database did not finish provisioning in time.');
}

router.post('/install', checkPlanLimit('maxContainers'), async (req: AuthRequest, res: Response) => {
  try {
    const data = installSchema.parse(req.body);

    const app = getMarketplaceApp(data.appKey);
    if (!app) {
      return res.status(404).json({ error: 'Unknown app' });
    }

    const server = await prisma.server.findFirst({
      where: serverWhereForDeveloper(data.serverId, req.user!.userId) as any,
      // ipAddress is needed to create the app's DNS record, see the domain step
      // below.
      select: { id: true, name: true, agentVersion: true, ipAddress: true, memoryMb: true },
    });
    if (!server) {
      return res.status(404).json({ error: 'Server not found' });
    }

    // A pre-2.1.18 agent tries to authenticate against Docker Hub as if it were
    // ECR and aborts before pulling. Refused here so the user gets something
    // actionable instead of a docker login error in the deploy logs.
    if (!meetsMinimumVersion(server.agentVersion, MIN_AGENT_VERSION)) {
      return res.status(409).json({
        error: `This server's agent is too old to install apps. Update it to ${MIN_AGENT_VERSION} or newer and try again.`,
        code: 'AGENT_TOO_OLD',
        required: MIN_AGENT_VERSION,
        current: server.agentVersion || 'unknown',
      });
    }

    // Refuse a server that cannot honestly run this app.
    //
    // Metabase is the case: a JVM at roughly 1GB even with its heap capped, and
    // the obvious test server here has 1971MB while already running four other
    // containers. Installing it would have killed something else and looked like
    // Symplax breaking, so this is a real guard rather than a formality.
    //
    // Skipped when memoryMb is null. The agent reports it, but an older or
    // not-yet-reported server has no value, and refusing over a number we do not
    // have is worse than letting someone try.
    if (app.minMemoryMb && server.memoryMb && server.memoryMb < app.minMemoryMb) {
      return res.status(409).json({
        // One decimal, not a rounded integer. 1971MB and 2048MB both round to
        // "2GB", so the first version of this read "needs at least 2GB, has
        // about 2GB" and looked like a bug in the check rather than a real
        // shortfall.
        error: `${app.name} needs at least ${(app.minMemoryMb / 1024).toFixed(1)}GB of memory on the server. ${server.name} has ${(server.memoryMb / 1024).toFixed(1)}GB, so it would run out and take other apps down with it.`,
        code: 'SERVER_TOO_SMALL',
        required: app.minMemoryMb,
        available: server.memoryMb,
      });
    }

    // Same RAM guard the git deploy path applies, with a message that matches
    // what the user actually did - "a build is already in progress" is confusing
    // when they never asked for a build.
    const staleThreshold = new Date(Date.now() - 15 * 60 * 1000);
    const active = await prisma.serverAction.findFirst({
      where: {
        serverId: server.id,
        type: { in: ['app_deploy', 'app_pull_deploy'] },
        status: { in: ['pending', 'running'] },
        createdAt: { gte: staleThreshold },
      },
    });
    if (active) {
      return res.status(429).json({
        error: 'Another app is being installed on this server. Please wait for it to complete.',
      });
    }

    // Generated once at install and never regenerated: for apps that use one of
    // these to encrypt stored data, rotating it on a redeploy would make the
    // existing data unreadable.
    const secrets: Record<string, string> = {};
    for (const key of app.generatedSecrets ?? []) {
      secrets[key] = crypto.randomBytes(24).toString('base64url');
    }

    // Deliberately no PORT: the git path sets it, but these images ignore it and
    // listen on a fixed port. triggerImageDeployment uses deployment.port, so a
    // PORT here would do nothing except mislead anyone reading the env tab.
    // No mail env at install. Credentials belong to the deployment, and the
    // deployment does not exist yet at this point, so there is nothing to look
    // up - mail is configured afterwards on the app's own page and injected by
    // reconciliation on its next deploy.
    //
    // That is fine because mail is never required to run: Ghost serves the whole
    // blog without it and only fails at member signups and password resets, so
    // an install that waited for SMTP details would trade a working app for no
    // app.
    const envVars: Record<string, string> = { ...(app.env ?? {}), ...secrets };

    const deployment = await (prisma.deployment as any).create({
      data: {
        name: data.name,
        // No repository - that is the whole point of a marketplace install, and
        // why gitUrl is nullable.
        gitUrl: null,
        serverId: server.id,
        userId: req.user!.userId,
        port: app.port,
        volumes: app.volumes,
        envVars: encryptEnvVars(envVars),
        healthCheckPath: app.healthCheckPath,
        healthCheckStatus: app.healthCheckStatus,
        healthTimeoutSeconds: app.bootTimeoutSeconds ?? null,
        originType: 'marketplace',
        marketplaceApp: app.key,
        marketplaceVersion: app.tag,
        // There is no repo to watch. Left on the default `true` this would land
        // in the git push webhook's candidate set, which dereferences gitUrl.
        // The webhook query also filters on gitUrl now, so this is the second of
        // two guards rather than the only one.
        autoDeploy: false,
        status: 'pending',
      },
    });

    // Ordering matters. Some apps need their own final URL in their env - n8n
    // builds webhook URLs from N8N_HOST and WEBHOOK_URL - and the subdomain is
    // not knowable until it has been assigned. So the domain is resolved here,
    // after the row exists (the collision suffix is derived from its id) and
    // before env is materialised. prepareExecution will find a domain already
    // set and skip its own assignment.
    const domain = await DeploymentService.assignDomainIfMissing(
      { ...deployment, server },
      deployment.id
    );

    const domainEnv = domain ? resolveDomainEnv(app, domain) : {};
    if (Object.keys(domainEnv).length > 0) {
      await prisma.deployment.update({
        where: { id: deployment.id },
        data: { envVars: encryptEnvVars({ ...envVars, ...domainEnv }) },
      });
    } else if (app.envFromDomain && Object.keys(app.envFromDomain).length > 0) {
      // The entry wants domain-derived env but no domain could be assigned,
      // which means the server has no IP on record. Better to fail the install
      // than to deploy an app that will generate links to the wrong host.
      await prisma.deployment.delete({ where: { id: deployment.id } });
      return res.status(500).json({
        error: 'Could not assign a domain for this app, so it was not installed.',
      });
    }

    if (app.requiresDatabase) {
      // Provision the database, then hand off to a detached wait: the app cannot
      // start until the database is actually running, and blocking this request
      // for the length of a provisioning run is not acceptable.
      const { database, credentials } = await provisionManagedDatabase({
        serverId: server.id,
        userId: req.user!.userId,
        engine: DB_ENGINE_FOR[app.requiresDatabase],
        name: data.name,
      });

      // Recorded now rather than after the deploy succeeds: the database exists
      // and belongs to this app either way, and if the deploy fails the link is
      // what lets a retry find its credentials again.
      await prisma.deployment.update({
        where: { id: deployment.id },
        data: { linkedDatabaseId: database.id },
      });

      deployWhenDatabaseReady({
        deploymentId: deployment.id,
        databaseId: database.id,
        app,
        baseEnv: { ...envVars, ...domainEnv },
        credentials,
        userId: req.user!.userId,
      }).catch((err) => console.error('[Marketplace] deferred deploy failed:', err));
    } else {
      await DeploymentService.triggerImageDeployment(deployment.id, imageRef(app), req.user!.userId);
    }

    createNotification(req.user!.userId, {
      title: `${app.name} is installing`,
      message: `${app.name} is being installed on ${server.name}.`,
      type: 'info',
      category: 'Deployments',
    });

    audit({
      userId: req.user!.userId,
      serverId: server.id,
      action: 'marketplace_install',
      status: 'success',
      message: `Installed ${app.name} (${imageRef(app)}) as "${data.name}"`,
      ipAddress: req.ip,
    });

    res.json({ success: true, deploymentId: deployment.id, name: data.name });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation error', details: error.errors });
    }
    console.error('Marketplace install error:', error);
    res.status(500).json({ error: 'Failed to install app' });
  }
});

// ── POST /:deploymentId/update ─────────────────────────────────────────────────

/**
 * Pull the current build of a marketplace app's image and swap to it.
 *
 * The update itself is the ordinary deploy path - the image reference does not
 * change, only what the tag now resolves to - so almost all the safety here is
 * inherited rather than added:
 *
 * - `triggerImageDeployment` boots the new image as a shadow container, health
 *   checks it, and swaps atomically only on a pass. A broken build therefore
 *   leaves the running container serving, which is the rollback.
 * - Marketplace deploys pass `strictHealthCheck`, so an app that answers with a
 *   503 fails the update instead of reporting success.
 * - `reconcileMarketplaceDeployment` runs first, so an app also picks up any
 *   catalog corrections made since it was installed.
 *
 * What this route adds is the backup, taken before anything is touched, because
 * an upstream image can run irreversible data migrations on first boot and a
 * container-level rollback does not undo those.
 */
router.post('/:deploymentId/update', async (req: AuthRequest, res: Response) => {
  try {
    const deployment = await (prisma.deployment as any).findFirst({
      where: deploymentWhereForUser(req.params.deploymentId, req.user!.userId) as any,
      select: {
        id: true,
        name: true,
        status: true,
        serverId: true,
        userId: true,
        originType: true,
        marketplaceApp: true,
        imageDigest: true,
        linkedDatabaseId: true,
        server: { select: { id: true, name: true, agentVersion: true } },
      },
    });
    if (!deployment) return res.status(404).json({ error: 'App not found' });

    if (deployment.originType !== 'marketplace' || !deployment.marketplaceApp) {
      return res.status(400).json({ error: 'This app was not installed from the marketplace.' });
    }

    const app = getMarketplaceApp(deployment.marketplaceApp);
    if (!app) {
      return res.status(400).json({ error: 'This app is no longer in the catalog, so it cannot be updated.' });
    }

    // Refuse while a deploy is already moving, rather than queueing a second
    // swap behind the first. Two shadow containers for one app would race for
    // the same name and port.
    const staleThreshold = new Date(Date.now() - 15 * 60 * 1000);
    const active = await prisma.serverAction.findFirst({
      where: {
        serverId: deployment.serverId,
        type: { in: ['app_deploy', 'app_pull_deploy'] },
        status: { in: ['pending', 'running'] },
        createdAt: { gte: staleThreshold },
      },
    });
    if (active) {
      return res.status(429).json({ error: 'A deployment is already running on this server. Please wait for it to finish.' });
    }

    // Checked rather than assumed: the button is only rendered when an update
    // exists, but a stale page could post this after someone else updated the
    // app, and pulling for no reason costs a container swap and a restart.
    const status = await getUpdateStatus(deployment);
    const force = req.body?.force === true;
    if (!status.updateAvailable && !force) {
      // The message has to match the actual reason. "Already up to date" is only
      // true for `current`; for the other reasons we do not know, and asserting
      // it anyway would be the same false reassurance this feature exists to
      // remove. `force` is the escape hatch when someone wants to pull the tag
      // fresh regardless.
      const message =
        status.reason === 'no_recorded_digest'
          ? 'Symplax does not know which image this app is running, so it cannot tell whether an update exists. Redeploy once and update checks will work from then on.'
          : status.reason === 'registry_unavailable'
            ? 'Could not reach the image registry to check for a newer build. Please try again shortly.'
            : 'This app is already running the latest build.';
      return res.status(409).json({
        error: message,
        code: status.reason === 'current' ? 'ALREADY_CURRENT' : 'UPDATE_UNKNOWN',
        reason: status.reason,
      });
    }

    // Before anything else. An image can migrate data on first boot, and no
    // amount of container-level rollback undoes a migrated database - which is
    // exactly the case for Ghost, whose posts live in MySQL rather than on the
    // volume. Fire-and-forget on purpose: this hands work to the agent, and the
    // update should not wait on an S3 upload finishing.
    let backupStarted = false;
    try {
      await triggerBackup(deployment.id, false, req.user!.userId);
      backupStarted = true;
    } catch (err) {
      console.error(`[Marketplace] Pre-update backup failed for ${deployment.id}:`, err);
    }

    // An update is the natural moment to also apply catalog fixes, since the
    // app is about to restart anyway.
    try {
      await reconcileMarketplaceDeployment(deployment.id);
    } catch (err) {
      console.error(`[Marketplace] Reconcile before update failed for ${deployment.id}:`, err);
    }

    await DeploymentService.triggerImageDeployment(deployment.id, imageRef(app), req.user!.userId);

    createNotification(req.user!.userId, {
      title: `Updating ${app.name}`,
      message: backupStarted
        ? `A backup was taken first. ${app.name} will keep running on the current version until the new one passes its health check.`
        : `${app.name} is updating. The backup could not be started, so the previous version is the only fallback.`,
      type: 'info',
      category: 'Deployments',
    });

    audit({
      userId: req.user!.userId,
      serverId: deployment.serverId,
      action: 'marketplace_update',
      status: 'success',
      message: `Updated ${app.name} ("${deployment.name}") to the current ${imageRef(app)} build`,
      ipAddress: req.ip,
    });

    res.json({ success: true, backupStarted, deploymentId: deployment.id });
  } catch (error) {
    console.error('Marketplace update error:', error);
    res.status(500).json({ error: 'Failed to start the update' });
  }
});

// ── Mail settings, per installed app ──────────────────────────────────────────
//
// Scoped to a deployment rather than the account, because each app sends as
// itself: a blog and a newsletter tool legitimately want different From
// addresses and often different providers, and a shared credential would mean
// editing one app's sender silently changed every other app's.
//
// Only for entries that declare requiresMail. An app that does not send email
// has nothing to configure, and offering the form anyway would suggest otherwise.

const mailSchema = z.object({
  host: z.string().min(1).max(255),
  port: z.coerce.number().int().min(1).max(65535),
  secure: z.boolean().default(false),
  username: z.string().min(1).max(255),
  password: z.string().min(1).max(1024),
  fromEmail: z.string().email(),
  fromName: z.string().max(120).optional().nullable(),
});

/**
 * Save, plus an optional claim that these exact values just passed a test.
 *
 * Trusted because it cannot be abused into anything: the worst a false claim
 * achieves is a "Tested" label on the caller's own app, and the test it refers
 * to was a real send through their own credentials moments earlier.
 */
const mailSaveSchema = mailSchema.extend({ verified: z.boolean().optional() });

/** The app, its catalog entry, and confirmation that mail applies to it. */
type MailTarget =
  | { ok: true; deployment: { id: string; name: string }; app: MarketplaceApp }
  | { ok: false; status: 400 | 404; message: string };

async function loadMailTarget(req: AuthRequest): Promise<MailTarget> {
  const deployment = await (prisma.deployment as any).findFirst({
    where: deploymentWhereForUser(req.params.deploymentId, req.user!.userId) as any,
    select: { id: true, name: true, originType: true, marketplaceApp: true },
  });
  if (!deployment) return { ok: false, status: 404, message: 'App not found' };

  const app = deployment.marketplaceApp ? getMarketplaceApp(deployment.marketplaceApp) : undefined;
  if (deployment.originType !== 'marketplace' || !app) {
    return { ok: false, status: 400, message: 'This app was not installed from the marketplace.' };
  }
  if (!app.requiresMail) {
    return { ok: false, status: 400, message: `${app.name} does not send email, so there is nothing to configure.` };
  }
  return { ok: true, deployment, app };
}

router.get('/:deploymentId/mail', async (req: AuthRequest, res: Response) => {
  try {
    const target = await loadMailTarget(req);
    if (!target.ok) return res.status(target.status).json({ error: target.message });

    res.json({ credential: await getMailCredentialSummary(target.deployment.id) });
  } catch (error) {
    console.error('Get app mail settings error:', error);
    res.status(500).json({ error: 'Failed to load mail settings' });
  }
});

router.put('/:deploymentId/mail', async (req: AuthRequest, res: Response) => {
  try {
    const target = await loadMailTarget(req);
    if (!target.ok) return res.status(target.status).json({ error: target.message });

    const { verified, ...data } = mailSaveSchema.parse(req.body);
    const credential = await saveMailCredential(target.deployment.id, data, { verified });

    audit({
      userId: req.user!.userId,
      action: 'app_mail_configured',
      status: 'success',
      // Host and sender only. Never the username or password - audit rows get
      // read in support contexts.
      message: `Set SMTP for "${target.deployment.name}": ${data.host} sending as ${data.fromEmail}`,
      ipAddress: req.ip,
    });

    res.json({ success: true, credential });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation error', details: error.errors });
    }
    console.error('Save app mail settings error:', error);
    res.status(500).json({ error: 'Failed to save mail settings' });
  }
});

/**
 * Send a real message through this app's SMTP settings.
 *
 * Takes credentials in the body so the form can be tested before saving, and
 * falls back to the stored ones when the body is empty - the "are these still
 * working" check.
 *
 * Always to the requesting account's own email, never an address from the
 * request. An endpoint that sends caller-supplied content to a caller-supplied
 * recipient through caller-supplied SMTP is an open relay, and an attractive one.
 */
router.post('/:deploymentId/mail/test', async (req: AuthRequest, res: Response) => {
  try {
    const target = await loadMailTarget(req);
    if (!target.ok) return res.status(target.status).json({ error: target.message });

    const hasBody = req.body && Object.keys(req.body).length > 0;
    const creds = hasBody ? mailSchema.parse(req.body) : await getMailCredential(target.deployment.id);
    if (!creds) {
      return res.status(400).json({ error: 'Save the SMTP settings first, then send a test.' });
    }

    const user = await prisma.user.findUnique({
      where: { id: req.user!.userId },
      select: { email: true },
    });
    if (!user?.email) {
      return res.status(400).json({ error: 'Your account has no email address to send a test to.' });
    }

    const result = await testMailCredential(creds, user.email);
    if (result.ok) {
      // Only stamped when the credentials that worked are the saved ones - a
      // successful test of an unsaved form says nothing about what is stored.
      if (!hasBody) await markMailCredentialTested(target.deployment.id);
      return res.json({ ok: true, sentTo: user.email });
    }

    // 200 with ok:false rather than an error status: the request was handled
    // correctly, the customer's mail provider refused, and its own words are the
    // useful part.
    res.json({ ok: false, error: result.error });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation error', details: error.errors });
    }
    console.error('Test app mail settings error:', error);
    res.status(500).json({ error: 'Failed to send the test email' });
  }
});

router.delete('/:deploymentId/mail', async (req: AuthRequest, res: Response) => {
  try {
    const target = await loadMailTarget(req);
    if (!target.ok) return res.status(target.status).json({ error: target.message });

    await deleteMailCredential(target.deployment.id);

    audit({
      userId: req.user!.userId,
      action: 'app_mail_removed',
      status: 'warning',
      // A warning rather than a success: the variables already injected stay in
      // the running container, so the app keeps sending until its next deploy.
      message: `Removed SMTP settings for "${target.deployment.name}". It keeps sending until its next deploy.`,
      ipAddress: req.ip,
    });

    res.json({ success: true });
  } catch (error) {
    console.error('Delete app mail settings error:', error);
    res.status(500).json({ error: 'Failed to remove mail settings' });
  }
});

// ── GET /:deploymentId/keys ───────────────────────────────────────────────────

/**
 * The API keys an app minted for itself.
 *
 * Meilisearch is the case this exists for: it derives a key hierarchy from the
 * master key we generate, and the two a developer actually needs - a search key
 * safe to ship in browser code, and an admin key for indexing - live only inside
 * the running instance. Before this, an install finished with a master key in the
 * Variables tab and a curl command to figure out, and the master key is
 * specifically the one that must never reach a frontend: it can delete every
 * index.
 *
 * Read live rather than stored. These are the app's to rotate, from its own UI or
 * API, so a copy here would be a cache that goes quietly wrong.
 */
router.get('/:deploymentId/keys', async (req: AuthRequest, res: Response) => {
  try {
    const deployment = await (prisma.deployment as any).findFirst({
      where: deploymentWhereForUser(req.params.deploymentId, req.user!.userId) as any,
      select: {
        id: true,
        status: true,
        domain: true,
        sslEnabled: true,
        envVars: true,
        originType: true,
        marketplaceApp: true,
      },
    });
    if (!deployment) return res.status(404).json({ error: 'App not found' });

    const app = deployment.marketplaceApp ? getMarketplaceApp(deployment.marketplaceApp) : undefined;
    if (deployment.originType !== 'marketplace' || !app?.apiKeys) {
      return res.status(400).json({ error: 'This app does not expose API keys.' });
    }
    if (!deployment.domain) {
      return res.status(409).json({ error: 'This app has no domain yet, so it cannot be reached.' });
    }
    if (deployment.status !== 'deployed') {
      return res.status(409).json({ error: 'The app needs to be running before its keys can be read.' });
    }

    // The domain is customer-settable, and this request carries a live
    // credential, so it is validated rather than trusted. An IP literal or an
    // internal name here would turn this endpoint into an SSRF against whatever
    // the API server can reach - a cloud metadata service being the obvious
    // prize. Only a dotted public hostname is accepted.
    const host = deployment.domain.trim().toLowerCase();
    const looksInternal =
      /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ||
      host.includes(':') ||
      !host.includes('.') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host === 'localhost' ||
      host.startsWith('127.') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.');
    if (looksInternal) {
      console.warn(`[Marketplace] Refusing key fetch for suspicious host: ${host}`);
      return res.status(400).json({ error: 'This app\'s domain cannot be reached safely.' });
    }

    const env = decryptEnvVars((deployment.envVars as Record<string, string>) || {});
    const token = env[app.apiKeys.authEnv];
    if (!token) {
      return res.status(409).json({
        error: `${app.apiKeys.authEnv} is missing from this app's variables, so its keys cannot be read.`,
      });
    }

    const scheme = deployment.sslEnabled || host.endsWith('.symplax.app') ? 'https' : 'http';
    const url = `${scheme}://${host}${app.apiKeys.path}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const upstream = await fetch(url, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: controller.signal,
        // Not followed on purpose: a redirect is the other half of the SSRF
        // above, and would forward this credential to wherever it points.
        redirect: 'manual',
      });

      if (!upstream.ok) {
        console.warn(`[Marketplace] Key fetch for ${deployment.id} returned ${upstream.status}`);
        return res.status(502).json({
          error: `The app answered with ${upstream.status} when asked for its keys.`,
        });
      }

      const body = (await upstream.json()) as {
        results?: { name?: string | null; description?: string | null; key?: string; actions?: string[] }[];
      };

      const keys = (body.results ?? [])
        .filter((k) => typeof k.key === 'string' && k.key)
        .map((k) => ({
          name: k.name || k.description || 'Unnamed key',
          key: k.key as string,
          actions: k.actions ?? [],
          // Which of these is safe in a browser. Derived from the app's own
          // declared actions rather than the key's name, since a name is a label
          // a customer can rename and the actions are the actual permission.
          safeForBrowser:
            Array.isArray(k.actions) && k.actions.length > 0 && k.actions.every((a) => a === 'search'),
        }));

      res.json({ keys });
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    console.error('Marketplace keys error:', error);
    res.status(502).json({ error: 'Could not reach the app to read its keys.' });
  }
});

export default router;
