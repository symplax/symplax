import { Router } from 'express';
import { workersFor } from '../lib/workers';
import { redirectsFor, dnsRecordName, ALIAS_MIN_AGENT_VERSION } from '../lib/domain-alias';
import { trafficFor, serverRunsBackgroundApps, BACKGROUND_UNAVAILABLE } from '../lib/background-app';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { z } from 'zod';
import crypto from 'crypto';
import { SERVER_PUBLIC_SELECT, stripDeploymentSecrets } from '../lib/server-sanitize';
import { prisma } from '../lib/prisma';
import { mergeLinkedDatabases, cleansAwsRegistry } from '../lib/app-cleanup';
import { publicResolve4, domainBlockers, servesHttps } from '../services/ssl-retry.service';
import { checkDomain, normaliseDomain, isValidDomain, classifyPointing } from '../lib/domain-check';
import { rollbackImport } from '../services/import-rollback.service';
import { deployWhenDatabasesReady } from '../services/import-deploy.service';
import { authenticate, AuthRequest } from '../middleware/auth';
import { createNotification } from '../lib/notify';
import { DeploymentService } from '../services/deployment.service';
import { getIO } from '../lib/socket';
import { DeploymentEventEmitter } from '../services/deployment.events';
import { getMarketplaceApp, mailEnvKeys, MIN_AGENT_VERSION_IMAGE_DEPLOY, meetsMinimumVersion } from '../lib/marketplace-catalog';
import { parseImageRef, InvalidImageRefError } from '../lib/image-ref';
import { planFromCompose, applyDatabaseCredentials, ComposeUnsupportedError, type ResolvedDatabase } from '../lib/compose-plan';
import { provisionManagedDatabase } from '../services/database-provision.service';
import { INTERNAL_PORTS } from '../lib/db-engines';
import { getUpdateStatus } from '../services/registry.service';
import { reconcileMarketplaceDeployment } from '../services/marketplace-sync.service';
import { awsService } from '../services/aws.service';
import { checkPlanLimit } from '../middleware/premium.middleware';
import { assertDeploymentServerNotLocked } from '../middleware/locked-server.middleware';
import { GitHubService } from '../services/github.service';
import { webhookUrlFor } from '../services/webhook-health.service';
import { GitHubAppService } from '../services/github-app.service';
import { encryptEnvVars, decryptEnvVars, maskEnvVars, decrypt } from '../services/encryption.service';
import { audit } from '../lib/audit';
import { ENV_MASK, resolveSubmittedEnvVars } from '../lib/env-mask';
import { isTeamMember, deploymentWhereForDeveloper, deploymentWhereForUser, serverWhereForDeveloper, serverAccessOr, DEVELOPER_ROLES, mayViewSecretsOnServer, databaseWhereForDeveloper } from '../lib/team-access';
import { normalizeRootPath } from '../lib/root-path';
import { linkBlocker, linkEnvFor } from '../lib/db-connection';
import { currentApiKey } from '../lib/request-context';
import { cacheGet, cacheSet } from '../lib/cache';
import { backupBucketFor, backupUploadUrl, backupDownloadUrl, backupRestoreUrl, deleteBackupObject, assertRestorableOn } from '../lib/backup-store';
import { runtimeEnvVars } from '../lib/runtime-env';
import { cleanBranch } from '../lib/app-settings';
import { restartContainerName } from '../lib/app-container';

const router = Router();

// All routes require authentication
router.use(authenticate);

// ── Global builder concurrency limit ────────────────────────────────────────
// The builder EC2 is a shared resource. Cap how many Docker builds can run
// simultaneously to prevent CPU/memory contention.
// Reads MAX_CONCURRENT_BUILDS from env (default: 3).
const MAX_CONCURRENT_BUILDS = parseInt(process.env.MAX_CONCURRENT_BUILDS || '3', 10);
const BUILD_STALE_MS = 15 * 60 * 1000; // 15 min - same as per-server guard

async function getActiveBuildCount(): Promise<number> {
  const staleThreshold = new Date(Date.now() - BUILD_STALE_MS);
  return prisma.serverAction.count({
    where: {
      type: { in: ['app_deploy', 'app_pull_deploy'] },
      status: { in: ['pending', 'running'] },
      createdAt: { gte: staleThreshold },
    },
  });
}

async function builderAtCapacity(): Promise<boolean> {
  const count = await getActiveBuildCount();
  return count >= MAX_CONCURRENT_BUILDS;
}

const createDeploymentSchema = z.object({
  name: z.string().min(1),
  gitUrl: z.string().min(1),
  branch: z.string().optional().default('main'),
  serverId: z.string(),
  // Strict hostname - rejects shell metacharacters (/, ;, $, quotes, spaces) that
  // would otherwise be interpolated into nginx/sed/certbot shell commands on the agent.
  domain: z.union([
    z.string().regex(/^(?=.{1,253}$)([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$/i, 'Invalid domain'),
    z.literal(''),
  ]).optional(),
  // Normalised on the way in so a leading './' never reaches GitHub's contents
  // API, which 404s it and costs the app its detected framework. See
  // lib/root-path.ts.
  rootPath: z.string().transform(normalizeRootPath).optional(),
  port: z.number().int().min(1).max(65535).optional().default(3000),
  publicPort: z
    .number()
    .int()
    .min(1)
    .max(65535)
    .optional()
    .refine((p) => p !== 80, {
      message: 'Port 80 is reserved for Nginx (Symplax Gateway). Use a domain or a different port.',
    }),
  envVars: z.record(z.string()).optional(),
  healthCheckPath: z.string().optional().default('/'),
  healthCheckStatus: z.number().int().optional().default(200),
  releaseCommand: z.string().optional(),
  framework: z.string().max(40).optional(),
  // Variables the build needs as well as the running app. Names only, the
  // values come from envVars. Before this was in the schema, zod stripped it
  // and an API caller got back [] with no hint why.
  buildTimeKeys: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'Not a variable name')).optional(),
  // Link a database at creation, so the first build already has its address.
  // Linking afterwards raced the build this route starts: the release command
  // ran without DATABASE_URL and the first deploy failed for no visible reason.
  databaseId: z.string().optional(),
  // An app that serves no website: a bot, a queue consumer. No port, no
  // domain, and healthy means it keeps running. See lib/background-app.ts.
  background: z.boolean().optional(),
});

// Get all deployments for user
router.get('/', async (req: AuthRequest, res) => {
  try {
    const userId = req.user!.userId;
    const teamId = (req.headers['x-team-id'] as string) || null;
    if (teamId && !(await isTeamMember(userId, teamId))) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const serverFilter = teamId
      ? { teamId }
      : { userId, teamId: null };

    const deployments = await prisma.deployment.findMany({
      // Rows mid-removal are hidden everywhere rather than filtered per page.
      // The row survives until the server confirms the container is gone, which
      // is what stops a failed cleanup orphaning it, but it is not something
      // the user should watch: they have already deleted it. Filtering here
      // covers every caller, including the apps page reloading right after a
      // delete on the management page, which was pulling the row straight back.
      //
      // A removal that genuinely fails is moved to 'error' by the stuck-action
      // sweeper, so it reappears, which is the one case worth seeing.
      where: { server: serverFilter, status: { not: 'deleting' } },
      include: {
        server: { select: { id: true, name: true, ipAddress: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    res.json({ deployments: deployments.map((d) => stripDeploymentSecrets(d)) });
  } catch (error) {
    console.error('Get deployments error:', error);
    res.status(500).json({ error: 'Failed to fetch deployments' });
  }
});

// Get single deployment
router.get('/:id', async (req: AuthRequest, res) => {
  try {
    const deployment = await prisma.deployment.findFirst({
      where: deploymentWhereForUser(req.params.id, req.user!.userId) as any,
      include: {
        // Never `server: true`: this response is serialised whole, and the full
        // row carries the server's password, private key and agent secret.
        server: { select: SERVER_PUBLIC_SELECT },
        history: {
          orderBy: { createdAt: 'desc' },
          take: 20,
        },
      },
    });

    if (!deployment) {
      return res.status(404).json({ error: 'Deployment not found' });
    }

    // Fetch logs and execution diagnostics from the active execution
    let logs: any[] = [];
    let healthCheckResult: any = null;
    let runtimeLogs: any = null;
    let failureInsight: any = null;
    const execId = deployment.activeExecutionId;
    if (execId) {
      const dbExec = await prisma.deploymentExecution.findUnique({
        where: { id: execId },
        select: { healthCheckResult: true, runtimeLogs: true, failureInsight: true },
      });
      healthCheckResult = dbExec?.healthCheckResult ?? null;
      runtimeLogs = dbExec?.runtimeLogs ?? null;
      failureInsight = dbExec?.failureInsight ?? null;

      // The newest lines, shown oldest first. Taking the first 500 cut a long
      // build off in the middle, so the page never showed how it ended.
      logs = (await prisma.deploymentLog.findMany({
        where: { executionId: execId },
        orderBy: [{ timestamp: 'desc' }, { id: 'desc' }],
        take: 2000,
      })).reverse();
    }

    // Mask env var values - send keys only, values as bullets
    const rawVars = (deployment.envVars as Record<string, string>) || {};
    // Owners and admins see the deploy hook secret and can mint a new one;
    // everyone else with access to the app gets null and this flag, so the CI/CD
    // tab can say why instead of offering a button that would be refused.
    const viewerCanSeeSecrets = await mayViewSecretsOnServer(req.user!.userId, deployment.serverId);
    const maskedDeployment = {
      ...stripDeploymentSecrets({
        ...deployment,
        envVars: maskEnvVars(rawVars),
      }, viewerCanSeeSecrets),
      viewerCanSeeSecrets,
    };

    // Which env keys must not simply be deleted. Computed here rather than
    // duplicated client-side: the catalog lives on the server, and a second copy
    // of "which of these is a secret" would drift the moment an entry changed.
    const catalogEntry =
      (deployment as any).originType === 'marketplace' && (deployment as any).marketplaceApp
        ? getMarketplaceApp((deployment as any).marketplaceApp)
        : undefined;

    // Two different kinds of "do not just delete this", with different
    // consequences, so the UI can say which.
    //
    // A generated secret is unrecoverable: nothing holds a copy we can restore
    // from. A database credential is recoverable - it is on the Databases page -
    // but reconciliation cannot put it back, because it was injected from the
    // provisioned database and nothing records the link between the two. Either
    // way, deleting one silently breaks the app.
    const protectedEnv: { key: string; kind: 'secret' | 'database' | 'mail' }[] = [
      ...(catalogEntry?.generatedSecrets ?? []).map((key) => ({ key, kind: 'secret' as const })),
      ...(catalogEntry?.requiresDatabase
        ? Object.values(catalogEntry.dbEnvMapping ?? {})
            .filter((key): key is string => Boolean(key))
            .map((key) => ({ key, kind: 'database' as const }))
        : []),
      // A third kind, and the only one that is genuinely read-only rather than
      // merely dangerous to delete. The other two are the user's to edit if they
      // insist; these are overwritten from their saved SMTP settings on every
      // deploy, so a hand edit here would be silently reverted - better to say
      // so than to let someone change a value that cannot stick.
      ...(catalogEntry?.requiresMail ? mailEnvKeys(catalogEntry).map((key) => ({ key, kind: 'mail' as const })) : []),
    ];

    // Whether this app keeps some of its data in a managed database as well as
    // in its volume. Ghost is the case that matters: uploads and themes live on
    // the volume, but the posts themselves are in MySQL, and the two are backed
    // up by different systems that know nothing about each other. Backing up
    // "the app" therefore saves half the site, which is worth saying out loud
    // rather than leaving someone to discover during a restore.
    const managedDatabaseEngine = catalogEntry?.requiresDatabase ?? null;

    // Where this app's own admin area lives, when it is not at the root. The
    // catalog knew this all along and nothing ever surfaced it, so the only link
    // on the page went to the public site - fine for Uptime Kuma, whose root
    // *is* the admin, and useless for Ghost, where the root is the blog and the
    // thing you actually came to use is at /ghost/.
    const adminPath = catalogEntry?.adminPath ?? null;

    // Whether this app sends email, so its page can offer the SMTP form. Only
    // entries that declare it get one: an app with nothing to send has nothing
    // to configure, and showing the form anyway would imply otherwise.
    const requiresMail = catalogEntry?.requiresMail ?? false;

    // Whether this app mints its own API keys, so its page can offer to read
    // them. A boolean rather than the config: the path and auth env are the
    // server's business, and the client only needs to know whether to show the
    // card.
    const hasApiKeys = Boolean(catalogEntry?.apiKeys);

    // The actual database, now that the app records which one is its own. Named
    // so the UI can link to it rather than describing it vaguely: "its records
    // are in a database somewhere" is much less useful than a name you can click.
    const linkedDatabase = (deployment as any).linkedDatabaseId
      ? await prisma.database.findUnique({
          where: { id: (deployment as any).linkedDatabaseId },
          select: { id: true, name: true, engine: true, version: true, status: true },
        })
      : null;

    // Whether a newer build of this app's image exists. Cached daily per catalog
    // entry, so this is a comparison of two strings here rather than a network
    // call - see registry.service.ts on why it cannot be a tag comparison.
    const updateStatus = await getUpdateStatus(deployment as any);

    res.json({
      deployment: maskedDeployment,
      logs,
      history: deployment.history || [],
      activeExecutionId: execId,
      healthCheckResult,
      runtimeLogs,
      failureInsight,
      protectedEnv,
      managedDatabaseEngine,
      adminPath,
      requiresMail,
      hasApiKeys,
      linkedDatabase,
      updateStatus,
    });
  } catch (error) {
    console.error('Get deployment error:', error);
    res.status(500).json({ error: 'Failed to fetch deployment' });
  }
});

// Environment variable values, for the edit panel.
//
// Owners and admins get every value, as they always have. A developer gets the
// names with every value masked, and reads one at a time through
// POST /:id/env-vars/reveal, which is recorded. Viewers do not reach this at all:
// the lookup below is DEVELOPER and up.
router.get('/:id/env-vars', async (req: AuthRequest, res) => {
  try {
    const deployment = await prisma.deployment.findFirst({
      where: deploymentWhereForDeveloper(req.params.id, req.user!.userId) as any,
      select: { envVars: true, serverId: true },
    });
    if (!deployment) return res.status(404).json({ error: 'Deployment not found' });
    const stored = (deployment.envVars as Record<string, string>) || {};
    if (await mayViewSecretsOnServer(req.user!.userId, deployment.serverId)) {
      return res.json({ envVars: decryptEnvVars(stored), masked: false });
    }
    res.json({ envVars: maskEnvVars(stored), masked: true });
  } catch (error) {
    console.error('Reveal env vars error:', error);
    res.status(500).json({ error: 'Failed to retrieve env vars' });
  }
});

// One value at a time, and never without a record. The audit row is written before
// the value is returned and a failure to write it refuses the request, so there is
// no reveal that did not leave a trace. The row names the variable and never holds
// its value. Capped per person, since a loop over every key is the same bulk read
// the masking exists to prevent, only slower.
const envRevealLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: AuthRequest) => req.user?.userId || ipKeyGenerator(req.ip || 'unknown'),
  message: { error: 'Too many reveals. Try again in a few minutes.' },
});

router.post('/:id/env-vars/reveal', envRevealLimiter, async (req: AuthRequest, res) => {
  try {
    const key = typeof req.body?.key === 'string' ? req.body.key : '';
    const deployment = await prisma.deployment.findFirst({
      where: deploymentWhereForDeveloper(req.params.id, req.user!.userId) as any,
      select: { name: true, envVars: true, serverId: true },
    });
    if (!deployment) return res.status(404).json({ error: 'Deployment not found' });
    const stored = (deployment.envVars as Record<string, string>) || {};
    if (!key || !Object.prototype.hasOwnProperty.call(stored, key)) {
      return res.status(404).json({ error: 'Variable not found' });
    }
    try {
      await (prisma as any).auditLog.create({
        data: {
          userId: req.user!.userId,
          action: 'env_var_revealed',
          status: 'warning',
          message: `Revealed ${key} on "${deployment.name}"`,
          ipAddress: req.ip ?? null,
          serverId: deployment.serverId,
        },
      });
    } catch (auditError) {
      console.error('[Audit] Could not record an env var reveal, so it was refused:', auditError);
      return res.status(503).json({ error: 'The reveal could not be recorded, so it was not performed. Try again.' });
    }
    res.json({ key, value: decryptEnvVars({ [key]: stored[key] })[key] });
  } catch (error) {
    console.error('Reveal env var error:', error);
    res.status(500).json({ error: 'Failed to reveal the variable' });
  }
});

// Create deployment
// Where a custom domain points, asked while it is typed into the new-app form,
// before anything is saved. Never blocks: see lib/domain-check.ts.
const domainCheckLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: AuthRequest) => req.user?.userId || ipKeyGenerator(req.ip || 'unknown'),
  message: { error: 'Too many domain checks. Try again in a minute.' },
});

