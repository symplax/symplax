/**
 * Keeps each auto-deploy app's GitHub webhook alive, and says so when it cannot.
 *
 * Auto-deploy is a webhook on the repository that GitHub calls on every push. Until
 * now nothing ever looked at it again after it was made. A hook deleted on GitHub,
 * switched off by GitHub after failed deliveries, or never made at all (its
 * creation was best-effort and threw its error away) left an app showing "Auto
 * Deploy: Active" that never deployed again, and nobody found out until a customer
 * asked why their change was not live.
 *
 * Every few hours each app with auto-deploy on is checked against GitHub:
 *   - its hook is there, switched on, and calls this server: nothing to do;
 *   - the hook is gone, or was never made: a new one is made;
 *   - the hook is switched off, or calls an old address: it is switched back on
 *     and pointed here;
 *   - Symplax cannot reach the repository any more (GitHub disconnected, access
 *     to the repository removed): nothing can be fixed from here, so the app
 *     records why, and the CI/CD tab says it.
 *
 * Each app has a hook of its own, at an address carrying its id. They all used the
 * same address, and making a hook first deleted any hook at that address, so two
 * apps deployed from one repository (a monorepo's frontend and backend) took turns
 * deleting each other's hook: the first one quietly stopped deploying.
 */
import crypto from 'crypto';
import { prisma } from '../lib/prisma';

export type WebhookState = 'ok' | 'no_access' | 'error';

export interface HookInfo { id: number; active: boolean; url: string }

/** What this service needs from GitHub, passed in so it can be tested without it. */
export interface GitHubHooks {
  /** A token that can manage the repository's hooks, or null when Symplax has none. */
  tokenFor(userId: string, owner: string, repo: string): Promise<string | null>;
  /** The hook, or null when GitHub says it does not exist. */
  getHook(token: string, owner: string, repo: string, hookId: number): Promise<HookInfo | null>;
  /** Makes a hook at `url`, replacing one already at exactly that address. */
  createHook(token: string, owner: string, repo: string, url: string, secret: string): Promise<{ id: number }>;
  /** Switches a hook on and points it at `url`, with a new secret. */
  repairHook(token: string, owner: string, repo: string, hookId: number, url: string, secret: string): Promise<void>;
}

/** The address an app's hook calls. The id is only there to make each address unique. */
export function webhookUrlFor(deploymentId: string, appUrl = process.env.APP_URL): string {
  return `${appUrl}/api/webhooks/github?app=${encodeURIComponent(deploymentId)}`;
}

export function parseGitHubRepo(gitUrl: string | null | undefined): { owner: string; repo: string } | null {
  const m = gitUrl?.match(/github\.com[:/](.+?)\/(.+?)(?:\.git)?\/?$/);
  return m ? { owner: m[1], repo: m[2] } : null;
}

/** A GitHub error that means Symplax cannot see or manage the repository. */
function isAccessError(err: any): boolean {
  return err?.repoUnreachable || err?.status === 401 || err?.status === 403 || err?.status === 404;
}

/** Thrown by getHook when the repository itself cannot be seen, not just its hook. */
export class RepoUnreachable extends Error {
  repoUnreachable = true;
  constructor(public status: number) { super(`GitHub answered ${status} for the repository`); }
}

const NO_ACCESS = 'Symplax cannot reach this repository on GitHub any more. Check that GitHub is connected and has access to it, then turn auto-deploy off and on.';
const NO_ACCESS_HOOKS = 'Symplax can see this repository but is not allowed to manage its webhooks. Its GitHub owner or an admin needs to give Symplax access, then turn auto-deploy off and on.';

export interface CheckResult {
  deploymentId: string;
  outcome: 'ok' | 'created' | 'repaired' | 'no_access' | 'error' | 'skipped';
  detail?: string;
}

