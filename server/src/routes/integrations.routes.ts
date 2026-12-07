import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { authenticate, AuthRequest } from '../middleware/auth';
import { encrypt, decrypt } from '../lib/encryption';
import { listProjects, verifyToken, RailwayApiError } from '../lib/railway-api';
import { planFromRailway, RailwayPlanError } from '../lib/railway-plan';
import { GitHubAppService } from '../services/github-app.service';
import { runRailwayImport, RailwayImportError } from '../services/railway-import.service';
import { audit } from '../lib/audit';

/**
 * Importing a project from another platform.
 *
 * Railway first, because it is the one people actually arrive from and because
 * its API is good enough to read a project properly rather than guess at it.
 *
 * Everything here is read-only against Railway and creates nothing in Symplax.
 * The import itself is a separate, explicit step: these endpoints exist so a
 * person can see exactly what would be created, and what would not, before any
 * of it exists. A half-understood import that runs anyway is the failure mode
 * worth designing against, since the project looks like it moved and then
 * behaves as though half of it did not.
 */

const router = Router();
router.use(authenticate);

/** Turn an upstream failure into something worth showing a person. */
function sendError(res: any, err: unknown) {
  if (err instanceof RailwayApiError) {
    return res.status(err.status === 429 ? 429 : 400).json({ error: err.message });
  }
  if (err instanceof RailwayPlanError) {
    return res.status(400).json({ error: err.message });
  }
  // Anything reaching here is ours, not Railway's, and saying otherwise sends
  // someone to check their token when the fault is on this side. That is not
  // hypothetical: the first real failure of this endpoint was a missing
  // database column, reported as a problem talking to Railway.
  console.error('[integrations/railway]', err);
  const detail = err instanceof Error ? err.message : '';
  const isSchema = /column|relation|does not exist|Unknown arg|prisma/i.test(detail);
  return res.status(500).json({
    error: isSchema
      ? 'Symplax is not set up for this yet. The server needs its database schema updated.'
      : 'Something went wrong on our side. Nothing was changed.',
  });
}

async function railwayTokenFor(userId: string): Promise<string | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { railwayToken: true },
  });
  if (!user?.railwayToken) return null;
  try {
    return decrypt(user.railwayToken);
  } catch {
    // A token that cannot be decrypted is as good as absent, and saying so is
    // better than a 500 that looks like Railway is down.
    return null;
  }
}

/**
 * Store a Railway token, after proving it works.
 *
 * Verified before it is saved, not after. A token is pasted by hand and the
 * usual failure is a truncated copy, so the difference between finding out now
 * and finding out on the next screen is the difference between a typo and a
 * mystery.
 */
/**
 * How a connected token is described in the UI.
 *
 * verifyToken names the account or, for a workspace token, the workspace. This
 * fallback is for the remaining case: a token that can list projects but can
 * read neither. Describing what it reaches still beats "Railway account", which
 * leaves someone unable to tell two connected tokens apart.
 */
function accountLabel(account: { label: string | null; projectCount: number }): string {
  return (
    account.label ||
    `Railway workspace (${account.projectCount} project${account.projectCount === 1 ? '' : 's'})`
  );
}