router.post('/check-domain', domainCheckLimiter, async (req: AuthRequest, res) => {
  try {
    const domain = normaliseDomain(String(req.body?.domain ?? ''));
    const serverId = String(req.body?.serverId ?? '');
    if (!isValidDomain(domain)) return res.status(400).json({ error: 'Enter a valid domain, for example api.myapp.com' });
    const zone = `.${process.env.APP_DOMAIN || 'symplax.app'}`;
    if (domain.endsWith(zone)) return res.json({ domain, pointing: 'ours' });

    // Only a server this person may deploy to: its address is otherwise not theirs to see.
    const server = await prisma.server.findFirst({
      where: serverWhereForDeveloper(serverId, req.user!.userId) as any,
      select: { ipAddress: true },
    });
    if (!server?.ipAddress) return res.status(404).json({ error: 'Server not found' });

    res.json(await checkDomain(domain, server.ipAddress));
  } catch (error) {
    console.error('Domain check error:', error);
    res.status(500).json({ error: 'Could not check the domain' });
  }
});

router.post('/', checkPlanLimit('maxContainers'), async (req: AuthRequest, res) => {
  try {
    const data = createDeploymentSchema.parse(req.body);

    // Verify user can deploy to this server (owner or team DEVELOPER+)
    const server = await prisma.server.findFirst({
      where: {
        id: data.serverId,
        OR: serverAccessOr(req.user!.userId, DEVELOPER_ROLES),
      },
    });

    if (!server) {
      return res.status(404).json({ error: 'Server not found' });
    }

    if (data.background) {
      if (data.domain) {
        return res.status(400).json({ error: 'A background app serves no website, so it cannot have a domain.' });
      }
      if (!serverRunsBackgroundApps(server.agentVersion)) {
        return res.status(409).json({ error: BACKGROUND_UNAVAILABLE, code: 'BACKGROUND_UNAVAILABLE' });
      }
    }

    // --- RAM GUARD (Build Queue) ---
    // Prevent concurrent builds on the same server (1GB RAM constraint)
    // Ignore actions older than 15 minutes , they are considered stale/orphaned
    const staleThreshold = new Date(Date.now() - 15 * 60 * 1000);
    const activeBuild = await prisma.serverAction.findFirst({
      where: {
        serverId: data.serverId,
        type: { in: ['app_deploy', 'app_pull_deploy'] },
        status: { in: ['pending', 'running'] },
        createdAt: { gte: staleThreshold },
      },
    });

    if (activeBuild) {
      return res.status(429).json({
        error:
          'A build is already in progress on this server. Please wait for it to complete to ensure system stability.',
      });
    }

    // --- GLOBAL BUILDER CAPACITY GUARD ---
    if (await builderAtCapacity()) {
      return res.status(429).json({
        error: 'The build queue is currently full. Please try again in a moment.',
        code: 'BUILDER_AT_CAPACITY',
      });
    }

    const { databaseId, buildTimeKeys, ...fields } = data;
    // Linking puts the database's password into the app, which is what
    // databases:write guards on the link route. A key with only apps:write
    // must not get the same thing through here.
    const key = currentApiKey();
    if (databaseId && key && !key.scopes.includes('databases:write')) {
      return res.status(403).json({ error: 'This API key needs the databases:write scope to link a database.', code: 'MISSING_SCOPE' });
    }
    const database = databaseId
      ? await prisma.database.findFirst({
          where: databaseWhereForDeveloper(databaseId, req.user!.userId),
          include: { server: { select: { ipAddress: true } } },
        })
      : null;
    if (databaseId && !database) {
      return res.status(404).json({ error: 'Database not found' });
    }
    const blocked = database ? linkBlocker(database, data.serverId) : null;
    if (blocked) return res.status(409).json({ error: blocked });

    // --- SMART DEFAULTS (Zero-Config Hardening) ---
    const envVars = (data.envVars as Record<string, string>) || {};

    // Same variable and value as linking it from the database page. The link
    // wins over a value passed in envVars, as it does there.
    if (database) {
      const { envKey, connStr } = linkEnvFor(database, data.serverId);
      envVars[envKey] = connStr;
    }

    // 1. Force HOST=0.0.0.0 for container bridge reachability
    if (!envVars.HOST) {
      envVars.HOST = '0.0.0.0';
    }

    // 2. Determine Final Port
    // Priority: User Explicit PORT Env > User Dashboard Port Field > Default 3000
    // A background app has none, and is not handed a PORT it would never use.
    let finalPort: number | null = data.port || 3000;
    if (data.background) {
      finalPort = null;
    } else {
      if (envVars.PORT) {
        const parsed = parseInt(envVars.PORT);
        if (!isNaN(parsed)) {
          finalPort = parsed;
        }
      }
      // 3. Ensure they are synced
      envVars.PORT = String(finalPort);
    }

    const deployment = await (prisma.deployment as any).create({
      data: {
        ...fields,
        port: finalPort,
        rootPath: data.rootPath,
        envVars: encryptEnvVars(envVars),
        ...(buildTimeKeys ? { buildTimeKeys: [...new Set(buildTimeKeys)] } : {}),
        ...(database ? { linkedDatabaseId: database.id } : {}),
        userId: req.user!.userId,
        status: 'pending',
      },
    });

    if (database) {
      await (prisma as any).deploymentDatabaseLink.create({
        data: { deploymentId: deployment.id, databaseId: database.id },
      });
    }

    // A database created moments ago is often still starting. Building now
    // would run the release command against nothing, so wait for it the way
    // an import waits for the databases it creates.
    if (database && database.status !== 'running') {
      deployWhenDatabasesReady({
        deploymentId: deployment.id,
        name: data.name,
        databaseIds: [database.id],
        userId: req.user!.userId,
        buildEnv: () => envVars,
        engines: [database.engine],
      }).catch((err) => console.error('[Deploy] waiting for database failed:', err));
    } else {
      try {
        await DeploymentService.triggerDeployment(deployment.id);
      } catch (deployErr: any) {
        // The app row exists (created above) and triggerDeployment's own catch
        // has already marked it FAILED with a failure insight - a confirmed
        // missing branch, an unreachable repo, and the like. Report that as a
        // created-but-failed app, not a 500: the preparation threw for an
        // actionable reason the user can fix (set a real branch, then redeploy
        // the same app), and a 500 instead left the app orphaned AND tempted
        // the caller - the CLI, the dashboard, the MCP tool - to retry the
        // create, which made a duplicate app.
        const raw: string = deployErr?.message || '';
        const safeMsg = raw
          .replace(/arn:aws:[^\s,)"]*/gi, '[resource]')
          .replace(/\b\d{12}\b/g, '***');
        createNotification(req.user!.userId, {
          title: 'First deploy failed',
          message: `${data.name} was created on ${server.name}, but its first deploy failed. ${safeMsg || 'Fix the issue, then redeploy.'}`,
          type: 'error',
          category: 'Deployments',
        });
        audit({ userId: req.user!.userId, action: 'deploy_created', status: 'success', message: `App "${data.name}" created on ${server.name}; first deploy failed: ${safeMsg}`, ipAddress: req.ip, serverId: server.id });
        return res.status(201).json({
          message: 'App created, but its first deploy failed. Fix the issue and redeploy.',
          deployment: { ...stripDeploymentSecrets(deployment), status: 'failed' },
          deployError: safeMsg || 'The first deploy failed.',
        });
      }
    }

    createNotification(req.user!.userId, {
      title: 'Deployment queued',
      message: `${data.name} has been queued for deployment on ${server.name}`,
      type: 'info',
      category: 'Deployments',
    });

    audit({ userId: req.user!.userId, action: 'deploy_created', status: 'success', message: `App "${data.name}" queued for deployment on ${server.name}`, ipAddress: req.ip, serverId: server.id });

    res.status(201).json({
      message: 'Deployment created successfully',
      deployment: stripDeploymentSecrets(deployment),
    });

    // Auto-register GitHub webhook if the gitUrl is a GitHub repo and user has
    // a token - fire-and-forget, after the response. The build was already
    // triggered above and starts logging immediately; awaiting this GitHub
    // API round-trip before responding was adding its latency on top of the
    // deploy button's loading state, making the logs page's elapsed timer
    // look inflated by however long webhook setup took.
    const githubMatch = data.gitUrl.match(/github\.com[:/](.+?)\/(.+?)(?:\.git)?$/);
    if (githubMatch && process.env.APP_URL) {
      (async () => {
        try {
          const user = await (prisma.user as any).findUnique({ where: { id: req.user!.userId } });
          const [, owner, repo] = githubMatch;
          const resolved = await GitHubAppService.getTokenForRepo(req.user!.userId, owner, repo, user?.githubAccessToken);
          if (resolved) {
            const secret = crypto.randomBytes(32).toString('hex');
            const hook = await GitHubService.setupWebhook(resolved.token, owner, repo, webhookUrlFor(deployment.id), secret);
            await (prisma.deployment as any).update({
              where: { id: deployment.id },
              data: { autoDeploy: true, webhookSecret: secret, webhookId: hook.id, webhookState: 'ok', webhookProblem: null, webhookCheckedAt: new Date() },
            });
          } else {
            await (prisma.deployment as any).update({
              where: { id: deployment.id },
              data: { webhookState: 'no_access', webhookProblem: 'Symplax cannot reach this repository on GitHub, so pushes do not deploy it. Check that GitHub is connected and has access to it, then turn auto-deploy off and on.', webhookCheckedAt: new Date() },
            });
          }
        } catch (err: any) {
          // Best-effort, so the deploy is not failed by it. It used to be thrown
          // away, leaving auto-deploy "on" with no hook; the 6-hourly check in
          // webhook-health.service retries it and says if it cannot.
          console.warn(`[Webhooks] Could not make the auto-deploy hook of ${deployment.id}: ${err?.status ?? ''} ${err?.message ?? err}`);
        }
      })();
    }
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation error', details: error.errors });
    }
    console.error('Create deployment error:', error);
    // triggerDeployment can fail for reasons the user can actually act on
    // (e.g. an unreachable/invalid repo URL) - surfacing only a generic
    // message here meant every failure looked identical from the UI with no
    // clue what to fix. Strip AWS ARNs/account IDs the same way the
    // deployment's own log entry does, since this message reaches the client.
    const rawMsg: string = error?.message || '';
    const safeMsg = rawMsg
      .replace(/arn:aws:[^\s,)"]*/gi, '[resource]')
      .replace(/\b\d{12}\b/g, '***');
    res.status(500).json({ error: safeMsg || 'Failed to create deployment' });
  }
});


// ── POST /image ──────────────────────────────────────────────────────────────
// Deploy a prebuilt image the user names, rather than one Symplax built from a
// repository or curated in the marketplace.
//
// Separate from POST / rather than a flag on it, because almost nothing the git
// path does applies: there is no repository to clone, no build to queue, no
// framework to detect, no webhook to register, and no branch or root path to
// mean anything. What is left is the marketplace install with the catalog's
// answers replaced by the user's, so this route is deliberately shaped like
// that one instead.
const createImageDeploymentSchema = z.object({
  name: z.string().min(1),
  serverId: z.string(),
  image: z.string().min(1),
  // Optional: left out, the agent reads the image's EXPOSE after pulling it and
  // reports back the port it used. A catalog entry knows its port because
  // someone measured it, and nothing can know that up front for an arbitrary
  // image, so the choice is between asking the image and guessing. Defaulting
  // to 3000 was the guess, and it failed nginx on the health check while
  // looking like Symplax was broken.
  port: z.number().int().min(1).max(65535).optional(),
  envVars: z.record(z.string()).optional(),
  volumes: z.any().optional(),
  domain: z
    .union([
      z.string().regex(/^(?=.{1,253}$)([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$/i, 'Invalid domain'),
      z.literal(''),
    ])
    .optional(),
  // Both optional, and both null by default, which the agent reads as a
  // TCP-only check. See the comment at the create call below.
  healthCheckPath: z.string().optional(),
  healthCheckStatus: z.number().int().min(100).max(599).optional(),
  // A bot or worker image: no port, no domain. See lib/background-app.ts.
  background: z.boolean().optional(),
});

// ── POST /compose/preview ────────────────────────────────────────────────────
// Read a compose file out of a repo and say what Symplax would do with it,
// without creating anything.
//
// A preview rather than straight to deploy, because the translation is lossy by
// nature: a compose file can name things Symplax maps differently, ignores, or
// cannot do at all. Showing that before anything exists is the difference
// between "here is what will happen" and a user discovering in production that
// their worker was silently dropped.
const composePreviewSchema = z.object({
  gitUrl: z.string().min(1),
  rootPath: z.string().transform(normalizeRootPath).optional(),
});

/** Both spellings, in the order Docker itself looks for them. */
const COMPOSE_FILENAMES = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml'];

async function readComposeFile(
  userId: string,
  gitUrl: string,
  rootPath?: string
): Promise<{ path: string; source: string } | null> {
  const match = gitUrl.match(/github\.com[:/](.+?)\/(.+?)(?:\.git)?$/);
  // Reading a compose file needs GitHub's API, so a GitLab or Bitbucket URL
  // cannot be read at all. Returning null reported that as "no compose file in
  // that repository", which is a confident false statement about code we never
  // looked at. Thrown instead, so the step says what is actually wrong.
  //
  // Only the import is GitHub-only. A normal repo deploy clones the URL
  // directly and works with any host, which is exactly why this needs saying
  // rather than implying the repository is at fault.
  if (!match) {
    const err: any = new Error(
      'Compose import can only read GitHub repositories. Deploy this one with the "Git repository" source, then add its databases from the Databases page.'
    );
    err.code = 'COMPOSE_HOST_UNSUPPORTED';
    throw err;
  }
  const [, owner, repo] = match;

  const user = await (prisma.user as any).findUnique({ where: { id: userId } });
  const resolved = await GitHubAppService.getTokenForRepo(userId, owner, repo, user?.githubAccessToken);
  const token = resolved?.token ?? (user?.githubAccessToken ? decrypt(user.githubAccessToken) : undefined);

  const base = rootPath ? `${rootPath}/` : '';
  for (const name of COMPOSE_FILENAMES) {
    const path = `${base}${name}`;
    // Only a genuine 404 continues to the next filename. Anything else - a rate
    // limit, a revoked installation, GitHub being down - is reported as itself
    // rather than as "your repository has no compose file", which would be a
    // confident false statement about the user's code.
    const source = await GitHubService.getFileText(token, owner, repo, path);
    if (source) return { path, source };
  }
  return null;
}

/**
 * The language the preview should draw, matching what the deploy will detect.
 *
 * The preview used to show a generic Docker glyph because detection cost twelve
 * REST calls and could not be spent on a field that re-runs as you type. It now
 * costs nothing for a public repo (raw.githubusercontent) and one listing for a
 * private one, so the preview can promise the icon the app will actually get
 * instead of one that changes the moment it deploys.
 *
 * Cached per repo and folder: the preview re-runs on every edit, and the answer
 * does not change between keystrokes.
 *
 * Never throws. An icon is the least important thing on this screen.
 */
async function frameworkForPreview(
  userId: string,
  gitUrl: string,
  rootPath?: string
): Promise<string | null> {
  const match = gitUrl.match(/github\.com[:/](.+?)\/(.+?)(?:\.git)?$/);
  if (!match) return null;
  const key = `compose-framework:${match[1]}/${match[2]}:${rootPath || ''}`;
  try {
    const cached = await cacheGet<string>(key);
    if (cached) return cached === '-' ? null : cached;

    const user = await (prisma.user as any).findUnique({ where: { id: userId } });
    const resolved = await GitHubAppService.getTokenForRepo(userId, match[1]!, match[2]!, user?.githubAccessToken);
    const token = resolved?.token ?? (user?.githubAccessToken ? decrypt(user.githubAccessToken) : undefined);

    const framework = await GitHubService.detectFramework(token, match[1]!, match[2]!, rootPath);
    // "-" stands in for a miss, so a repo with no recognisable language is not
    // re-probed on every keystroke.
    await cacheSet(key, framework ?? '-', 600);
    return framework;
  } catch {
    return null;
  }
}

router.post('/compose/preview', async (req: AuthRequest, res) => {
  try {
    const data = composePreviewSchema.parse(req.body);
    const found = await readComposeFile(req.user!.userId, data.gitUrl, data.rootPath);

    if (!found) {
      // Look through the rest of the repository, but only with a token.
      //
      // Listing a tree needs the REST API, which raw.githubusercontent cannot
      // stand in for - it serves files, not listings. Anonymously that is 60
      // requests an hour shared across everyone behind one IP, and spending it
      // to save someone typing a folder name is a bad trade whose failure is
      // more confusing than the typing it avoids. With an installation token
      // it is one call out of 5,000 and plainly worth it.
      const match = data.gitUrl.match(/github\.com[:/](.+?)\/(.+?)(?:\.git)?$/);
      let candidates: import('../services/github.service').ComposeFolder[] = [];
      /** Set when the folder scan could not run, so the UI can say why. */
      let scanFailure: string | null = null;
      if (match) {
        const user = await (prisma.user as any).findUnique({ where: { id: req.user!.userId } });
        const resolved = await GitHubAppService.getTokenForRepo(
          req.user!.userId, match[1], match[2], user?.githubAccessToken
        );
        const token = resolved?.token ?? (user?.githubAccessToken ? decrypt(user.githubAccessToken) : undefined);
        // Runs with or without a token now. One Git Trees call answers "where
        // are the compose files" for the whole repository, and turning the
        // dead end into a list of folders to click is worth one request out of
        // sixty for the users who have no token at all.
        try {
          candidates = await GitHubService.findComposeFolders(token, match[1], match[2]);
        } catch (scanErr: any) {
          // The scan is an enhancement, so it never fails the preview. But the
          // reason is carried through: an empty list that means "rate limited"
          // and one that means "no compose files anywhere" look identical, and
          // the user is left staring at a field with no dropdown.
          scanFailure =
            scanErr?.status === 403
              ? 'Could not list this repository right now, GitHub is rate limiting anonymous requests. Type the folder path, or connect GitHub for the full list.'
              : 'Could not list this repository, so there are no folders to pick from. Type the folder path instead.';
        }
        {

          // Exactly one in the whole repository is not a choice, it is the
          // answer, so use it rather than asking.
          if (candidates.length === 1 && !data.rootPath) {
            const only = await readComposeFile(req.user!.userId, data.gitUrl, candidates[0]!.path);
            if (only) {
              try {
                const onlyPlan = planFromCompose(only.source);
                return res.json({
                  path: only.path,
                  plan: onlyPlan,
                  foundIn: candidates[0]!.path,
                  framework: await frameworkForPreview(req.user!.userId, data.gitUrl, candidates[0]!.path),
                });
              } catch (err) {
                if (err instanceof ComposeUnsupportedError) {
                  return res.json({ path: only.path, plan: null, unsupported: err.message, foundIn: candidates[0]!.path });
                }
                throw err;
              }
            }
          }
        }
      }

      // Two fields, not one sentence. Nothing here is a failure: looking at the
      // top level of a repository whose compose file is in a subfolder is the
      // normal first step of the flow, and the previous single message read as
      // an error because it arrived before the user had filled anything in. The
      // headline states the fact; the detail says what to do about it.
      //
      // The old copy also said "set the root directory below" while the field
      // sits above the message, which is the kind of instruction that makes
      // someone doubt they are looking at the right control.
      return res.status(404).json({
        error: data.rootPath
          ? `No compose file in ${data.rootPath}.`
          : candidates.length > 0
            ? `Nothing at the top level, but ${candidates.length === 1 ? 'one folder has' : `${candidates.length} folders have`} a compose file.`
            : 'No compose file at the top level of that repository.',
        detail:
          scanFailure ??
          (data.rootPath
            ? `Looked for ${COMPOSE_FILENAMES.join(', ')}.`
            : `If it lives in a subfolder, put that folder in the root directory field. Looked for ${COMPOSE_FILENAMES.join(', ')}.`),
        code: 'COMPOSE_NOT_FOUND',
        // Offered so picking is a click rather than a guess. Empty for an
        // anonymous caller, which cannot list a repository.
        candidates,
      });
    }

    try {
      const plan = planFromCompose(found.source);
      return res.json({
        path: found.path,
        plan,
        framework: await frameworkForPreview(req.user!.userId, data.gitUrl, data.rootPath),
      });
    } catch (err) {
      if (err instanceof ComposeUnsupportedError) {
        // 200, not an error status: the file was read and understood, and the
        // answer is "Symplax cannot do this one". The UI shows the reason in
        // the step rather than as a failure.
        return res.json({ path: found.path, plan: null, unsupported: err.message });
      }
      throw err;
    }
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation error', details: error.errors });
    }
    // GitHub's own words beat anything invented here: "API rate limit
    // exceeded" or "Bad credentials" tells someone what to do next, and
    // "Could not read that compose file" sends them looking at their repo.
    if (error?.code === 'COMPOSE_HOST_UNSUPPORTED') {
      return res.status(400).json({ error: error.message, code: error.code });
    }
    if (error?.status === 403 || error?.status === 401) {
      return res.status(502).json({
        error: `GitHub refused the request: ${error?.message || 'access denied'}. Reconnect GitHub or try again shortly.`,
        code: 'GITHUB_ACCESS',
      });
    }
    console.error('Compose preview error:', error);
    res.status(500).json({ error: 'Could not read that compose file' });
  }
});


// ── POST /compose ────────────────────────────────────────────────────────────
// Create everything a compose file describes: the app, each database it talks
// to, and the wiring between them.
const composeCreateSchema = z.object({
  name: z.string().min(1),
  gitUrl: z.string().min(1),
  branch: z.string().optional().default('main'),
  serverId: z.string(),
  rootPath: z.string().transform(normalizeRootPath).optional(),
  domain: z
    .union([
      z.string().regex(/^(?=.{1,253}$)([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$/i, 'Invalid domain'),
      z.literal(''),
    ])
    .optional(),
  /** Anything the user added or corrected in the Environment step. Wins over the file. */
  envVars: z.record(z.string()).optional(),
});

/**
 * Hold the deploy until every database is live, then wire and start it.
 *
 * A near-relative of the marketplace's deployWhenDatabaseReady, generalised
 * from one database to several and from an image install to a repository
 * build. Waiting matters for the same reason there: the connection env is only
 * knowable as correct once the database is actually running, and an app that
 * starts first spends its boot crash-looping against a host that is not
 * listening yet.
 *
 * Detached on purpose. Provisioning pulls a database image on a server that may
 * be busy, and holding the HTTP request open for it is not acceptable.
 */

/**
 * Undo a half-finished compose import.
 *
 * Provisioning is a loop over several databases and the loop is not a
 * transaction, because each iteration puts a real container on a real server.
 * Without this, a file whose second database fails leaves the user with an
 * app stuck at "pending", a running database they never asked for and are
 * billed for, and a 500 that mentions none of it. The orphan is the worst part:
 * nothing in the UI explains where it came from.
 *
 * Mirrors DELETE /databases/:id exactly, queuing remove_database for the agent
 * and then dropping the row. Link rows cascade from either side, so they need
 * no handling here.
 *
 * Best-effort by design. It runs while something has already gone wrong, so
 * each step is isolated: a teardown that throws halfway would strand the very
 * resources it exists to remove.
 */
// Kept as a one-line adapter so the compose route below reads unchanged.
// The logic now lives in import-rollback.service.ts, shared with the Railway
// importer, which can create several apps at once.
const rollbackComposeImport = (deploymentId: string, databaseIds: string[], userId: string) =>
  rollbackImport([deploymentId], databaseIds, userId, 'Compose');

router.post('/compose', checkPlanLimit('maxContainers'), async (req: AuthRequest, res) => {
  try {
    const data = composeCreateSchema.parse(req.body);

    const server = await prisma.server.findFirst({
      where: serverWhereForDeveloper(data.serverId, req.user!.userId) as any,
      select: { id: true, name: true },
    });
    if (!server) return res.status(404).json({ error: 'Server not found' });

    const found = await readComposeFile(req.user!.userId, data.gitUrl, data.rootPath);
    if (!found) {
      return res.status(404).json({ error: 'No compose file found in that repository.' });
    }

    let plan;
    try {
      plan = planFromCompose(found.source);
    } catch (err) {
      if (err instanceof ComposeUnsupportedError) {
        return res.status(400).json({ error: err.message, code: 'COMPOSE_UNSUPPORTED' });
      }
      throw err;
    }

    // Re-read rather than trusting a plan posted by the client: the file could
    // have changed since the preview, and a plan is a description of what will
    // be created, not an instruction the browser gets to author.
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
        error: 'A build is already in progress on this server. Please wait for it to finish.',
      });
    }

    // Stored now rather than waiting for the build to detect it. The preview
    // already resolved this and cached it, so it costs nothing here, and
    // without it the app header sat as a skeleton until the build machine
    // reported back, which for a compose import is after the databases have
    // finished provisioning too.
    const detectedFramework = await frameworkForPreview(req.user!.userId, data.gitUrl, data.rootPath);

    const deployment = await (prisma.deployment as any).create({
      data: {
        name: data.name,
        gitUrl: data.gitUrl,
        branch: data.branch,
        rootPath: data.rootPath || null,
        serverId: server.id,
        userId: req.user!.userId,
        domain: data.domain || null,
        port: plan.app.port ?? 3000,
        envVars: encryptEnvVars({}),
        originType: 'native',
        status: 'pending',
        ...(detectedFramework ? { framework: detectedFramework } : {}),
      },
    });

    // Provision each database the file named, recording which compose service
    // it stood in for so the env rewrite can find it again.
    const resolved: ResolvedDatabase[] = [];
    const databaseIds: string[] = [];
    try {
      for (const db of plan.databases) {
        const { database, credentials } = await provisionManagedDatabase({
          serverId: server.id,
          userId: req.user!.userId,
          engine: db.engine,
          name: `${data.name}-${db.serviceName}`,
        });
        databaseIds.push(database.id);
        resolved.push({ ...db, credentials, port: INTERNAL_PORTS[db.engine] ?? 0 });

        await (prisma as any).deploymentDatabaseLink.create({
          data: { deploymentId: deployment.id, databaseId: database.id, serviceName: db.serviceName },
        });
      }
    } catch (err: any) {
      // All or nothing. A partial import is worse than none: the app cannot
      // work without every database it was going to be wired to, and what did
      // get created is unexplained clutter on the user's server.
      await rollbackComposeImport(deployment.id, databaseIds, req.user!.userId);
      console.error('[Compose] provisioning failed, rolled back:', err);
      return res.status(502).json({
        error: `Could not provision the databases this file needs: ${err?.message || 'provisioning failed'}. Nothing was left behind.`,
        code: 'COMPOSE_PROVISION_FAILED',
      });
    }

    // The first database is also the primary, which is what backups and
    // marketplace reconciliation read. The link table above is the full answer.
    if (databaseIds.length > 0) {
      await prisma.deployment.update({
        where: { id: deployment.id },
        data: { linkedDatabaseId: databaseIds[0] },
      });
    }

    const baseEnv = { ...plan.app.env, ...(data.envVars ?? {}) };

    if (databaseIds.length === 0) {
      await prisma.deployment.update({
        where: { id: deployment.id },
        data: { envVars: encryptEnvVars(baseEnv) },
      });
      await DeploymentService.triggerDeployment(deployment.id, 'deploy', req.user!.userId);
    } else {
      deployWhenDatabasesReady({
        deploymentId: deployment.id,
        name: data.name,
        databaseIds,
        userId: req.user!.userId,
        buildEnv: () => applyDatabaseCredentials(baseEnv, resolved).env,
        engines: resolved.map((d) => d.engine),
      }).catch((err) => console.error('[Compose] deferred deploy failed:', err));
    }

    audit({
      userId: req.user!.userId,
      action: 'deploy_created',
      status: 'success',
      message: `Compose import "${data.name}" on ${server.name} (${plan.databases.length} database(s))`,
      ipAddress: req.ip,
      serverId: server.id,
    });

    res.status(201).json({
      message: 'Deployment created successfully',
      deployment: stripDeploymentSecrets(deployment),
      databases: plan.databases.map((d) => ({ serviceName: d.serviceName, engine: d.engine })),
    });
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation error', details: error.errors });
    }
    // Not a server error: the URL is one this path cannot read. 500 would put
    // it in the logs as a fault of ours and tell the user nothing.
    if (error?.code === 'COMPOSE_HOST_UNSUPPORTED') {
      return res.status(400).json({ error: error.message, code: error.code });
    }
    console.error('Compose create error:', error);
    res.status(500).json({ error: error?.message || 'Could not import that compose file' });
  }
});


