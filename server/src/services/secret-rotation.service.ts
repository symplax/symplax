import crypto from 'crypto';
import { prisma } from '../lib/prisma';

/**
 * Rotate the secrets that other members of a team could read.
 *
 * Until 2026-10-23 the webhook secret and the deploy hook secret were returned to
 * anyone who could view a deployment, so on a team they are known to every member.
 * Anyone holding the webhook secret can sign a forged push and trigger a deploy, and
 * anyone holding the deploy hook URL can deploy, so a team with other members has
 * to be treated as having exposed both. A team of one is left alone: nobody but the
 * owner could have read them.
 *
 * Two rotations, deliberately separate:
 *
 *  - The webhook secret changes on GitHub first and in the database second. The
 *    other order would reject every real push until someone toggled auto-deploy,
 *    which is the silent failure this rotation must not cause. The database value
 *    is the one an attacker would use against Symplax's public endpoint, so when
 *    the hook is already gone from GitHub the database still rotates. A GitHub
 *    failure for any other reason leaves both sides on the old secret and is
 *    reported to be run again.
 *  - The deploy hook secret is only ours. Its URL changes, so whoever has it wired
 *    into CI must copy the new one, which is why this reports who is affected.
 *
 * Safe to run twice: each rotation is recorded in the audit log under the
 * deployment's id, and a recorded one is not repeated. A second pass would break
 * the URLs the owners had just updated.
 *
 * No secret value is returned or logged.
 */

export const WEBHOOK_ROTATED = 'team_webhook_secret_rotated';
export const DEPLOY_HOOK_ROTATED = 'team_deploy_hook_rotated';

export interface GitHubRotator {
  /** A token that can edit this repository's hooks, trying each user in order, or null. */
  tokenFor(userIds: string[], owner: string, repo: string): Promise<string | null>;
  /** Set the secret on an existing hook. Throws, with `status` on the error where GitHub gave one. */
  setHookSecret(token: string, owner: string, repo: string, hookId: number, secret: string): Promise<void>;
}

export type WebhookOutcome =
  | 'none'                 // auto-deploy was never set up here
  | 'already-rotated'
  | 'would-rotate'         // dry run
  | 'rotated'
  | 'rotated-hook-gone'    // the hook no longer exists on GitHub; the database secret still changed
  | 'no-github-access'     // no connected account can reach the repository
  | 'github-error';        // left unchanged, run again

export type DeployHookOutcome = 'none' | 'already-rotated' | 'would-rotate' | 'rotated';

export interface RotationRow {
  team: string;
  owner: string;
  app: string;
  deploymentId: string;
  webhook: WebhookOutcome;
  deployHook: DeployHookOutcome;
  note?: string;
}

export interface RotationReport {
  apply: boolean;
  teamsRotated: number;
  rows: RotationRow[];
}

const repoOf = (gitUrl: string | null) => gitUrl?.match(/github\.com[:/](.+?)\/(.+?)(?:\.git)?$/) ?? null;
const newSecret = () => crypto.randomBytes(32).toString('hex');

async function alreadyDone(action: string, deploymentId: string): Promise<boolean> {
  const row = await (prisma as any).auditLog.findFirst({
    where: { action, message: { contains: deploymentId } },
    select: { id: true },
  });
  return !!row;
}

async function record(action: string, ownerId: string, serverId: string, deploymentId: string, what: string) {
  await (prisma as any).auditLog.create({
    data: {
      userId: ownerId, serverId, action, status: 'warning',
      message: `${what} rotated because other team members could read it (deployment ${deploymentId})`,
    },
  });
}

export async function rotateTeamSecrets(opts: { apply: boolean; github: GitHubRotator }): Promise<RotationReport> {
  const { apply, github } = opts;

  // "Other members": anyone on the team who is not its owner. The owner may or may not
  // have a membership row of their own, so a row for the owner does not count.
  const teams = (await prisma.team.findMany({
    select: { id: true, name: true, ownerId: true, members: { select: { userId: true } } },
  })).filter((t) => t.members.some((m) => m.userId !== t.ownerId));

  const rows: RotationRow[] = [];
  for (const team of teams) {
    const deployments = await prisma.deployment.findMany({
      where: { server: { teamId: team.id } },
      select: { id: true, name: true, userId: true, gitUrl: true, webhookId: true, webhookSecret: true, deployHookSecret: true, serverId: true, server: { select: { userId: true } } },
      orderBy: { name: 'asc' },
    });

    for (const d of deployments) {
      const row: RotationRow = { team: team.name, owner: team.ownerId, app: d.name, deploymentId: d.id, webhook: 'none', deployHook: 'none' };

      // ── webhook secret ────────────────────────────────────────────────────
      if (d.webhookSecret) {
        if (await alreadyDone(WEBHOOK_ROTATED, d.id)) {
          row.webhook = 'already-rotated';
        } else if (!apply) {
          row.webhook = 'would-rotate';
        } else {
          const repo = repoOf(d.gitUrl);
          const secret = newSecret();
          let hookGone = false;
          let outcome: WebhookOutcome | null = null;
          if (d.webhookId && repo) {
            // The person who set auto-deploy up, then whoever owns the server, then the team's owner.
            const token = await github.tokenFor([...new Set([d.userId, d.server.userId, team.ownerId])], repo[1], repo[2]);
            if (!token) {
              outcome = 'no-github-access';
              row.note = 'No connected GitHub account can edit this repository\'s hooks. Turn auto-deploy off and on from the app, which creates a new hook and secret.';
            } else {
              try {
                await github.setHookSecret(token, repo[1], repo[2], d.webhookId, secret);
              } catch (e: any) {
                if (e?.status === 404) hookGone = true;
                else { outcome = 'github-error'; row.note = `GitHub refused the change (${e?.status ?? 'no status'}). Nothing was changed. Run this again.`; }
              }
            }
          } else {
            // A secret with no hook to update, or an address we cannot read: nothing on GitHub to change.
            hookGone = true;
          }
          if (outcome === null) {
            await prisma.deployment.update({ where: { id: d.id }, data: { webhookSecret: secret } });
            await record(WEBHOOK_ROTATED, team.ownerId, d.serverId, d.id, 'The webhook secret');
            outcome = hookGone ? 'rotated-hook-gone' : 'rotated';
            if (hookGone) row.note = 'The hook was already missing on GitHub, so auto-deploy was not working. The secret that other members could read no longer works against Symplax.';
          }
          row.webhook = outcome;
        }
      }

      // ── deploy hook secret ────────────────────────────────────────────────
      if (d.deployHookSecret) {
        if (await alreadyDone(DEPLOY_HOOK_ROTATED, d.id)) {
          row.deployHook = 'already-rotated';
        } else if (!apply) {
          row.deployHook = 'would-rotate';
        } else {
          await prisma.deployment.update({ where: { id: d.id }, data: { deployHookSecret: newSecret() } });
          await record(DEPLOY_HOOK_ROTATED, team.ownerId, d.serverId, d.id, 'The deploy hook secret');
          row.deployHook = 'rotated';
        }
      }

      if (row.webhook !== 'none' || row.deployHook !== 'none') rows.push(row);
    }
  }
  return { apply, teamsRotated: new Set(rows.map((r) => r.team)).size, rows };
}