export async function checkDeploymentWebhook(
  dep: { id: string; userId: string; gitUrl: string | null; webhookId: number | null },
  gh: GitHubHooks,
  opts: { dryRun?: boolean; appUrl?: string } = {},
): Promise<CheckResult> {
  const appUrl = opts.appUrl ?? process.env.APP_URL;
  const repo = parseGitHubRepo(dep.gitUrl);
  if (!repo || !appUrl) return { deploymentId: dep.id, outcome: 'skipped', detail: !repo ? 'not a GitHub repository' : 'APP_URL is not set' };
  const url = webhookUrlFor(dep.id, appUrl);

  const record = async (state: WebhookState, problem: string | null, extra: Record<string, any> = {}) => {
    if (opts.dryRun) return;
    await (prisma.deployment as any).update({
      where: { id: dep.id },
      data: { webhookState: state, webhookProblem: problem, webhookCheckedAt: new Date(), ...extra },
    });
  };

  const token = await gh.tokenFor(dep.userId, repo.owner, repo.repo).catch(() => null);
  if (!token) {
    await record('no_access', NO_ACCESS);
    return { deploymentId: dep.id, outcome: 'no_access', detail: 'no token for the repository' };
  }

  try {
    const hook = dep.webhookId ? await gh.getHook(token, repo.owner, repo.repo, dep.webhookId) : null;

    if (hook && hook.active && hook.url.startsWith(`${appUrl}/api/webhooks/github`)) {
      await record('ok', null);
      return { deploymentId: dep.id, outcome: 'ok' };
    }

    if (opts.dryRun) {
      return { deploymentId: dep.id, outcome: hook ? 'repaired' : 'created', detail: hook ? (hook.active ? `calls ${hook.url}` : 'switched off') : (dep.webhookId ? 'hook deleted on GitHub' : 'never made') };
    }

    const secret = crypto.randomBytes(32).toString('hex');
    if (hook) {
      await gh.repairHook(token, repo.owner, repo.repo, hook.id, url, secret);
      await record('ok', null, { webhookSecret: secret });
      return { deploymentId: dep.id, outcome: 'repaired', detail: hook.active ? `pointed back from ${hook.url}` : 'switched back on' };
    }
    const made = await gh.createHook(token, repo.owner, repo.repo, url, secret);
    await record('ok', null, { webhookId: made.id, webhookSecret: secret });
    return { deploymentId: dep.id, outcome: 'created', detail: dep.webhookId ? 'hook was deleted on GitHub' : 'hook had never been made' };
  } catch (err: any) {
    if (isAccessError(err)) {
      // Seeing the repository but refused its hooks is a permission, not a lost connection.
      const problem = !err?.repoUnreachable && (err?.status === 403 || err?.status === 404) ? NO_ACCESS_HOOKS : NO_ACCESS;
      await record('no_access', problem);
      return { deploymentId: dep.id, outcome: 'no_access', detail: `GitHub answered ${err.status}` };
    }
    // A GitHub outage or rate limit says nothing about the hook; try again next round.
    console.warn(`[Webhooks] Could not check ${dep.id}: ${err?.message ?? err}`);
    return { deploymentId: dep.id, outcome: 'error', detail: String(err?.message ?? err).slice(0, 200) };
  }
}

export async function checkAllWebhooks(gh: GitHubHooks, opts: { dryRun?: boolean; appUrl?: string } = {}): Promise<CheckResult[]> {
  const deployments = await (prisma.deployment as any).findMany({
    where: { autoDeploy: true, gitUrl: { contains: 'github.com' } },
    select: { id: true, userId: true, gitUrl: true, webhookId: true },
    orderBy: { createdAt: 'asc' },
  });
  const results: CheckResult[] = [];
  for (const dep of deployments) {
    const r = await checkDeploymentWebhook(dep, gh, opts);
    results.push(r);
    if (r.outcome === 'created' || r.outcome === 'repaired') {
      console.log(`[Webhooks] ${r.outcome} the auto-deploy hook of ${dep.id}: ${r.detail}${opts.dryRun ? ' (dry run)' : ''}`);
    }
  }
  return results;
}

/** The real GitHub, through the same token resolution as everything else. */
export async function liveGitHubHooks(): Promise<GitHubHooks> {
  const { Octokit } = await import('@octokit/rest');
  const { GitHubAppService } = await import('./github-app.service');
  const { GitHubService } = await import('./github.service');
  return {
    async tokenFor(userId, owner, repo) {
      const user = await (prisma.user as any).findUnique({ where: { id: userId }, select: { githubAccessToken: true } });
      const resolved = await GitHubAppService.getTokenForRepo(userId, owner, repo, user?.githubAccessToken);
      return resolved?.token ?? null;
    },
    async getHook(token, owner, repo, hookId) {
      try {
        const { data } = await new Octokit({ auth: token }).rest.repos.getWebhook({ owner, repo, hook_id: hookId });
        return { id: data.id, active: data.active, url: String(data.config?.url ?? '') };
      } catch (err: any) {
        // A missing hook is a 404 on the hook, but so is a repository we cannot
        // see. Told apart by asking for the repository itself.
        if (err?.status !== 404) throw err;
        try {
          await new Octokit({ auth: token }).rest.repos.get({ owner, repo });
        } catch (repoErr: any) {
          throw isAccessError(repoErr) ? new RepoUnreachable(repoErr.status) : repoErr;
        }
        return null;
      }
    },
    createHook: (token, owner, repo, url, secret) => GitHubService.setupWebhook(token, owner, repo, url, secret),
    async repairHook(token, owner, repo, hookId, url, secret) {
      await new Octokit({ auth: token }).rest.repos.updateWebhook({
        owner, repo, hook_id: hookId, active: true, events: ['push', 'pull_request'],
        config: { url, content_type: 'json', insecure_ssl: '0', secret },
      });
    },
  };
}

const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
let interval: ReturnType<typeof setInterval> | null = null;

export function startWebhookHealthCheck() {
  if (interval) return;
  const run = async () => {
    try {
      const results = await checkAllWebhooks(await liveGitHubHooks());
      const count = (o: string) => results.filter((r) => r.outcome === o).length;
      console.log(`[Webhooks] Checked ${results.length}: ${count('ok')} fine, ${count('created') + count('repaired')} fixed, ${count('no_access')} unreachable, ${count('error')} not checked`);
    } catch (err) {
      console.error('[Webhooks] Check failed:', err);
    }
  };
  // A few minutes after start, so a deploy of the API does not add GitHub calls to its boot.
  setTimeout(run, 5 * 60 * 1000);
  interval = setInterval(run, CHECK_INTERVAL_MS);
}
