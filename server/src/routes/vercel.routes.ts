import { Router } from 'express';
import { prisma } from '../lib/prisma';
import { authenticate, AuthRequest } from '../middleware/auth';
import { encrypt, decrypt } from '../lib/encryption';
import { verifyToken, listProjects, VercelApiError } from '../lib/vercel-api';
import { planFromVercel, VercelPlanError } from '../lib/vercel-plan';
import { GitHubAppService } from '../services/github-app.service';
import { GitHubService } from '../services/github.service';
import { runVercelImport, VercelImportError } from '../services/vercel-import.service';
import { audit } from '../lib/audit';

/**
 * Importing a project from Vercel.
 *
 * The same four steps as the other two importers, and deliberately the same
 * shape. The differences are in what gets read, not in how it is presented:
 * there is one project rather than a list of components, there are no
 * databases to provision, and one file has to be read out of the repository
 * because the API cannot see it.
 */

const router = Router();
router.use(authenticate);

function sendError(res: any, err: unknown) {
  if (err instanceof VercelApiError) {
    return res.status(err.status === 429 ? 429 : 400).json({ error: err.message });
  }
  if (err instanceof VercelPlanError) {
    return res.status(400).json({ error: err.message });
  }
  if (err instanceof VercelImportError) {
    return res.status(err.status).json({
      error: err.message,
      ...(err.planLimit ? { planLimit: err.planLimit } : {}),
    });
  }
  console.error('[integrations/vercel]', err);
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
    select: { vercelToken: true },
  });
  if (!user?.vercelToken) return null;
  try { return decrypt(user.vercelToken); } catch { return null; }
}

const accountLabel = (n: number) => `Vercel (${n} project${n === 1 ? '' : 's'})`;

router.post('/vercel/connect', async (req: AuthRequest, res) => {
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  if (!token) return res.status(400).json({ error: 'Paste your Vercel API token.' });

  try {
    const { projectCount } = await verifyToken(token);
    await prisma.user.update({
      where: { id: req.user!.userId },
      data: {
        vercelToken: encrypt(token),
        vercelAccountLabel: accountLabel(projectCount),
        vercelConnectedAt: new Date(),
      },
    });
    return res.json({ connected: true, account: accountLabel(projectCount) });
  } catch (err) {
    return sendError(res, err);
  }
});

router.get('/vercel/status', async (req: AuthRequest, res) => {
  const user = await prisma.user.findUnique({
    where: { id: req.user!.userId },
    select: { vercelAccountLabel: true, vercelConnectedAt: true, vercelToken: true },
  });
  return res.json({
    connected: Boolean(user?.vercelToken),
    account: user?.vercelAccountLabel ?? null,
    connectedAt: user?.vercelConnectedAt ?? null,
  });
});

router.delete('/vercel/connect', async (req: AuthRequest, res) => {
  await prisma.user.update({
    where: { id: req.user!.userId },
    data: { vercelToken: null, vercelAccountLabel: null, vercelConnectedAt: null },
  });
  return res.json({ disconnected: true });
});

router.get('/vercel/projects', async (req: AuthRequest, res) => {
  const token = await tokenFor(req.user!.userId);
  if (!token) return res.status(400).json({ error: 'Connect your Vercel account first.' });
  try {
    const projects = await listProjects(token);
    return res.json({
      projects: projects.map((p) => ({
        id: p.id,
        name: p.name,
        framework: p.framework ?? null,
        repo: p.link?.type === 'github' && p.link.org && p.link.repo
          ? `${p.link.org}/${p.link.repo}`
          : null,
        updatedAt: p.updatedAt ?? null,
      })),
    });
  } catch (err) {
    return sendError(res, err);
  }
});