router.post('/image', checkPlanLimit('maxContainers'), async (req: AuthRequest, res) => {
  try {
    const data = createImageDeploymentSchema.parse(req.body);

    let parsed;
    try {
      parsed = parseImageRef(data.image);
    } catch (err) {
      if (err instanceof InvalidImageRefError) {
        return res.status(400).json({ error: err.message, code: 'INVALID_IMAGE_REF' });
      }
      throw err;
    }

    const server = await prisma.server.findFirst({
      where: serverWhereForDeveloper(data.serverId, req.user!.userId) as any,
      select: { id: true, name: true, agentVersion: true, ipAddress: true },
    });
    if (!server) {
      return res.status(404).json({ error: 'Server not found' });
    }

    // The same floor the marketplace enforces, and for the same reason: a
    // pre-2.1.18 agent tries to authenticate against Docker Hub as if it were
    // ECR and gives up before pulling. That applies to every non-ECR image, so
    // it applies to everything this route can deploy.
    if (!meetsMinimumVersion(server.agentVersion, MIN_AGENT_VERSION_IMAGE_DEPLOY)) {
      return res.status(409).json({
        error: `This server's agent is too old to deploy an image. Update it to ${MIN_AGENT_VERSION_IMAGE_DEPLOY} or newer and try again.`,
        code: 'AGENT_TOO_OLD',
        required: MIN_AGENT_VERSION_IMAGE_DEPLOY,
        current: server.agentVersion || 'unknown',
      });
    }

    if (data.background) {
      if (data.domain) {
        return res.status(400).json({ error: 'A background app serves no website, so it cannot have a domain.' });
      }
      if (!serverRunsBackgroundApps(server.agentVersion)) {
        return res.status(409).json({ error: BACKGROUND_UNAVAILABLE, code: 'BACKGROUND_UNAVAILABLE' });
      }
    }

    // Deliberately not the builder-capacity guard the git path uses. Nothing
    // here enters the builder: the image already exists and this is a pull, so
    // a full build queue is irrelevant, exactly as it is for a marketplace
    // install. The per-server concurrency guard still applies, since that one
    // is about the server's RAM rather than the build fleet.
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
        error: 'Another app is being deployed on this server. Please wait for it to finish.',
      });
    }

    const envVars: Record<string, string> = { ...(data.envVars ?? {}) };

    const deployment = await (prisma.deployment as any).create({
      data: {
        name: data.name,
        // No repository, the same as a marketplace install, which is why
        // gitUrl is nullable.
        gitUrl: null,
        serverId: server.id,
        userId: req.user!.userId,
        // Null until the agent resolves it, which the app page renders as
        // "detected on deploy" rather than as a missing value.
        port: data.background ? null : data.port ?? null,
        domain: data.background ? null : data.domain || null,
        background: !!data.background,
        volumes: data.volumes ?? null,
        envVars: encryptEnvVars(envVars),
        // Null means "just check the port is open". A catalog entry can claim
        // an HTTP status because someone measured it against a running
        // container; that rule exists because Ghost answers 301 and Uptime Kuma
        // 302 when probed by container IP, and guessing 200 killed healthy
        // deploys twice. Nobody has measured a user's image, so claiming to
        // know is the bug, not the caution.
        healthCheckPath: data.healthCheckPath || null,
        healthCheckStatus: data.healthCheckStatus ?? null,
        originType: 'image',
        // Not a language, and honestly so. getFrameworkStyle already has a
        // docker entry, and without something here the app lands on the
        // no-icon fallback, which is how nj ended up as a blank tile.
        // "It is a container image" is the most that can be said about an
        // image Symplax did not build.
        framework: 'docker',
        lastImageUri: parsed.normalized,
        // Nothing to watch, and left on its default `true` this would land in
        // the git push webhook's candidate set, which dereferences gitUrl.
        autoDeploy: false,
        status: 'pending',
      },
    });

    await DeploymentService.triggerImageDeployment(deployment.id, parsed.normalized, req.user!.userId);

    createNotification(req.user!.userId, {
      title: 'Deployment queued',
      message: `${data.name} has been queued for deployment on ${server.name}`,
      type: 'info',
      category: 'Deployments',
    });

    audit({
      userId: req.user!.userId,
      action: 'deploy_created',
      status: 'success',
      message: `Image "${parsed.normalized}" queued for deployment on ${server.name}`,
      ipAddress: req.ip,
      serverId: server.id,
    });

    res.status(201).json({
      message: 'Deployment created successfully',
      deployment: stripDeploymentSecrets(deployment),
      // Echoed so the UI can say which reference was actually used. Someone who
      // typed "nginx" should be told it resolved to "nginx:latest" rather than
      // discovering later that it pulled something they did not name.
      image: parsed.normalized,
      taggedByDefault: parsed.taggedByDefault,
    });
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation error', details: error.errors });
    }
    console.error('Create image deployment error:', error);
    const rawMsg: string = error?.message || '';
    const safeMsg = rawMsg
      .replace(/arn:aws:[^\s,)"]*/gi, '[resource]')
      .replace(/\b\d{12}\b/g, '***');
    res.status(500).json({ error: safeMsg || 'Failed to create deployment' });
  }
});


