import jwt from 'jsonwebtoken';
import { encrypt, decrypt } from './encryption.service';
import { Octokit } from '@octokit/rest';
import { prisma } from '../lib/prisma';

import { githubConfig } from '../lib/github-config';

// From the environment, or the app a self-hosted install made from the
// dashboard; read at the time of use, since the latter can be set at any time.
const appSlug = () => githubConfig().slug;

interface InstallationRow {
  id: string;
  installationId: string;
  token: string | null;
  tokenExpiresAt: Date | null;
}

// Thrown by getInstallationToken when GitHub reports the installation no
// longer exists (uninstalled directly from GitHub's side, outside Symplax) -
// callers should catch this specifically to clear stale state and surface a
// "reconnect GitHub" message instead of a raw API error.
export class InstallationRevokedError extends Error {
  constructor(public installationDbId: string) {
    super('This GitHub App installation was removed. Reconnect GitHub to continue.');
    this.name = 'InstallationRevokedError';
  }
}

export class GitHubAppService {
  /** Where a logged-in user goes to install the App and pick which repos to grant. */
  static getInstallUrl(state: string): string {
    if (!appSlug()) throw new Error('GitHub is not set up on this Symplax yet');
    return `https://github.com/apps/${appSlug()}/installations/new?state=${encodeURIComponent(state)}`;
  }

  /** Where an already-installed user goes to add/remove granted repos for one specific installation. */
  static getConfigureUrl(installationId: string): string {
    if (!appSlug()) throw new Error('GitHub is not set up on this Symplax yet');
    return `https://github.com/apps/${appSlug()}/installations/${installationId}`;
  }

  /** Signs a short-lived JWT authenticating as the App itself - only used to mint installation tokens, never to act on a repo directly. */
  private static signAppJwt(): string {
    const { appId: APP_ID, privateKey: APP_PRIVATE_KEY } = githubConfig();
    if (!APP_ID || !APP_PRIVATE_KEY) {
      throw new Error('GitHub App is not configured (GITHUB_APP_ID / GITHUB_APP_PRIVATE_KEY)');
    }
    const now = Math.floor(Date.now() / 1000);
    // GitHub hard-caps exp at 10 minutes past ITS OWN clock, not ours - using
    // the full 600s here means any local clock drift ahead of GitHub's server
    // (even a few seconds) pushes exp past that ceiling and GitHub rejects the
    // JWT outright ('exp' claim is too far in the future). 540s leaves enough
    // margin to tolerate normal drift.
    return jwt.sign(
      { iat: now - 60, exp: now + 540, iss: APP_ID },
      APP_PRIVATE_KEY,
      { algorithm: 'RS256' }
    );
  }

