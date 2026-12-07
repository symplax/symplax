/**
 * Access follows standing in the workspace, never having created the thing.
 *
 * Every hand-written access filter matched the account that created a resource as if
 * that were ownership, so someone who created an app or database inside a team, then
 * left it or was demoted, kept opening, redeploying and deleting it and reading what it
 * held. The filters are built in one place now. These run the real helpers against a
 * small evaluator of Prisma-style where filters, over a team workspace and a personal
 * one, for every role including a creator who has been removed.
 *
 * The root console is for the owner and admins only: it is root on the server, so it
 * reads every secret on it.
 *
 *     npx tsx tests/access-standing.test.ts
 */
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import {
  serverWhereForUser, serverWhereForDeveloper, serverWhereForAdmin,
  deploymentWhereForUser, deploymentWhereForDeveloper,
  databaseWhereForUser, databaseWhereForDeveloper,
  serverAccessOr, resourceAccessOr, DEVELOPER_ROLES,
} from '../src/lib/team-access';

let passed = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}
const read = (rel: string) => readFileSync(join(__dirname, rel), 'utf8');
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

// ── A tiny evaluator for the subset of Prisma where filters the helpers use ──
type Row = Record<string, any>;
function matches(row: Row | null | undefined, where: any): boolean {
  if (!row) return false;
  return Object.entries(where).every(([key, want]: [string, any]) => {
    if (key === 'OR') return (want as any[]).some((w) => matches(row, w));
    if (key === 'AND') return (want as any[]).every((w) => matches(row, w));
    const have = row[key];
    if (want === null) return have === null || have === undefined;
    if (typeof want !== 'object') return have === want;
    if ('in' in want) return (want.in as any[]).includes(have);
    if ('some' in want) return Array.isArray(have) && have.some((item: Row) => matches(item, want.some));
    return have !== null && have !== undefined && matches(have, want); // to-one relation
  });
}

// ── Two workspaces ────────────────────────────────────────────────────────
const members = (rows: [string, string][]) => rows.map(([userId, role]) => ({ userId, role }));
const team = { ownerId: 'alice', members: members([['dave', 'ADMIN'], ['erin', 'DEVELOPER'], ['frank', 'VIEWER'], ['gina', 'DEVELOPER']]) };
// carol connected the server and created everything on it. Depending on the case she is
// a developer, a viewer, an admin, or no longer on the team at all.
const withCarol = (role: string | null) => ({ ...team, members: role ? [...team.members, { userId: 'carol', role }] : team.members });
const teamServer = (carolRole: string | null) => ({ id: 'ts', userId: 'carol', teamId: 't1', team: withCarol(carolRole) });
const teamDep = (carolRole: string | null) => ({ id: 'td', userId: 'carol', server: teamServer(carolRole) });
const personalServer = { id: 'ps', userId: 'bob', teamId: null, team: null };
const personalDep = { id: 'pd', userId: 'bob', server: personalServer };

const can = (where: any, row: Row) => matches(row, where);

// ── The team's own people ─────────────────────────────────────────────────
const people: [string, string, { read: boolean; write: boolean; admin: boolean }][] = [
  ['alice', 'the team owner', { read: true, write: true, admin: true }],
  ['dave', 'an admin', { read: true, write: true, admin: true }],
  ['erin', 'a developer', { read: true, write: true, admin: false }],
  ['frank', 'a viewer', { read: true, write: false, admin: false }],
  ['mallory', 'an outsider', { read: false, write: false, admin: false }],
];
for (const [id, label, want] of people) {
  const s = teamServer('DEVELOPER'), d = teamDep('DEVELOPER');
  check(`${label}: server read ${want.read}, change ${want.write}, admin ${want.admin}`,
    can(serverWhereForUser('ts', id), s) === want.read && can(serverWhereForDeveloper('ts', id), s) === want.write && can(serverWhereForAdmin('ts', id), s) === want.admin);
  check(`${label}: app read ${want.read}, change ${want.write}`, can(deploymentWhereForUser('td', id), d) === want.read && can(deploymentWhereForDeveloper('td', id), d) === want.write);
  check(`${label}: database read ${want.read}, change ${want.write}`, can(databaseWhereForUser('td', id), d) === want.read && can(databaseWhereForDeveloper('td', id), d) === want.write);
}

// ── The creator, whose standing is what decides ───────────────────────────
for (const [role, want] of [['DEVELOPER', { read: true, write: true, admin: false }], ['ADMIN', { read: true, write: true, admin: true }], ['VIEWER', { read: true, write: false, admin: false }], [null, { read: false, write: false, admin: false }]] as const) {
  const label = role ? `the creator, now ${role.toLowerCase()}` : 'the creator, removed from the team';
  const s = teamServer(role), d = teamDep(role);
  check(`${label}: reads the server ${want.read}, changes it ${want.write}, administers it ${want.admin}`,
    can(serverWhereForUser('ts', 'carol'), s) === want.read && can(serverWhereForDeveloper('ts', 'carol'), s) === want.write && can(serverWhereForAdmin('ts', 'carol'), s) === want.admin);
  check(`${label}: reads the app ${want.read}, changes it ${want.write}`, can(deploymentWhereForUser('td', 'carol'), d) === want.read && can(deploymentWhereForDeveloper('td', 'carol'), d) === want.write);
  check(`${label}: reads the database ${want.read}, changes it ${want.write}`, can(databaseWhereForUser('td', 'carol'), d) === want.read && can(databaseWhereForDeveloper('td', 'carol'), d) === want.write);
}

