import { prisma } from '../lib/prisma';
import { trafficFor } from '../lib/background-app';
import { workersFor } from '../lib/workers';
import { redirectsFor } from '../lib/domain-alias';
import { cacheDel } from '../lib/cache';
import { awsService, buildEnvironment } from './aws.service';
import { isSelfHosted } from '../lib/instance';
import { freeZoneFor } from '../lib/free-domain';
import { localBuildScript, localImageTag, laravelBaseDockerfileB64 } from '../lib/local-build';
import { atLeast, queueAgentSelfUpdate } from '../lib/agent-self-update';
import { GitHubService } from './github.service';
import { GitHubAppService } from './github-app.service';
import { getIO } from '../lib/socket';
import { DeploymentEventEmitter } from './deployment.events';
import { triggerBackup } from './backup.service';
import { decryptEnvVars, encryptEnvVars } from './encryption.service';
import { selectBuildArgs, selectBuildSecrets, rewriteBuildHosts, databaseNamesIn } from '../lib/build-args';
import { INTERNAL_PORTS } from '../lib/db-engines';
import crypto from 'crypto';

// ── Framework bootstrap secrets ──────────────────────────────────────────────
// When a framework is detected and the required secret is missing from the
// deployment's env vars, it is auto-generated and persisted before the first
// build. Only runs once - subsequent deploys already have the key set.
// Add new frameworks here; the injection logic requires no changes.
const FRAMEWORK_SECRETS: Record<string, { envKey: string; generate: () => string }> = {
  laravel: {
    envKey: 'APP_KEY',
    generate: () => 'base64:' + crypto.randomBytes(32).toString('base64'),
  },
  // django: { envKey: 'SECRET_KEY',      generate: () => crypto.randomBytes(50).toString('hex') },
  // rails:  { envKey: 'SECRET_KEY_BASE', generate: () => crypto.randomBytes(64).toString('hex') },
};
import { createSubdomain, getTestDomain, buildSubdomainName } from './cloudflare.service';
import { getMarketplaceApp } from '../lib/marketplace-catalog';
import { runtimeEnvVars } from '../lib/runtime-env';

// Historical name/env-vars from when this gated the Fargate builder. The
// CodeBuild+BuildKit path (the only one left) doesn't actually read these,
// but they're a reasonable proxy for "AWS builder infra is set up" - left
// as-is rather than touching a working gate for a cosmetic rename.
function fargateConfigured(): boolean {
  return !!(
    process.env.ECS_CLUSTER_NAME &&
    process.env.ECS_TASK_DEFINITION &&
    process.env.FARGATE_SUBNET_IDS &&
    process.env.FARGATE_SECURITY_GROUP_ID
  );
}

/**
 * Dispatches an isolated build via CodeBuild+BuildKit.
 * Fire-and-forget: the build container will POST logs and completion
 * directly to /builds/log and /builds/complete. No polling required.
 */
