import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { authenticate, AuthRequest } from '../middleware/auth';
import { encrypt, decrypt } from '../lib/encryption';
import { verifyToken, listApps, DigitalOceanApiError } from '../lib/digitalocean-api';
import { planFromDigitalOcean, DigitalOceanPlanError } from '../lib/digitalocean-plan';
import { GitHubAppService } from '../services/github-app.service';
import { runDigitalOceanImport, DigitalOceanImportError } from '../services/digitalocean-import.service';
import { audit } from '../lib/audit';

/**
 * Importing an app from DigitalOcean App Platform.
 *
 * The same four steps as the Railway import, and deliberately the same shape:
 * connect, list, plan, import, with the plan read-only and the import a
 * separate explicit act. Someone who has moved one project should recognise
 * the second one entirely.
 *
 * Mounted under the same /integrations prefix as the Railway routes, in its
 * own file because the two together would be six hundred lines of one.
 */

const router = Router();
router.use(authenticate);

function sendError(res: any, err: unknown) {
  if (err instanceof DigitalOceanApiError) {
    return res.status(err.status === 429 ? 429 : 400).json({ error: err.message });
  }
  if (err instanceof DigitalOceanPlanError) {
    return res.status(400).json({ error: err.message });
  }
  if (err instanceof DigitalOceanImportError) {
    // Shaped like every other plan refusal, so a limit opens the upgrade
    // modal rather than a toast that has to be read fast.
    return res.status(err.status).json({ error: err.message, ...(err.planLimit ? { planLimit: err.planLimit } : {}) });
  }
  // Anything here is ours, not DigitalOcean's, and saying otherwise sends
  // someone to check their token when the fault is on this side.
  console.error('[integrations/digitalocean]', err);
  const detail = err instanceof Error ? err.message : '';
  const isSchema = /column|relation|does not exist|Unknown arg|prisma/i.test(detail);
  return res.status(500).json({
    error: isSchema
      ? 'Symplax is not set up for this yet. The server needs its database schema updated.'
      : 'Something went wrong on our side. Nothing was changed.',
  });
}

async function tokenFor(userId: string): Promise<string | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { digitalOceanToken: true },
  });
  if (!user?.digitalOceanToken) return null;
  try {
    return decrypt(user.digitalOceanToken);
  } catch {
    return null;
  }
}

/** How a connected token is described. DigitalOcean has no workspace to name. */
const accountLabel = (appCount: number) =>
  `DigitalOcean (${appCount} app${appCount === 1 ? '' : 's'})`;

router.post('/digitalocean/connect', async (req: AuthRequest, res) => {
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  if (!token) return res.status(400).json({ error: 'Paste your DigitalOcean API token.' });

  try {
    // Verified before it is saved, not after. A token is pasted by hand and
    // the usual failure is a truncated copy, so finding out now is the
    // difference between a typo and a mystery.
    const { appCount } = await verifyToken(token);

    await prisma.user.update({
      where: { id: req.user!.userId },
      data: {
        digitalOceanToken: encrypt(token),
        digitalOceanAccountLabel: accountLabel(appCount),
        digitalOceanConnectedAt: new Date(),
      },
    });

    return res.json({ connected: true, account: accountLabel(appCount) });
  } catch (err) {
    return sendError(res, err);
  }
});

router.get('/digitalocean/status', async (req: AuthRequest, res) => {
  const user = await prisma.user.findUnique({
    where: { id: req.user!.userId },
    select: {
      digitalOceanAccountLabel: true,
      digitalOceanConnectedAt: true,
      digitalOceanToken: true,
    },
  });
  return res.json({
    connected: Boolean(user?.digitalOceanToken),
    account: user?.digitalOceanAccountLabel ?? null,
    connectedAt: user?.digitalOceanConnectedAt ?? null,
  });
});

router.delete('/digitalocean/connect', async (req: AuthRequest, res) => {
  await prisma.user.update({
    where: { id: req.user!.userId },
    data: {
      digitalOceanToken: null,
      digitalOceanAccountLabel: null,
      digitalOceanConnectedAt: null,
    },
  });
  return res.json({ disconnected: true });
});

/**
 * The account's apps.
 *
 * Every element of the listing already carries its whole spec, so this could
 * in principle plan all of them at once. It deliberately does not: a listing
 * is for choosing, and planning thirty apps to show someone a list of names
 * would spend the GitHub access checks of thirty apps to answer one question.
 */
router.get('/digitalocean/apps', async (req: AuthRequest, res) => {
  const token = await tokenFor(req.user!.userId);
  if (!token) return res.status(400).json({ error: 'Connect your DigitalOcean account first.' });

  try {
    const apps = await listApps(token);
    return res.json({
      apps: apps.map((a) => ({
        id: a.id,
        name: a.spec?.name ?? a.id,
        region: a.region?.slug ?? a.spec?.region ?? null,
        liveUrl: a.live_url ?? a.default_ingress ?? null,
        componentCount:
          (a.spec?.services?.length ?? 0)
          + (a.spec?.workers?.length ?? 0)
          + (a.spec?.jobs?.length ?? 0)
          + (a.spec?.static_sites?.length ?? 0)
          + (a.spec?.functions?.length ?? 0),
        databaseCount: a.spec?.databases?.length ?? 0,
        updatedAt: a.updated_at ?? null,
      })),
    });
  } catch (err) {
    return sendError(res, err);
  }
});

