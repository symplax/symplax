/**
 * What a developer may reach through the Projects file explorer.
 *
 * The explorer reads files off a customer's server as root, through the agent. A developer
 * could create a project at /opt/symplax-agent, /root or /home and read the agent's secret,
 * root's SSH key or a user's shell history, which made every other rule about who may read
 * a secret advisory. A developer is confined to an app's own folder. Owners and admins are
 * unchanged. The routes were run against a throwaway database for every role; the agent's
 * real-path enforcement is run over real symlinks in run_confine_tests.py. These hold the
 * rules themselves and what a refactor could quietly undo.
 *
 *     npx tsx tests/project-files.test.ts
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { checkDeveloperRoot, developerConfinement, DEVELOPER_FILE_RULES, MIN_AGENT_FOR_DEVELOPER_FILES } from '../src/lib/project-files';

let passed = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}
const read = (rel: string) => readFileSync(join(__dirname, rel), 'utf8');
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const ok = (p: unknown) => checkDeveloperRoot(p).ok;

// ── Where an app's folder may be ──────────────────────────────────────────
for (const p of ['/var/www/shop', '/var/www/shop/', '/srv/app', '/opt/blog', '/home/ana/shop', '/var/www/shop/public', '/opt/symplax-agentx'])
  check(`an app folder is allowed: ${p}`, ok(p));

// ── What the incident was ─────────────────────────────────────────────────
for (const p of ['/opt/symplax-agent', '/opt/symplax-agent/', '/opt/symplax', '/opt/symplax/data', '/root', '/root/app', '/home', '/home/ana', '/etc/nginx', '/etc'])
  check(`refused: ${p}`, !ok(p));

// ── Bases and homes are not app folders ───────────────────────────────────
for (const p of ['/var/www', '/srv', '/opt', '/home/ana', '/var', '/', '/tmp/x', '/usr/share'])
  check(`not an app folder: ${p}`, !ok(p));

// ── Tricks ────────────────────────────────────────────────────────────────
for (const p of ['/var/www/../../root', '/var/www/shop/../../../root', '/var/www//shop', '/var/www/./shop', '/var/www/shop/..', '/opt/app/../symplax-agent'])
  check(`refused, not a normalized path: ${p}`, !ok(p));
for (const p of ['/home/ana/.ssh', '/home/ana/shop/.git', '/opt/app/.config', '/var/www/.hidden/app'])
  check(`refused, inside a hidden directory: ${p}`, !ok(p));
for (const p of ['relative/path', '', 'var/www/shop', '/var/www/shop\\..', '/var/www/shop\0', null, undefined, 42, {}])
  check(`refused, not an absolute path: ${JSON.stringify(p)}`, !ok(p));
check('a very long path is refused', !ok('/var/www/' + 'a'.repeat(5000)));
check('a refusal says why', (() => { const r = checkDeveloperRoot('/root'); return !r.ok && r.reason.length > 10; })());

// ── What the agent is sent ────────────────────────────────────────────────
const conf = developerConfinement('/var/www/shop');
check('the confinement names the folder, the bases and the forbidden places', conf.root === '/var/www/shop' && conf.bases.length === DEVELOPER_FILE_RULES.bases.length && conf.forbidden.includes('/opt/symplax-agent') && conf.forbidden.includes('/root'));
check('the agent\'s own folder and root\'s home are forbidden, whatever else matches', DEVELOPER_FILE_RULES.forbidden.includes('/opt/symplax-agent') && DEVELOPER_FILE_RULES.forbidden.includes('/root') && DEVELOPER_FILE_RULES.forbidden.includes('/etc'));
check('a home directory needs two levels, the user and the app', DEVELOPER_FILE_RULES.bases.find((b) => b.path === '/home')?.depth === 2);

// ── The agent that enforces it ────────────────────────────────────────────
const agent = read('../src/lib/agent-template.ts');
const ver = /VERSION\s*=\s*'(\d+)\.(\d+)\.(\d+)'/.exec(agent)?.slice(1).map(Number) ?? [0, 0, 0];
const need = MIN_AGENT_FOR_DEVELOPER_FILES.split('.').map(Number);
const geq = (a: number[], b: number[]) => a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] > b[1] : a[2] >= b[2];
check('the agent in this tree enforces what the API relies on', geq(ver, need), `agent ${ver.join('.')} needs ${need.join('.')}`);
check('the minimum agent is the one that first has the confinement', MIN_AGENT_FOR_DEVELOPER_FILES === '2.1.48');

// ── The routes ────────────────────────────────────────────────────────────
const routes = code(read('../src/routes/project.routes.ts'));
const gate = routes.slice(routes.indexOf('async function fileAccessFor'), routes.indexOf('// ── Validation'));
check('owners and admins are found through the admin filter and left unrestricted', gate.includes('serverWhereForAdmin(project.serverId, userId)') && /if \(isAdmin\) return \{ ok: true \};/.test(gate));
check('a developer\'s folder is judged by the shared rule, at the time of the request', gate.includes('checkDeveloperRoot(project.rootPath)') && /status: 403/.test(gate));
check('a developer is refused until the agent can enforce it', gate.includes('MIN_AGENT_FOR_DEVELOPER_FILES') && /status: 409/.test(gate) && gate.includes('meetsMinimumVersion(project.server.agentVersion'));
check('a developer is sent the confinement for their folder', gate.includes('confine: developerConfinement(root.root)'));
const createAt = routes.indexOf("router.post('/', checkPlanLimit('maxProjects')");
const createBlock = routes.slice(createAt, routes.indexOf('// ── List projects'));
check('creating a project as a developer is judged by the same rule', createBlock.includes('serverWhereForAdmin(data.serverId, req.user!.userId)') && createBlock.includes('checkDeveloperRoot(data.rootPath)'));
check('and the refusal comes before anything is created', createBlock.indexOf('checkDeveloperRoot(data.rootPath)') < createBlock.indexOf('prisma.project.create('));
check('the rule applies to everyone who is not an owner or admin, and refuses with a 403',
  /if \(!isAdmin\) \{\s*const root = checkDeveloperRoot\(data\.rootPath\);\s*if \(!root\.ok\) \{\s*return res\.status\(403\)/.test(createBlock));
for (const [label, marker] of [['listing a directory', "type: 'server_list_directory'"], ['reading a file', "type: 'server_read_file'"]] as const) {
  const at = routes.indexOf(marker);
  const before = routes.slice(routes.lastIndexOf('router.post(', at), at);
  check(`${label} checks access before it queues anything`, before.includes('await fileAccessFor(req.user!.userId, project)') && before.includes('res.status(access.status)'));
  const after = routes.slice(at, at + 400);
  check(`${label} hands a developer's confinement to the agent, and nobody else`, after.includes('...(access.confine ? { confine: access.confine } : {})'));
}
check('the project is loaded with the server\'s agent version, so the gate can see it', (routes.match(/select: \{ id: true, userId: true, agentVersion: true \}/g) ?? []).length === 2);
check('the file explorer for a whole server is still admin only', code(read('../src/routes/server.routes.ts')).slice(code(read('../src/routes/server.routes.ts')).indexOf("router.post('/:id/browse'")).includes('where: serverWhereForAdmin(serverId, req.user!.userId)'));

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
