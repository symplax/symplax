/**
 * A server's credentials never reach a client.
 *
 * GET /servers and GET /servers/:id were fixed to strip them (f1fa72d), and
 * GET /deployments/:id still sent them: it loaded `include: { server: true }`
 * and serialised the result whole, so the encrypted password, private key and agent
 * secret of the server went to anyone who could view the deployment, team members
 * included. The values are ciphertext, but ciphertext in a browser is still a leak.
 *
 * These cannot call the route without a database, so they hold the three things
 * that would let it happen again: the list of secret columns tracks the schema, a
 * nested server is a short select, and a bare `server: true` cannot appear in a
 * route without somebody deciding it is safe.
 *
 *     npx tsx tests/server-secrets.test.ts
 */
import { readFileSync, readdirSync, existsSync } from 'fs';
import { join } from 'path';
import {
  stripServerSecrets, SERVER_SECRET_FIELDS, SERVER_PUBLIC_SELECT,
  stripDeploymentSecrets, DEPLOYMENT_SECRET_FIELDS, DEPLOYMENT_AUDIENCE_SECRET_FIELDS,
  stripDatabaseSecrets, DATABASE_SECRET_FIELDS,
  stripVpsInstanceSecrets, VPS_INSTANCE_SECRET_FIELDS,
  stripSshKeySecrets, SSH_KEY_SECRET_FIELDS,
} from '../src/lib/server-sanitize';

let passed = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}
const read = (rel: string) => readFileSync(join(__dirname, rel), 'utf8');
/** Source with comments removed, so a comment that mentions `server: true` does not count as one. */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

// ── The schema decides which columns are secret, not a list somebody remembers ─
const schema = read('../prisma/schema.prisma');
const serverModel = /model Server \{([\s\S]*?)\n\}/.exec(schema)?.[1] ?? '';
const columns = [...serverModel.matchAll(/^\s+([a-zA-Z]\w*)\s+\S+/gm)].map((m) => m[1]);
check('the Server model was found in the schema', columns.length > 10, `found ${columns.length} columns`);

const looksSecret = columns.filter((c) => /password|secret|privatekey|publickey|credential|token/i.test(c));
const unclassified = looksSecret.filter((c) => !(SERVER_SECRET_FIELDS as readonly string[]).includes(c));
check('every credential-looking column on Server is on the secret list',
  unclassified.length === 0, `add to SERVER_SECRET_FIELDS, or rename: ${unclassified.join(', ')}`);
check('every column on the secret list really exists on Server',
  (SERVER_SECRET_FIELDS as readonly string[]).every((f) => columns.includes(f)));

// ── A nested server is a short select ─────────────────────────────────────
const publicKeys = Object.keys(SERVER_PUBLIC_SELECT);
check('the public select carries none of the secret columns', publicKeys.every((k) => !(SERVER_SECRET_FIELDS as readonly string[]).includes(k)));
check('and every field in it is a real Server column', publicKeys.every((k) => columns.includes(k)), publicKeys.filter((k) => !columns.includes(k)).join(', '));
check('and it is a short list, not the whole row', publicKeys.length <= 8, `${publicKeys.length} fields`);

// ── The top-level strip still does its job ────────────────────────────────
const stripped = stripServerSecrets({ id: 's1', name: 'web', password: 'x', privateKey: 'x', publicKey: 'x', agentSecret: 'x', ipAddress: '1.2.3.4' });
check('stripServerSecrets removes every secret field', (SERVER_SECRET_FIELDS as readonly string[]).every((f) => !(f in stripped)));
check('and keeps the rest', stripped.id === 's1' && stripped.name === 'web' && stripped.ipAddress === '1.2.3.4');

