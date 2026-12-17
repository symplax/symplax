import { Router } from 'express';
import { signupDecision } from '../lib/instance';
import { encrypt, decrypt } from '../services/encryption.service';
import crypto from 'crypto';
import { prisma } from '../lib/prisma';
import { authenticate, AuthRequest } from '../middleware/auth';
import { GitHubService } from '../services/github.service';
import { GitHubAppService } from '../services/github-app.service';
import { detectCurrency } from '../lib/geo';
import { githubConfig } from '../lib/github-config';
import { signState as signConnectState, verifyState as verifyConnectState } from '../lib/oauth-state';

const router = Router();

// 1. Social Login (Initiation) - Redirect to GitHub
router.get('/login', (req, res) => {
  const GITHUB_CLIENT_ID = githubConfig().clientId;
  if (!GITHUB_CLIENT_ID) {
    return res.status(500).json({ error: 'GitHub Client ID not configured' });
  }

  // Kept in sync with GitHubService.getAuthUrl()'s scope (used by the
  // separate /connect flow) - both write to the same githubAccessToken
  // field, and both are now identity-only (no repo access) deliberately -
  // see getAuthUrl's own comment for why.
  const redirectUrl = `https://github.com/login/oauth/authorize?client_id=${GITHUB_CLIENT_ID}&scope=${encodeURIComponent('user:email')}`;
  res.redirect(redirectUrl);
});