async function runFargateBuild(opts: {
  executionId: string;
  deploymentId: string;
  deployment: any;
  buildParams: {
    repoUrl: string;
    branch: string;
    commitSha: string;
    imageUri: string;
    githubToken?: string;
    rootPath?: string;
    startCommand?: string;
    buildCommand?: string;
    buildArgs?: Record<string, string>;
    buildSecrets?: Record<string, string>;
  };
}): Promise<void> {
  const { executionId, deploymentId, deployment, buildParams } = opts;
  const io = getIO();

  const emitLog = async (message: string, level: 'info' | 'error' = 'info') => {
    try {
      const dbLog = await prisma.deploymentLog.create({
        data: { executionId, level, message },
      });
      io.to(`execution-${executionId}`).emit(`execution-log-${executionId}`, dbLog);
      io.to(`deployment-${deploymentId}`).emit(`deployment-log-${deploymentId}`, dbLog);
    } catch { /* non-critical */ }
  };

  try {
    const { taskArn } = await awsService.buildApp({
      executionId,
      deploymentId,
      ...buildParams,
    });

    // Persist the ECS task ARN so the watchdog can stop it on timeout
    await prisma.deploymentExecution.update({
      where: { id: executionId },
      data: { ecsTaskArn: taskArn } as any,
    });

    await emitLog('Build machine is up — let\'s go');
    // Fargate container will POST each log line to /builds/log
    // and signal completion to /builds/complete - nothing else to do here.
  } catch (err: any) {
    // RunTask failed - mark as failed immediately
    await prisma.deployment.update({ where: { id: deploymentId }, data: { status: 'failed' } });
    await prisma.deploymentExecution.update({
      where: { id: executionId },
      data: { status: 'FAILED', completedAt: new Date(), failedPhase: 'BUILDING' } as any,
    });

    const safeMsg = (err.message || '')
      .replace(/arn:aws:[^\s,)"']*/gi, '[resource]')
      .replace(/\b\d{12}\b/g, '***');

    await emitLog(`Couldn't start the build machine: ${safeMsg}`, 'error');

    const { event, log } = await DeploymentEventEmitter.emitProductEvent(executionId, 'FAILED');
    io.to(`execution-${executionId}`).emit(`execution-event-${executionId}`, event);
    io.to(`execution-${executionId}`).emit(`execution-log-${executionId}`, log);
    io.to(`deployment-${deploymentId}`).emit(`deployment-event-${deploymentId}`, event);
    io.to(`deployment-${deploymentId}`).emit(`deployment-log-${deploymentId}`, log);

    try {
      io.to(`user-${deployment.userId}`).emit('deployment-updated', { id: deploymentId, status: 'failed' });
    } catch { /* ignore */ }
  }
}

/**
 * A self-hosted build: the app is built on the server it is deployed to. The
 * agent runs the assembled script with the settings CodeBuild would get, and
 * the script reports to /builds/log and /builds/complete as CodeBuild does, so
 * from here on the deploy is the same as a hosted one.
 *
 * ecsTaskArn holds `local:<serverId>:<deploymentId>`, which stopBuild reads as
 * "ask that server's agent to stop the build".
 */
const LOCAL_BUILD_MIN_AGENT = '2.1.59';

/**
 * A self-hosted build the agent could not run at all (it reports back failed
 * without the script having said why). Fails the deploy the way a build that
 * could not start fails, unless the script already reported its own result.
 */
export async function failLocalBuild(executionId: string, reason: string): Promise<void> {
  // The script's own failure is sent first, but handled as the agent answers,
  // so give it a moment to land before deciding nobody has said anything.
  await new Promise((r) => setTimeout(r, 5000));
  const exec = await prisma.deploymentExecution.findUnique({
    where: { id: executionId },
    select: { status: true, deploymentId: true, deployment: { select: { userId: true } } },
  });
  if (!exec || exec.status !== 'BUILDING') return;
  await markBuildStartFailed(executionId, exec.deploymentId, exec.deployment?.userId, `The build could not run on your server: ${reason}`);
}

async function markBuildStartFailed(executionId: string, deploymentId: string, userId: string | undefined, message: string): Promise<void> {
  const io = getIO();
  await prisma.deployment.update({ where: { id: deploymentId }, data: { status: 'failed' } });
  await prisma.deploymentExecution.update({
    where: { id: executionId },
    data: { status: 'FAILED', completedAt: new Date(), failedPhase: 'BUILDING' } as any,
  });
  try {
    const dbLog = await prisma.deploymentLog.create({ data: { executionId, level: 'error', message } });
    io.to(`execution-${executionId}`).emit(`execution-log-${executionId}`, dbLog);
    io.to(`deployment-${deploymentId}`).emit(`deployment-log-${deploymentId}`, dbLog);
  } catch { /* non-critical */ }
  const { event, log } = await DeploymentEventEmitter.emitProductEvent(executionId, 'FAILED');
  io.to(`execution-${executionId}`).emit(`execution-event-${executionId}`, event);
  io.to(`execution-${executionId}`).emit(`execution-log-${executionId}`, log);
  io.to(`deployment-${deploymentId}`).emit(`deployment-event-${deploymentId}`, event);
  io.to(`deployment-${deploymentId}`).emit(`deployment-log-${deploymentId}`, log);
  try {
    if (userId) io.to(`user-${userId}`).emit('deployment-updated', { id: deploymentId, status: 'failed' });
  } catch { /* ignore */ }
}

async function queueLocalBuild(opts: {
  executionId: string;
  deploymentId: string;
  deployment: any;
  buildParams: Omit<Parameters<typeof buildEnvironment>[0], 'executionId' | 'deploymentId'>;
}): Promise<void> {
  const { executionId, deploymentId, deployment, buildParams } = opts;

  // An older agent does not know the build action and would turn it away. So
  // it is brought up to date first, and the deploy stops here with a message
  // instead of waiting on a build that never starts.
  const server = await prisma.server.findUnique({ where: { id: deployment.serverId }, select: { agentVersion: true } });
  if (!atLeast(server?.agentVersion, LOCAL_BUILD_MIN_AGENT)) {
    const update = await queueAgentSelfUpdate(deployment.serverId).catch(() => ({ queued: false as const }));
    throw new Error(update.queued
      ? 'This server is being updated so it can build apps. Deploy again in a minute.'
      : `This server's agent (${server?.agentVersion ?? 'unknown'}) cannot build apps yet. It needs ${LOCAL_BUILD_MIN_AGENT} or newer.`);
  }

  const env: Record<string, string> = {};
  for (const { name, value } of buildEnvironment({ executionId, deploymentId, ...buildParams })) {
    // Docker Hub credentials are Symplax's own, for its builders. Never handed to a server.
    if (name === 'DOCKERHUB_USERNAME' || name === 'DOCKERHUB_TOKEN') continue;
    env[name] = value;
  }
  env.SX_LARAVEL_DOCKERFILE_B64 = laravelBaseDockerfileB64();

  await prisma.serverAction.create({
    data: {
      serverId: deployment.serverId,
      type: 'app_local_build',
      performedBy: deployment.userId,
      payload: { appId: deploymentId, executionId, script: localBuildScript(), env },
    },
  });
  await prisma.deploymentExecution.update({
    where: { id: executionId },
    data: { ecsTaskArn: `local:${deployment.serverId}:${deploymentId}` } as any,
  });
  await prisma.deploymentLog.create({
    data: { executionId, level: 'info', message: 'Building on your server' },
  }).catch(() => {});
}

export class DeploymentService {
  /**
   * Start AWS build and create execution log
   */
  /**
   * Give a deployment a public *.symplax.app subdomain and the matching DNS
   * record, unless it already has a domain.
   *
   * Public because the marketplace install route must call it *before* it
   * materialises env vars: n8n needs N8N_HOST and WEBHOOK_URL set to its own
   * final URL, which is not knowable until the subdomain has been picked. Once
   * a domain is set this is a no-op, so prepareExecution calling it again later
   * in the same install costs nothing.
   *
   * Mutates `deployment.domain` in place, so the caller sees the assigned value
   * without re-reading the row.
   */
  /**
   * Make sure the app has its free subdomain, and a canonical domain.
   *
   * The subdomain is assigned once and then kept forever, including for apps
   * that already have a custom domain. It used to be the same field as
   * `domain`, so pointing a custom domain at an app erased it - and since a
   * custom domain's DNS almost always still points at the old host when it is
   * first saved, the app was left with no working address at all and no
   * certificate on either name. That is how two separate users ended up with
   * a dead site and a 521.
   */
  static async assignDomainIfMissing(deployment: any, deploymentId: string): Promise<string | null> {
    // A background app serves nothing, so it gets no address and no DNS record.
    if (deployment.background) return null;
    // Self-hosted, the free name is under the server's own sslip.io zone; see free-domain.
    const zone = freeZoneFor(deployment.server?.ipAddress);
    if (!deployment.subdomain && deployment.server?.ipAddress && zone) {
      const baseName = buildSubdomainName(deployment.name);
      let candidate = `${baseName}.${zone}`;
      // Checks both columns: an older app's free subdomain is still sitting in
      // `domain`, and handing the same name to a second app would point one
      // server's DNS at another's.
      const taken = await (prisma.deployment as any).findFirst({
        where: {
          OR: [{ domain: candidate }, { subdomain: candidate }],
          NOT: { id: deploymentId },
        },
        select: { id: true },
      });
      if (taken) {
        const suffix = deploymentId.slice(-4);
        candidate = `${baseName}-${suffix}.${zone}`;
      }
      await (prisma.deployment as any).update({
        where: { id: deploymentId },
        data: {
          subdomain: candidate,
          // Only becomes the canonical address when nothing else claims that
          // role, so this can safely run on an app that already has a custom
          // domain without stealing its primary URL back.
          ...(deployment.domain ? {} : { domain: candidate }),
        },
      });
      deployment.subdomain = candidate;
      if (!deployment.domain) deployment.domain = candidate;
      // sslip.io needs no record; a symplax.app name does.
      if (!isSelfHosted()) createSubdomain(candidate.split('.')[0], deployment.server.ipAddress).catch(() => {});
    }

    return deployment.domain ?? deployment.subdomain ?? null;
  }

  /**
   * Every name nginx should answer to for this app, most important first.
   *
   * Both, always. Serving only the custom domain is what broke this: the free
   * subdomain stopped having a server block and silently survived only by
   * being nginx's default server, until something else claimed that role.
   */
  static domainsFor(deployment: { domain?: string | null; subdomain?: string | null }): string[] {
    return [...new Set([deployment.domain, deployment.subdomain].filter(Boolean) as string[])];
  }

  /**
   * Everything both deployment paths need before they diverge: a public domain
   * with DNS, a pre-deploy backup when one is configured, and a live execution
   * record wired into the socket rooms the dashboard already listens on.
   *
   * Extracted rather than duplicated for triggerImageDeployment, because a
   * marketplace install wants all of this identically - the only difference is
   * that no build follows it. `deployment` is mutated in place (domain) so the
   * caller sees the assigned value.
   */
  private static async prepareExecution(
    deployment: any,
    deploymentId: string,
    type: 'deploy' | 'redeploy',
    performedBy: string | undefined,
    phaseLabel: string,
    // Overrides the PREPARING event's user-facing copy. The default speaks of
    // validating a repository, which is wrong for an image-based install.
    preparingMessage?: string,
    // An execution the caller already opened and has been logging into, taken
    // over rather than duplicated. See triggerDeployment.
    adoptExecutionId?: string
  ) {
    await DeploymentService.assignDomainIfMissing(deployment, deploymentId);

    // Auto-backup before deploy if enabled (only on redeploys, not first deploy).
    // The whole point is to have a safety net in place before the redeploy
    // touches the running container/volumes, so wait (bounded) for the agent
    // to actually finish it instead of firing-and-forgetting - a backup that's
    // still 'pending' when the redeploy starts protects nothing.
    if (type === 'redeploy' && deployment.autoBackupBeforeDeploy && deployment.status === 'deployed') {
      try {
        await triggerBackup(deploymentId, true);
        console.log(`[Backup] Pre-deploy backup triggered for ${deploymentId}, waiting for completion...`);

        const deadline = Date.now() + 120_000; // 2 min - generous for large volumes
        let finished = false;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 2000));
          const latest = await (prisma.backup as any).findFirst({
            where: { deploymentId, isAutomatic: true },
            orderBy: { createdAt: 'desc' },
            select: { status: true },
          });
          if (latest?.status === 'completed' || latest?.status === 'failed') {
            finished = true;
            console.log(`[Backup] Pre-deploy backup for ${deploymentId} finished with status: ${latest.status}`);
            break;
          }
        }
        if (!finished) {
          console.warn(`[Backup] Pre-deploy backup for ${deploymentId} did not finish within 2 minutes — proceeding with redeploy anyway`);
        }
      } catch (e) {
        console.error('[Backup] Pre-deploy backup failed (non-blocking):', e);
      }
    }

    // Create new execution, or take over the one the caller already opened.
    const execution = adoptExecutionId
      ? await prisma.deploymentExecution.update({
          where: { id: adoptExecutionId },
          data: { status: 'PREPARING', type },
        })
      : await prisma.deploymentExecution.create({
          data: {
            deploymentId,
            type,
            status: 'PREPARING',
            ...(performedBy ? { performedBy } : {}),
          },
        });

    // Set as active execution
    await prisma.deployment.update({
      where: { id: deploymentId },
      data: {
        status: 'PREPARING',
        activeExecutionId: execution.id,
      },
    });

    await prisma.deploymentLog.create({
      data: {
        executionId: execution.id,
        level: 'info',
        message: phaseLabel,
      },
    });

    // Emit preparing event for feedback
    try {
      const { event, log } = await DeploymentEventEmitter.emitProductEvent(execution.id, 'PREPARING', preparingMessage);
      const io = getIO();
      io.to(`execution-${execution.id}`).emit(`execution-event-${execution.id}`, event);
      io.to(`execution-${execution.id}`).emit(`execution-log-${execution.id}`, log);
      io.to(`deployment-${deploymentId}`).emit(`deployment-event-${deploymentId}`, event);
      io.to(`deployment-${deploymentId}`).emit(`deployment-log-${deploymentId}`, log);
      // The apps list listens on the user room and nothing else, so without
      // this its cards kept whatever status they had at page load: an app that
      // was building still read "Pending" until a manual refresh.
      io.to(`user-${deployment.userId}`).emit('deployment-updated', { id: deploymentId, status: 'PREPARING' });
    } catch (_) {
      // Ignore socket errors
    }

    // A deploy recreates the container, which is the only thing that can change
    // its mounts - so this is exactly where the cached backup-target detection
    // stops being true. Dropped here rather than in each caller because both
    // deploy paths come through this function.
    await cacheDel(`backup-targets:${deploymentId}`);

    return execution;
  }

  /**
   * `adoptExecutionId` lets a caller that already started narrating hand its
   * execution over instead of having a second one created underneath it. The
   * compose import needs it: it waits for databases to finish provisioning
   * before any build can start, and that wait has to be visible, so it opens
   * the execution itself and logs into it. Without this the wait was a blank
   * skeleton for ten to twenty seconds, then a fresh execution appeared and the
   * earlier lines belonged to an orphan nobody would ever look at.
   */
  static async triggerDeployment(deploymentId: string, type: 'deploy' | 'redeploy' = 'deploy', performedBy?: string, adoptExecutionId?: string) {
    const deployment = await (prisma.deployment as any).findUnique({
      where: { id: deploymentId },
      include: {
        server: true,
        user: {
          select: { id: true, githubAccessToken: true },
        },
      },
    });

    if (!deployment) {
      throw new Error('Deployment not found');
    }

    // gitUrl is nullable for marketplace installs, which have no repository and
    // must never reach the build pipeline - those go through
    // triggerImageDeployment instead. `deployment` is read through an `as any`
    // cast here, so TypeScript cannot enforce this: without the check the
    // failure would surface as an opaque "cannot read properties of null"
    // partway through a build.
    if (!deployment.gitUrl) {
      throw new Error(
        'This deployment has no repository and cannot be built. Image-based deployments use triggerImageDeployment.'
      );
    }

    const execution = await DeploymentService.prepareExecution(
      deployment,
      deploymentId,
      type,
      performedBy,
      '--- Phase 1: PREPARING (Build Pipeline) ---',
      undefined,
      adoptExecutionId
    );

    try {
      // Owner/repo are only used below to call the GitHub API for commit info
      // and framework detection - neither is needed for the actual clone,
      // which uses deployment.gitUrl directly further down and works with any
      // git host. A public repo hosted anywhere other than github.com (or a
      // GitHub URL with e.g. an http:// scheme the old strict string-replace
      // didn't recognize) used to hard-fail the whole deployment right here
      // via `if (!owner || !repo) throw ...` before ever reaching the clone.
      // Now it just skips these GitHub-only enhancements and falls back to
      // the same defaults already used when the GitHub API calls fail below.
      const githubMatch = deployment.gitUrl.match(/github\.com[:/](.+?)\/(.+?)(?:\.git)?$/);
      const owner = githubMatch?.[1];
      const repo = githubMatch?.[2];

      // Prefers the App installation token over the legacy OAuth token, same
      // priority as every other repo-scoped call site (github.routes.ts,
      // deployment.routes.ts) - otherwise an App-only user (no OAuth repo
      // scope at all, see github.service.ts) would silently lose commit
      // SHA/message and framework auto-detection on every deploy.
      const resolvedToken = (deployment.user && owner && repo)
        ? await GitHubAppService.getTokenForRepo(deployment.user.id, owner, repo, deployment.user.githubAccessToken)
        : null;
      const githubToken = resolvedToken?.token;
      // Only a GitHub App token (one hour, read only, chosen repos) ever leaves
      // for a builder. The sign-in token never expires, so it stays here.
      const buildToken = resolvedToken?.source === 'app' ? resolvedToken.token : undefined;

      // Get latest commit with fallback
      let commitSha: string = Date.now().toString(36); // fallback: e.g. "lxyz1234"
      let commitMessage: string | null = null;
      if (owner && repo) {
        try {
          const result = await GitHubService.getBranchLastCommit(
            githubToken,
            owner,
            repo,
            deployment.branch || 'main'
          );
          commitSha = result.sha;
          commitMessage = result.message;
        } catch (commitErr: any) {
          // A definite "branch not found" must not fall through: the builder
          // clones the repo's default branch, so silently continuing would ship
          // code from a different branch than the app asked for. Only fail when
          // we can CONFIRM the branch is missing - the repo is reachable with
          // our token and still has no such branch. Anything we cannot confirm
          // (no token, a repo we cannot read, or a non-404 error) keeps the
          // best-effort fallback so apps that depend on it do not break.
          const status = commitErr?.status ?? commitErr?.response?.status;
          const wanted = deployment.branch || 'main';
          if (status === 404) {
            // Confirm against the repo itself. This works unauthenticated for a
            // public repo, so a missing branch is caught even with no app token;
            // a private repo we cannot read (with or without a token) throws here
            // and keeps the best-effort build, since we cannot be sure.
            let defaultBranch: string | null = null;
            let repoReachable = false;
            try {
              defaultBranch = await GitHubService.getRepoDefaultBranch(githubToken, owner, repo);
              repoReachable = true;
            } catch {
              // Repo unreachable / not readable: we cannot be sure the branch is
              // missing, so fall through to the best-effort build below.
            }
            if (repoReachable) {
              // Surface it as a real failure insight (app card + AI explainer),
              // not just a line in the build log.
              const insight = {
                category: 'branch_missing' as const,
                title: `Branch "${wanted}" not found`,
                description:
                  `The repository ${owner}/${repo} has no branch called "${wanted}"` +
                  (defaultBranch ? ` (its default branch is "${defaultBranch}")` : '') + '.',
                suggestion:
                  `Set the app's branch to one that exists, or push "${wanted}" to ${owner}/${repo}, then redeploy.`,
              };
              await prisma.deploymentExecution.update({
                where: { id: execution.id },
                data: { failureInsight: insight as any },
              }).catch(() => {});
              throw new Error(
                `Branch "${wanted}" was not found in ${owner}/${repo}. ` +
                (defaultBranch ? `The default branch is "${defaultBranch}". ` : '') +
                `Update the app's branch or push "${wanted}", then redeploy.`
              );
            }
          }
          console.warn(`[Deployment] Could not fetch commit info from GitHub (${commitErr.message}). Using fallback tag.`);
        }
      }

      // Attempt framework detection (GitHub repos only, see above)
      let detectedFramework: string | null = null;
      if (owner && repo) {
        try {
          detectedFramework = await GitHubService.detectFramework(
            githubToken,
            owner,
            repo,
            deployment.rootPath
          );
        } catch { }
      }

      // Auto-inject required bootstrap secrets for detected frameworks.
      // Runs once - skipped if the key already exists in env vars.
      if (detectedFramework) {
        const secretCfg = FRAMEWORK_SECRETS[detectedFramework];
        if (secretCfg) {
          const currentVars = decryptEnvVars((deployment.envVars as Record<string, string>) || {});
          if (!currentVars[secretCfg.envKey]) {
            const generated = secretCfg.generate();
            const updatedVars = encryptEnvVars({ ...currentVars, [secretCfg.envKey]: generated });
            await prisma.deployment.update({
              where: { id: deploymentId },
              data: { envVars: updatedVars },
            });
            // Keep in-memory copy in sync so CodeBuild path also sees it
            deployment.envVars = updatedVars;
            console.log(`[Deployment] Auto-injected ${secretCfg.envKey} for ${detectedFramework} app ${deploymentId}`);
          }
        }
      }

      // A self-hosted install builds on the app's own server, and the image
      // stays there under a local name. Hosted builds push to ECR.
      const selfHosted = isSelfHosted();
      let imageUri: string;
      if (selfHosted) {
        imageUri = localImageTag(deployment.id, commitSha, execution.id);
      } else {
        const repoName = `app-${deployment.id.toLowerCase()}`;
        const imageTag = commitSha.substring(0, 7);
        await awsService.ensureECRRepository(repoName);
        const awsAccountId = process.env.AWS_ACCOUNT_ID || '';
        const region = process.env.AWS_DEFAULT_REGION || 'us-east-1';
        imageUri = `${awsAccountId}.dkr.ecr.${region}.amazonaws.com/${repoName}:${imageTag}`;
      }

      // Update status to BUILDING
      await prisma.deployment.update({
        where: { id: deploymentId },
        data: {
          status: 'BUILDING',
          lastCommitSha: commitSha,
          lastImageUri: imageUri,
          ...(detectedFramework && !deployment.framework ? { framework: detectedFramework } : {}),
        },
      });

      await prisma.deploymentExecution.update({
        where: { id: execution.id },
        data: { status: 'BUILDING', imageUri, commitSha, commitMessage },
      });

      try {
        getIO()
          .to(`user-${deployment.userId}`)
          .emit('deployment-updated', {
            id: deploymentId,
            status: 'BUILDING',
            ...(detectedFramework && !deployment.framework ? { framework: detectedFramework } : {}),
          });
      } catch (_) {
        // Ignore socket errors
      }

      // Emit building event
      try {
        const { event, log } = await DeploymentEventEmitter.emitProductEvent(execution.id, 'BUILDING');
        const io = getIO();
        io.to(`execution-${execution.id}`).emit(`execution-event-${execution.id}`, event);
        io.to(`execution-${execution.id}`).emit(`execution-log-${execution.id}`, log);
        io.to(`deployment-${deploymentId}`).emit(`deployment-event-${deploymentId}`, event);
        io.to(`deployment-${deploymentId}`).emit(`deployment-log-${deploymentId}`, log);
      } catch (_) { }

      // Variables the framework needs while building, not just while running:
      // the browser-exposed prefixes, plus anything this app has declared.
      // selectBuildArgs explains why the rest deliberately stay runtime-only.
      const decryptedEnv = decryptEnvVars((deployment.envVars as Record<string, string>) || {});
      const { args: buildArgs, dropped: droppedArgs } = selectBuildArgs(
        decryptedEnv,
        ((deployment as any).buildTimeKeys as string[] | undefined) ?? [],
      );
      // Everything, mounted as a secret rather than baked in. See
      // selectBuildSecrets for why this one is not filtered by prefix.
      const { args: rawSecrets } = selectBuildSecrets(decryptedEnv);

      // Databases this app is wired to, so a build can be pointed at an
      // address it can actually resolve.
      //
      // Found three ways, because an app can be wired to a database without
      // either link existing. Someone who copies a connection string into
      // DATABASE_URL by hand has no link row and no linkedDatabaseId, and
      // that is a perfectly ordinary thing to do: the first real case of this
      // was exactly that, and a link-only lookup silently did nothing.
      const linkRows = await (prisma as any).deploymentDatabaseLink.findMany({
        where: { deploymentId },
        select: { database: { select: { containerName: true, engine: true, port: true, publicAccess: true, server: { select: { ipAddress: true } } } } },
      }).catch(() => [] as any[]);
      const primary = deployment.linkedDatabaseId
        ? await prisma.database.findUnique({
            where: { id: deployment.linkedDatabaseId },
            select: { containerName: true, engine: true, port: true, publicAccess: true, server: { select: { ipAddress: true } } },
          }).catch(() => null)
        : null;

      // Container names mentioned in the environment itself. Scoped to this
      // user's own databases: a name is not a secret, and resolving someone
      // else's would point a build at an address its credentials cannot open
      // anyway, but there is no reason to look outside the owner.
      const named = databaseNamesIn(rawSecrets);
      const byName = named.length
        ? await prisma.database.findMany({
            where: { containerName: { in: named }, userId: deployment.userId },
            select: { containerName: true, engine: true, port: true, publicAccess: true, server: { select: { ipAddress: true } } },
          }).catch(() => [] as any[])
        : [];

      const endpoints = [...linkRows.map((r: any) => r.database), primary, ...byName]
        .filter(Boolean)
        .filter((db: any, i: number, all: any[]) =>
          all.findIndex((d: any) => d.containerName === db.containerName) === i)
        .map((db: any) => ({
          containerName: db.containerName,
          internalPort: INTERNAL_PORTS[db.engine] ?? db.port,
          publicHost: db.server?.ipAddress ?? '',
          publicPort: db.port,
          publicAccess: Boolean(db.publicAccess),
        }));

      const { secrets: buildSecrets, rewrites, skipped: unreachableDbs } =
        rewriteBuildHosts(rawSecrets, endpoints);

      // Deliberately silent when it works. The rewrite is plumbing, and a
      // line announcing it is noise on every successful build thereafter.
      void rewrites;
      // No note when a database is only reachable privately, which is the
      // normal case and was firing on nearly every deploy. It is only worth
      // saying when it actually breaks something, and build_host_unresolved
      // says it then, with the hostname and what to do.
      void unreachableDbs;

      const fargateBuildParams = {
        repoUrl: deployment.gitUrl,
        branch: deployment.branch,
        commitSha,
        imageUri,
        githubToken: buildToken,
        rootPath: deployment.rootPath || undefined,
        dockerfilePath: (deployment as any).dockerfilePath || undefined,
        startCommand: deployment.startCommand || undefined,
        buildCommand: deployment.buildCommand || undefined,
        buildArgs,
        buildSecrets,
      };

      if (!selfHosted && !fargateConfigured()) {
        throw new Error(
          'Builder is not configured — missing ECS_CLUSTER_NAME, ECS_TASK_DEFINITION, ' +
          'FARGATE_SUBNET_IDS, or FARGATE_SECURITY_GROUP_ID.'
        );
      }

      await prisma.deploymentLog.create({
        data: {
          executionId: execution.id,
          level: 'info',
          message: '--- Phase 2: BUILDING (Isolated Build) ---',
        },
      });

      if (selfHosted) {
        await queueLocalBuild({ executionId: execution.id, deploymentId, deployment, buildParams: fargateBuildParams });
        return { buildId: 'local', imageUri, executionId: execution.id };
      }

      runFargateBuild({
        executionId: execution.id,
        deploymentId,
        deployment,
        buildParams: fargateBuildParams,
      }).catch(() => {});

      return { buildId: 'codebuild', imageUri, executionId: execution.id };
    } catch (error: any) {
      await prisma.deployment.update({
        where: { id: deploymentId },
        data: { status: 'failed' },
      });
      await prisma.deploymentExecution.update({
        where: { id: execution.id },
        data: { status: 'FAILED', completedAt: new Date() },
      });

      // Sanitize error - strip AWS ARNs and internal infra details
      const rawMsg: string = error.message || '';
      const safeMsg = rawMsg
        .replace(/arn:aws:[^\s,)"]*/gi, '[resource]')
        .replace(/\b\d{12}\b/g, '***');

      await prisma.deploymentLog.create({
        data: {
          executionId: execution.id,
          level: 'error',
          message: `Deployment failed during preparation: ${safeMsg}`,
        },
      });

      // Notify frontend so apps page updates without a refresh
      try {
        const io = getIO();
        io.to(`user-${deployment.userId}`).emit('deployment-updated', {
          id: deploymentId,
          status: 'failed',
        });
      } catch (_) {}

      throw error;
    }
  }

  /** Trigger SSL setup */
  /**
   * Deploy a published image straight to the server, with no build step.
   *
   * The git path spends its first two phases turning a repo into an image in
   * ECR; a marketplace install already has one, so it starts where
   * build.routes.ts's /complete handler leaves off and dispatches
   * app_pull_deploy directly. Everything after that - pull, shadow container,
   * health check, swap, nginx, SSL, rollback - is the same agent code path the
   * git flow uses, so there is nothing marketplace-specific on the server.
   *
   * No ECR credentials are sent. Agent 2.1.18 skips docker login entirely for
   * non-ECR registries; before that version it would try to authenticate
   * against Docker Hub and abort, so an install can only succeed on a server
   * running 2.1.18 or newer.
   */
  static async triggerImageDeployment(deploymentId: string, imageUri: string, performedBy?: string) {
    const deployment = await (prisma.deployment as any).findUnique({
      where: { id: deploymentId },
      include: { server: true },
    });

    if (!deployment) {
      throw new Error('Deployment not found');
    }

    const type: 'deploy' | 'redeploy' = deployment.status === 'deployed' ? 'redeploy' : 'deploy';

    // Read live from the catalog rather than from the deployment row, so a
    // correction to an entry's memory needs reaches existing installs on their
    // next deploy - same reasoning as the health contract.
    const marketplaceEntry =
      deployment.originType === 'marketplace' && deployment.marketplaceApp
        ? getMarketplaceApp(deployment.marketplaceApp)
        : undefined;

    // An image the user named themselves, rather than one from the catalog or
    // one Symplax built. It has no measured health contract, so the defaults
    // applied below are deliberately weaker for it. See the health check fields
    // in the payload.
    const isUserImage = deployment.originType === 'image';

    const execution = await DeploymentService.prepareExecution(
      deployment,
      deploymentId,
      type,
      performedBy,
      '--- Phase 1: PREPARING (No build required) ---',
      'Setting up your app'
    );

    await prisma.deployment.update({
      where: { id: deploymentId },
      data: { status: 'PULLING', lastImageUri: imageUri },
    });

    await prisma.deploymentExecution.update({
      where: { id: execution.id },
      data: { status: 'DELIVERING', imageUri },
    });

    try {
      const { event, log } = await DeploymentEventEmitter.emitProductEvent(execution.id, 'DELIVERING', 'Fetching the app image');
      const io = getIO();
      io.to(`execution-${execution.id}`).emit(`execution-event-${execution.id}`, event);
      io.to(`execution-${execution.id}`).emit(`execution-log-${execution.id}`, log);
      io.to(`deployment-${deploymentId}`).emit(`deployment-event-${deploymentId}`, event);
      io.to(`deployment-${deploymentId}`).emit(`deployment-log-${deploymentId}`, log);
      // The apps list listens on the user room and nothing else, so without
      // this its cards kept whatever status they had at page load: an app that
      // was building still read "Pending" until a manual refresh.
      io.to(`user-${deployment.userId}`).emit('deployment-updated', { id: deploymentId, status: 'PREPARING' });
    } catch (_) {
      // Ignore socket errors
    }

    // The catalog's port is authoritative here, unlike the git path which
    // prefers a PORT env var over the Dockerfile's EXPOSE. There is no
    // Dockerfile to detect from, and these images listen on a fixed port they
    // do not read from the environment (Uptime Kuma 3001, n8n 5678) - so
    // honouring a stray PORT would silently point nginx at a closed port.
    // Null passes through for a user-supplied image so the agent can read the
    // port off the image's EXPOSE. Coercing to 3000 here would hand it the
    // guess it was meant to replace, and the detection would never run. Every
    // other origin keeps the old default.
    const appPort = isUserImage ? deployment.port : deployment.port || 3000;

    await prisma.serverAction.create({
      data: {
        serverId: deployment.serverId,
        type: 'app_pull_deploy',
        performedBy: performedBy || deployment.userId,
        payload: {
          appId: deployment.id,
          imageUri,
          domain: deployment.domain,
          // The agent writes every one of these into server_name. `domain`
          // stays for agents older than 2.1.41, which only understand one.
          domains: DeploymentService.domainsFor(deployment),
          redirects: redirectsFor(deployment),
          workers: await workersFor(deployment.id),
          appPort,
          // Null is passed through for a user-supplied image, and the agent
          // reads that as "check the port is open and stop there". Every other
          // origin keeps the old defaults.
          //
          // A marketplace entry can claim an HTTP status because someone
          // measured it against a running container, which is the rule that
          // exists because Ghost answers 301 and Uptime Kuma 302 when probed by
          // container IP. Nobody has measured a user's own image, so coercing
          // null to "200 on /" here would fail healthy containers on a guess,
          // and that guess is exactly what killed two Ghost rollouts.
          healthCheckPath: isUserImage ? deployment.healthCheckPath : deployment.healthCheckPath || '/',
          expectedStatus: isUserImage ? deployment.healthCheckStatus : deployment.healthCheckStatus || 200,
          // The catalog knows this app's real readiness contract, so the agent
          // should honour it exactly rather than fall back to its own
          // auto-detection - whose widest branch accepts any HTTP response and
          // once passed a Ghost install that was still serving a 503.
          strictHealthCheck: true,
          healthTimeoutSeconds: deployment.healthTimeoutSeconds ?? null,
          // Read from the catalog at deploy time rather than stored on the row.
          // A correction to an entry's memory needs then reaches every existing
          // install on its next deploy, the same way the health contract does.
          containerMemoryMb: marketplaceEntry?.containerMemoryMb ?? null,
          envVars: runtimeEnvVars(deployment as any),
          volumes: (deployment.volumes as string[]) || [],
          releaseCommand: deployment.releaseCommand || null,
          ...trafficFor(deployment as any),
        },
        status: 'pending',
      },
    });

    return { imageUri, executionId: execution.id };
  }

  static async triggerSsl(deploymentId: string, email?: string) {
    const deployment = await prisma.deployment.findUnique({
      where: { id: deploymentId },
    });

    if (!deployment || !deployment.domain) {
      throw new Error('Deployment not found or has no domain');
    }

    const action = await prisma.serverAction.create({
      data: {
        serverId: deployment.serverId,
        type: 'enable_ssl',
        payload: {
          domain: deployment.domain,
          // The agent writes every one of these into server_name. `domain`
          // stays for agents older than 2.1.41, which only understand one.
          domains: DeploymentService.domainsFor(deployment),
          redirects: redirectsFor(deployment),
          email: email || `admin@${deployment.domain}`,
          appId: deployment.id,
        },
        status: 'pending',
      },
    });

    return action;
  }

  /** Trigger app removal */
  static async triggerRemoval(deploymentId: string) {
    const deployment = await prisma.deployment.findUnique({
      where: { id: deploymentId },
      include: { server: true },
    });

    if (!deployment) {
      throw new Error('Deployment not found');
    }

    // Handle adopted container names
    const adoptionData = deployment.adoptionData as any;
    const containerName = adoptionData?.name || `symplax_app_${deployment.id}`;

    // Create server removal action
    const action = await prisma.serverAction.create({
      data: {
        serverId: deployment.serverId,
        type: 'app_remove',
        payload: {
          appId: deployment.id,
          containerName,
          domain: deployment.domain,
          // The agent writes every one of these into server_name. `domain`
          // stays for agents older than 2.1.41, which only understand one.
          domains: DeploymentService.domainsFor(deployment),
        },
        status: 'pending',
      },
    });

    return action;
  }
}
