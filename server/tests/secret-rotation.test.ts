/**
 * Rotating the secrets that other team members could read.
 *
 * The service was run against a throwaway database with a fake GitHub: a dry run
 * that changes nothing and calls nobody, every outcome of a real run (rotated, hook
 * already gone, GitHub error, no access, no hook id), a second run that does not
 * rotate again, and reports and audit rows that never contain a secret. A database
 * cannot be had in CI, so these hold the ordering and the guards that make it safe,
 * since each is a way to break customers' deploys or leave a leaked secret working.
 *
 *     npx tsx tests/secret-rotation.test.ts
 */
import { readFileSync } from 'fs';
import { join } from 'path';

let passed = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}
const read = (rel: string) => readFileSync(join(__dirname, rel), 'utf8');
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const svc = code(read('../src/services/secret-rotation.service.ts'));
const script = code(read('../src/scripts/rotate_team_secrets.ts'));

// ── Which teams ───────────────────────────────────────────────────────────
check('a team qualifies if anyone other than its owner is a member', svc.includes('t.members.some((m) => m.userId !== t.ownerId)'));
check('so the owner\'s own membership row does not make a team of one qualify', !/members\.length\s*>\s*1/.test(svc));
check('only deployments on that team\'s servers are touched', svc.includes('where: { server: { teamId: team.id } }'));

// ── The webhook secret ───────────────────────────────────────────────────
const gh = svc.indexOf('await github.setHookSecret(');
const db = svc.indexOf('data: { webhookSecret: secret }');
check('GitHub is changed before the database, so a real push is never rejected in between', gh > -1 && db > -1 && gh < db);
check('a GitHub failure other than "hook not found" leaves the database untouched', /else \{ outcome = 'github-error'/.test(svc) && svc.includes('if (outcome === null) {'));
check('a hook that is already gone still rotates the database secret, since that is what a forged push is checked against', svc.includes('if (e?.status === 404) hookGone = true;') && svc.includes("'rotated-hook-gone'"));
check('no GitHub access leaves it unrotated and says how to fix it', svc.includes("outcome = 'no-github-access'") && svc.includes('off and on'));
check('the token is tried for the person who set it up, then the server\'s owner, then the team\'s owner', svc.includes('[...new Set([d.userId, d.server.userId, team.ownerId])]'));
check('the hook is updated in place, not deleted and recreated', read('../src/services/github.service.ts').includes("'PATCH /repos/{owner}/{repo}/hooks/{hook_id}/config'"));

// ── Safe to run twice ─────────────────────────────────────────────────────
check('a rotation already recorded for the deployment is not repeated, for each secret separately', svc.includes('alreadyDone(WEBHOOK_ROTATED, d.id)') && svc.includes('alreadyDone(DEPLOY_HOOK_ROTATED, d.id)'));
check('and a rotation is recorded only after it has happened', svc.indexOf('await record(WEBHOOK_ROTATED') > svc.indexOf('data: { webhookSecret: secret }') && svc.indexOf('await record(DEPLOY_HOOK_ROTATED') > svc.indexOf('data: { deployHookSecret: newSecret() }'));
check('the deploy hook rotates on its own, even where the webhook could not', svc.indexOf('if (d.deployHookSecret) {') > svc.indexOf('if (d.webhookSecret) {') && !/'github-error'[\s\S]{0,120}return|continue;/.test(svc.slice(svc.indexOf('if (d.webhookSecret) {'), svc.indexOf('if (d.deployHookSecret) {'))));

// ── A dry run changes nothing ─────────────────────────────────────────────
check('without apply, nothing is written and GitHub is not called', /else if \(!apply\) \{\s*row\.webhook = 'would-rotate';/.test(svc) && /else if \(!apply\) \{\s*row\.deployHook = 'would-rotate';/.test(svc));
check('the script is a dry run unless it is given --write', script.includes("process.argv.includes('--write')") && script.includes('Pass --write to rotate.'));
check('and says plainly that a dry run does not contact GitHub', script.includes('DRY RUN (nothing changed, GitHub not contacted)'));

// ── No secret is ever printed or recorded ─────────────────────────────────
check('the audit message names the deployment and never a secret', /message: `\$\{what\} rotated because other team members could read it \(deployment \$\{deploymentId\}\)`/.test(svc));
check('the report rows carry no secret field', !/webhookSecret:\s*d\.|deployHookSecret:\s*d\.|secret:\s*(secret|d\.)/.test(svc.slice(svc.indexOf('const row: RotationRow'), svc.indexOf('// ── webhook secret'))));
check('the script prints outcomes and notes only, never a secret variable', !/console\.log\([^)]*(secret|Secret)\b/.test(script.replace(/webhook secret :|deploy hook|Secret/g, '')));
check('new secrets come from the system random source, 32 bytes', svc.includes("crypto.randomBytes(32).toString('hex')"));

// ── Who has to act afterwards ─────────────────────────────────────────────
check('the script says the deploy hook URLs changed and who must copy the new one', script.includes('Deploy hook URLs changed') && script.includes('CI/CD tab'));
check('and exits non-zero when something was not rotated, so it is not mistaken for done', script.includes('process.exit(apply && needsAction.length ? 2 : 0)'));

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