router.post('/:id/redeploy', assertDeploymentServerNotLocked, checkPlanLimit('maxDeploysPerDay'), async (req: AuthRequest, res) => {
  try {
    const deployment = await prisma.deployment.findFirst({
      where: deploymentWhereForDeveloper(req.params.id, req.user!.userId) as any,
    });

    if (!deployment) {
      return res.status(404).json({ error: 'Deployment not found' });
    }

    // --- RAM GUARD (Build Queue) ---
    const staleThreshold = new Date(Date.now() - 15 * 60 * 1000);
    const activeBuild = await prisma.serverAction.findFirst({
      where: {
        serverId: deployment.serverId,
        type: { in: ['app_deploy', 'app_pull_deploy'] },
        status: { in: ['pending', 'running'] },
        createdAt: { gte: staleThreshold },
      },
    });

    const isMarketplace = (deployment as any).originType === 'marketplace';
    // Anything Symplax pulls rather than builds. A marketplace app and an image
    // the user named behave identically on redeploy: pull the same reference
    // again. Keying only on marketplace sent image deployments down the
    // repository path, which re-applied every default the image path had
    // deliberately left null - a redeploy of an app with no port came back with
    // appPort 3000, healthCheckPath "/" and expectedStatus 200, so port
    // detection never ran and the TCP-only check became an HTTP one.
    const isPrebuiltImage = isMarketplace || (deployment as any).originType === 'image';

    if (activeBuild) {
      return res.status(429).json({
        error: isMarketplace
          ? 'Another app is being installed on this server. Please wait for it to complete.'
          : 'A build is already in progress on this server. Please wait for it to complete to ensure system stability.',
      });
    }

    // The builder queue is irrelevant to anything pulled rather than built: it
    // never enters the builder, so a full queue must not block it.
    if (!isPrebuiltImage && (await builderAtCapacity())) {
      return res.status(429).json({
        error: 'The build queue is currently full. Please try again in a moment.',
        code: 'BUILDER_AT_CAPACITY',
      });
    }

    let result: { executionId: string };

    if (isPrebuiltImage) {
      // Neither has a repository, so triggerDeployment would refuse it.
      // Redeploying means pulling the *same* reference again, not the catalog's
      // current one - moving to a newer version is an update, which is a
      // separate, deliberate action.
      const key = isMarketplace ? ((deployment as any).marketplaceApp as string | null) : null;
      const app = key ? getMarketplaceApp(key) : undefined;
      const image =
        (deployment as any).lastImageUri ||
        (app ? `${app.image}:${(deployment as any).marketplaceVersion || app.tag}` : null);

      if (!image) {
        return res.status(400).json({
          error: 'This app has no image recorded yet, so there is nothing to redeploy.',
        });
      }

      // Pick up anything the catalog entry has gained since this app was
      // installed. Env is stored per deployment, so without this a fix to an
      // entry could never reach the installs that had the problem. There is no
      // catalog behind a user's own image, so there is nothing to reconcile.
      if (isMarketplace) await reconcileMarketplaceDeployment(deployment.id);

      result = await DeploymentService.triggerImageDeployment(
        deployment.id,
        image,
        req.user!.userId
      );
    } else {
      // Trigger deployment process again (as a redeploy)
      result = await DeploymentService.triggerDeployment(deployment.id, 'redeploy', req.user!.userId);
    }

    audit({ userId: req.user!.userId, action: 'deploy_triggered', status: 'success', message: `Redeploy triggered for "${deployment.name}"`, ipAddress: req.ip, serverId: deployment.serverId });

    res.json({ message: 'Redeployment started', executionId: result.executionId });
  } catch (error) {
    console.error('Redeploy error:', error);
    res.status(500).json({ error: 'Failed to trigger redeploy' });
  }
});


