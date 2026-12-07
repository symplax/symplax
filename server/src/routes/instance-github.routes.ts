/**
 * Setting up GitHub on a self-hosted install, from the dashboard.
 *
 * GitHub can create an app from a manifest: the admin's browser posts the
 * manifest to GitHub, they confirm (and may rename it), and GitHub sends them
 * back to /created with a one-time code. That code is exchanged for the app's
 * id, private key and OAuth credentials, which are kept encrypted; see
 * lib/github-config. Nothing is copied by hand.
 *
 * Hosted is set up through the environment, so none of this applies there.
 */
import { Router, Request, Response } from 'express';
import { authenticate, AuthRequest } from '../middleware/auth';
import { requireAdmin } from '../middleware/requireAdmin';
import { prisma } from '../lib/prisma';
import { isSelfHosted } from '../lib/instance';
import { githubConfig, githubConfigured, githubSource, saveGithubConfig } from '../lib/github-config';
import { signState, verifyState } from '../lib/oauth-state';

const router = Router();

/** The API's public address, which GitHub sends people back to. */
function apiBase(req: Request): string {
  const fromEnv = (process.env.SYMPLAX_API_URL || '').replace(/\/+$/, '').replace(/\/api$/, '');
  return fromEnv || `${req.protocol}://${req.get('host')}`;
}
const frontend = () => (process.env.FRONTEND_URL || 'http://localhost:3000').replace(/\/+$/, '');

/**
 * What Symplax needs from GitHub: to read code and add push webhooks. The same
 * three permissions as hosted's own app. Not email access: GitHub refuses it in
 * a manifest, and connecting GitHub to an account does not need it.
 */
export function githubManifest(api: string, site: string) {
  const host = (() => { try { return new URL(site).hostname; } catch { return 'self-hosted'; } })();
  return {
    // GitHub app names are unique across GitHub, and capped at 34 characters.
    // The admin can change it on GitHub's page before creating it.
    name: `Symplax ${host}`.slice(0, 34),
    url: site,
    redirect_url: `${api}/api/instance/github/created`,
    callback_urls: [`${api}/api/github/callback`],
    setup_url: `${api}/api/github/app/callback`,
    setup_on_update: true,
    public: false,
    default_permissions: {
      contents: 'read',
      metadata: 'read',
      repository_hooks: 'write',
    },
  };
}

router.get('/', authenticate, requireAdmin, (_req, res) => {
  const c = githubConfig();
  res.json({ selfHosted: isSelfHosted(), configured: githubConfigured(), source: githubSource(), slug: c.slug ?? null });
});

/** Where the admin's browser posts the manifest, and the manifest itself. */
router.post('/manifest', authenticate, requireAdmin, (req: AuthRequest, res: Response) => {
  if (!isSelfHosted()) return res.status(400).json({ error: 'Hosted Symplax is set up through its environment.' });
  if (githubSource() === 'env') return res.status(409).json({ error: 'GitHub is set up through this install\'s environment. Change it there.' });
  const org = String(req.body?.organization || '').trim();
  if (org && !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(org)) return res.status(400).json({ error: 'That is not a GitHub organization name.' });
  const state = signState(req.user!.userId);
  const action = org
    ? `https://github.com/organizations/${org}/settings/apps/new?state=${encodeURIComponent(state)}`
    : `https://github.com/settings/apps/new?state=${encodeURIComponent(state)}`;
  res.json({ action, manifest: githubManifest(apiBase(req), frontend()) });
});

/** GitHub sends the admin back here once the app exists. */
router.get('/created', async (req: Request, res: Response) => {
  const back = (q: string) => res.redirect(`${frontend()}/dashboard/settings?tab=github&${q}`);
  const code = String(req.query.code || '');
  const state = verifyState(String(req.query.state || ''));
  if (!isSelfHosted() || !code || !/^[A-Za-z0-9_-]+$/.test(code) || !state) return back('github=failed');
  const user = await prisma.user.findUnique({ where: { id: state.userId }, select: { isAdmin: true } });
  if (!user?.isAdmin) return back('github=failed');
  try {
    const r = await fetch(`https://api.github.com/app-manifests/${code}/conversions`, {
      method: 'POST',
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Symplax' },
    });
    if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
    const app = await r.json() as { id: number; slug: string; pem: string; client_id: string; client_secret: string };
    if (!app.id || !app.pem || !app.client_id || !app.client_secret || !app.slug) throw new Error('GitHub left something out');
    await saveGithubConfig({
      appId: String(app.id), slug: app.slug, privateKey: app.pem, clientId: app.client_id, clientSecret: app.client_secret,
    });
    console.log(`[GitHub] Self-hosted GitHub App created: ${app.slug}`);
    return back('github=connected');
  } catch (e) {
    console.error('[GitHub] Could not finish creating the GitHub App:', (e as Error).message);
    return back('github=failed');
  }
});

export default router;