// ── A personal workspace belongs to one person ────────────────────────────
check('personal: the owner has every level on the server', can(serverWhereForUser('ps', 'bob'), personalServer) && can(serverWhereForDeveloper('ps', 'bob'), personalServer) && can(serverWhereForAdmin('ps', 'bob'), personalServer));
check('personal: and on its apps and databases', can(deploymentWhereForDeveloper('pd', 'bob'), personalDep) && can(databaseWhereForDeveloper('pd', 'bob'), personalDep));
check('personal: nobody else has any', !can(serverWhereForUser('ps', 'mallory'), personalServer) && !can(deploymentWhereForUser('pd', 'mallory'), personalDep) && !can(databaseWhereForUser('pd', 'mallory'), personalDep));
check('personal: a team admin has no claim on someone\'s personal server', !can(serverWhereForUser('ps', 'dave'), personalServer));

// ── The ids matter too ────────────────────────────────────────────────────
check('a filter for one server does not match another', !can(serverWhereForUser('other', 'alice'), teamServer('DEVELOPER')));
check('the fragments carry no bare creator clause', JSON.stringify(serverAccessOr('u')).includes('"teamId":null') && JSON.stringify(resourceAccessOr('u')).includes('"server":{"teamId":null}'));
check('and take their roles from one place', JSON.stringify(serverAccessOr('u', DEVELOPER_ROLES)).includes('"ADMIN","DEVELOPER"'));

// ── Nobody writes the filter again ────────────────────────────────────────
const offenders: string[] = [];
const scan = (dir: string) => {
  for (const f of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, f.name);
    if (f.isDirectory()) scan(p);
    else if (f.name.endsWith('.ts') && !p.endsWith(join('lib', 'team-access.ts')) && /team: \{ ownerId/.test(code(readFileSync(p, 'utf8')))) offenders.push(p.replace(join(__dirname, '..') + '/', ''));
  }
};
scan(join(__dirname, '../src'));
check('no hand-written team filter exists outside team-access.ts', offenders.length === 0, offenders.join(', '));

const server = code(read('../src/routes/server.routes.ts'));
check('the server routes use the shared admin and developer filters, not local copies', !/function serverWhereForAdmin|function serverWhereForDeveloper/.test(server) && server.includes('serverWhereForAdmin') && server.includes('serverWhereForDeveloper'));
check('"is this yours" is true of a server only if it is a personal one',
  /if \(!server\.teamId\) return server\.userId === userId;/.test(server) && !/if \(server\.userId === userId\) return true/.test(server));
check('changing a server\'s root password needs the creator and current admin standing', server.includes('where: { ...serverWhereForAdmin(serverId, userId), userId }'));
check('cron jobs need the creator and current developer standing', code(read('../src/routes/cron.routes.ts')).includes('where: { ...deploymentWhereForDeveloper(deploymentId, userId), userId }'));
for (const f of ['railway', 'digitalocean', 'vercel']) {
  check(`the ${f} import needs the connecting account and current developer standing`, code(read(`../src/services/${f}-import.service.ts`)).includes('where: { ...serverWhereForDeveloper(serverId, userId), userId }'));
}
const backups = code(read('../src/routes/backup.routes.ts'));
check('deleting a backup goes through the shared filter, not a comparison with the creator', backups.includes('deployment: { OR: resourceAccessOr(req.user!.userId, DEVELOPER_ROLES) }') && !/deployment\?\.userId !== req\.user/.test(backups));
check('a personal backup list is personal servers only', backups.includes('{ userId, server: { teamId: null } }'));

// ── The root console ──────────────────────────────────────────────────────
const sock = code(read('../src/lib/socket.ts'));
const openAt = sock.indexOf("socket.on('console:open'");
const openBlock = sock.slice(openAt, sock.indexOf("socket.on('console:input'"));
check('opening a console needs the admin filter', openBlock.includes('where: serverWhereForAdmin(serverId, userId)') && !/serverWhereForUser/.test(openBlock));
check('and says who may, instead of "not found"', openBlock.includes('Only the owner and admins can open a console on this server.'));
const inputBlock = sock.slice(sock.indexOf("socket.on('console:input'"), sock.indexOf("socket.on('console:resize'"));
check('typing into a shell re-checks standing at least every 30 seconds', sock.includes('STANDING_RECHECK_MS = 30_000') && inputBlock.includes('await mayUseConsole(serverId)') && inputBlock.includes("'access-removed'"));
const reBlock = sock.slice(sock.indexOf("socket.on('console:reattach'"), sock.indexOf('// ── Cleanup on disconnect'));
check('reclaiming a shell after a reconnect re-checks it too', reBlock.includes('await mayUseConsole(serverId)') && reBlock.includes("'access-removed'"));
check('the console check is the admin filter, nothing wider', /mayUseConsole = async \(serverId: string\) =>\s*!!\(await prisma\.server\.findFirst\(\{ where: serverWhereForAdmin\(serverId, userId\)/.test(sock));
const teamR = code(read('../src/routes/team.routes.ts'));
check('removing a member ends their open consoles', /prisma\.teamMember\.delete\(\{ where: \{ id: memberId \} \}\);\s*await endConsolesOnTeamServers\(member\.userId, id, 'removed-from-team'\)/.test(teamR));
check('and so does demoting an admin', teamR.includes("if (parsed.data.role !== 'ADMIN') await endConsolesOnTeamServers(updated.user.id, id, 'role-changed');"));
check('the server page is told whether the console is for this viewer', server.includes('const canOpenConsole = await canManageServer(server.id, req.user!.userId);') && server.includes('isProvisioned, canOpenConsole'));
const page = read('../../app/dashboard/servers/[id]/page.tsx');
check('and the tab is withheld, not shown disabled', page.includes("tab.value !== 'console' || (server as any).canOpenConsole !== false") && page.includes("{(server as any).canOpenConsole !== false && ("));

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