// ── POST /:id/restart ────────────────────────────────────────────────────────
// Restart a running container without rebuilding or redeploying.
router.post('/:id/restart', assertDeploymentServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const deployment = await prisma.deployment.findFirst({
      where: deploymentWhereForDeveloper(req.params.id, req.user!.userId) as any,
    });

    if (!deployment) return res.status(404).json({ error: 'Deployment not found' });
    if (deployment.status !== 'deployed') {
      return res.status(400).json({ error: 'Only deployed apps can be restarted' });
    }

    // An imported app's container keeps its own name.
    const containerName = restartContainerName(deployment as any);
    if (!containerName) {
      return res.status(409).json({ error: 'We do not know which container this app runs in, so it was not restarted.' });
    }

    const action = await prisma.serverAction.create({
      data: {
        serverId: deployment.serverId,
        type: 'app_restart',
        payload: {
          appId: deployment.id,
          containerName,
        },
        status: 'pending',
      },
    });

    res.json({ success: true, actionId: action.id });
  } catch (error) {
    console.error('[Restart] error:', error);
    res.status(500).json({ error: 'Failed to restart deployment' });
  }
});

// ── POST /:id/retry ──────────────────────────────────────────────────────────
// Smart retry after a failed deployment:
//   - failedPhase === 'BUILDING' → full rebuild (same as redeploy)
//   - failedPhase === 'DELIVERING' → reuse existing ECR image, skip build
router.post('/:id/retry', assertDeploymentServerNotLocked, checkPlanLimit('maxDeploysPerDay'), async (req: AuthRequest, res) => {
  try {
    const deployment = await (prisma.deployment as any).findFirst({
      where: deploymentWhereForDeveloper(req.params.id, req.user!.userId) as any,
      include: { server: true },
    });

    if (!deployment) return res.status(404).json({ error: 'Deployment not found' });

    // Nothing pulled rather than built went through the builder, so neither
    // branch below applies: the rebuild fall-through would hit
    // triggerDeployment and be refused for having no repository, and the
    // DELIVERING branch would send ECR credentials an image from Docker Hub has
    // no use for. Retrying one is simply deploying the same image again.
    //
    // Covers a user's own image as well as a marketplace app. Keying on
    // marketplace alone sent image deployments down the repository path, where
    // every default the image path deliberately left null was re-applied.
    if (deployment.originType === 'marketplace' || deployment.originType === 'image') {
      const isMarketplace = deployment.originType === 'marketplace';
      const key = isMarketplace ? (deployment.marketplaceApp as string | null) : null;
      const app = key ? getMarketplaceApp(key) : undefined;
      const image =
        deployment.lastImageUri ||
        (app ? `${app.image}:${deployment.marketplaceVersion || app.tag}` : null);

      if (!image) {
        return res.status(400).json({
          error: 'This app has no image recorded yet, so there is nothing to retry.',
        });
      }

      // No catalog behind a user's own image, so nothing to reconcile.
      if (isMarketplace) await reconcileMarketplaceDeployment(deployment.id);

      const result = await DeploymentService.triggerImageDeployment(
        deployment.id,
        image,
        req.user!.userId
      );
      return res.json({
        message: 'Retry started',
        executionId: result.executionId,
        rebuilding: false,
      });
    }
    if (deployment.status !== 'failed') {
      return res.status(400).json({ error: 'Deployment is not in a failed state' });
    }

    // Find the last failed execution to determine what failed
    const lastExecution = await prisma.deploymentExecution.findFirst({
      where: { deploymentId: deployment.id, status: 'FAILED' },
      orderBy: { startedAt: 'desc' },
    });

    const failedPhase = (lastExecution as any)?.failedPhase;
    const lastImageUri = deployment.lastImageUri;

    // If image was built successfully and only the deploy phase failed, skip rebuild
    if (failedPhase === 'DELIVERING' && lastImageUri) {
      const { getIO } = await import('../lib/socket');
      const { decryptEnvVars } = await import('../services/encryption.service');
      const { DeploymentEventEmitter } = await import('../services/deployment.events');
      const { awsService } = await import('../services/aws.service');

      const execution = await prisma.deploymentExecution.create({
        data: {
          deploymentId: deployment.id,
          type: 'redeploy',
          status: 'DELIVERING',
          imageUri: lastImageUri,
          commitSha: lastExecution?.commitSha || undefined,
          commitMessage: (lastExecution as any)?.commitMessage || undefined,
          ...(req.user?.userId ? { performedBy: req.user.userId } : {}),
        } as any,
      });

      await prisma.deployment.update({
        where: { id: deployment.id },
        data: { status: 'PULLING', activeExecutionId: execution.id },
      });

      const io = getIO();
      const { event, log } = await DeploymentEventEmitter.emitProductEvent(execution.id, 'DELIVERING');
      io.to(`execution-${execution.id}`).emit(`execution-event-${execution.id}`, event);
      io.to(`execution-${execution.id}`).emit(`execution-log-${execution.id}`, log);
      io.to(`deployment-${deployment.id}`).emit(`deployment-event-${deployment.id}`, event);
      io.to(`deployment-${deployment.id}`).emit(`deployment-log-${deployment.id}`, log);

      // Pre-fetch ECR token
      let ecrPassword: string | null = null;
      let ecrRegistry: string | null = null;
      try {
        const authData = await awsService.getECRAuthToken();
        if (authData.authorizationToken) {
          const decoded = Buffer.from(authData.authorizationToken, 'base64').toString('utf8');
          ecrPassword = decoded.split(':').slice(1).join(':');
          ecrRegistry = authData.proxyEndpoint?.replace('https://', '') || null;
        }
      } catch { /* agent falls back to AWS CLI */ }

      const decryptedEnvVars = runtimeEnvVars(deployment as any);

      await prisma.serverAction.create({
        data: {
          serverId: deployment.serverId,
          type: 'app_pull_deploy',
          performedBy: req.user!.userId,
          payload: {
            appId: deployment.id,
            imageUri: lastImageUri,
            domain: deployment.domain,
            domains: DeploymentService.domainsFor(deployment),
            redirects: redirectsFor(deployment),
            workers: await workersFor(deployment.id),
            appPort: deployment.port || 3000,
            healthCheckPath: deployment.healthCheckPath || '/',
            expectedStatus: deployment.healthCheckStatus || 200,
            envVars: decryptedEnvVars,
            volumes: (deployment.volumes as string[]) || [],
            ecrPassword,
            ecrRegistry,
            ...trafficFor(deployment as any),
          },
          status: 'pending',
        },
      });

      return res.json({ message: 'Retry started (reusing existing build)', executionId: execution.id, rebuilding: false });
    }

    // Build phase failed (or unknown) - full rebuild
    const result = await DeploymentService.triggerDeployment(deployment.id, 'redeploy', req.user!.userId);
    return res.json({ message: 'Retry started (rebuilding)', executionId: result.executionId, rebuilding: true });
  } catch (err) {
    console.error('[Retry] error:', err);
    res.status(500).json({ error: 'Failed to retry deployment' });
  }
});

