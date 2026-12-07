/**
 * Who may see a secret: the owner of the workspace and its admins.
 *
 * One rule for every secret, in secret-access.ts. A developer can deploy, restart
 * and query, and that is what the role is for; reading a database password or
 * minting a deploy hook is a different power. These pin the rule across every role
 * a person can hold, since a wrong answer here is invisible until someone reads
 * something they should not have.
 *
 *     npx tsx tests/secret-access.test.ts
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { mayViewSecrets, mayViewDatabaseSecrets, type SecretAudienceFacts } from '../src/lib/secret-access';

let passed = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}
const read = (rel: string) => readFileSync(join(__dirname, rel), 'utf8');

const personal = (viewerId: string): SecretAudienceFacts =>
  ({ viewerId, serverOwnerId: 'alice', serverTeamId: null, teamOwnerId: null, viewerTeamRole: null });
const team = (viewerId: string, role: string | null, over: Partial<SecretAudienceFacts> = {}): SecretAudienceFacts =>
  ({ viewerId, serverOwnerId: 'carol', serverTeamId: 't1', teamOwnerId: 'alice', viewerTeamRole: role, ...over });

// ── A personal workspace belongs to one person ────────────────────────────
check('personal: the owner may', mayViewSecrets(personal('alice')));
check('personal: anyone else may not', !mayViewSecrets(personal('bob')));

// ── A team workspace: owner and admins, nobody else ───────────────────────
check('team: the team owner may, with no membership row of their own', mayViewSecrets(team('alice', null)));
check('team: an ADMIN may', mayViewSecrets(team('dave', 'ADMIN')));
check('team: a DEVELOPER may not', !mayViewSecrets(team('erin', 'DEVELOPER')));
check('team: a VIEWER may not', !mayViewSecrets(team('frank', 'VIEWER')));
check('team: a non-member may not', !mayViewSecrets(team('mallory', null)));

// ── The cases that look like ownership and are not ────────────────────────
check('team: the account that connected the server, if only a DEVELOPER, may not',
  !mayViewSecrets(team('carol', 'DEVELOPER')), 'being the creator of a resource inside a team does not make you its owner');
check('team: the account that connected the server, no longer a member, may not', !mayViewSecrets(team('carol', null)));
check('team: a team admin of a DIFFERENT team may not', !mayViewSecrets(team('dave', null, { teamOwnerId: 'zed' })));

// ── Fail closed on anything unexpected ────────────────────────────────────
check('team: a lower-case role is not ADMIN', !mayViewSecrets(team('dave', 'admin')));
check('team: an unknown role is not ADMIN', !mayViewSecrets(team('dave', 'OWNER')));
check('team: a team with no recorded owner does not match a missing viewer role', !mayViewSecrets(team('dave', null, { teamOwnerId: null })));
check('team: a team with no recorded owner and an empty viewer id does not match', !mayViewSecrets(team('', null, { teamOwnerId: null })));

// ── A database's creator is in its audience, for the database only ─────────
const dbFacts = (viewerId: string, role: string | null, creatorId: string, over: Partial<SecretAudienceFacts> = {}) =>
  ({ ...team(viewerId, role, over), creatorId });
check('db: a creator who is still a developer may see the password', mayViewDatabaseSecrets(dbFacts('erin', 'DEVELOPER', 'erin')));
check('db: a creator who is an admin may (as an admin)', mayViewDatabaseSecrets(dbFacts('dave', 'ADMIN', 'dave')));
check('db: another developer, who did not create it, may not', !mayViewDatabaseSecrets(dbFacts('erin', 'DEVELOPER', 'carol')));
check('db: a creator since made a viewer may not, because they no longer run it', !mayViewDatabaseSecrets(dbFacts('frank', 'VIEWER', 'frank')));
check('db: a creator who has left the team may not', !mayViewDatabaseSecrets(dbFacts('carol', null, 'carol')));
check('db: a creator with an unrecognised role may not', !mayViewDatabaseSecrets(dbFacts('erin', 'developer', 'erin')));
check('db: the owner and admins still may, whoever created it', mayViewDatabaseSecrets(dbFacts('alice', null, 'carol')) && mayViewDatabaseSecrets(dbFacts('dave', 'ADMIN', 'carol')));
check('db: a viewer who did not create it may not', !mayViewDatabaseSecrets(dbFacts('frank', 'VIEWER', 'carol')));
check('db: in a personal workspace only the owner may, creator or not', mayViewDatabaseSecrets({ ...personal('alice'), creatorId: 'alice' }) && !mayViewDatabaseSecrets({ ...personal('bob'), creatorId: 'bob' }));
check('the same developer is still refused everything that is not a database',
  mayViewSecrets(team('erin', 'DEVELOPER')) === false, 'the creator exception must not leak into mayViewSecrets');

// ── The lookup that feeds it ──────────────────────────────────────────────
const access = read('../src/lib/team-access.ts');
const facts = /async function loadSecretFacts[\s\S]*?\n}\n/.exec(access)?.[0] ?? '';
const forServers = /export async function mayViewSecretsOnServers[\s\S]*?\n}\n/.exec(access)?.[0] ?? '';
const forDatabase = /export async function mayViewDatabaseSecretsFor[\s\S]*?\n}\n/.exec(access)?.[0] ?? '';
check('the lookup exists', facts.length > 200 && forServers.length > 100 && forDatabase.length > 100);
check('it asks once for any number of servers', /findMany\(\{\s*where: \{ id: \{ in: unique \}/.test(facts) && !/for \(const id of unique\) \{\s*await/.test(facts));
check('a server that is not found is a no, for a list and for a database', forServers.includes('result.set(id, false)') && /return f \? mayViewDatabaseSecrets\([^)]*\) : false;/.test(forDatabase));
check('it asks only for the viewer\'s own membership, not the whole member list', facts.includes('members: { where: { userId }'));
check('and decides with the shared rules, not a second copy of them', forServers.includes('mayViewSecrets(f)') && forDatabase.includes('mayViewDatabaseSecrets({'));

// ── Every response that carries a secret asks the rule ────────────────────
const dbRoutes = read('../src/routes/database.routes.ts');
check('the database detail asks who is looking', /const mayView = await mayViewDatabaseSecretsFor\(req\.user!\.userId, \{ serverId: db\.serverId, userId: db\.userId \}\);/.test(dbRoutes));
check('and only decrypts the password for them', dbRoutes.includes('const password = mayView && db.password ? decrypt(db.password) : \'\';'));
check('and builds neither connection string, which embed it, for anyone else',
  /const connectionString = mayView\s*\?[\s\S]*?: '';/.test(dbRoutes) && /const internalConnectionString = mayView\s*\?[\s\S]*?: '';/.test(dbRoutes));
check('and says it held them back, so the page can explain', dbRoutes.includes('credentialsHidden: !mayView'));
check('the database detail lets the creator in through the database rule, not the general one', dbRoutes.includes('mayViewDatabaseSecretsFor(req.user!.userId, { serverId: db.serverId, userId: db.userId })'));
const cachedAt = dbRoutes.indexOf('const cached = await cacheGet<any>(cacheKey);');
const cachedBlock = dbRoutes.slice(cachedAt, cachedAt + 900);
check('a cached detail is re-checked against the viewer\'s standing now, so a demotion or removal applies at once',
  /mayViewDatabaseSecretsFor\(req\.user!\.userId, \{ serverId: cached\.serverId, userId: cached\.userId \}\)/.test(cachedBlock) && cachedBlock.includes('mayViewNow === !cached.credentialsHidden'));

const depRoutes = read('../src/routes/deployment.routes.ts');
check('the app page asks who is looking', depRoutes.includes('const viewerCanSeeSecrets = await mayViewSecretsOnServer(req.user!.userId, deployment.serverId);'));
check('creating a deploy hook requires the same audience', /mayViewSecretsOnServer\(req\.user!\.userId, deployment\.serverId\)\)\) \{\s*return res\.status\(403\)/.test(depRoutes));
check('and the 403 comes before the secret is generated',
  depRoutes.indexOf("Only the owner and admins can create a deploy hook.") < depRoutes.indexOf("data: { deployHookSecret: secret }"));

// ── The screens say why, instead of showing a broken control ────────────────
const dbPage = read('../../app/dashboard/databases/[id]/DatabaseManagePage.tsx');
check('the database page reads the flag the server sends', dbPage.includes("credentialsHidden: !!r.database.credentialsHidden"));
check('and drops the password row rather than showing it empty', dbPage.includes("...(connDetails.credentialsHidden ? [] : [{ label: 'PASSWORD'"));
check('and says who can see it', dbPage.includes('visible to the owner, team admins and whoever created this database'));
check('and does not draw the public URL row without a URL', dbPage.includes('{!connDetails.credentialsHidden && (\n                      <FieldRow label="URL"'));
const cicd = read('../../src/components/apps/AppCICD.tsx');
check('the CI/CD tab takes a canManageHook flag and explains when it is off', cicd.includes('canManageHook = true') && cicd.includes('{!canManageHook ? ('));
check('and the app page passes the server\'s answer, not a guess', read('../../app/dashboard/apps/[id]/page.tsx').includes('canManageHook={(app as any).viewerCanSeeSecrets ?? true}'));
const hook = read('../../src/hooks/useTeam.ts');
check('the team hook returns the refusal\'s resources', hook.includes("err?.code === 'TEAM_HAS_RESOURCES'") && hook.includes('blockers: err.responseData.resources'));
const settings = read('../../app/dashboard/settings/page.tsx');
check('the team page shows what is in the way instead of a generic failure', settings.includes('setDeleteBlockers(result.blockers)') && settings.includes('still has resources'));

// ── Team deletion is refused while the team owns anything ────────────────
const teamRoutes = read('../src/routes/team.routes.ts');
const delStart = teamRoutes.indexOf("router.delete('/:id', async");
const del = teamRoutes.slice(delStart);
check('the delete handler counts servers, apps and databases', /teamBlockers\(id\)/.test(del) && /counts\.servers > 0 \|\| blockers\.counts\.apps > 0 \|\| blockers\.counts\.databases > 0/.test(del));
check('and refuses with 409 before anything is deleted', del.indexOf('res.status(409)') > -1 && del.indexOf('res.status(409)') < del.indexOf('prisma.team.deleteMany'));
check('and the delete itself is conditional on there being no servers, so a race cannot orphan one', del.includes('deleteMany({ where: { id, servers: { none: {} } } })'));
check('and the bare team.delete is gone', !/prisma\.team\.delete\(/.test(del));

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