// Connect GitHub (Redirect to OAuth)
router.get('/connect', authenticate, (req: AuthRequest, res) => {
  try {
    const state = signConnectState(req.user!.userId);
    const authUrl = GitHubService.getAuthUrl(state);
    res.json({ url: authUrl });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

import { generateToken } from '../lib/jwt';
import { Octokit } from '@octokit/rest';
import { sendEmail } from '../lib/email';
import { getWelcomeTemplate, getEmailVerificationTemplate } from '../templates/email-templates';


router.get('/callback', async (req, res) => {
  const { code, state } = req.query;
  const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:3000';

  if (!code) {
    return res.redirect(`${FRONTEND_URL}/login?error=no_code`);
  }

  try {
    console.log(`[GitHub] Callback received. Code: ${code ? '***' : 'MISSING'}, State: ${state ? '***' : 'NONE'}`);
    
    console.log('[GitHub] Exchanging code for token...');
    const tokenData = await GitHubService.exchangeCodeForToken(code as string);
    const accessToken = tokenData.access_token;

    if (!accessToken) {
      return res.redirect(`${FRONTEND_URL}/login?error=auth_failed`);
    }

    const octokit = new Octokit({ auth: accessToken });
    console.log('[GitHub] Fetching authenticated user...');
    const { data: ghUser } = await octokit.users.getAuthenticated();
    console.log(`[GitHub] Authenticated as: ${ghUser.login} (ID: ${ghUser.id})`);
    
    // Fetch emails for social login
    console.log('[GitHub] Fetching user emails...');
    // An app that was not granted email access (a self-hosted install's own
    // app is not) is refused here. Connecting GitHub to an account never needs
    // the email, so that carries on; signing in with GitHub then finds none and
    // says so below. No falling back to the public profile email: it is not
    // verified, and an account is looked up by it.
    const emails = await octokit.users.listEmailsForAuthenticatedUser()
      .then((r) => r.data)
      .catch((e) => { console.warn(`[GitHub] Could not read emails (${e.status ?? e.message})`); return [] as { email: string; primary: boolean; verified: boolean }[]; });
    // Prefer the primary verified email, then any other verified one, only
    // falling back to an unverified address if GitHub reports none at all -
    // emailVerified below must reflect this, not assume every GitHub email is verified.
    const verifiedEmailEntry = emails.find((e) => e.primary && e.verified) || emails.find((e) => e.verified);
    const primaryEmail = verifiedEmailEntry?.email || emails[0]?.email;
    const primaryEmailVerified = !!verifiedEmailEntry;

    // --- CASE 1: Connection Flow ---
    if (state) {
      try {
        const verified = verifyConnectState(state as string);
        if (!verified) {
          return res.redirect(`${FRONTEND_URL}/dashboard/settings?github=error&message=Invalid or expired state`);
        }
        const { userId } = verified;

        // No conflict check any more. The same GitHub account may be
        // connected to several Symplax accounts - someone running their own
        // account alongside one set up for a client has a single GitHub and
        // was previously refused outright.
        //
        // githubIsLogin is deliberately not set here. Connecting a GitHub for
        // deploys must never silently make it a way to sign in to this
        // account; that stays with whichever account was created through it.
        await (prisma.user as any).update({
          where: { id: userId },
          data: {
            githubId: ghUser.id.toString(),
            githubUsername: ghUser.login,
            githubAccessToken: encrypt(accessToken),
            githubAvatar: ghUser.avatar_url,
          },
        });

        return res.redirect(`${FRONTEND_URL}/dashboard/settings?github=connected`);
      } catch (err) {
        return res.redirect(`${FRONTEND_URL}/dashboard/settings?github=error&message=Invalid state`);
      }
    }

    // --- CASE 2: Social Login ---
    if (!primaryEmail) {
      return res.redirect(`${FRONTEND_URL}/login?error=email_not_found`);
    }

    // Sign-in resolves on githubIsLogin, not on githubId alone. Several
    // accounts may now have the same githubId connected for deploys, and a
    // bare findFirst over that would sign you into whichever row the database
    // happened to return.
    let user = await prisma.user.findFirst({
      where: { githubId: ghUser.id.toString(), githubIsLogin: true },
    });
    if (!user) {
      user = await prisma.user.findFirst({ where: { email: primaryEmail } });
    }

    if (!user) {
      // A self-hosted install lets in its first account and invited people only.
      const signup = await signupDecision(primaryEmail);
      if (!signup.allowed) {
        return res.redirect(`${FRONTEND_URL}/login?error=${encodeURIComponent(signup.reason)}`);
      }
      // IP only, because an OAuth callback is a server-to-server redirect with
      // no browser to ask for a timezone. Left at the default `ip` source
      // deliberately rather than treated as settled: that is the weakest rank,
      // so the dashboard's timezone report corrects it on this user's very
      // first page load, and a payment overrules it after that.
      const detectedCurrency = await detectCurrency(req.ip);
      user = await prisma.user.create({
        data: {
          email: primaryEmail,
          name: ghUser.name || ghUser.login,
          avatar: ghUser.avatar_url,
          githubId: ghUser.id.toString(),
          githubIsLogin: true,
          githubUsername: ghUser.login,
          githubAvatar: ghUser.avatar_url,
          githubAccessToken: encrypt(accessToken),
          password: '',
          plan: 'FREE',
          currency: detectedCurrency,
          emailVerified: primaryEmailVerified,
        } as any,
      });

      if (primaryEmailVerified) {
        // GitHub already verified this address - safe to welcome immediately.
        sendEmail({
          to: user.email,
          subject: '⚡️ Welcome to Symplax!',
          html: getWelcomeTemplate(user.name),
        }).catch((err) => console.error('[Welcome Email] Failed:', err));
      } else {
        // GitHub reported no verified email at all for this account - fall
        // back to Symplax's own verification flow, same as password signups.
        // The welcome email fires later from /verify-email once confirmed.
        (async () => {
          try {
            const verifyToken = crypto.randomBytes(32).toString('hex');
            await prisma.verification.create({
              data: {
                userId: user!.id,
                type: 'email_verification',
                targetId: verifyToken,
                expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
              },
            });
            const verifyUrl = `${process.env.FRONTEND_URL}/verify?token=${verifyToken}`;
            await sendEmail({
              to: user!.email,
              subject: 'Verify your Symplax email',
              html: getEmailVerificationTemplate(user!.name, verifyUrl),
            });
          } catch (err) {
            console.error('[Verify Email] Failed to send verification email:', err);
          }
        })();
      }
    } else {
      // User exists, update/link GitHub data
      // Reached through the sign-in flow, so this account is the one GitHub
      // signs into from now on.
      user = await prisma.user.update({
        where: { id: user.id },
        data: {
          githubId: ghUser.id.toString(),
          githubIsLogin: true,
          githubUsername: ghUser.login,
          githubAvatar: ghUser.avatar_url,
          githubAccessToken: encrypt(accessToken),
        }
      });
    }

    const token = generateToken({ userId: user.id, email: user.email, isAdmin: user.isAdmin });
    await prisma.session.create({
      data: {
        userId: user.id,
        token,
        ua: req.headers['user-agent'],
        ip: req.ip,
      },
    });

    console.log(`[GitHub] Success. Redirecting to: ${FRONTEND_URL}`);
    return res.redirect(`${FRONTEND_URL}/login?token=${token}`);

  } catch (error: any) {
    console.error('[GitHub] OAuth Callback Error:', error.message || error);
    res.redirect(`${FRONTEND_URL}/login?error=server_error`);
  }
});

// List User Repos - aggregates across every GitHub App installation the
// user has (personal + any orgs), preferred as a group over the legacy
// OAuth token whenever at least one installation exists.
router.get('/repos', authenticate, async (req: AuthRequest, res) => {
  try {
    const user = await (prisma.user as any).findUnique({
      where: { id: req.user!.userId },
    });
    const installations = await GitHubAppService.installationsForUser(req.user!.userId);

    if (installations.length === 0 && !user?.githubAccessToken) {
      return res.status(401).json({ error: 'GitHub not connected', code: 'GITHUB_NOT_CONNECTED' });
    }

    try {
      const repos = installations.length > 0
        ? await GitHubAppService.getReposAcrossInstallations(req.user!.userId, installations)
        : await GitHubService.getUserRepos(decrypt(user.githubAccessToken));
      const source = installations.length > 0 ? 'app' : 'oauth';
      res.json({ repos, source, hasInstallation: installations.length > 0 });
    } catch (error: any) {
      // Thrown explicitly by getUserRepos when the token's granted scopes
      // (from GitHub's x-oauth-scopes header) don't include 'repo' - catches
      // the case where the API call itself succeeds (200) but only public
      // repos come back, not just outright 401/403s. Only applies to the
      // OAuth path - installation tokens are already scoped to exactly the
      // repos granted, there's no broader/narrower scope concept for them.
      if (error.code === 'GITHUB_SCOPE_REQUIRED') {
        return res.status(401).json({ error: 'GitHub scope required', code: 'GITHUB_SCOPE_REQUIRED' });
      }
      // If GitHub returns 403 or 401, it likely means the token is invalid or lacks 'repo' scope
      if (error.status === 401 || error.status === 403) {
        return res.status(401).json({ error: 'GitHub scope required', code: 'GITHUB_SCOPE_REQUIRED' });
      }
      // Network-level errors (ECONNRESET, ETIMEDOUT, etc.) , treat as token/connection issue
      if (error.code === 'ECONNRESET' || error.code === 'ETIMEDOUT' || error.code === 'ENOTFOUND') {
        return res.status(503).json({ error: 'Could not reach GitHub API. Please try again.', code: 'GITHUB_UNREACHABLE' });
      }
      throw error;
    }
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

// List Repo Branches
router.get('/repos/:owner/:repo/branches', authenticate, async (req: AuthRequest, res) => {
  const { owner, repo } = req.params;
  try {
    const user = await (prisma.user as any).findUnique({
      where: { id: req.user!.userId },
    });

    const resolved = await GitHubAppService.getTokenForRepo(req.user!.userId, owner, repo, user?.githubAccessToken);
    if (!resolved) {
      return res.status(401).json({ error: 'GitHub not connected' });
    }

    const branches = await GitHubService.getRepoBranches(resolved.token, owner, repo);
    res.json(branches);
  } catch (error: any) {
    if (error.name === 'InstallationRevokedError') {
      return res.status(401).json({ error: error.message, code: 'GITHUB_INSTALLATION_REVOKED' });
    }
    res.status(500).json({ error: error.message });
  }
});

// Scan Repo for Backend Folders
router.get('/repos/:owner/:repo/scan', authenticate, async (req: AuthRequest, res) => {
  const { owner, repo } = req.params;
  try {
    const user = await (prisma.user as any).findUnique({
      where: { id: req.user!.userId },
    });

    const resolved = await GitHubAppService.getTokenForRepo(req.user!.userId, owner, repo, user?.githubAccessToken);
    if (!resolved) {
      return res.status(401).json({ error: 'GitHub not connected' });
    }

    // The branch being deployed; without one the default branch is scanned.
    const branch = typeof req.query.branch === 'string' && req.query.branch ? req.query.branch : undefined;
    const folders = await GitHubService.detectBackendFolders(resolved.token, owner, repo, branch);
    res.json(folders);
  } catch (error: any) {
    if (error.name === 'InstallationRevokedError') {
      return res.status(401).json({ error: error.message, code: 'GITHUB_INSTALLATION_REVOKED' });
    }
    res.status(500).json({ error: error.message });
  }
});

// List Repo Contents
router.get('/repos/:owner/:repo/contents', authenticate, async (req: AuthRequest, res) => {
  const { owner, repo } = req.params;
  const path = (req.query.path as string) || '';

  try {
    const user = await (prisma.user as any).findUnique({
      where: { id: req.user!.userId },
    });

    const resolved = await GitHubAppService.getTokenForRepo(req.user!.userId, owner, repo, user?.githubAccessToken);
    if (!resolved) {
      return res.status(401).json({ error: 'GitHub not connected' });
    }

    const contents = await GitHubService.getRepoContents(resolved.token, owner, repo, path);
    res.json(contents);
  } catch (error: any) {
    if (error.name === 'InstallationRevokedError') {
      return res.status(401).json({ error: error.message, code: 'GITHUB_INSTALLATION_REVOKED' });
    }
    res.status(500).json({ error: error.message });
  }
});


router.post('/disconnect', authenticate, async (req: AuthRequest, res) => {
  try {
    // Refuse to remove someone's only way back in.
    //
    // An account created through GitHub has no password, so clearing githubId
    // used to leave it unreachable: the owner had to discover password reset
    // on their own, from a button labelled "Disconnect Account" that gave no
    // warning. Checked here rather than in the UI so it holds however the
    // endpoint is reached.
    const me = await (prisma.user as any).findUnique({
      where: { id: req.user!.userId },
      select: { password: true, githubIsLogin: true },
    });
    if (me?.githubIsLogin && !me?.password) {
      return res.status(400).json({
        error: 'GitHub is currently the only way to sign in to this account. Set a password first, then you can disconnect.',
      });
    }

    await (prisma.user as any).update({
      where: { id: req.user!.userId },
      data: {
        githubId: null,
        githubIsLogin: false,
        githubUsername: null,
        githubAccessToken: null,
      },
    });
    res.json({ success: true, message: 'GitHub disconnected successfully' });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
});

export default router;