router.post('/:id/rollback', assertDeploymentServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const deployment = await prisma.deployment.findFirst({
      where: deploymentWhereForDeveloper(req.params.id, req.user!.userId) as any,
    });

    if (!deployment) {
      return res.status(404).json({ error: 'Deployment not found' });
    }

    // --- RAM GUARD (Build & Deploy Queue) ---
    // Actions older than 15 minutes are treated as stale/orphaned and do not block
    const staleThreshold = new Date(Date.now() - 15 * 60 * 1000);
    const activeActions = await prisma.serverAction.findFirst({
      where: {
        serverId: deployment.serverId,
        type: { in: ['app_deploy', 'app_pull_deploy', 'app_rollback'] },
        status: { in: ['pending', 'running'] },
        createdAt: { gte: staleThreshold },
      },
    });

    if (activeActions) {
      return res.status(429).json({
        error: 'A deployment or rollback is already in progress on this server. Please wait.',
      });
    }

    if (await builderAtCapacity()) {
      return res.status(429).json({
        error: 'The build queue is currently full. Please try again in a moment.',
        code: 'BUILDER_AT_CAPACITY',
      });
    }

    // --- Pick the version to go back to ---
    // The newest successful entry is what is live now. The History page sends the
    // entry the person clicked; without one (the CLI, the API) it is the newest good
    // version that is not the live one. Not simply the second entry: a rollback
    // adds its own entry, so after one rollback the second entry is the broken
    // deploy just left, and rolling back again would have put it back.
    const history = await (prisma as any).deploymentHistory.findMany({
      where: { deploymentId: deployment.id, isSuccessful: true },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: { id: true, imageUri: true },
    });
    const liveImage: string | undefined = history[0]?.imageUri;
    const historyId = typeof req.body?.historyId === 'string' ? req.body.historyId : null;

    let targetHistory: { id: string; imageUri: string } | undefined;
    if (historyId) {
      targetHistory = await (prisma as any).deploymentHistory.findFirst({
        where: { id: historyId, deploymentId: deployment.id, isSuccessful: true },
        select: { id: true, imageUri: true },
      });
      if (!targetHistory) {
        return res.status(404).json({ error: 'That version is not in this app\'s history, or it did not deploy successfully.' });
      }
      if (targetHistory.imageUri === liveImage) {
        return res.status(400).json({ error: 'That version is already live.' });
      }
    } else {
      targetHistory = history.find((h: { imageUri: string }) => h.imageUri !== liveImage);
      if (!targetHistory) {
        return res.status(400).json({
          error: 'Not enough deployment history to perform a rollback.',
        });
      }
    }

    const targetImageUri = targetHistory.imageUri;

    // --- Lock and Dispatch ---
    // Create a rollback execution to scope logs
    const execution = await prisma.deploymentExecution.create({
      data: {
        deploymentId: deployment.id,
        type: 'rollback',
        status: 'PREPARING',
        imageUri: targetImageUri,
        performedBy: req.user!.userId,
      },
    });

    await prisma.deployment.update({
      where: { id: deployment.id },
      data: {
        status: 'ROLLING_BACK',
        activeExecutionId: execution.id,
      },
    });

    await prisma.serverAction.create({
      data: {
        serverId: deployment.serverId,
        type: 'app_rollback',
        payload: {
          appId: deployment.id,
          imageUri: targetImageUri,
          domain: deployment.domain,
          domains: DeploymentService.domainsFor(deployment),
          redirects: redirectsFor(deployment),
          workers: await workersFor(deployment.id),
          appPort: deployment.port || 3000,
          healthCheckPath: (deployment as any).healthCheckPath || '/',
          expectedStatus: (deployment as any).healthCheckStatus || 200,
          envVars: runtimeEnvVars(deployment as any),
          volumes: ((deployment as any).volumes as string[]) || [],
          ...trafficFor(deployment as any),
        },
        status: 'pending',
        performedBy: req.user!.userId,
      },
    });

    audit({ userId: req.user!.userId, action: 'deploy_rollback', status: 'success', message: `Rollback initiated for "${deployment.name}"`, ipAddress: req.ip, serverId: deployment.serverId });

    res.json({ message: 'Rollback started', targetImageUri, executionId: execution.id });
  } catch (error) {
    console.error('Rollback error:', error);
    res.status(500).json({ error: 'Failed to start rollback' });
  }
});

// Update deployment configuration
router.patch('/:id', assertDeploymentServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const { publicPort, domain, rootPath, dockerfilePath, port, envVars, volumes, healthCheckPath, healthCheckStatus, startCommand, buildCommand, buildTimeKeys, redirectWww, branch } = req.body;

    // It reaches `git clone` on the build machine.
    let branchToStore: string | undefined;
    if (branch !== undefined) {
      const cleaned = cleanBranch(branch);
      if (!cleaned) return res.status(400).json({ error: 'That branch name has characters we cannot use.' });
      branchToStore = cleaned;
    }

    // Normalised through the same function as rootPath, which matters for more
    // than tidiness: it resolves '..' and clamps at the repository root, so a
    // path cannot be used to make the builder read a Dockerfile from outside
    // the checkout. An empty string clears it, meaning "at the context root".
    let normalizedDockerfilePath: string | null | undefined;
    if (dockerfilePath !== undefined) {
      const cleaned = normalizeRootPath(String(dockerfilePath ?? ''));
      if (cleaned && !/^[A-Za-z0-9._\-/]+$/.test(cleaned)) {
        return res.status(400).json({ error: 'That Dockerfile path has characters we cannot use. Letters, numbers, dots, dashes, underscores and slashes only.' });
      }
      normalizedDockerfilePath = cleaned || null;
    }

    // Names only, and only of variables this app has. Declaring a name the app
    // does not set would be harmless but meaningless, and the list is small
    // enough that keeping it honest costs nothing.
    let declaredKeys: string[] | undefined;
    if (buildTimeKeys !== undefined) {
      if (!Array.isArray(buildTimeKeys)) {
        return res.status(400).json({ error: 'buildTimeKeys must be a list of variable names.' });
      }
      declaredKeys = [...new Set(
        buildTimeKeys.filter((k: unknown): k is string => typeof k === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)),
      )];
    }

    // Validate domain - it flows to the agent's nginx/sed/certbot shell commands, so a
    // stray shell metacharacter would be command injection as root. Allow empty (clears
    // the domain); reject anything that isn't a plain hostname.
    if (domain !== undefined && domain !== null && domain !== '' &&
        !/^(?=.{1,253}$)([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$/i.test(String(domain))) {
      return res.status(400).json({ error: 'Invalid domain' });
    }
    if (redirectWww !== undefined && typeof redirectWww !== 'boolean') {
      return res.status(400).json({ error: 'redirectWww must be true or false.' });
    }

    const existing = await (prisma as any).deployment.findFirst({
      where: deploymentWhereForDeveloper(req.params.id, req.user!.userId),
    });

    if (!existing) {
      return res.status(404).json({ error: 'Deployment not found' });
    }

    if (branchToStore !== undefined && !existing.gitUrl) {
      return res.status(400).json({ error: 'This app is not built from a repository, so it has no branch.' });
    }

    if (existing.background && ((domain !== undefined && domain !== null && domain !== '') || (port !== undefined && port !== null) || (publicPort !== undefined && publicPort !== null))) {
      return res.status(400).json({ error: 'A background app serves no website, so it has no domain or port.' });
    }

    // A value that is the mask means "unchanged", so a developer who saves a map
    // they only loaded masked does not overwrite what they never saw.
    let envVarsToStore = envVars;
    if (envVars !== undefined) {
      const merged = resolveSubmittedEnvVars(envVars, existing.envVars);
      if (!merged.ok) {
        return res.status(400).json({ error: `Give ${merged.key} a value, or remove it.` });
      }
      envVarsToStore = merged.vars;
    }

    const deployment = await (prisma as any).deployment.update({
      where: { id: req.params.id },
      data: {
        publicPort: publicPort !== undefined ? publicPort : undefined,
        domain: domain !== undefined ? domain : undefined,
        // A new name starts clean: earlier failures and alerts were about the old one.
        ...(domain !== undefined && domain !== existing.domain
          ? { domainSetAt: new Date(), sslLastAttemptAt: null, sslLastError: null, sslStuckSince: null, sslStuckAlertedAt: null, sslExpiryAlertedAt: null }
          : {}),
        redirectWww: redirectWww !== undefined ? redirectWww : undefined,
        branch: branchToStore,
        rootPath: rootPath !== undefined ? normalizeRootPath(String(rootPath)) : undefined,
        dockerfilePath: normalizedDockerfilePath,
        port: port !== undefined ? port : undefined,
        envVars: envVarsToStore !== undefined ? encryptEnvVars(envVarsToStore) : undefined,
        volumes: volumes !== undefined ? volumes : undefined,
        healthCheckPath: healthCheckPath !== undefined ? healthCheckPath : undefined,
        healthCheckStatus: healthCheckStatus !== undefined ? healthCheckStatus : undefined,
        startCommand: startCommand !== undefined ? startCommand : undefined,
        buildTimeKeys: declaredKeys !== undefined ? declaredKeys : undefined,
        buildCommand: buildCommand !== undefined ? buildCommand : undefined,
      },
    });

    // If domain changed and app is live, push nginx update to VPS agent
    // Turning the www redirect on or off rewrites nginx the same way a new domain does.
    const domainChanged = (domain !== undefined && domain !== existing.domain)
      || (redirectWww !== undefined && redirectWww !== existing.redirectWww && !!deployment.domain);
    const appIsLive = existing.status === 'deployed';
    if (domainChanged && appIsLive && deployment.domain) {
      try {
        await prisma.serverAction.create({
          data: {
            serverId: existing.serverId,
            type: 'app_update_domain',
            payload: {
              appId: existing.id,
              domain: deployment.domain,
              // Both names, not just the new one. The agent writes a server
              // block per entry, and sending only the custom domain is what
              // deleted the free subdomain's block: certbot then held a
              // certificate for a name nginx no longer served, so it could
              // not install it and the site had no 443 listener at all.
              domains: [...new Set([deployment.domain, existing.subdomain].filter(Boolean))],
              redirects: redirectsFor(deployment),
              appPort: port ?? existing.port ?? 3000,
            },
            status: 'pending',
          },
        });
        // The certificate is requested when the agent reports this action done,
        // in agent.routes. Queuing it here as well raced nginx: the agent ran it
        // a second before the site existed, and it failed with "no site answers".
      } catch (e) {
        console.error('[Domain Update] Failed to queue nginx update action:', e);
        // Non-fatal , DB record is already updated
      }
    }

    // The updated row carries the webhook and deploy hook secrets, and this route
    // is open to developers, so it goes through the same filter as the GET.
    const viewerCanSeeSecrets = await mayViewSecretsOnServer(req.user!.userId, deployment.serverId);
    res.json({ message: 'Deployment updated successfully', deployment: stripDeploymentSecrets(deployment, viewerCanSeeSecrets) });
  } catch (error) {
    console.error('Update deployment error:', error);
    res.status(500).json({ error: 'Failed to update deployment' });
  }
});


/**
 * The managed databases a compose import created for this app.
 *
 * Only the ones it provisioned itself, via the link table, so a database the
 * user attached by hand or shares with another app is never offered for
 * deletion here.
 */
/**
 * Whether a custom domain is actually set up, checked rather than assumed.
 *
 * Symplax never told anyone what DNS record to create. People guessed, and
 * the guesses were wrong in both directions - a CNAME to Cloudflare, or an A
 * record left pointing at the host they came from - and the only feedback was
 * a dead site. This returns the exact record to create and what the domain
 * resolves to right now.
 *
 * SSL is reported by opening a TLS connection, not by reading sslEnabled.
 * That flag is set when certbot issues a certificate, which is not the same
 * as the site serving one: an app was found live with a valid certificate on
 * disk, no 443 listener, and the flag set to true.
 */

// One deploy, for following it live: its status and the log lines after `after`.
//
// The dashboard follows a deploy over the socket; a CLI polls this instead, passing the
// id of the last line it printed, so each poll returns only what is new.
const FINISHED_EXECUTION = new Set(['SUCCESS', 'FAILED', 'CANCELLED']);
router.get('/:id/executions/:executionId', async (req: AuthRequest, res) => {
  try {
    const deployment = await prisma.deployment.findFirst({
      where: deploymentWhereForUser(req.params.id, req.user!.userId) as any,
      select: { id: true, domain: true, subdomain: true },
    });
    if (!deployment) return res.status(404).json({ error: 'Deployment not found' });
    const execution = await prisma.deploymentExecution.findFirst({
      where: { id: req.params.executionId, deploymentId: deployment.id },
      select: { id: true, status: true, failedPhase: true, startedAt: true, completedAt: true, failureInsight: true },
    });
    if (!execution) return res.status(404).json({ error: 'Deploy not found' });

    const after = typeof req.query.after === 'string' && req.query.after ? req.query.after : null;
    const afterLine = after ? await prisma.deploymentLog.findFirst({ where: { id: after, executionId: execution.id }, select: { timestamp: true, id: true } }) : null;
    const logs = await prisma.deploymentLog.findMany({
      where: {
        executionId: execution.id,
        ...(afterLine ? { OR: [{ timestamp: { gt: afterLine.timestamp } }, { timestamp: afterLine.timestamp, id: { gt: afterLine.id } }] } : {}),
      },
      orderBy: [{ timestamp: 'asc' }, { id: 'asc' }],
      take: 500,
      select: { id: true, message: true, level: true, timestamp: true },
    });

    const host = deployment.domain || deployment.subdomain;
    res.json({
      execution: { ...execution, finished: FINISHED_EXECUTION.has(execution.status) },
      logs,
      url: host ? `https://${host}` : null,
    });
  } catch (error) {
    console.error('Fetch deploy error:', error);
    res.status(500).json({ error: 'Failed to fetch the deploy' });
  }
});