/** What accountLabel produces when it could not read a name. */
const UNNAMED = /^Railway workspace \(/;

router.post('/railway/connect', async (req: AuthRequest, res) => {
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  if (!token) return res.status(400).json({ error: 'Paste your Railway API token.' });

  try {
    const label = accountLabel(await verifyToken(token));

    await prisma.user.update({
      where: { id: req.user!.userId },
      data: {
        railwayToken: encrypt(token),
        railwayAccountLabel: label,
        railwayConnectedAt: new Date(),
      },
    });

    // The token is never echoed back, not even partially.
    return res.json({ connected: true, account: label });
  } catch (err) {
    return sendError(res, err);
  }
});

/** Whether a token is stored, and whose. Never the token itself. */
router.get('/railway/status', async (req: AuthRequest, res) => {
  const user = await prisma.user.findUnique({
    where: { id: req.user!.userId },
    select: { railwayAccountLabel: true, railwayConnectedAt: true, railwayToken: true },
  });
  let account = user?.railwayAccountLabel ?? null;
  if (user?.railwayToken && (!account || UNNAMED.test(account))) {
    try {
      const fresh = accountLabel(await verifyToken(decrypt(user.railwayToken)));
      if (fresh !== account) {
        account = fresh;
        await prisma.user.update({
          where: { id: req.user!.userId },
          data: { railwayAccountLabel: fresh },
        });
      }
    } catch {
      // Railway being unreachable is not a reason to report "not connected".
    }
  }

  return res.json({
    connected: Boolean(user?.railwayToken),
    account,
    connectedAt: user?.railwayConnectedAt ?? null,
  });
});

router.delete('/railway/connect', async (req: AuthRequest, res) => {
  await prisma.user.update({
    where: { id: req.user!.userId },
    data: { railwayToken: null, railwayAccountLabel: null, railwayConnectedAt: null },
  });
  return res.json({ disconnected: true });
});

/** The account's projects, with enough detail to pick one. */
router.get('/railway/projects', async (req: AuthRequest, res) => {
  const token = await railwayTokenFor(req.user!.userId);
  if (!token) return res.status(400).json({ error: 'Connect your Railway account first.' });

  try {
    return res.json({ projects: await listProjects(token) });
  } catch (err) {
    return sendError(res, err);
  }
});

/**
 * What importing this project would create, and what it would not.
 *
 * Read-only, and safe to call repeatedly: nothing here provisions anything or
 * writes to Railway. It does spend Railway's rate limit, about two requests per
 * service, which is why the UI asks for it on demand rather than on a timer.
 */
/**
 * Plan a project, with the two checks that are facts about Symplax rather than
 * about Railway: can we reach the repo, and is the name free.
 *
 * Shared by the plan endpoint and the import endpoint on purpose. If these
 * drifted apart, the screen could show a clean plan while the import applied a
 * different one, which is the sort of disagreement nobody finds until it has
 * already created something.
 */
/** Renames the caller chose, as { railwayServiceName: symplaxName }. */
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
  projectId: string,
  nameOverrides: Record<string, string> = {},
) {
    const environment =
      typeof req.query.environment === 'string'
        ? req.query.environment
        : typeof req.body?.environment === 'string'
          ? req.body.environment
          : undefined;

    const user = await prisma.user.findUnique({
      where: { id: req.user!.userId },
      select: { id: true, githubAccessToken: true },
    });

    // Cached per repo for the length of one plan. A monorepo shows up as
    // several services sharing one repo, and without this each one would cost
    // its own round trip to GitHub to learn the same answer.
    const repoAccess = new Map<string, Promise<boolean>>();
    const canAccessRepo = (repo: string): Promise<boolean> => {
      if (!repoAccess.has(repo)) {
        repoAccess.set(
          repo,
          (async () => {
            const [owner, name] = repo.split('/');
            if (!owner || !name || !user) return false;
            try {
              return await GitHubAppService.canReadRepo(user.id, owner, name, user.githubAccessToken);
            } catch {
              return false;
            }
          })(),
        );
      }
      return repoAccess.get(repo)!;
    };

    const plan = await planFromRailway(token, projectId, { environment, canAccessRepo });

    // An app whose name is already taken on this account.
    //
    // Checked here rather than in the planner because it is a fact about
    // Symplax, not about Railway. Left unchecked it surfaces as a failure
    // partway through creating things, which is the worst moment for it.
    const existing = await prisma.deployment.findMany({
      where: { userId: req.user!.userId },
      select: { name: true },
    });
    const taken = new Set(existing.map((d) => d.name.toLowerCase()));
    for (const app of plan.apps) {
      // A rename clears the collision, so the check runs against the name the
      // app will actually be created with, not the one Railway uses.
      const chosen = (nameOverrides[app.serviceName] || '').trim();
      if (chosen) app.importName = chosen;

      if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(app.importName)) {
        app.blocker = `"${app.importName}" is not a usable app name. Use letters, numbers, dashes and underscores.`;
      } else if (taken.has(app.importName.toLowerCase())) {
        app.blocker = `You already have an app called ${app.importName}.`;
      }
    }

    // Two services renamed to the same thing would collide with each other
    // rather than with anything existing, which the check above cannot see.
    const seen = new Map<string, string>();
    for (const app of plan.apps) {
      const key = app.importName.toLowerCase();
      const first = seen.get(key);
      if (first && !app.blocker) {
        app.blocker = `This would have the same name as ${first}. Give one of them a different name.`;
      } else if (!first) {
        seen.set(key, app.serviceName);
      }
    }

  // Surfaced as flags so the confirmation screen can block without
  // re-deriving the rules. A database with no public endpoint can still be
  // created empty; what it cannot do is have its data moved across, and
  // Railway offers no API to open one.
  const blocked = [
    ...plan.databases.filter((d) => d.blocker),
    ...plan.apps.filter((a) => a.blocker),
  ];
  const dangling = plan.apps.flatMap((a) => a.references.filter((r) => r.dangling));

  // What pressing Import would actually create. A blocked service is not one
  // of them: it is reported above the list as something to resolve first, and
  // counting it here made the button promise an app that the review beneath it
  // did not show. The counts and the list now come from the same filter.
  const creatableApps = plan.apps.filter((a) => !a.blocker);
  const creatableDatabases = plan.databases.filter((d) => !d.blocker);

  return {
    plan,
    summary: {
      willCreate: creatableApps.length + creatableDatabases.length,
      apps: creatableApps.length,
      databases: creatableDatabases.length,
      skipped: plan.skipped.length,
      // Anything the person has to resolve before this import can run.
      needsAction: blocked.length,
      // Variables reading from a service that is not coming across. Not a
      // blocker, since the import still works, but the app will start with a
      // value it cannot fill and that is worth saying out loud first.
      danglingReferences: dangling.length,
      // Distinguishes "nothing to import" from "a plan with nothing blocked",
      // which otherwise look identical on screen.
      empty: plan.apps.length === 0 && plan.databases.length === 0,
    },
  };
}

