import { Router } from 'express';
import { decrypt } from '../services/encryption.service';
import { prisma } from '../lib/prisma';
import { authenticate, AuthRequest } from '../middleware/auth';
import { GitHubAppService } from '../services/github-app.service';
import { signState, verifyState } from '../lib/oauth-state';

const router = Router();

// Start installation - mirrors /api/github/connect's shape (JSON {url}, the
// frontend navigates itself) since this is called via an authenticated
// fetch, not a server-side redirect.
router.get('/install', authenticate, (req: AuthRequest, res) => {
  try {
    const state = signState(req.user!.userId);
    res.json({ url: GitHubAppService.getInstallUrl(state) });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// GitHub redirects here after the user installs (or updates) the App.
// No Symplax session is attached to this request - state is how we recover
// which user initiated it, same as the OAuth /callback. BUT: the "add more
// repos" flow (getConfigureUrl, hit via /configure) links straight to GitHub's
// manage-installation page, which never had a state param attached in the
// first place, so GitHub has nothing to echo back on that path. That's fine -
// an installation being updated always already belongs to a known user, found
// directly by installation id, no state needed. state is only required for a
// genuinely new install, which always goes through /install and always
// carries one.
router.get('/callback', async (req, res) => {
  const { installation_id, setup_action, state } = req.query;
  const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:3000';

  if (!installation_id) {
    return res.redirect(`${FRONTEND_URL}/dashboard/apps?github=error&message=Missing installation info`);
  }

  try {
    let userId: string;
    if (state) {
      const verified = verifyState(state as string);
      if (!verified) {
        return res.redirect(`${FRONTEND_URL}/dashboard/apps?github=error&message=Invalid or expired state`);
      }
      userId = verified.userId;
    } else {
      // "Add more repos" (configure) flow - this installation already
      // belongs to a known user, found directly by installation id rather
      // than a state param GitHub had nothing to echo back on that path.
      const existing = await prisma.gitHubInstallation.findUnique({
        where: { installationId: installation_id as string },
        select: { userId: true },
      });
      if (!existing) {
        return res.redirect(`${FRONTEND_URL}/dashboard/apps?github=error&message=Missing installation info`);
      }
      userId = existing.userId;
    }

    const { accountLogin, accountType } = await GitHubAppService.getInstallationInfo(installation_id as string);

    // Upsert, not overwrite - a user can have several installations (personal
    // + any orgs); keyed by installationId (globally unique on GitHub's side)
    // so re-installing on a DIFFERENT account creates a new row instead of
    // silently replacing whichever one they had before.
    //
    // userId is never updated here on purpose: reassigning it would take the
    // installation away from whoever installed it and break their apps. The
    // access table below is what lets a second person use it instead.
    const installation = await prisma.gitHubInstallation.upsert({
      where: { installationId: installation_id as string },
      create: { userId, installationId: installation_id as string, accountLogin, accountType },
      update: { accountLogin, accountType },
    });

    // Someone else installed this one. GitHub issues a single installation per
    // organisation, so this is the ordinary case of a second colleague
    // connecting the company org - and it used to end here, with the upsert
    // keeping the original owner, a redirect saying "connected", and an empty
    // repository list for the rest of time.
    if (installation.userId !== userId) {
      const me = await prisma.user.findUnique({
        where: { id: userId },
        select: { githubAccessToken: true },
      });

      // Asked of GitHub with this person's own token. Symplax records access
      // GitHub has already granted; it does not grant any itself. Without
      // this check, completing the redirect would be enough to read another
      // customer's private repositories.
      const permitted =
        !!me?.githubAccessToken &&
        (await GitHubAppService.userCanAccessInstallation(
          decrypt(me.githubAccessToken),
          installation_id as string
        ));

      if (!permitted) {
        const who = accountLogin ? `"${accountLogin}"` : 'That organization';
        return res.redirect(
          `${FRONTEND_URL}/dashboard/apps?github=error&message=${encodeURIComponent(
            !me?.githubAccessToken
              ? 'Connect your GitHub account first, then install the app again.'
              : `${who} is connected to another Symplax account, and GitHub does not list you as having access to it. Ask an owner of that organization to give your GitHub account access, then try again.`
          )}`
        );
      }

      await prisma.gitHubInstallationAccess.upsert({
        where: { installationId_userId: { installationId: installation_id as string, userId } },
        create: { installationId: installation_id as string, userId },
        update: {},
      });
    }

    // Mint the first token immediately so a misconfigured App (bad private
    // key, wrong App ID) surfaces right away instead of on the user's next
    // deploy attempt.
    await GitHubAppService.getInstallationToken(installation);

    const action = setup_action === 'update' ? 'updated' : 'connected';
    return res.redirect(`${FRONTEND_URL}/dashboard/apps?github=${action}`);
  } catch (err: any) {
    console.error('[GitHub App] Callback error:', err.message || err);
    return res.redirect(`${FRONTEND_URL}/dashboard/apps?github=error&message=${encodeURIComponent(err.message || 'Setup failed')}`);
  }
});

// "Add more repos" / manage an installation - lists every installation this
// user has (personal + any orgs) with its own configure URL, since there's
// no single "the" installation to redirect to anymore.
router.get('/configure', authenticate, async (req: AuthRequest, res) => {
  try {
    // Includes installations shared with this user, not only their own, so a
    // colleague on a shared org can adjust which repositories it can see
    // instead of being told there is nothing to configure.
    const installations = await GitHubAppService.installationsForUser(req.user!.userId);
    if (installations.length === 0) {
      return res.status(400).json({ error: 'No GitHub App installation to configure' });
    }
    res.json({
      installations: installations.map((i) => ({
        installationId: i.installationId,
        accountLogin: i.accountLogin,
        accountType: i.accountType,
        url: GitHubAppService.getConfigureUrl(i.installationId),
      })),
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

export default router;