// An app's recent runtime logs, in one request.
//
// The dashboard streams logs over the socket, which a CLI or an API key cannot use.
// This queues the same agent action the server log viewer does and waits for the
// answer, so `symplax logs` is one call. Any member may read, as with the stream.
const LOGS_WAIT_MS = 20_000;
router.get('/:id/logs', async (req: AuthRequest, res) => {
  try {
    const tail = Math.min(Math.max(parseInt(String(req.query.tail ?? '200'), 10) || 200, 1), 2000);
    const deployment = await prisma.deployment.findFirst({
      where: deploymentWhereForUser(req.params.id, req.user!.userId) as any,
      select: { id: true, serverId: true, adoptionData: true },
    });
    if (!deployment) return res.status(404).json({ error: 'Deployment not found' });

    // The agent runs deployed apps as symplax_app_<id>; an adopted container keeps its name.
    const container = (deployment.adoptionData as any)?.name || `symplax_app_${deployment.id}`;
    const action = await prisma.serverAction.create({
      data: { serverId: deployment.serverId, type: 'logs', payload: { type: 'docker', container, tail }, status: 'pending', performedBy: req.user!.userId },
    });

    const deadline = Date.now() + LOGS_WAIT_MS;
    while (Date.now() < deadline) {
      const done = await prisma.serverAction.findUnique({ where: { id: action.id }, select: { status: true, result: true } });
      if (done && done.status !== 'pending' && done.status !== 'running') {
        if (done.status !== 'completed') return res.status(502).json({ error: 'The server could not read the logs.' });
        const text = String((done.result as any)?.logs ?? '');
        return res.json({ container, lines: text ? text.split('\n') : [] });
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    res.status(504).json({ error: 'The server did not answer in time. Is it online?', actionId: action.id });
  } catch (error) {
    console.error('Fetch app logs error:', error);
    res.status(500).json({ error: 'Failed to fetch logs' });
  }
});

router.get('/:id/domain-status', async (req: AuthRequest, res) => {
  try {
    const deployment = await prisma.deployment.findFirst({
      where: deploymentWhereForUser(req.params.id, req.user!.userId) as any,
      select: { domain: true, subdomain: true, redirectWww: true, sslLastError: true, sslExpiresAt: true, server: { select: { ipAddress: true, agentVersion: true } } },
    });
    if (!deployment) return res.status(404).json({ error: 'Deployment not found' });

    const serverIp = deployment.server?.ipAddress ?? null;
    const zone = `.${process.env.APP_DOMAIN || 'symplax.app'}`;
    const domain = deployment.domain ?? null;
    const isCustom = !!domain && !domain.endsWith(zone);

    let resolvedTo: string[] = [];
    if (domain) {
      try {
        resolvedTo = await publicResolve4(domain);
      } catch {
        // Unresolvable and misconfigured are different problems with
        // different fixes, so an empty list is reported rather than an error.
        resolvedTo = [];
      }
    }

    const httpsWorking = domain ? await servesHttps(domain) : false;

    // The www half, checked the same way. Its own record, because it is its
    // own name: a missing www record is a warning, never a broken domain.
    const aliasName = isCustom ? redirectsFor(deployment)[0]?.from ?? null : null;
    let alias = null;
    if (aliasName && serverIp) {
      const aliasResolved = await publicResolve4(aliasName).catch(() => [] as string[]);
      alias = {
        name: aliasName,
        redirectsTo: domain,
        requiredRecord: { type: 'A', name: dnsRecordName(aliasName), value: serverIp, full: aliasName },
        resolvedTo: aliasResolved,
        pointsHere: aliasResolved.includes(serverIp),
        httpsWorking: await servesHttps(aliasName),
        ...(await domainBlockers(aliasName)),
        // Below 2.1.53 the server does not answer on the alias yet.
        needsAgentUpdate: !meetsMinimumVersion(deployment.server?.agentVersion, ALIAS_MIN_AGENT_VERSION),
      };
    }

    res.json({
      domain,
      subdomain: deployment.subdomain ?? null,
      serverIp,
      isCustom,
      // The record to create, spelled out. Only for custom domains: the free
      // subdomain is our own DNS and nobody should be editing it.
      requiredRecord:
        isCustom && serverIp
          ? { type: 'A', name: dnsRecordName(domain!), value: serverIp, full: domain }
          : null,
      resolvedTo,
      pointsHere: !!serverIp && resolvedTo.includes(serverIp),
      // Cloudflare's proxy answers with its own addresses, never the server's.
      behindCloudflare: !!serverIp && !resolvedTo.includes(serverIp) && classifyPointing(resolvedTo, serverIp) === 'cloudflare',
      httpsWorking,
      ...(isCustom ? await domainBlockers(domain!) : { ipv6: [], caaBlocked: false }),
      lastError: httpsWorking ? null : deployment.sslLastError,
      certificateExpiresAt: deployment.sslExpiresAt,
      redirectWww: deployment.redirectWww,
      alias,
    });
  } catch (error) {
    console.error('Domain status error:', error);
    res.status(500).json({ error: 'Failed to check domain' });
  }
});

/** The databases an app is linked to: its link rows, plus the one it records as its own (a marketplace install's). */
async function databasesLinkedTo(deploymentId: string) {
  const select = { id: true, name: true, engine: true, status: true, serverId: true, containerName: true, port: true } as const;
  const links = await (prisma as any).deploymentDatabaseLink.findMany({ where: { deploymentId }, select: { database: { select } } });
  const row = await prisma.deployment.findUnique({ where: { id: deploymentId }, select: { linkedDatabaseId: true } as any });
  const ownId = (row as any)?.linkedDatabaseId as string | null | undefined;
  const own = ownId ? await prisma.database.findUnique({ where: { id: ownId }, select }) : null;
  return mergeLinkedDatabases(links.map((l: any) => l.database), [own]);
}

router.get('/:id/linked-databases', async (req: AuthRequest, res) => {
  try {
    const deployment = await prisma.deployment.findFirst({
      where: deploymentWhereForDeveloper(req.params.id, req.user!.userId) as any,
      select: { id: true },
    });
    if (!deployment) return res.status(404).json({ error: 'Deployment not found' });

    const databases = await databasesLinkedTo(req.params.id);
    res.json({ databases: databases.map(({ id, name, engine, status }) => ({ id, name, engine, status })) });
  } catch (error) {
    console.error('Linked databases error:', error);
    res.status(500).json({ error: 'Could not load linked databases' });
  }
});

router.delete('/:id', assertDeploymentServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const deploymentId = req.params.id;
    const userId = req.user!.userId;

    const existing = await prisma.deployment.findFirst({
      where: deploymentWhereForDeveloper(deploymentId, userId) as any,
      include: { backups: true },
    });

    if (!existing) {
      return res.status(404).json({ error: 'Deployment not found' });
    }

    // 1. Delete backups from S3
    try {
      if (existing.backups && existing.backups.length > 0) {
        for (const backup of existing.backups) {
          console.log(`Deleting backup ${backup.id} from S3 bucket ${backup.bucketName}...`);
          await deleteBackupObject(backup.bucketName, backup.s3Key);
        }
      }
    } catch (s3Error) {
      console.error('Failed to delete some S3 backups:', s3Error);
      // Continue anyway, we don't want to block app deletion if S3 fails
    }

    // 2. Delete the ECR repo - nothing will ever redeploy this image once the
    // Deployment row is gone. Skipping this used to leave the repo (and all
    // its stored image layers) around forever; a live audit found 265 of 281
    // app-* repos were exactly this kind of orphaned leftover, ~178GB of
    // dead storage that had been accumulating since inception.
    // Hosted only: a self-hosted install builds on its own server and has no registry to clean.
    if (cleansAwsRegistry()) {
      try {
        await awsService.deleteECRRepository(`app-${existing.id.toLowerCase()}`);
      } catch (ecrError) {
        console.error('Failed to delete ECR repository:', ecrError);
        // Continue anyway, same reasoning as the S3 cleanup above
      }
    }

    // Trigger cleanup on the VPS
    // Queue and return. No waiting.
    //
    // This used to poll for up to ten seconds before responding, so the dialog
    // stayed open that whole time for something the user had already decided.
    // The wait existed to know whether to delete the row, and it is no longer
    // needed: the row is marked 'deleting' either way, and the agent's result
    // handler removes it and emits deployment-deleted when the container is
    // actually gone. The card disappears on that event instead of on this
    // response, which is both faster and more honest.
    try {
      await DeploymentService.triggerRemoval(req.params.id);
    } catch (e) {
      console.error('Failed to trigger removal action on VPS:', e);
    }

    await prisma.deployment.updateMany({
      where: { id: req.params.id },
      data: { status: 'deleting' },
    });

    // Opt-in, and only the databases tied to this app: the ones it was linked to or imported with, and the one a
    // marketplace install provisioned for it. Same mark-then-confirm shape as deleting a database directly, so a failed
    // cleanup leaves a visible row rather than an orphaned container.
    if (req.query.deleteDatabases === 'true') {
      for (const db of await databasesLinkedTo(req.params.id)) {
        try {
          await prisma.serverAction.create({
            data: {
              serverId: db.serverId,
              type: 'remove_database',
              performedBy: req.user!.userId,
              payload: {
                databaseId: db.id,
                containerName: db.containerName,
                // The user asked for the database to go, so its data goes too.
                // Leaving the volume would keep the disk usage with nothing
                // able to reach it.
                deleteVolume: true,
                port: db.port,
              },
              status: 'pending',
            },
          });
          await prisma.database.update({ where: { id: db.id }, data: { status: 'deleting' } });
        } catch (err) {
          console.error(`[Delete] Could not queue removal of database ${db.id}:`, err);
        }
      }
    }

    createNotification(req.user!.userId, {
      title: 'Removing deployment',
      message: `${existing.name} is being removed from your server.`,
      type: 'info',
      category: 'Deployments',
    });

    audit({ userId: req.user!.userId, action: 'deploy_deleted', status: 'success', message: `App "${existing.name}" deleted`, ipAddress: req.ip, serverId: existing.serverId });

    res.json({ message: 'Removing this app. It will disappear once the server confirms.', pending: true });
  } catch (error) {
    console.error('Delete deployment error:', error);
    res.status(500).json({ error: 'Failed to delete deployment' });
  }
});

// Enable SSL for deployment
router.post('/:id/enable-ssl', assertDeploymentServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const { email } = req.body;
    const deployment = await prisma.deployment.findFirst({
      where: deploymentWhereForDeveloper(req.params.id, req.user!.userId) as any,
    });

    if (!deployment) {
      return res.status(404).json({ error: 'Deployment not found' });
    }

    if (!deployment.domain) {
      return res.status(400).json({ error: 'Deployment has no domain configured' });
    }

    await DeploymentService.triggerSsl(deployment.id, email);

    res.json({ message: 'SSL activation process started' });
  } catch (error) {
    console.error('[SSL] Enable SSL error:', error);
    res
      .status(500)
      .json({ error: error instanceof Error ? error.message : 'Failed to trigger SSL activation' });
  }
});

// ── Auto-deploy (GitHub webhook) ──────────────────────────────────────────────

router.post('/:id/auto-deploy', assertDeploymentServerNotLocked, checkPlanLimit('autoDeploy'), async (req: AuthRequest, res) => {
  try {
    const deployment = await (prisma.deployment as any).findFirst({
      where: deploymentWhereForDeveloper(req.params.id, req.user!.userId),
    });
    if (!deployment) return res.status(404).json({ error: 'Deployment not found' });

    const match = deployment.gitUrl?.match(/github\.com[:/](.+?)\/(.+?)(?:\.git)?$/);
    if (!match) return res.status(400).json({ error: 'Deployment does not use a GitHub repository' });
    const [, owner, repo] = match;

    const user = await (prisma.user as any).findUnique({ where: { id: req.user!.userId } });
    const resolved = await GitHubAppService.getTokenForRepo(req.user!.userId, owner, repo, user?.githubAccessToken);
    if (!resolved) return res.status(400).json({ error: 'GitHub account not connected' });

    if (!process.env.APP_URL) return res.status(500).json({ error: 'APP_URL is not configured on the server. Contact support.' });

    const secret = crypto.randomBytes(32).toString('hex');
    // An address of its own: a second app on the same repository used to delete this one's hook.
    const hook = await GitHubService.setupWebhook(resolved.token, owner, repo, webhookUrlFor(deployment.id), secret);

    await (prisma.deployment as any).update({
      where: { id: deployment.id },
      data: { autoDeploy: true, webhookSecret: secret, webhookId: hook.id, webhookState: 'ok', webhookProblem: null, webhookCheckedAt: new Date() },
    });

    res.json({ success: true, webhookId: hook.id });
  } catch (e: any) {
    // GitHub's own "Not Found" told nobody that it means Symplax may not manage the hooks.
    if (e?.status === 403 || e?.status === 404) {
      return res.status(400).json({ error: 'GitHub did not let Symplax add a webhook to this repository. Its owner or an admin needs to give Symplax access to it.' });
    }
    res.status(500).json({ error: e.message || 'Failed to enable auto-deploy' });
  }
});

