import 'dotenv/config';
import { prisma } from '../lib/prisma';
import { GitHubService } from '../services/github.service';
import { GitHubAppService } from '../services/github-app.service';
import { rotateTeamSecrets, type GitHubRotator } from '../services/secret-rotation.service';

/**
 * Rotate the webhook and deploy hook secrets on every team that has members other
 * than its owner. See secret-rotation.service.ts for why, and for what each
 * rotation does to the people who use the hook.
 *
 * Dry run by default, and a dry run changes nothing and calls nobody.
 *
 *   docker compose exec symplax-api node dist/scripts/rotate_team_secrets.js
 *   docker compose exec symplax-api node dist/scripts/rotate_team_secrets.js --write
 *
 * Prints no secret. Prints, for each app, what happened, and at the end which apps
 * the owner has to act on.
 */
const github: GitHubRotator = {
  async tokenFor(userIds, owner, repo) {
    for (const id of userIds) {
      const user = await (prisma.user as any).findUnique({ where: { id }, select: { githubAccessToken: true } });
      const resolved = await GitHubAppService.getTokenForRepo(id, owner, repo, user?.githubAccessToken);
      if (resolved) return resolved.token;
    }
    return null;
  },
  setHookSecret: (token, owner, repo, hookId, secret) => GitHubService.setWebhookSecret(token, owner, repo, hookId, secret),
};

async function main() {
  const apply = process.argv.includes('--write');
  const report = await rotateTeamSecrets({ apply, github });

  console.log(apply ? 'WRITING' : 'DRY RUN (nothing changed, GitHub not contacted). Pass --write to rotate.');
  console.log(`${report.rows.length} app(s) across ${report.teamsRotated} team(s) with other members.\n`);
  for (const r of report.rows) {
    console.log(`${r.team} / ${r.app} (${r.deploymentId})`);
    console.log(`  webhook secret : ${r.webhook}`);
    console.log(`  deploy hook    : ${r.deployHook}`);
    if (r.note) console.log(`  note           : ${r.note}`);
  }

  const needsAction = report.rows.filter((r) => r.webhook === 'no-github-access' || r.webhook === 'github-error');
  const hookUrlChanged = report.rows.filter((r) => r.deployHook === 'rotated');
  if (apply) {
    if (hookUrlChanged.length) console.log(`\nDeploy hook URLs changed for ${hookUrlChanged.length} app(s). Anyone using the old URL in CI must copy the new one from the app's CI/CD tab.`);
    if (needsAction.length) console.log(`\n${needsAction.length} app(s) were NOT rotated and still use the exposed webhook secret. See the notes above.`);
  }
  await prisma.$disconnect();
  process.exit(apply && needsAction.length ? 2 : 0);
}

main().catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