const planHandler = async (req: AuthRequest, res: any) => {
  const token = await railwayTokenFor(req.user!.userId);
  if (!token) return res.status(400).json({ error: 'Connect your Railway account first.' });
  try {
    const { plan, summary } = await buildPlan(req, token, req.params.id, nameOverridesFrom(req));
    return res.json({ ...plan, summary });
  } catch (err) {
    return sendError(res, err);
  }
};

// GET for the first look, POST for a recheck that carries renames.
//
// A plan is a read and GET is right for it, but a recheck has input: once
// someone renames an app to clear a collision, the answer depends on the name
// they chose. Encoding a map of names into a query string to preserve the verb
// would be worse than having both.
router.get('/railway/projects/:id/plan', planHandler);
router.post('/railway/projects/:id/plan', planHandler);

/**
 * Create everything the plan described.
 *
 * The plan is re-read from Railway here and never accepted from the browser.
 * It is a description of what will be created, not an instruction the client
 * authors, and taking one over the wire would let anyone post a list of
 * databases to provision on a server they can reach.
 */
router.post('/railway/projects/:id/import', async (req: AuthRequest, res) => {
  const token = await railwayTokenFor(req.user!.userId);
  if (!token) return res.status(400).json({ error: 'Connect your Railway account first.' });

  const serverId = typeof req.body?.serverId === 'string' ? req.body.serverId : '';
  if (!serverId) return res.status(400).json({ error: 'Choose a server to import onto.' });

  try {
    const { plan } = await buildPlan(req, token, req.params.id, nameOverridesFrom(req));
    const result = await runRailwayImport({
      userId: req.user!.userId,
      token,
      plan,
      serverId,
      ipAddress: req.ip,
    });

    audit({
      userId: req.user!.userId,
      action: 'deploy_created',
      status: 'success',
      message: `Railway import "${plan.projectName}" (${result.apps.length} app(s), ${result.databases.length} database(s))`,
      ipAddress: req.ip,
      serverId,
    });

    return res.status(201).json(result);
  } catch (err) {
    if (err instanceof RailwayImportError) {
      // A plan refusal answers in the product's standard shape, so the client
      // opens the upgrade modal rather than showing a message to dismiss.
      if (err.planLimit) {
        return res.status(err.status).json({
          error: 'PLAN_LIMIT_REACHED',
          detail: err.message,
          ...err.planLimit,
        });
      }
      return res.status(err.status).json({ error: err.message, code: err.code });
    }
    return sendError(res, err);
  }
});

export default router;