  /** account.login / account.type for a fresh installation - display-only, fetched once at connect time. */
  static async getInstallationInfo(installationId: string): Promise<{ accountLogin: string | null; accountType: string | null }> {
    try {
      const appJwt = this.signAppJwt();
      const response = await fetch(`https://api.github.com/app/installations/${installationId}`, {
        headers: {
          Authorization: `Bearer ${appJwt}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
      });
      if (!response.ok) return { accountLogin: null, accountType: null };
      const data = (await response.json()) as any;
      return { accountLogin: data.account?.login ?? null, accountType: data.account?.type ?? null };
    } catch {
      return { accountLogin: null, accountType: null };
    }
  }

  private static async mintInstallationToken(installationId: string): Promise<{ token: string; expiresAt: Date }> {
    const appJwt = this.signAppJwt();
    const response = await fetch(`https://api.github.com/app/installations/${installationId}/access_tokens`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${appJwt}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
    if (response.status === 404 || response.status === 410) {
      const err: any = new Error('Installation not found on GitHub');
      err.code = 'INSTALLATION_REVOKED';
      throw err;
    }
    const data = (await response.json()) as any;
    if (!response.ok || !data.token) {
      throw new Error(data.message || 'Failed to mint GitHub App installation token');
    }
    return { token: data.token, expiresAt: new Date(data.expires_at) };
  }

  /**
   * Valid installation token for this installation, refreshing (and
   * persisting) it when expired or within 5 minutes of expiry. Throws
   * InstallationRevokedError (after deleting the dead row) if GitHub reports
   * the installation no longer exists - self-heals instead of failing the
   * same way on every subsequent call.
   */
  static async getInstallationToken(installation: InstallationRow): Promise<string> {
    const fiveMinFromNow = new Date(Date.now() + 5 * 60 * 1000);
    if (
      installation.token &&
      installation.tokenExpiresAt &&
      installation.tokenExpiresAt > fiveMinFromNow
    ) {
      return decrypt(installation.token);
    }

    try {
      const { token, expiresAt } = await this.mintInstallationToken(installation.installationId);
      await prisma.gitHubInstallation.update({
        where: { id: installation.id },
        // Encrypted at rest like every other credential (issue #12).
        data: { token: encrypt(token), tokenExpiresAt: expiresAt },
      });
      return token;
    } catch (err: any) {
      if (err.code === 'INSTALLATION_REVOKED') {
        await prisma.gitHubInstallation.delete({ where: { id: installation.id } }).catch(() => {});
        throw new InstallationRevokedError(installation.id);
      }
      throw err;
    }
  }

  /** Repos a specific installation grants access to - same shape as GitHubService.getUserRepos. */
  static async getReposForInstallation(installationToken: string) {
    const octokit = new Octokit({ auth: installationToken });
    // Every page, not just the first. GitHub returns 100 at most per page, and
    // an account with more repos than that had the rest treated as out of
    // reach: a customer granted access correctly and still saw git clone fail
    // on the two repos that sorted past the hundredth. Capped at 20 pages.
    const repos: any[] = [];
    for (let page = 1; page <= 20; page++) {
      const { data } = await octokit.request('GET /installation/repositories', { per_page: 100, page });
      repos.push(...data.repositories);
      if (repos.length >= data.total_count || data.repositories.length < 100) break;
    }
    return repos;
  }

  /**
   * Repos across every installation this user has, merged into one list.
   * Also refreshes the repo→installation cache (GitHubRepoInstallation) as
   * it goes, so per-repo actions (branches, contents, webhooks) later know
   * which installation to use without re-discovering it. Installations that
   * fail (revoked mid-flight) are skipped rather than failing the whole list.
   */
  static async getReposAcrossInstallations(userId: string, installations: InstallationRow[]) {
    const allRepos: any[] = [];
    for (const installation of installations) {
      try {
        const token = await this.getInstallationToken(installation);
        const repos = await this.getReposForInstallation(token);
        for (const repo of repos) {
          allRepos.push(repo);
          await prisma.gitHubRepoInstallation.upsert({
            where: { userId_repoFullName: { userId, repoFullName: repo.full_name } },
            create: { userId, repoFullName: repo.full_name, installationId: installation.installationId },
            update: { installationId: installation.installationId },
          });
        }
      } catch {
        // Revoked or unreachable installation - skip it, don't fail the whole list.
      }
    }
    return allRepos;
  }

  /**
   * Resolves the right token for one specific repo: consults the
   * repo→installation cache first, refreshing it via a full re-fetch on a
   * miss (rare - only when a repo was never seen by /repos, e.g. right after
   * the App gained access to it elsewhere). Falls back to the legacy OAuth
   * token ONLY when the user has zero installations at all - matches the
   * original single-installation design's all-or-nothing priority, not a
   * per-repo fallback (a repo an installation doesn't cover isn't something
   * OAuth should quietly paper over once any installation exists).
   */

  /**
   * Does this person's own GitHub account have access to this installation?
   *
   * Asked of GitHub, with their OAuth token, not inferred from anything
   * Symplax knows. GET /user/installations lists only the installations the
   * authenticated user can actually reach, so a yes here means GitHub has
   * already granted it and Symplax is merely recording that fact. Symplax
   * never widens access on its own, which matters because the thing being
   * unlocked is another customer's private repositories.
   *
   * Paginated: an account in many organisations can easily exceed one page,
   * and stopping at the first would deny access that genuinely exists.
   */

  /**
   * Every installation this user may use: the ones they installed, plus the
   * ones they have been granted access to.
   *
   * One query rather than a filter on userId, because that filter was the
   * bug. GitHub issues a single installation per organisation, so a colleague
   * installing the App on a shared org got the existing installation back,
   * the owner never changed, and they ended up with no installations and an
   * empty repository list behind a "connected" message.
   */
  static async installationsForUser(userId: string) {
    return prisma.gitHubInstallation.findMany({
      where: {
        OR: [{ userId }, { access: { some: { userId } } }],
      },
    });
  }

  static async userCanAccessInstallation(
    oauthToken: string,
    installationId: string
  ): Promise<boolean> {
    try {
      for (let page = 1; page <= 10; page++) {
        const res = await fetch(
          `https://api.github.com/user/installations?per_page=100&page=${page}`,
          {
            headers: {
              Authorization: `Bearer ${oauthToken}`,
              Accept: 'application/vnd.github+json',
              'X-GitHub-Api-Version': '2022-11-28',
            },
          }
        );
        if (!res.ok) return false;
        const body: any = await res.json();
        const list: any[] = body?.installations || [];
        if (list.some((i) => String(i.id) === String(installationId))) return true;
        if (list.length < 100) return false;
      }
      return false;
    } catch {
      // A failed lookup is not permission. Denying here costs someone a retry;
      // allowing would hand them repositories GitHub never said they could see.
      return false;
    }
  }

  static async getTokenForRepo(
    userId: string,
    owner: string,
    repo: string,
    oauthFallbackToken?: string | null
  ): Promise<{ token: string; source: 'app' | 'oauth' } | null> {
    // Stored encrypted; decrypt() passes a value saved before that through.
    if (oauthFallbackToken) oauthFallbackToken = decrypt(oauthFallbackToken);
    const installations = await GitHubAppService.installationsForUser(userId);
    if (installations.length === 0) {
      return oauthFallbackToken ? { token: oauthFallbackToken, source: 'oauth' } : null;
    }

    const repoFullName = `${owner}/${repo}`;
    const findAndMint = async () => {
      const cached = await prisma.gitHubRepoInstallation.findUnique({
        where: { userId_repoFullName: { userId, repoFullName } },
      });
      if (!cached) return null;
      const installation = installations.find((i) => i.installationId === cached.installationId);
      if (!installation) return null;
      try {
        return await this.getInstallationToken(installation);
      } catch {
        return null;
      }
    };

    const direct = await findAndMint();
    if (direct) return { token: direct, source: 'app' };

    // Cache miss - refresh across all installations, then look up once more.
    await this.getReposAcrossInstallations(userId, installations);
    const afterRefresh = await findAndMint();
    return afterRefresh ? { token: afterRefresh, source: 'app' } : null;
  }

  /**
   * Can Symplax actually read this repository? Asked of GitHub, not assumed.
   *
   * Having a token is not the answer: someone who signed in with GitHub but never
   * installed the app has a sign-in token that sees only public repositories.
   * The importers counted that token as access, so a private repo imported from
   * Vercel was created, and its first build failed at git clone.
   */
  static async canReadRepo(userId: string, owner: string, repo: string, oauthFallbackToken?: string | null): Promise<boolean> {
    const resolved = await GitHubAppService.getTokenForRepo(userId, owner, repo, oauthFallbackToken).catch(() => null);
    if (!resolved) return false;
    // An installation token is minted only for a repo the installation covers.
    if (resolved.source === 'app') return true;
    try {
      await new Octokit({ auth: resolved.token }).rest.repos.get({ owner, repo });
      return true;
    } catch {
      return false;
    }
  }
}