// ── Deployments carry a secret of their own ───────────────────────────────
const modelColumns = (name: string) => {
  const body = new RegExp(`model ${name} \\{([\\s\\S]*?)\\n\\}`).exec(schema)?.[1] ?? '';
  // Scalar columns only: a relation such as mailCredential is not a secret value.
  return [...body.matchAll(/^\s+([a-zA-Z]\w*)\s+(String|Json|Bytes)\b/gm)].map((m) => m[1]);
};
const depColumns = modelColumns('Deployment');
check('the Deployment model was found', depColumns.length > 10, `${depColumns.length} columns`);
const depSecretish = depColumns.filter((c) => /password|secret|privatekey|credential|token/i.test(c));
const depUnclassified = depSecretish.filter((c) =>
  !(DEPLOYMENT_SECRET_FIELDS as readonly string[]).includes(c) && !(DEPLOYMENT_AUDIENCE_SECRET_FIELDS as readonly string[]).includes(c));
check('every secret-looking Deployment column is hidden from everyone or from all but owners and admins',
  depUnclassified.length === 0, `classify: ${depUnclassified.join(', ')}`);
const depRow = { id: 'd1', name: 'app', webhookSecret: 'x', webhookId: '9', deployHookSecret: 'y' };
const depForEveryone = stripDeploymentSecrets(depRow);
const depForAdmin = stripDeploymentSecrets(depRow, true);
check('the webhook secret is removed for everyone, owners included', !('webhookSecret' in depForEveryone) && !('webhookSecret' in depForAdmin));
check('the deploy hook secret is blanked unless the viewer is in the audience', (depForEveryone as any).deployHookSecret === null);
check('and kept for owners and admins', (depForAdmin as any).deployHookSecret === 'y');
check('the rest of the row is untouched either way', depForEveryone.id === 'd1' && (depForEveryone as any).webhookId === '9' && depForAdmin.name === 'app');

// ── Databases, VPS orders and SSH keys ────────────────────────────────────
const colsOf = (m: string) => {
  const body = new RegExp(`model ${m} \\{([\\s\\S]*?)\\n\\}`).exec(schema)?.[1] ?? '';
  return [...body.matchAll(/^\s+([a-zA-Z]\w*)\s+\S+/gm)].map((x) => x[1]);
};
for (const [model, fields] of [['Database', DATABASE_SECRET_FIELDS], ['VpsInstance', VPS_INSTANCE_SECRET_FIELDS], ['SshKey', SSH_KEY_SECRET_FIELDS]] as const) {
  const cols = colsOf(model);
  check(`${model}: every field on the secret list is a real column`, (fields as readonly string[]).every((f) => cols.includes(f)), (fields as readonly string[]).filter((f) => !cols.includes(f)).join(', '));
  const unlisted = cols.filter((c) => /password|secret|privatekey|credential|rawdata/i.test(c) && !(fields as readonly string[]).includes(c));
  check(`${model}: no credential-looking column is missing from the list`, unlisted.length === 0, unlisted.join(', '));
}
const dbRow = { id: 'x', name: 'n', engine: 'POSTGRES', password: 'enc' };
check('a database row loses its password and keeps the rest', !('password' in stripDatabaseSecrets(dbRow)) && stripDatabaseSecrets(dbRow).name === 'n');
const vpsRow = { id: 'v', tier: 'spark', rootPassword: 'enc', providerRawData: { _symplaxPrivateKey: 'enc' } };
check('a VPS order loses its root password and the provider payload', !('rootPassword' in stripVpsInstanceSecrets(vpsRow)) && !('providerRawData' in stripVpsInstanceSecrets(vpsRow)) && stripVpsInstanceSecrets(vpsRow).tier === 'spark');
const keyRow = { id: 'k', name: 'laptop', publicKey: 'ssh-ed25519 AAAA', privateKey: 'enc', isManaged: true };
check('an SSH key loses its private half and keeps what the picker reads', !('privateKey' in stripSshKeySecrets(keyRow)) && stripSshKeySecrets(keyRow).isManaged === true && stripSshKeySecrets(keyRow).publicKey.startsWith('ssh-'));

