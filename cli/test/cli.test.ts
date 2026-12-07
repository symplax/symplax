/**
 * The CLI end to end: the built binary, run as a user would, against a fake Symplax
 * API on a local port. Holds the flow (login, list, deploy and follow, logs), the
 * contract scripts rely on (--json on stdout only, exit codes, SYMPLAX_API_KEY), and
 * that every failure says what to do next.
 *
 *     npm run build && npm test
 */
import { spawnSync, spawn } from 'node:child_process';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtempSync, readFileSync, statSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'index.js');
const KEY = 'sk_live_' + 'A'.repeat(43);
let passed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail = '') {
  if (ok) { passed++; console.log(`ok    ${name}`); } else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

// ── a fake Symplax ─────────────────────────────────────────────────────────
const calls: { method: string; url: string; auth?: string; ua?: string; client?: string; body?: any }[] = [];
let followPolls = 0;
let deployOutcome: 'SUCCESS' | 'FAILED' = 'SUCCESS';
const apps = [
  { id: 'app_1', name: 'my-api', status: 'deployed', subdomain: 'my-api.symplax.app', server: { id: 'srv_1', name: 'box' } },
  { id: 'app_2', name: 'my-web', status: 'failed', domain: 'example.com', server: { id: 'srv_1', name: 'box' } },
  { id: 'app_3', name: 'worker', status: 'building', server: { id: 'srv_2', name: 'other' } },
];
let envStore: Record<string, string> = { NODE_ENV: 'development', SECRET: '••••••••' };
let domainSet: string | null = null;
const cronJobs: any[] = [{ id: 'job_1', name: 'reminders', schedule: '*/10 * * * *', command: 'node remind.js', status: 'active', lastRunAt: '2026-10-28T10:00:00Z', lastRunStatus: 'failed',
  runs: [{ id: 'r2', status: 'failed', output: 'Error: connect ECONNREFUSED', startedAt: '2026-10-28T10:00:00Z', completedAt: '2026-10-28T10:00:02Z' }, { id: 'r1', status: 'success', output: 'sent 3 reminders', startedAt: '2026-10-28T09:50:00Z', completedAt: '2026-10-28T09:50:01Z' }] }];
// The browser login: what the server says on each poll, in order, per scenario.
let loginScript: string[] = [];
let loginPolls = 0;
function handle(req: IncomingMessage, res: ServerResponse, body: string) {
  const url = req.url || '';
  if (url === '/api/cli/device' || url === '/api/cli/token') {
    const reply = (status: number, data: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
    calls.push({ method: req.method!, url, auth: req.headers.authorization, ua: req.headers['user-agent'], body: body ? JSON.parse(body) : undefined });
    if (url === '/api/cli/device') { loginPolls = 0; return reply(201, { deviceCode: 'dev_secret', userCode: 'WXYZ-BCDF', verificationUri: 'https://symplax.test/cli/authorize', verificationUriComplete: 'https://symplax.test/cli/authorize?code=WXYZ-BCDF', expiresIn: 600, interval: 0.05 }); }
    const step = loginScript[Math.min(loginPolls++, loginScript.length - 1)];
    if (step === 'approved') return reply(200, { status: 'approved', key: KEY, user: { name: 'Ada', email: 'ada@example.com' } });
    if (step === 'slow_down') return reply(200, { status: 'slow_down', interval: 0.05 });
    if (step === 'failed') return reply(200, { status: 'failed', error: 'Your plan allows 2 API keys. Revoke one, or upgrade for more.' });
    if (step === 'network') { res.destroy(); return; }
    return reply(200, { status: step });
  }
  calls.push({ method: req.method!, url, auth: req.headers.authorization, ua: req.headers['user-agent'], client: req.headers['x-symplax-client'] as string | undefined, body: body ? JSON.parse(body) : undefined });
  const send = (status: number, data: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
  if (req.headers.authorization !== `Bearer ${KEY}`) return send(401, { error: 'This API key is invalid, revoked or expired.', code: 'INVALID_API_KEY' });
  if (url === '/api/me') return send(200, { user: { name: 'Ada', email: 'ada@example.com' }, key: { name: 'laptop', prefix: KEY.slice(0, 12), scopes: ['apps:read', 'apps:deploy'], expiresAt: null, workspace: { type: 'personal' } } });
  if (url === '/api/deployments' && req.method === 'GET') return send(200, { deployments: apps });
  if (url === '/api/servers') return send(200, { servers: [{ id: 'srv_1', name: 'box', status: 'online', ipAddress: '10.0.0.1' }, { id: 'srv_2', name: 'other', status: 'online', ipAddress: '10.0.0.2' }] });
  if (url === '/api/databases' && req.method === 'GET') return send(200, { databases: [{ id: 'db_1', name: 'main', engine: 'POSTGRES', version: '17', status: 'running', server: { id: 'srv_1', name: 'box' } }] });
  if (url === '/api/databases' && req.method === 'POST') return send(201, { database: { id: 'db_2' } });
  if (url === '/api/deployments/app_1/redeploy') { followPolls = 0; return send(200, { message: 'Redeployment started', executionId: 'ex_1' }); }
  if (url.startsWith('/api/deployments/app_1/executions/ex_1')) {
    followPolls++;
    const after = new URL(url, 'http://x').searchParams.get('after');
    if (!after) return send(200, { execution: { status: 'BUILDING', finished: false, failedPhase: null }, logs: [{ id: 'l1', message: 'Installing dependencies', level: 'info' }, { id: 'l2', message: 'EVENT:PHASE:BUILDING', level: 'info' }], url: 'https://my-api.symplax.app' });
    const done = deployOutcome === 'SUCCESS'
      ? { status: 'SUCCESS', finished: true, failedPhase: null }
      : { status: 'FAILED', finished: true, failedPhase: 'BUILDING', failureInsight: { title: 'npm could not find a build script', fix: 'Add a "build" script to package.json' } };
    return send(200, { execution: done, logs: after === 'l2' ? [{ id: 'l3', message: 'Build finished', level: 'info' }] : [], url: 'https://my-api.symplax.app' });
  }
  if (url.startsWith('/api/deployments/app_1/logs')) return send(200, { container: 'symplax_app_app_1', lines: ['server listening on 3000', 'GET / 200'] });
  if (url === '/api/deployments/app_1/restart') return send(200, { success: true, actionId: 'act_1' });
  if (url === '/api/deployments/app_2/restart') return send(403, { error: 'This API key needs the apps:deploy scope for this.', code: 'MISSING_SCOPE' });
  if (url === '/api/deployments/app_1/rollback') return send(200, { message: 'Rollback started', executionId: 'ex_9' });
  // ── apps create, env, cron, domain ──
  if (url === '/api/deployments' && req.method === 'POST') return send(201, { deployment: { id: 'app_new', name: JSON.parse(body).name, status: 'pending' } });
  if (url === '/api/deployments/app_new') return send(200, { deployment: { id: 'app_new' }, activeExecutionId: 'ex_new' });
  if (url.startsWith('/api/deployments/app_new/executions/ex_new')) return send(200, { execution: { status: 'SUCCESS', finished: true, failedPhase: null }, logs: [{ id: 'n1', message: 'Running release command', level: 'info' }], url: 'https://shop.symplax.app' });
  if (url === '/api/deployments/app_1/env-vars') return send(200, { envVars: { ...envStore }, masked: true });
  if (url === '/api/deployments/app_1' && req.method === 'PATCH') {
    const b = JSON.parse(body);
    if (b.envVars) envStore = b.envVars;
    if (b.domain) domainSet = b.domain;
    return send(200, { deployment: { id: 'app_1' } });
  }
  if (url === '/api/deployments/app_1/domain-status') return send(200, domainSet
    ? { domain: domainSet, subdomain: 'my-api.symplax.app', serverIp: '10.0.0.1', isCustom: true, resolvedTo: ['9.9.9.9'], pointsHere: false, httpsWorking: false }
    : { domain: 'my-api.symplax.app', subdomain: 'my-api.symplax.app', serverIp: '10.0.0.1', isCustom: false, resolvedTo: ['10.0.0.1'], pointsHere: true, httpsWorking: true });
  if (url === '/api/deployments/app_1/cron-jobs' && req.method === 'GET') return send(200, { jobs: cronJobs, plan: 'PRO', limit: 5, count: cronJobs.length });
  if (url === '/api/deployments/app_1/cron-jobs' && req.method === 'POST') {
    const b = JSON.parse(body);
    if (b.schedule === 'bad') return send(400, { error: 'Invalid cron expression' });
    const job = { id: `job_${cronJobs.length + 1}`, ...b, status: 'active', lastRunAt: null, lastRunStatus: null, runs: [] };
    cronJobs.push(job); return send(200, { success: true, job });
  }
  const jobMatch = url.match(/^\/api\/deployments\/app_1\/cron-jobs\/([^/]+)(\/toggle)?$/);
  if (jobMatch) {
    const job = cronJobs.find((j) => j.id === jobMatch[1]);
    if (!job) return send(404, { error: 'Cron job not found' });
    if (jobMatch[2]) { job.status = job.status === 'active' ? 'paused' : 'active'; return send(200, { success: true, job }); }
    Object.assign(job, JSON.parse(body)); return send(200, { success: true, job });
  }
  if (url === '/api/assistant/preview' && req.method === 'POST') {
    const b = JSON.parse(body);
    return send(200, { preview: { title: `Deploy ${b.input?.app}`, rows: [['Code', 'a1b2c3d "fix booking email" (main)'], ['Runs', 'npx prisma migrate deploy']], diff: [{ op: '~', key: 'NODE_ENV', from: 'development', to: 'production' }], warning: 'The release command can change your database.' } });
  }
  if (url === '/api/deployments/app_2/cron-jobs') return send(403, { error: 'PLAN_LIMIT_REACHED', code: 'PLAN_LIMIT_REACHED', message: 'Cron jobs need the Pro plan or higher. Upgrade at https://symplax.com/dashboard/settings?tab=billing' });
  return send(404, { error: 'Not found' });
}
const server = createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => handle(req, res, b)); });