function nameOverridesFrom(req: AuthRequest): Record<string, string> {
  const raw = (req.body?.names ?? {}) as unknown;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

async function buildPlan(
  req: AuthRequest,
  token: string,
  appId: string,
  nameOverrides: Record<string, string> = {},
) {
  const user = await prisma.user.findUnique({
    where: { id: req.user!.userId },
    select: { id: true, githubAccessToken: true },
  });

  // Cached per repo for one plan: several components of one app routinely
  // share a repository, and without this each would cost its own round trip
  // to GitHub to learn the same answer.
  const repoAccess = new Map<string, Promise<boolean>>();
  const canAccessRepo = (repo: string): Promise<boolean> => {
    if (!repoAccess.has(repo)) {
      repoAccess.set(repo, (async () => {
        const [owner, name] = repo.split('/');
        if (!owner || !name || !user) return false;
        try {
          return await GitHubAppService.canReadRepo(user.id, owner, name, user.githubAccessToken);
        } catch {
          return false;
        }
      })());
    }
    return repoAccess.get(repo)!;
  };

  const plan = await planFromDigitalOcean(token, appId, { canAccessRepo });

  // A component whose name is already an app here. Checked at this layer
  // rather than in the planner because it is a fact about Symplax, not about
  // DigitalOcean, and left unchecked it surfaces partway through creating
  // things, which is the worst moment for it.
  const existing = await prisma.deployment.findMany({
    where: { userId: req.user!.userId },
    select: { name: true },
  });
  const taken = new Set(existing.map((d) => d.name.toLowerCase()));

  for (const app of plan.apps) {
    const chosen = (nameOverrides[app.componentName] || '').trim();
    if (chosen) app.importName = chosen;

    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(app.importName)) {
      app.blocker = `"${app.importName}" is not a usable app name. Use letters, numbers, dashes and underscores.`;
    } else if (taken.has(app.importName.toLowerCase())) {
      app.blocker = `You already have an app called ${app.importName}.`;
    }
  }

  // Two components renamed to the same thing collide with each other rather
  // than with anything existing, which the check above cannot see.
  const seen = new Map<string, string>();
  for (const app of plan.apps) {
    const key = app.importName.toLowerCase();
    const first = seen.get(key);
    if (first && !app.blocker) {
      app.blocker = `This would have the same name as ${first}. Give one of them a different name.`;
    } else if (!first) {
      seen.set(key, app.componentName);
    }
  }

  const blocked = [
    ...plan.databases.filter((d) => d.blocker),
    ...plan.apps.filter((a) => a.blocker),
  ];
  const dangling = plan.apps.flatMap((a) => a.references.filter((r) => r.dangling));
  // Every secret key across the app, which the review asks for. Counted rather
  // than listed here because the review needs them per app to put an input
  // beside each one.
  const secrets = plan.apps.flatMap((a) => a.secretKeys);

  const creatableApps = plan.apps.filter((a) => !a.blocker);
  const creatableDatabases = plan.databases.filter((d) => !d.blocker);

  return {
    plan,
    summary: {
      willCreate: creatableApps.length + creatableDatabases.length,
      apps: creatableApps.length,
      databases: creatableDatabases.length,
      skipped: plan.skipped.length,
      needsAction: blocked.length,
      danglingReferences: dangling.length,
      // Not a blocker. DigitalOcean will not reveal these values to anyone, so
      // waiting for them would mean waiting forever; the review collects what
      // the person has and reports the rest as unset.
      secrets: secrets.length,
      empty: plan.apps.length === 0 && plan.databases.length === 0,
    },
  };
}

const planHandler = async (req: AuthRequest, res: any) => {
  const token = await tokenFor(req.user!.userId);
  if (!token) return res.status(400).json({ error: 'Connect your DigitalOcean account first.' });
  try {
    const { plan, summary } = await buildPlan(req, token, req.params.id, nameOverridesFrom(req));
    return res.json({ ...plan, summary });
  } catch (err) {
    return sendError(res, err);
  }
};

// GET for the first look, POST for a recheck carrying renames. Same reasoning
// as the Railway routes: a plan is a read, but a recheck has input.
router.get('/digitalocean/apps/:id/plan', planHandler);
router.post('/digitalocean/apps/:id/plan', planHandler);

/**
 * Create everything the plan described.
 *
 * The plan is re-read from DigitalOcean here and never accepted from the
 * browser. It describes what will be created; it is not an instruction the
 * client authors, and taking one over the wire would let anyone post a list
 * of databases to provision on a server they can reach.
 *
 * `secrets` is the exception, and has to be: those values exist nowhere else.
 * DigitalOcean will not reveal them, so the only place they can come from is
 * the person doing the import.
 */
router.post('/digitalocean/apps/:id/import', async (req: AuthRequest, res) => {
  const token = await tokenFor(req.user!.userId);
  if (!token) return res.status(400).json({ error: 'Connect your DigitalOcean account first.' });

  const serverId = typeof req.body?.serverId === 'string' ? req.body.serverId : '';
  if (!serverId) return res.status(400).json({ error: 'Choose a server to import onto.' });

  const rawSecrets = (req.body?.secrets ?? {}) as unknown;
  const secrets: Record<string, string> = {};
  if (rawSecrets && typeof rawSecrets === 'object' && !Array.isArray(rawSecrets)) {
    for (const [k, v] of Object.entries(rawSecrets as Record<string, unknown>)) {
      if (typeof v === 'string') secrets[k] = v;
    }
  }

  try {
    const { plan } = await buildPlan(req, token, req.params.id, nameOverridesFrom(req));
    const result = await runDigitalOceanImport({
      userId: req.user!.userId,
      token,
      plan,
      serverId,
      secrets,
      ipAddress: req.ip,
    });

    audit({
      userId: req.user!.userId,
      action: 'deploy_created',
      status: 'success',
      message: `DigitalOcean import "${plan.appName}" (${result.apps.length} app(s), ${result.databases.length} database(s))`,
      ipAddress: req.ip,
      serverId,
    });

    return res.json(result);
  } catch (err) {
    return sendError(res, err);
  }
});

export default router;