router.delete('/:id/auto-deploy', assertDeploymentServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const deployment = await (prisma.deployment as any).findFirst({
      where: deploymentWhereForDeveloper(req.params.id, req.user!.userId),
    });
    if (!deployment) return res.status(404).json({ error: 'Deployment not found' });

    if (deployment.webhookId) {
      const match = deployment.gitUrl?.match(/github\.com[:/](.+?)\/(.+?)(?:\.git)?$/);
      if (match) {
        const user = await (prisma.user as any).findUnique({ where: { id: req.user!.userId } });
        const resolved = await GitHubAppService.getTokenForRepo(req.user!.userId, match[1], match[2], user?.githubAccessToken);
        if (resolved) {
          try {
            await GitHubService.deleteWebhook(resolved.token, match[1], match[2], deployment.webhookId);
          } catch { /* already deleted on GitHub side , ignore */ }
        }
      }
    }

    await (prisma.deployment as any).update({
      where: { id: deployment.id },
      data: { autoDeploy: false, webhookSecret: null, webhookId: null, webhookState: null, webhookProblem: null },
    });

    res.json({ success: true });
  } catch (e: any) {
    res.status(500).json({ error: e.message || 'Failed to disable auto-deploy' });
  }
});

// Each call streams a Claude completion - cap per-user usage so a scripted
// loop can't run up the Anthropic bill under a plan that has ai_analysis enabled.
const explainLogsLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: AuthRequest) => req.user?.userId || ipKeyGenerator(req.ip || 'unknown'),
  message: { error: 'Too many AI analysis requests. Please try again in an hour.' },
});

router.post('/:id/explain-logs', explainLogsLimiter, checkPlanLimit('ai_analysis'), async (req: AuthRequest, res) => {
  try {
    const deployment = await (prisma.deployment as any).findFirst({
      where: deploymentWhereForUser(req.params.id, req.user!.userId),
      include: { server: { select: { name: true } } },
    });
    if (!deployment) return res.status(404).json({ error: 'Deployment not found' });

    const { logs, healthCheck, failureInsight, runtimeLogs } = req.body as {
      logs: { message: string; level: string; timestamp: string }[];
      healthCheck?: any;
      failureInsight?: { title: string; description: string; suggestion: string } | null;
      runtimeLogs?: { src: string; msg: string }[] | null;
    };

    if (!logs?.length) return res.status(400).json({ error: 'No logs provided' });
    // Cap input size - the client only ever needs the last ~40 lines, but
    // nothing stopped an attacker from sending arbitrarily large arrays/strings.
    if (logs.length > 200 || (runtimeLogs?.length || 0) > 200) {
      return res.status(400).json({ error: 'Too many log lines' });
    }
    const oversized = logs.some((l) => (l?.message?.length || 0) > 8000)
      || runtimeLogs?.some((l) => (l?.msg?.length || 0) > 8000);
    if (oversized) {
      return res.status(400).json({ error: 'Log line too large' });
    }

    // The install's own key (hosted has one), else the person's own Buddy key.
    // A self-hosted install usually has neither set up front, and this used to
    // fail with a bare 500 there.
    let apiKey = process.env.ANTHROPIC_API_KEY || '';
    if (!apiKey) {
      const me = await prisma.user.findUnique({ where: { id: req.user!.userId }, select: { anthropicApiKey: true } });
      if (me?.anthropicApiKey) apiKey = decrypt(me.anthropicApiKey);
    }
    if (!apiKey) {
      return res.status(400).json({
        error: 'Explaining a failure needs an Anthropic API key. Add yours in Buddy (the assistant) and try again.',
        code: 'NO_KEY',
      });
    }
    const Anthropic = (await import('@anthropic-ai/sdk')).default;
    const client = new Anthropic({ apiKey });

    // Build rich context
    const failedPhase = logs.findLast((l: any) => l.message.startsWith('EVENT:'))?.message?.split(':')?.[1] || 'UNKNOWN';
    const lastDeployLogs = logs.slice(-40).map((l: any) => `[${l.level.toUpperCase()}] ${l.message}`).join('\n');
    const containerOutput = runtimeLogs?.length
      ? runtimeLogs.map((e) => `[${e.src === 'stderr' ? 'ERR' : 'OUT'}] ${e.msg}`).join('\n')
      : null;

    const contextParts = [
      `App: ${deployment.name}`,
      `Framework: ${deployment.framework || 'unknown'}`,
      `Failed at phase: ${failedPhase}`,
      deployment.startCommand ? `Start command: ${deployment.startCommand}` : null,
      deployment.rootPath ? `Root path: ${deployment.rootPath}` : null,
      healthCheck ? `Health check: TCP ${healthCheck.lastResult?.tcp || 'unknown'}, HTTP ${healthCheck.lastResult?.httpStatus ?? 'none'}, Error: ${healthCheck.lastResult?.error || 'none'}` : null,
    ].filter(Boolean).join('\n');

    const prompt = `You are a DevOps assistant. A deployment failed. Be extremely brief and direct. Focus on what the logs actually say — do not assume Docker or infrastructure issues unless the logs show it.

Format: exactly 2 short sections — **Root Cause** (1 sentence) and **Fix** (1-2 sentences).
If the cause is obvious from the container output, state it plainly. No preamble.

Before recommending "add the missing dependency" for a ModuleNotFoundError,
check whether the traceback shows the error originating from a DIFFERENT
library trying to import it (e.g. \`.../sqlalchemy/dialects/postgresql/psycopg2.py\`
importing psycopg2, rather than the app's own code importing it directly).
That pattern means a driver/dialect mismatch, not a missing package —
e.g. SQLAlchemy's create_async_engine() defaults to the sync psycopg2
dialect when given a bare \`postgresql://\` URL instead of
\`postgresql+asyncpg://\`, even if asyncpg is already installed and unused.
Symplax's own auto-generated DB connection strings use the bare scheme by
default (for compatibility with sync drivers/ORMs), so this is a common,
expected mismatch for async SQLAlchemy apps — the fix is changing the
DATABASE_URL scheme, not installing the module the traceback mentions.

--- CONTEXT ---
${contextParts}

--- DEPLOY LOGS (last 40 lines) ---
${lastDeployLogs}${containerOutput ? `\n\n--- CONTAINER OUTPUT (stdout/stderr) ---\n${containerOutput}` : ''}`;

    // Stream back to client
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Transfer-Encoding', 'chunked');
    res.setHeader('Cache-Control', 'no-cache');

    const stream = client.messages.stream({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 300,
      messages: [{ role: 'user', content: prompt }],
    });

    stream.on('text', (text) => res.write(text));
    await stream.finalMessage();
    res.end();
  } catch (e: any) {
    console.error(`[explain-logs] deployment=${req.params.id}:`, e);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to generate explanation. Please try again.' });
    }
  }
});

// ── GET /:id/next-commit - what a deploy would ship right now ──────────────────
// The newest commit on the app's branch, next to the one that is live, so an
// approval can say exactly what code goes out. Same token lookup as a deploy.
router.get('/:id/next-commit', authenticate, async (req: AuthRequest, res) => {
  try {
    const deployment = await prisma.deployment.findFirst({
      where: deploymentWhereForUser(req.params.id, req.user!.userId) as any,
      select: { gitUrl: true, branch: true, lastCommitSha: true, userId: true },
    });
    if (!deployment) return res.status(404).json({ error: 'Deployment not found' });
    const branch = deployment.branch || 'main';
    const base = { branch, liveSha: deployment.lastCommitSha ?? null };
    const match = deployment.gitUrl?.match(/github\.com[:/](.+?)\/(.+?)(?:\.git)?$/);
    if (!match) return res.json({ ...base, next: null });
    const owner = await prisma.user.findUnique({ where: { id: deployment.userId }, select: { githubAccessToken: true } });
    const resolved = await GitHubAppService.getTokenForRepo(deployment.userId, match[1], match[2], owner?.githubAccessToken).catch(() => null);
    const next = await GitHubService.getBranchLastCommit(resolved?.token, match[1], match[2], branch).catch(() => null);
    res.json({ ...base, next });
  } catch {
    res.status(500).json({ error: 'Could not look up the latest commit' });
  }
});

// ── GET /:id/branches - list GitHub branches for this deployment ──────────────
router.get('/:id/branches', authenticate, async (req: AuthRequest, res) => {
  try {
    const deployment = await prisma.deployment.findFirst({
      where: deploymentWhereForDeveloper(req.params.id, req.user!.userId) as any,
      select: { gitUrl: true },
    });
    if (!deployment) return res.status(404).json({ error: 'Deployment not found' });

    const match = deployment.gitUrl?.match(/github\.com[:/](.+?)\/(.+?)(?:\.git)?$/);
    if (!match) return res.json({ branches: [] });

    const user = await prisma.user.findUnique({
      where: { id: req.user!.userId },
      select: { githubAccessToken: true },
    });
    const resolved = await GitHubAppService.getTokenForRepo(req.user!.userId, match[1], match[2], user?.githubAccessToken);
    if (!resolved) return res.json({ branches: [] });

    const branches = await GitHubService.getRepoBranches(resolved.token, match[1], match[2]);
    res.json({ branches: branches.map((b: any) => b.name) });
  } catch {
    res.json({ branches: [] });
  }
});

// ── POST /:id/deploy-hook - generate a deploy hook secret ─────────────────────
router.post('/:id/deploy-hook', authenticate, async (req: AuthRequest, res) => {
  try {
    const deployment = await prisma.deployment.findFirst({
      where: deploymentWhereForDeveloper(req.params.id, req.user!.userId) as any,
    });
    if (!deployment) return res.status(404).json({ error: 'Deployment not found' });

    // The hook URL is a credential: whoever holds it can deploy. Same audience as
    // every other secret, so a developer cannot mint one and read it back.
    if (!(await mayViewSecretsOnServer(req.user!.userId, deployment.serverId))) {
      return res.status(403).json({ error: 'Only the owner and admins can create a deploy hook.' });
    }

    const secret = require('crypto').randomBytes(32).toString('hex');
    await prisma.deployment.update({
      where: { id: deployment.id },
      data: { deployHookSecret: secret } as any,
    });

    const backendUrl = (process.env.AGENT_API_URL || 'http://localhost:3001/api').replace(/\/api\/?$/, '');
    const hookUrl = `${backendUrl}/api/webhooks/deploy-hook/${deployment.id}/${secret}`;
    res.json({ hookUrl, secret });
  } catch (err) {
    res.status(500).json({ error: 'Failed to generate deploy hook' });
  }
});

// Note: POST /:id/deploy-hook/:secret is in webhook.routes.ts (public, no auth)

// ── PATCH /:id/cicd - update CI/CD settings ───────────────────────────────────
router.patch('/:id/cicd', assertDeploymentServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const {
      watchPaths, ignoredPaths, slackWebhook, discordWebhook,
      emailNotifications, concurrentBuilds, deployTimeout, deployOnPr,
      releaseCommand,
    } = req.body;

    const deployment = await prisma.deployment.findFirst({
      where: deploymentWhereForDeveloper(req.params.id, req.user!.userId) as any,
    });
    if (!deployment) return res.status(404).json({ error: 'Deployment not found' });

    await prisma.deployment.update({
      where: { id: deployment.id },
      data: {
        ...(watchPaths !== undefined ? { watchPaths: watchPaths || null } as any : {}),
        ...(ignoredPaths !== undefined ? { ignoredPaths: ignoredPaths || null } as any : {}),
        ...(slackWebhook !== undefined ? { slackWebhook: slackWebhook || null } as any : {}),
        ...(discordWebhook !== undefined ? { discordWebhook: discordWebhook || null } as any : {}),
        ...(emailNotifications !== undefined ? { emailNotifications } as any : {}),
        ...(concurrentBuilds !== undefined ? { concurrentBuilds } as any : {}),
        ...(deployTimeout !== undefined ? { deployTimeout: Number(deployTimeout) } as any : {}),
        ...(deployOnPr !== undefined ? { deployOnPr } as any : {}),
        ...(releaseCommand !== undefined ? { releaseCommand: releaseCommand || null } as any : {}),
      },
    });

    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update CI/CD settings' });
  }
});

export default router;