async function main() {
  await new Promise<void>((r) => server.listen(0, r));
  const API = `http://127.0.0.1:${(server.address() as any).port}/api`;
  const home = mkdtempSync(join(tmpdir(), 'symplax-cli-'));
  // SYMPLAX_NO_BROWSER: a test must never open a real browser on the machine running it.
  const baseEnv = { ...process.env, XDG_CONFIG_HOME: home, SYMPLAX_API_URL: API, NO_COLOR: '1', SYMPLAX_API_KEY: '', SYMPLAX_NO_BROWSER: '1' };
  // Async, not spawnSync: the fake API runs in this same process and must keep answering.
  const cli = (args: string[], opts: { input?: string; env?: Record<string, string> } = {}) => new Promise<{ code: number; out: string; err: string }>((resolve) => {
    const p = spawn(process.execPath, [BIN, ...args], { env: { ...baseEnv, ...opts.env } });
    let out = '', err = '';
    p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (err += d));
    p.on('close', (code) => resolve({ code: code ?? -1, out, err }));
    p.stdin.end(opts.input ?? '');
  });
  void spawnSync;

  // ── before logging in ────────────────────────────────────────────────
  let r = await cli(['apps']);
  check('before logging in, it says how to', r.code === 1 && /symplax login/.test(r.err) && /SYMPLAX_API_KEY/.test(r.err), r.err);
  r = await cli(['login', '--with-token'], { input: 'not-a-key\n' });
  check('a string that is not a key is refused before any request', r.code === 2 && /sk_live_/.test(r.err) && calls.length === 0);
  r = await cli(['login', '--with-token'], { input: 'sk_live_' + 'B'.repeat(43) + '\n' });
  check('a wrong key is refused with what to do, and nothing is saved', r.code === 1 && /invalid, revoked or expired/.test(r.err) && /settings\?tab=api-keys/.test(r.err) && !existsSync(join(home, 'symplax', 'config.json')), r.err);

  // ── logging in through the browser ───────────────────────────────────
  const cfg = join(home, 'symplax', 'config.json');
  loginScript = ['pending', 'slow_down', 'network', 'pending', 'approved'];
  r = await cli(['login', '--no-browser']);
  check('browser login shows the code and the page to open', /Your code: WXYZ-BCDF/.test(r.err) && /symplax\.test\/cli\/authorize/.test(r.err), r.err);
  check('waits through pending, a slow-down and a dropped request, then signs in', r.code === 0 && /Logged in as ada@example.com/.test(r.out) && loginPolls >= 5, `${r.code} polls=${loginPolls} ${r.err}`);
  check('and saves the key it was handed, without ever printing it', existsSync(cfg) && JSON.parse(readFileSync(cfg, 'utf8')).apiKey === KEY && !r.out.includes(KEY) && !r.err.includes(KEY));
  check('the login request names this machine, so the browser can show where it came from', calls.some((x) => x.url === '/api/cli/device' && typeof x.body?.clientName === 'string' && x.body.clientName.length > 0));
  check('and is made without any key', calls.filter((x) => x.url.startsWith('/api/cli/')).every((x) => !x.auth));
  loginScript = ['pending', 'denied'];
  r = await cli(['login', '--no-browser']);
  check('cancelled in the browser: it says so and exits 1', r.code === 1 && /cancelled in the browser/i.test(r.err), r.err);
  loginScript = ['pending', 'expired'];
  r = await cli(['login', '--no-browser']);
  check('an expired code says to run login again', r.code === 1 && /expired/.test(r.err) && /symplax login/.test(r.err));
  loginScript = ['failed'];
  r = await cli(['login', '--no-browser']);
  check('approved but refused (plan limit): the reason reaches the terminal', r.code === 1 && /plan allows 2 API keys/.test(r.err), r.err);
  loginScript = ['denied'];
  // The browser switch is off here, so only the SSH detection can keep a browser from opening.
  r = await cli(['login'], { env: { SSH_CONNECTION: '1.2.3.4 5 6.7.8.9 22', SYMPLAX_NO_BROWSER: '' } });
  check('over SSH it never tries a browser, and says to open the link anywhere', /on any device and enter the code/.test(r.err), r.err);

  // ── logging in with a key, for CI ────────────────────────────────────
  r = await cli(['login', '--with-token'], { input: KEY + '\n' });
  check('login checks the key, then says who you are and what the key can do', r.code === 0 && /Logged in as ada@example.com/.test(r.out) && /apps:read, apps:deploy/.test(r.out), r.out + r.err);
  check('the key is saved where only you can read it', existsSync(cfg) && (statSync(cfg).mode & 0o777) === 0o600 && JSON.parse(readFileSync(cfg, 'utf8')).apiKey === KEY, existsSync(cfg) ? (statSync(cfg).mode & 0o777).toString(8) : 'missing');
  check('and the key is never printed back', !r.out.includes(KEY) && !r.err.includes(KEY));
  r = await cli(['whoami']);
  check('whoami says which account, which key, and where the key came from', r.code === 0 && /Ada <ada@example.com>/.test(r.out) && /laptop/.test(r.out) && r.out.includes(cfg));

  // ── apps, servers, databases ─────────────────────────────────────────
  r = await cli(['apps']);
  check('apps is a lined-up table with a status dot, status and URL', r.code === 0 && /NAME\s+STATUS\s+SERVER\s+URL/.test(r.out) && /●\s+my-api\s+deployed\s+box\s+https:\/\/my-api\.symplax\.app/.test(r.out) && /https:\/\/example\.com/.test(r.out), r.out);
  r = await cli(['apps', '--json']);
  let parsed: any = null; try { parsed = JSON.parse(r.out); } catch { /* checked below */ }
  check('--json prints JSON and only JSON on stdout', r.code === 0 && Array.isArray(parsed) && parsed.length === 3);
  r = await cli(['servers']);
  check('servers lists servers', r.code === 0 && /●\s+box\s+online\s+10\.0\.0\.1/.test(r.out));
  r = await cli(['db', 'list']);
  check('db list shows engine and version', r.code === 0 && /main\s+postgres 17\s+running\s+box/.test(r.out), r.out);

  // ── naming an app ────────────────────────────────────────────────────
  r = await cli(['restart', 'MY-API']);
  check('an app can be named in any case', r.code === 0 && /Restarting my-api/.test(r.out));
  r = await cli(['restart', 'app_1']);
  check('or by id', r.code === 0);
  r = await cli(['restart', 'my']);
  check('a name that matches two apps lists them and exits 2', r.code === 2 && /my-api/.test(r.err) && /my-web/.test(r.err), r.err);
  r = await cli(['restart', 'nope']);
  check('a name that matches nothing lists what there is', r.code === 2 && /No app called "nope"/.test(r.err) && /worker/.test(r.err));
  r = await cli(['restart', 'my-web']);
  check('a missing scope says which one, to log in again, and where to get a key with it', r.code === 1 && /apps:deploy/.test(r.err) && /symplax login/.test(r.err) && /settings\?tab=api-keys/.test(r.err), r.err);

  // ── deploy and follow ────────────────────────────────────────────────
  r = await cli(['deploy', 'my-api']);
  check('deploy starts the deploy and follows it to the end', r.code === 0 && calls.some((x) => x.method === 'POST' && x.url === '/api/deployments/app_1/redeploy') && followPolls >= 2, `${r.code} polls=${followPolls}`);
  check('printing the build log as it goes, without the internal event lines', /Installing dependencies/.test(r.out) && /Build finished/.test(r.out) && !/EVENT:/.test(r.out), r.out);
  check('asking only for lines it has not seen', calls.some((x) => x.url.includes('executions/ex_1?after=l2')));
  check('and ends with a card: live, the URL and how long it took', /my-api is live/.test(r.out) && /https:\/\/my-api\.symplax\.app/.test(r.out) && /deployed in \d+s/.test(r.out) && /╭/.test(r.out), r.out);
  check('the build phases tick off as they finish', /✓ Preparing/.test(r.out) || /✓ Building/.test(r.out), r.out);
  deployOutcome = 'FAILED';
  r = await cli(['deploy', 'my-api']);
  check('a failed deploy exits 1 and says what went wrong and how to fix it', r.code === 1 && /my-api failed while building/.test(r.out) && /npm could not find a build script/.test(r.out) && /Add a "build" script/.test(r.out), r.out + r.err);
  r = await cli(['deploy', 'my-api', '--json']);
  parsed = null; try { parsed = JSON.parse(r.out); } catch { /* checked below */ }
  check('and in --json, the failure is data a script can read', r.code === 1 && parsed?.status === 'FAILED' && parsed?.failedPhase === 'BUILDING' && parsed?.insight?.fix);
  deployOutcome = 'SUCCESS';
  const before = followPolls;
  r = await cli(['deploy', 'my-api', '--no-follow']);
  check('--no-follow starts the deploy and returns at once', r.code === 0 && followPolls === 0 && before > 0 && /started/.test(r.out));

  // ── logs, rollback ───────────────────────────────────────────────────
  r = await cli(['logs', 'my-api', '-n', '50']);
  check('logs prints the lines, with the tail asked for', r.code === 0 && /server listening on 3000/.test(r.out) && calls.some((x) => x.url === '/api/deployments/app_1/logs?tail=50'));
  r = await cli(['rollback', 'my-api']);
  check('rollback asks for the last good deploy', r.code === 0 && /last good deploy/.test(r.out));

  // ── databases ────────────────────────────────────────────────────────
  r = await cli(['db', 'create', 'cache', '--engine', 'redis']);
  check('db create with two servers asks which, by name', r.code === 2 && /--server/.test(r.err) && /box, other/.test(r.err), r.err);
  r = await cli(['db', 'create', 'cache', '--engine', 'oracle']);
  check('an unknown engine lists the real ones', r.code === 2 && /postgres, mysql/.test(r.err));
  r = await cli(['db', 'create', 'cache', '--engine', 'Redis@8', '--server', 'box']);
  let created = calls.filter((x) => x.method === 'POST' && x.url === '/api/databases').pop();
  check('db create sends the engine, version and server the API expects, from engine@version', created?.body?.engine === 'REDIS' && created?.body?.serverId === 'srv_1' && created?.body?.version === '8' && created?.body?.name === 'cache', JSON.stringify(created?.body));
  r = await cli(['db', 'create', 'main', '-e', 'postgres', '--db-version', '17', '-s', 'other']);
  created = calls.filter((x) => x.method === 'POST' && x.url === '/api/databases').pop();
  check('or from --db-version, which does not collide with --version', created?.body?.engine === 'POSTGRES' && created?.body?.version === '17' && created?.body?.serverId === 'srv_2', JSON.stringify(created?.body));

  // ── apps create ──────────────────────────────────────────────────────
  const envFile = join(home, '.env.prod');
  writeFileSync(envFile, '# prod\nexport API_URL="https://x.test"\nGREETING=\'hi # there\'\nPLAIN=value # a comment\n\nMULTI="a\\nb"\n');
  r = await cli(['apps', 'create', 'shop', '--repo', 'github.com/acme/shop', '-s', 'box', '--db', 'main', '--env-file', envFile, '-e', 'PLAIN=override', '--release', 'npx prisma migrate deploy', '-p', '4000']);
  const made = calls.filter((x) => x.method === 'POST' && x.url === '/api/deployments').pop()?.body;
  check('apps create sends the repo as a full GitHub address, the server, port and release command', made?.gitUrl === 'https://github.com/acme/shop.git' && made?.serverId === 'srv_1' && made?.port === 4000 && made?.releaseCommand === 'npx prisma migrate deploy' && made?.branch === 'main', JSON.stringify(made));
  check('and links the database by name, so its address is there for the first build', made?.databaseId === 'db_1');
  check('it reads the .env file as dotenv does: export, quotes, comments, escapes', made?.envVars?.API_URL === 'https://x.test' && made?.envVars?.GREETING === 'hi # there' && made?.envVars?.MULTI === 'a\nb', JSON.stringify(made?.envVars));
  check('and --env wins over the file', made?.envVars?.PLAIN === 'override');
  check('then follows the first deploy to the end', r.code === 0 && /Created shop on box with main linked/.test(r.out) && /shop is live/.test(r.out) && /Running release command/.test(r.out), r.out + r.err);
  r = await cli(['apps', 'create', 'x', '--repo', 'not a repo']);
  check('a repo that is not GitHub is refused before any request', r.code === 2 && /owner\/repo/.test(r.err));
  r = await cli(['apps', 'create', 'x', '--repo', 'acme/x']);
  check('with two servers, apps create asks which', r.code === 2 && /--server/.test(r.err));
  r = await cli(['apps', 'create', 'x', '--repo', 'git@github.com:acme/x.git', '-s', 'box', '--no-follow', '--json']);
  let createdJson: any = null; try { createdJson = JSON.parse(r.out); } catch { /* checked */ }
  check('git@ addresses work, and --no-follow --json returns the new app at once', r.code === 0 && createdJson?.app === 'x' && calls.filter((x) => x.url === '/api/deployments' && x.method === 'POST').pop()?.body?.gitUrl === 'https://github.com/acme/x.git', r.out + r.err);
  r = await cli(['apps']);
  check('apps still lists, now that it has subcommands', r.code === 0 && /my-api/.test(r.out));
  r = await cli(['ls']);
  check('and so does the old ls shortcut', r.code === 0 && /my-api/.test(r.out));

  // ── env ──────────────────────────────────────────────────────────────
  r = await cli(['env', 'my-api']);
  check('env lists names, and says a hidden value is hidden rather than printing bullets', r.code === 0 && /NODE_ENV\s+development/.test(r.out) && /SECRET\s+hidden/.test(r.out) && /secrets:read/.test(r.out), r.out);
  r = await cli(['env', 'set', 'my-api', 'NODE_ENV=production', 'NEW=1']);
  check('env set changes and adds, and says to redeploy', r.code === 0 && /added NEW/.test(r.out) && /updated NODE_ENV/.test(r.out) && /symplax deploy my-api/.test(r.out), r.out + r.err);
  check('and sends the hidden secret back as it came, so it is kept, not wiped', envStore.SECRET === '••••••••' && envStore.NODE_ENV === 'production' && envStore.NEW === '1', JSON.stringify(envStore));
  r = await cli(['env', 'unset', 'my-api', 'NEW', 'NOPE']);
  check('env unset removes what is there and names what was not', r.code === 0 && !('NEW' in envStore) && /removed NEW/.test(r.out) && /not set: NOPE/.test(r.out), r.out);
  const patches = calls.filter((x) => x.method === 'PATCH').length;
  r = await cli(['env', 'unset', 'my-api', 'NOPE']);
  check('removing nothing saves nothing', r.code === 0 && calls.filter((x) => x.method === 'PATCH').length === patches && /Nothing changed/.test(r.out));
  r = await cli(['env', 'set', 'my-api', '1BAD=x']);
  check('a bad variable name is refused before any request', r.code === 2 && /KEY=value/.test(r.err));
  r = await cli(['env', 'import', 'my-api', envFile]);
  check('env import sets every variable in a file', r.code === 0 && envStore.API_URL === 'https://x.test' && envStore.SECRET === '••••••••', JSON.stringify(envStore));

  // ── cron ─────────────────────────────────────────────────────────────
  r = await cli(['cron', 'my-api']);
  check('cron lists jobs with schedule, status and last run', r.code === 0 && /reminders\s+\*\/10 \* \* \* \*\s+active/.test(r.out) && /node remind\.js/.test(r.out), r.out);
  r = await cli(['cron', 'add', 'my-api', '--schedule', '0 3 * * *', '--command', 'node jobs/cleanup.js --days 30']);
  check('cron add names the job from its command when no name is given', r.code === 0 && cronJobs.at(-1)?.name === 'node jobs/cleanup.js --days' && cronJobs.at(-1)?.schedule === '0 3 * * *', JSON.stringify(cronJobs.at(-1)));
  r = await cli(['cron', 'add', 'my-api', '--schedule', 'bad', '--command', 'x']);
  check('a bad schedule: the API\'s reason reaches the terminal', r.code === 1 && /Invalid cron expression/.test(r.err));
  r = await cli(['cron', 'edit', 'my-api', 'remind', '--schedule', '*/5 * * * *']);
  check('cron edit finds a job by the start of its name', r.code === 0 && cronJobs[0].schedule === '*/5 * * * *', r.out + r.err);
  r = await cli(['cron', 'edit', 'my-api', 'reminders']);
  check('cron edit with nothing to change says what it takes', r.code === 2 && /--schedule, --command or --name/.test(r.err));
  r = await cli(['cron', 'pause', 'my-api', 'reminders']);
  check('cron pause pauses', r.code === 0 && cronJobs[0].status === 'paused');
  const toggles = calls.filter((x) => x.url.endsWith('/toggle')).length;
  r = await cli(['cron', 'pause', 'my-api', 'reminders']);
  check('pausing a paused job changes nothing, rather than resuming it', r.code === 0 && cronJobs[0].status === 'paused' && calls.filter((x) => x.url.endsWith('/toggle')).length === toggles && /already paused/.test(r.out));
  r = await cli(['cron', 'resume', 'my-api', 'reminders']);
  check('cron resume resumes', r.code === 0 && cronJobs[0].status === 'active');
  r = await cli(['cron', 'logs', 'my-api', 'reminders']);
  check('cron logs shows runs oldest first, with their output', r.code === 0 && r.out.indexOf('sent 3 reminders') < r.out.indexOf('ECONNREFUSED') && r.out.indexOf('sent 3 reminders') > -1, r.out);
  r = await cli(['cron', 'rm', 'my-api', 'reminders']);
  check('cron rm explains that keys cannot delete, and offers pause', r.code === 1 && /dashboard/.test(r.err) && /cron pause/.test(r.err) && cronJobs.length === 2);
  r = await cli(['cron', 'list', 'my-web']);
  check('on Free the plan message reaches the terminal', r.code === 1 && /Pro plan/.test(r.err), r.err);

  // ── domain ───────────────────────────────────────────────────────────
  r = await cli(['domain', 'my-api']);
  check('domain shows the address and that HTTPS works', r.code === 0 && /my-api\.symplax\.app/.test(r.out) && /HTTPS working/.test(r.out), r.out);
  r = await cli(['domain', 'set', 'my-api', 'https://Shop.Example.com/']);
  check('domain set cleans up a pasted URL and saves the bare name', r.code === 0 && domainSet === 'shop.example.com', `${domainSet} ${r.err}`);
  check('then says exactly which DNS record to create, and where it points today', /A\s+shop\.example\.com\s+→\s+10\.0\.0\.1/.test(r.out) && /9\.9\.9\.9/.test(r.out), r.out);
  r = await cli(['domain', 'set', 'my-api', 'not a domain']);
  check('something that is not a domain is refused before any request', r.code === 2 && /not a domain name/.test(r.err));

  // ── MCP: Symplax as tools for an AI assistant ────────────────────────
  {
    const rpc = (id: number, method: string, params?: unknown) => JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) });
    const call = (id: number, name: string, args: unknown = {}) => rpc(id, 'tools/call', { name, arguments: args });
    const input = [
      rpc(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } }),
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      rpc(2, 'tools/list'),
      call(3, 'list_apps'),
      call(4, 'deploy_app', { app: 'my-api', wait_seconds: 30 }),
      call(5, 'restart_app', { app: 'my-web' }),
      call(6, 'get_app_typo'),
      call(7, 'get_logs', { app: 'nope' }),
      call(8, 'create_app', { name: 'shop', repo: 'acme/shop', server: 'box', database: 'main', env: 'A=1\nB="two"' }),
      call(9, 'set_cron_job_paused', { app: 'my-api', job: 'reminders', paused: false }),
      call(10, 'restart_app', {}),
      rpc(11, 'resources/list'),
      call(12, 'preview_change', { tool: 'deploy_app', arguments: { app: 'my-api' } }),
    ].join('\n') + '\n';
    const before = calls.length;
    r = await cli(['mcp'], { input, env: { SYMPLAX_API_KEY: KEY } });
    const mcpCalls = calls.slice(before);
    const lines = r.out.split('\n').filter(Boolean);
    let msgs: any[] = [];
    try { msgs = lines.map((l) => JSON.parse(l)); } catch { /* checked below */ }
    const by = (id: number) => msgs.find((m) => m.id === id);
    const text = (id: number) => by(id)?.result?.content?.[0]?.text ?? '';
    check('mcp: stdout carries only protocol messages, one per line, every request answered and nothing else', msgs.length === lines.length && msgs.length === 12 && msgs.every((m) => m.jsonrpc === '2.0'), r.out.slice(0, 300) + r.err.slice(0, 300));
    check('mcp: the handshake agrees the client\'s protocol version and names the server', by(1)?.result?.protocolVersion === '2025-06-18' && by(1)?.result?.serverInfo?.name === 'symplax' && !!by(1)?.result?.capabilities?.tools);
    const tools: any[] = by(2)?.result?.tools ?? [];
    check('mcp: it lists the tools, each with a description and an input schema', tools.length >= 20 && tools.every((t) => t.description && t.inputSchema?.type === 'object'));
    const ann = (n: string) => tools.find((t) => t.name === n)?.annotations ?? {};
    check('mcp: reads are marked read-only and rollback destructive, so the assistant asks before changing things', ann('list_apps').readOnlyHint === true && ann('deploy_app').readOnlyHint === false && ann('rollback_app').destructiveHint === true);
    check('mcp: list_apps returns the apps with their live URLs', /"name": "my-api"/.test(text(3)) && /https:\/\/my-api\.symplax\.app/.test(text(3)));
    check('mcp: deploy_app starts a deploy and waits for the result, with the log tail', /"status": "SUCCESS"/.test(text(4)) && /Build finished/.test(text(4)) && !/EVENT:/.test(text(4)), text(4).slice(0, 300));
    check('mcp: a missing scope is a tool error the assistant can read, naming the scope', by(5)?.result?.isError === true && /apps:deploy/.test(text(5)));
    check('mcp: and telling the person how to give it: symplax login --ai', /symplax login --ai/.test(text(5)));
    check('mcp: every request says it came from an AI assistant, so Symplax can count MCP use', mcpCalls.length > 5 && mcpCalls.every((x) => x.client === 'mcp'), [...new Set(mcpCalls.map((x) => x.client))].join(','));
    check('mcp: an unknown tool is a protocol error', by(6)?.error?.code === -32602);
    check('mcp: an unknown app lists the real ones, so the next call works', by(7)?.result?.isError === true && /my-api/.test(text(7)));
    const made = calls.filter((x) => x.method === 'POST' && x.url === '/api/deployments').pop()?.body;
    check('mcp: create_app sends the repo, server, linked database and env the API expects', made?.name === 'shop' && made?.gitUrl === 'https://github.com/acme/shop.git' && made?.serverId === 'srv_1' && made?.databaseId === 'db_1' && made?.envVars?.B === 'two', JSON.stringify(made));
    check('mcp: and hands back the executionId to follow', /"executionId": "ex_new"/.test(text(8)));
    check('mcp: resuming a job that is already active changes nothing', /"changed": false/.test(text(9)));
    check('mcp: a missing required argument says which', by(10)?.result?.isError === true && /Missing app/.test(text(10)));
    check('mcp: a method it does not serve is method-not-found, not silence', by(11)?.error?.code === -32601);
    check('mcp: preview_change shows what a change will do, readably, before it is made', /Deploy my-api/.test(text(12)) && /Runs: npx prisma migrate deploy/.test(text(12)) && /~ NODE_ENV: development -> production/.test(text(12)) && /Warning:/.test(text(12)), text(12));
    check('mcp: and the assistant is told to use it before every change', /call preview_change/.test(by(1)?.result?.instructions ?? ''));
    check('mcp: it exits cleanly when the assistant closes it', r.code === 0);
  }

  // ── CI: the environment variable wins ────────────────────────────────
  r = await cli(['logout']);
  check('logout forgets the saved key, and says the key still works until revoked', r.code === 0 && !existsSync(cfg) && /revoke/.test(r.out));
  r = await cli(['apps'], { env: { SYMPLAX_API_KEY: KEY } });
  check('SYMPLAX_API_KEY works with no login at all, for CI', r.code === 0 && /my-api/.test(r.out));
  r = await cli(['whoami'], { env: { SYMPLAX_API_KEY: KEY } });
  check('and whoami says the key came from SYMPLAX_API_KEY', /From: SYMPLAX_API_KEY/.test(r.out));
  check('every request named the CLI, so the API logs can tell it apart', calls.length > 10 && calls.every((x) => x.ua === 'symplax-cli'));
  check('and ordinary commands say they came from the CLI, not an AI assistant', calls.filter((x) => x.url === '/api/deployments' && x.method === 'GET').some((x) => x.client === 'cli'));

  // ── usage ────────────────────────────────────────────────────────────
  r = await cli(['deploy']);
  check('with no app and no terminal to pick on, it asks for a name and exits 2, never waits', r.code === 2 && /Name an app: symplax deploy <app>/.test(r.err) && /--help/.test(r.err), r.err);
  r = await cli(['db', 'create', '--engine', 'postgres']);
  check('a missing required argument exits 2 with a pointer to --help', r.code === 2 && /missing required argument/.test(r.err) && /--help/.test(r.err));
  r = await cli(['--help']);
  check('--help exits 0 and shows examples', r.code === 0 && /Examples:/.test(r.out) && /symplax deploy my-api/.test(r.out));
  r = await cli(['--version']);
  check('--version prints the version', r.code === 0 && /^\d+\.\d+\.\d+/.test(r.out.trim()));
  r = await cli(['apps'], { env: { SYMPLAX_API_KEY: KEY, SYMPLAX_API_URL: 'http://127.0.0.1:1/api' } });
  check('an unreachable API says so plainly', r.code === 1 && /Could not reach Symplax/.test(r.err), r.err);

  server.close();
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}
main();