const routesSrc = read('../src/routes/deployment.routes.ts');
const listStart = routesSrc.indexOf("router.get('/', async");
const listEnd = routesSrc.indexOf('router.', listStart + 10);
check('GET /deployments strips the secrets from every row', code(routesSrc.slice(listStart, listEnd)).includes('deployments.map((d) => stripDeploymentSecrets(d))'));
check('GET /deployments/:id strips them, keeping the hook secret only for the audience', /stripDeploymentSecrets\(\{\s*\.\.\.deployment,\s*envVars: maskEnvVars\(rawVars\),\s*\}, viewerCanSeeSecrets\)/.test(code(routesSrc)));
check('PATCH /deployments/:id no longer returns the raw updated row', code(routesSrc).includes('deployment: stripDeploymentSecrets(deployment, viewerCanSeeSecrets)') && !/Deployment updated successfully', deployment \}/.test(routesSrc));
check('all three create responses strip the secrets', (code(routesSrc).match(/deployment: stripDeploymentSecrets\(deployment\),/g) ?? []).length === 3);
check('and no create response returns the bare row', !/message: 'Deployment created successfully',\s*deployment,/.test(routesSrc));
check('the adoption responses strip them too', (code(read('../src/routes/server.routes.ts')).match(/deployment: stripDeploymentSecrets\(deployment\)/g) ?? []).length === 2);

// ── The other responses that returned a raw row ───────────────────────────
const dbR = code(read('../src/routes/database.routes.ts'));
check('GET /databases strips the password from every row', dbR.includes('databases: databases.map((d) => stripDatabaseSecrets(d))'));
check('creating and renaming a database no longer return the raw row', dbR.includes('res.json({ database: stripDatabaseSecrets(db) })') && dbR.includes('res.json({ database: stripDatabaseSecrets(updated) })'));
check('the database detail strips the stored password before adding the decrypted one', dbR.includes('...stripDatabaseSecrets(db), password, username'));
if (existsSync(join(__dirname, '../src/cloud/routes/vps.routes.ts'))) { // not in the public copy
  check('GET /vps/instances strips the root password and provider payload', code(read('../src/cloud/routes/vps.routes.ts')).includes('instances.map((i) => stripVpsInstanceSecrets(i))'));
}
const sshR = code(read('../src/routes/ssh_key.routes.ts'));
check('GET /ssh-keys strips the private key', sshR.includes('keys.map((k) => stripSshKeySecrets(k))'));
check('and so do both routes that create one', (sshR.match(/res\.status\(201\)\.json\(stripSshKeySecrets\(key\)\)/g) ?? []).length === 2);
check('and none returns the bare list or row', !/res\.json\(keys\)/.test(sshR) && !/res\.status\(201\)\.json\(key\)/.test(sshR));


// ── The route that leaked ─────────────────────────────────────────────────
const routes = read('../src/routes/deployment.routes.ts');
const start = routes.indexOf("router.get('/:id', async");
const end = routes.indexOf('router.', start + 10);
const handler = code(routes.slice(start, end));
check('GET /deployments/:id was found', start > -1 && handler.length > 500);
check('it selects a short list of server fields', handler.includes('server: { select: SERVER_PUBLIC_SELECT }'));
check('and does not load the whole server row', !/server:\s*true/.test(handler));

// ── Nobody adds a new full-row include without deciding it is safe ─────────
// Each of these loads the whole server because the handler needs the credentials
// to talk to it, and none of them serialises the row. A new one fails this until
// someone has looked at where its result goes and updated the number.
const ALLOWED_BARE_SERVER_INCLUDES: Record<string, number> = {
  'agent.routes.ts': 1, // memory alert email: reads the server's name only
  'backup.routes.ts': 2, // detect targets and restore: talk to the server, return a summary
  'database.routes.ts': 2, // create and restore a database backup: same
  'deployment.routes.ts': 1, // POST /:id/retry
  'webhook.routes.ts': 1, // GitHub push: triggers the deploy, returns a count
};
const dir = join(__dirname, '../src/routes');
for (const file of readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
  const n = (code(readFileSync(join(dir, file), 'utf8')).match(/\bserver:\s*true\b/g) ?? []).length;
  const allowed = ALLOWED_BARE_SERVER_INCLUDES[file] ?? 0;
  check(`${file}: ${allowed} bare "server: true" includes, as reviewed`, n === allowed, `found ${n}. A route that serialises a full server row leaks its credentials; use SERVER_PUBLIC_SELECT, or review and update this list.`);
}

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