async function buildPlan(req: AuthRequest, token: string, idOrName: string, nameOverride?: string) {
  const user = await prisma.user.findUnique({
    where: { id: req.user!.userId },
    select: { id: true, githubAccessToken: true },
  });

  /** One GitHub token per repo, shared by the access check and the file read. */
  const repoToken = new Map<string, Promise<string | null>>();
  const tokenForRepo = (repo: string): Promise<string | null> => {
    if (!repoToken.has(repo)) {
      repoToken.set(repo, (async () => {
        const [owner, name] = repo.split('/');
        if (!owner || !name || !user) return null;
        try {
          const resolved = await GitHubAppService.getTokenForRepo(
            user.id, owner, name, user.githubAccessToken,
          );
          return resolved?.token ?? null;
        } catch { return null; }
      })());
    }
    return repoToken.get(repo)!;
  };

  const canAccessRepo = async (repo: string) => {
    const [owner, name] = repo.split('/');
    if (!owner || !name || !user) return false;
    return GitHubAppService.canReadRepo(user.id, owner, name, user.githubAccessToken);
  };

  /**
   * One file out of the repository.
   *
   * Only for vercel.json and vercel.ts, and only because the API cannot see
   * them: rewrites and redirects live there, nothing off Vercel honours them,
   * and an import that loses them builds, starts, passes its health check and
   * quietly 404s a subset of routes. Costs nothing extra, since the access
   * check above has already fetched a token for this repo.
   */
  const readRepoFile = async (repo: string, path: string): Promise<string | null> => {
    const gh = await tokenForRepo(repo);
    if (!gh) return null;
    const [owner, name] = repo.split('/');
    try {
      const data: any = await GitHubService.getRepoContents(gh, owner, name, path);
      if (!data || Array.isArray(data) || typeof data.content !== 'string') return null;
      return Buffer.from(data.content, 'base64').toString('utf8');
    } catch {
      // A missing file is the common case and is not an error.
      return null;
    }
  };

  const plan = await planFromVercel(token, idOrName, { canAccessRepo, readRepoFile });

  if (plan.app) {
    const chosen = (nameOverride ?? '').trim();
    if (chosen) plan.app.importName = chosen;

    const existing = await prisma.deployment.findMany({
      where: { userId: req.user!.userId },
      select: { name: true },
    });
    const taken = new Set(existing.map((d) => d.name.toLowerCase()));
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(plan.app.importName)) {
      plan.app.blocker = `"${plan.app.importName}" is not a usable app name. Use letters, numbers, dashes and underscores.`;
    } else if (taken.has(plan.app.importName.toLowerCase())) {
      plan.app.blocker = `You already have an app called ${plan.app.importName}.`;
    }
  }

  const needsAction = plan.app?.blocker ? 1 : 0;
  return {
    plan,
    summary: {
      willCreate: plan.app && !plan.app.blocker ? 1 : 0,
      needsAction,
      secrets: plan.app?.secretKeys.length ?? 0,
      skipped: plan.skipped.length,
      // Distinguishes "this project cannot be imported" from "it can, once
      // you resolve something", which otherwise look identical on screen.
      empty: plan.app === null,
    },
  };
}

const planHandler = async (req: AuthRequest, res: any) => {
  const token = await tokenFor(req.user!.userId);
  if (!token) return res.status(400).json({ error: 'Connect your Vercel account first.' });
  try {
    const name = typeof req.body?.name === 'string' ? req.body.name : undefined;
    const { plan, summary } = await buildPlan(req, token, req.params.id, name);
    return res.json({ ...plan, summary });
  } catch (err) {
    return sendError(res, err);
  }
};

router.get('/vercel/projects/:id/plan', planHandler);
router.post('/vercel/projects/:id/plan', planHandler);

router.post('/vercel/projects/:id/import', async (req: AuthRequest, res) => {
  const token = await tokenFor(req.user!.userId);
  if (!token) return res.status(400).json({ error: 'Connect your Vercel account first.' });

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
    const name = typeof req.body?.name === 'string' ? req.body.name : undefined;
    const { plan } = await buildPlan(req, token, req.params.id, name);
    const result = await runVercelImport({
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
      message: `Vercel import "${plan.projectName}"`,
      ipAddress: req.ip,
      serverId,
    });

    return res.json(result);
  } catch (err) {
    return sendError(res, err);
  }
});

export default router;
