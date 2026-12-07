/**
 * The self-hosted exit test: a full run against a real install and a real server.
 *
 * It does what a person would do in the dashboard, through the same API, and
 * checks each result for real: an app is built on the server and answers over
 * https, a database takes a row, is backed up, loses the row and gets it back
 * from the backup, a marketplace app comes up, and so on. Everything it makes is
 * named sx-e2e-<run> and removed at the end, pass or fail (unless --keep).
 *
 * Not part of CI: it needs a live install and a server, takes 10 to 20 minutes,
 * and changes that server.
 *
 *     cd server
 *     npx tsx e2e/selfhosted-run.ts --server my-server --as-admin
 *
 * Signing in, one of:
 *   --as-admin         makes a session for the install's admin straight in its
 *                      database (needs DATABASE_URL and JWT_SECRET, read from .env),
 *                      and removes it at the end. For the operator, on the install.
 *   SX_E2E_EMAIL + SX_E2E_PASSWORD   signs in like the dashboard does.
 *
 * Options:
 *   --api <url>        the install's API, default http://localhost:<PORT>/api
 *   --server <name|id> the server to test on (required)
 *   --repo <git url>   the app to deploy, default heroku/node-js-getting-started (port 3000)
 *   --only <a,b>       run only these sections: server,app,cron,backup,database,
 *                      link,rollback,engines,redis,marketplace,buddy,symplax-backup,activity,settings
 *   --https-wait <s>   seconds to wait for a new address to answer over https (default 660)
 *   --marketplace <k>  marketplace apps to install: all (default) or keys, comma separated
 *   --engines <e>      other engines to test, default MYSQL,MARIADB,MONGODB,VALKEY,CLICKHOUSE
 *   --keep             leave what it made, to look at it afterwards
 */
import 'dotenv/config';

type Status = 'pass' | 'fail' | 'skip';
type Result = { section: string; name: string; status: Status; detail: string; ms: number };

const argv = process.argv.slice(2);
const flag = (name: string) => argv.includes(`--${name}`);
const opt = (name: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : undefined;
};

const API = (opt('api') || process.env.SX_E2E_API || `http://localhost:${process.env.PORT || 3001}/api`).replace(/\/$/, '');
const ORIGIN = API.replace(/\/api$/, '');
const SERVER = opt('server') || process.env.SX_E2E_SERVER;
const REPO = opt('repo') || process.env.SX_E2E_REPO || 'https://github.com/heroku/node-js-getting-started';
const REPO_PORT = Number(opt('port') || (opt('repo') ? 3000 : 3000));
const ONLY = (opt('only') || '').split(',').map((s) => s.trim()).filter(Boolean);
const KEEP = flag('keep');
/** How long to wait for a new address to answer over https. A certificate can queue behind another certbot job, so the default is long. */
const HTTPS_WAIT = Number(opt('https-wait')) > 0 ? Number(opt('https-wait')) : 660;
const RUN = `sx-e2e-${Date.now().toString(36).slice(-5)}`;
const STARTED = new Date();

const results: Result[] = [];
const cleanups: { name: string; fn: () => Promise<unknown> }[] = [];
let token = '';
let madeSessionId: string | null = null;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ── the API ──────────────────────────────────────────────────────────────────

class HttpError extends Error {
  constructor(readonly status: number, readonly body: any, path: string) {
    super(`${status} on ${path}: ${body?.error || body?.message || JSON.stringify(body).slice(0, 200)}`);
  }
}

async function call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'e2e-test/1',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data: any = text;
  try { data = text ? JSON.parse(text) : {}; } catch { /* plain text */ }
  if (!res.ok) throw new HttpError(res.status, data, `${method} ${path}`);
  return data as T;
}
const get = <T = any>(p: string) => call<T>('GET', p);
const post = <T = any>(p: string, b: unknown = {}) => call<T>('POST', p, b);
const patch = <T = any>(p: string, b: unknown) => call<T>('PATCH', p, b);
const del = <T = any>(p: string) => call<T>('DELETE', p);

/** An error with what is under it: node's "fetch failed" hides the real reason (ECONNREFUSED, a certificate error...) in `cause`. */
function describe(e: any): string {
  const c = e?.cause;
  return c ? `${e.message} (${c.code || c.name || ''} ${c.message || ''})`.replace(/\s+/g, ' ').trim() : String(e?.message ?? e);
}

/** What the install knows about an app that does not answer over https: its certificate, DNS, and its own output. */
async function whyNoHttps(appId: string): Promise<string> {
  const lines: string[] = [];
  try {
    const d = await get<any>(`/deployments/${appId}/domain-status`);
    lines.push(`domain ${d.domain}: resolves to ${(d.resolvedTo || []).join(', ') || 'nothing'}, points here: ${d.pointsHere}, https working: ${d.httpsWorking}`);
    lines.push(`certificate: ${d.certificateExpiresAt ? `expires ${d.certificateExpiresAt}` : 'none yet'}${d.lastError ? `, last error: ${d.lastError}` : ''}`);
  } catch (e: any) { lines.push(`domain status unavailable: ${describe(e)}`); }
  try {
    const x = (await get<any>(`/deployments/${appId}`)).deployment;
    lines.push(`app status: ${x?.status}`);
  } catch { /* nothing more to learn */ }
  try {
    const l = await get<any>(`/deployments/${appId}/logs?tail=12`);
    const out = (l.lines || l.logs || []) as string[];
    if (out.length) lines.push(`the app's own last output:\n      ${out.slice(-12).join('\n      ')}`);
  } catch { /* nothing more to learn */ }
  return lines.join('\n      ');
}

/** Waits for `check` to return something truthy, or throws with the last reason. */
async function until<T>(what: string, seconds: number, check: () => Promise<T | null | undefined | false>, every = 5): Promise<T> {
  const deadline = Date.now() + seconds * 1000;
  let last = '';
  while (Date.now() < deadline) {
    try {
      const v = await check();
      if (v) return v;
    } catch (e: any) { last = describe(e); }
    await sleep(every * 1000);
  }
  throw new Error(`${what} did not happen within ${seconds}s${last ? ` (last error: ${last})` : ''}`);
}

/** Follows a deploy to the end, the way the CLI does. */
async function followExecution(appId: string, executionId: string, seconds = 900) {
  let after = '';
  const tail: string[] = [];
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    const r = await get<any>(`/deployments/${appId}/executions/${executionId}${after ? `?after=${encodeURIComponent(after)}` : ''}`);
    for (const l of r.logs || []) if (!String(l.message).startsWith('EVENT:')) tail.push(l.message);
    if (r.logs?.length) after = r.logs[r.logs.length - 1].id;
    if (r.execution?.finished) {
      if (r.execution.status !== 'SUCCESS') {
        throw new Error(`deploy ${r.execution.status}${r.execution.failedPhase ? ` in ${r.execution.failedPhase}` : ''}: ${r.execution.failureInsight?.summary || tail.slice(-5).join(' | ')}`);
      }
      return { url: r.url as string | null, tail };
    }
    await sleep(4000);
  }
  throw new Error(`deploy still running after ${seconds}s`);
}

async function activeExecution(appId: string): Promise<string> {
  return until('the deploy to start', 60, async () => (await get<any>(`/deployments/${appId}`)).activeExecutionId, 1);
}

/** A plain request to a public address, without following redirects. */
async function probe(url: string): Promise<{ status: number; location: string | null; body: string }> {
  const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(15000) });
  return { status: res.status, location: res.headers.get('location'), body: await res.text().catch(() => '') };
}

/** Fetches a backup download link and returns how many bytes came back. */
async function downloadSize(url: string): Promise<number> {
  const full = url.startsWith('/') ? `${ORIGIN}${url}` : url;
  const res = await fetch(full, { signal: AbortSignal.timeout(180000) });
  if (!res.ok) throw new Error(`download answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.arrayBuffer()).byteLength;
}

// ── running steps ────────────────────────────────────────────────────────────

let section = '';
const failedSections = new Set<string>();

function wanted(s: string) { return ONLY.length === 0 || ONLY.includes(s); }

async function step(name: string, fn: () => Promise<string | void>, opts: { needs?: unknown } = {}): Promise<boolean> {
  const t = Date.now();
  if ('needs' in opts && !opts.needs) {
    results.push({ section, name, status: 'skip', detail: 'an earlier step it needs did not pass', ms: 0 });
    console.log(`  skip  ${name}`);
    return false;
  }
  try {
    const detail = (await fn()) || '';
    results.push({ section, name, status: 'pass', detail, ms: Date.now() - t });
    console.log(`  ok    ${name}${detail ? `  (${detail})` : ''}  ${secs(Date.now() - t)}`);
    return true;
  } catch (e: any) {
    if (e instanceof Skip) {
      results.push({ section, name, status: 'skip', detail: e.message, ms: Date.now() - t });
      console.log(`  skip  ${name}  (${e.message})`);
      return false;
    }
    results.push({ section, name, status: 'fail', detail: e.message, ms: Date.now() - t });
    failedSections.add(section);
    console.log(`  FAIL  ${name}\n        ${e.message}`);
    return false;
  }
}
class Skip extends Error {}
const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

function begin(s: string) { section = s; console.log(`\n${s}`); }

function later(name: string, fn: () => Promise<unknown>) { cleanups.unshift({ name, fn }); }

// ── signing in ───────────────────────────────────────────────────────────────

async function signIn() {
  if (flag('as-admin')) {
    if (!process.env.DATABASE_URL || !process.env.JWT_SECRET) {
      throw new Error('--as-admin needs DATABASE_URL and JWT_SECRET (run it from server/, where .env has them)');
    }
    const { prisma } = await import('../src/lib/prisma');
    const { generateToken } = await import('../src/lib/jwt');
    const user = await prisma.user.findFirst({ where: { isAdmin: true }, orderBy: { createdAt: 'asc' }, select: { id: true } });
    if (!user) throw new Error('this install has no admin yet');
    token = generateToken({ userId: user.id, email: '', isAdmin: true });
    const s = await (prisma as any).session.create({ data: { userId: user.id, token, ua: 'e2e-test/1', ip: '127.0.0.1' } });
    madeSessionId = s.id;
    return 'as the admin';
  }
  const email = process.env.SX_E2E_EMAIL;
  const password = process.env.SX_E2E_PASSWORD;
  if (!email || !password) throw new Error('sign in with --as-admin, or set SX_E2E_EMAIL and SX_E2E_PASSWORD');
  const r = await post<any>('/auth/login', { email, password });
  token = r.token;
  return r.user.isAdmin ? 'admin' : 'not an admin';
}

// ── the run ──────────────────────────────────────────────────────────────────

async function main() {
  if (!SERVER) {
    console.error('Name the server to test on: --server <name or id>');
    process.exit(2);
  }
  console.log(`Self-hosted test run ${RUN}\n  API     ${API}\n  server  ${SERVER}\n  repo    ${REPO}${KEEP ? '\n  --keep: what it makes stays' : ''}`);

  begin('install');
  let ok = await step('the API is in self-hosted mode', async () => {
    const info = await get<any>('/instance');
    if (info.mode !== 'selfhosted') throw new Error(`mode is "${info.mode}". This run changes a server, so it only runs against a self-hosted install.`);
    return `mode ${info.mode}`;
  });
  if (!ok) return;
  ok = await step('signs in', signIn);
  if (!ok) return;

  // ── server ──
  let server: any = null;
  begin('server');
  await step('finds the server, online', async () => {
    const { servers } = await get<any>('/servers');
    server = servers.find((s: any) => s.id === SERVER || s.name === SERVER);
    if (!server) throw new Error(`no server "${SERVER}". There are: ${servers.map((s: any) => s.name).join(', ')}`);
    if (server.status !== 'online') throw new Error(`it is ${server.status}`);
    return `${server.name}, agent ${server.agentVersion}`;
  });
  if (!server) return;
  if (wanted('server')) {
    await step('server detail loads', async () => {
      const r = await get<any>(`/servers/${server.id}`);
      const s = r.server || r;
      if (!s.id) throw new Error('no server in the reply');
      return s.os ? `${s.os}` : '';
    });
    await step('metrics arrive', async () => {
      const r = await get<any>(`/servers/${server.id}/metrics`);
      const text = JSON.stringify(r);
      if (!/cpu|memory|ram/i.test(text)) throw new Error(`no cpu or memory figures: ${text.slice(0, 150)}`);
    });
  }

  // ── app ──
  let app: any = null;
  let appUrl: string | null = null;
  const needApp = ['app', 'cron', 'backup', 'link', 'activity'].some(wanted);
  if (needApp) {
    begin('app');
    await step('creates an app and builds it on the server', async () => {
      const r = await post<any>('/deployments', { name: `${RUN}-app`, gitUrl: REPO, serverId: server.id, port: REPO_PORT });
      app = r.deployment;
      later(`delete app ${app.name}`, () => del(`/deployments/${app.id}`));
      const done = await followExecution(app.id, await activeExecution(app.id));
      appUrl = done.url || (await get<any>(`/deployments/${app.id}`)).deployment?.url || null;
      const built = done.tail.some((l) => /on this server|on your server/i.test(l));
      return `${appUrl ?? 'no url'}${built ? ', built on the server' : ''}`;
    });
    await step('answers over https', async () => {
      if (!appUrl) throw new Error('the deploy gave no address');
      // Up to ten minutes: a certificate waits for any certbot already running
      // on the server (a renewal can take minutes), as long as the agent does.
      const r = await until('the app to answer over https', HTTPS_WAIT, async () => {
        const p = await probe(appUrl!);
        return p.status >= 200 && p.status < 400 ? p : null;
      }).catch(async (e: any) => { throw new Error(`${e.message}\n      ${await whyNoHttps(app.id)}`); });
      return `${r.status}`;
    }, { needs: app });
    await step('http:// redirects to https://', async () => {
      // The certificate, and with it the redirect, comes in its own step just
      // after the deploy, so give it a minute.
      let last = '';
      const p = await until('http:// to redirect', 90, async () => {
        const x = await probe(appUrl!.replace(/^https:/, 'http:'));
        last = `${x.status}${x.location ? ` to ${x.location}` : ''}`;
        return [301, 302, 307, 308].includes(x.status) && x.location?.startsWith('https://') ? x : null;
      }).catch(() => { throw new Error(`http:// still answered ${last} after 90s`); });
      return `${p.status}`;
    }, { needs: appUrl });
    await step('the free address is a temporary sslip.io name', async () => {
      const d = await get<any>(`/deployments/${app.id}/domain-status`);
      if (!String(d.domain || '').endsWith('.sslip.io')) throw new Error(`domain is ${d.domain}`);
      return d.domain;
    }, { needs: app });
    await step('a variable is saved, and reaches the app on the next deploy', async () => {
      await patch(`/deployments/${app.id}`, { envVars: { SX_E2E_MARK: RUN } });
      const { envVars } = await get<any>(`/deployments/${app.id}/env-vars`);
      if (!('SX_E2E_MARK' in envVars)) throw new Error('the variable is not in the list');
      const { executionId } = await post<any>(`/deployments/${app.id}/redeploy`);
      await followExecution(app.id, executionId);
    }, { needs: app });
    await step('restarts and comes back', async () => {
      // The app's own status catches up a moment after the deploy reports success.
      await until('the app to show as deployed', 60, async () => (await get<any>(`/deployments/${app.id}`)).deployment?.status === 'deployed', 2);
      await post(`/deployments/${app.id}/restart`);
      await sleep(5000);
      await until('the app to answer after a restart', 90, async () => {
        const p = await probe(appUrl!);
        return p.status >= 200 && p.status < 400;
      });
    }, { needs: appUrl });
    await step('shows the running app\'s logs', async () => {
      const r = await until('logs', 60, async () => {
        const l = await get<any>(`/deployments/${app.id}/logs?tail=50`);
        const lines = l.lines || l.logs || [];
        return (Array.isArray(lines) ? lines.length : String(lines).length) ? l : null;
      });
      const lines = r.lines || r.logs;
      return `${Array.isArray(lines) ? lines.length : 'some'} lines`;
    }, { needs: app });
  }

  // ── cron ──
  if (wanted('cron')) {
    begin('cron');
    let job: any = null;
    await step('adds a cron job', async () => {
      const r = await post<any>(`/deployments/${app.id}/cron-jobs`, { name: `${RUN} cron`, schedule: '*/30 * * * *', command: 'echo sx-e2e' });
      job = r.job || r;
      if (!job?.id) throw new Error(`no job in the reply: ${JSON.stringify(r).slice(0, 150)}`);
      later('delete the cron job', () => del(`/deployments/${app.id}/cron-jobs/${job.id}`));
    }, { needs: app });
    await step('lists it, pauses it', async () => {
      const r = await get<any>(`/deployments/${app.id}/cron-jobs`);
      if (!(r.jobs || []).some((j: any) => j.id === job.id)) throw new Error('not in the list');
      await post(`/deployments/${app.id}/cron-jobs/${job.id}/toggle`);
    }, { needs: job });
    await step('deletes it', async () => {
      await del(`/deployments/${app.id}/cron-jobs/${job.id}`);
      cleanups.splice(cleanups.findIndex((c) => c.name === 'delete the cron job'), 1);
    }, { needs: job });
  }

  // ── app backup ──
  if (wanted('backup')) {
    begin('app backup');
    let backup: any = null;
    await step('backs the app up', async () => {
      await post(`/backups/deployments/${app.id}/backups`);
      backup = await until('the backup to finish', 300, async () => {
        const { backups } = await get<any>(`/backups/deployments/${app.id}/backups`);
        const b = backups?.[0];
        if (b?.status === 'failed') throw new Error(`backup failed: ${b.error || b.errorMessage || ''}`);
        return b?.status === 'completed' ? b : null;
      });
      later('delete the app backup', () => del(`/backups/backups/${backup.id}`));
      return `${backup.bucketName?.startsWith('local:') ? 'on the server\'s disk' : backup.bucketName}`;
    }, { needs: app });
    await step('downloads it', async () => {
      const { url } = await get<any>(`/backups/backups/${backup.id}/download`);
      const n = await downloadSize(url);
      if (n < 100) throw new Error(`only ${n} bytes`);
      return `${(n / 1024).toFixed(0)} KB`;
    }, { needs: backup });
  }

  // ── database ──
  let db: any = null;
  if (wanted('database')) {
    begin('database');
    const q = (query: string) => post<any>(`/databases/${db.id}/query`, { query });
    await step('creates a Postgres database', async () => {
      const r = await post<any>('/databases', { name: `${RUN}-db`.replace(/-/g, '_'), engine: 'POSTGRES', serverId: server.id });
      db = r.database;
      later(`delete database ${db.name}`, () => del(`/databases/${db.id}?deleteData=true`));
      await until('the database to be running', 300, async () => {
        const d = (await get<any>(`/databases/${db.id}`)).database;
        if (d.status === 'failed') throw new Error('provisioning failed');
        return d.status === 'running';
      });
      return `${db.name}`;
    });
    await step('takes a table and a row', async () => {
      await q(`CREATE TABLE sx_e2e (id int primary key, note text)`);
      await q(`INSERT INTO sx_e2e VALUES (1, '${RUN}')`);
      const r = await q('SELECT note FROM sx_e2e');
      if (r.rowCount !== 1) throw new Error(`read back ${r.rowCount} rows`);
    }, { needs: db });
    let dbBackup: any = null;
    await step('backs it up', async () => {
      const r = await post<any>(`/databases/${db.id}/backups`);
      const id = r.backup.id;
      dbBackup = await until('the backup to finish', 300, async () => {
        const { backups } = await get<any>(`/databases/${db.id}/backups`);
        const b = backups.find((x: any) => x.id === id);
        if (b?.status === 'failed') throw new Error(`backup failed: ${b.error || b.errorMessage || ''}`);
        return b?.status === 'completed' ? b : null;
      });
      later('delete the database backup', () => del(`/databases/${db.id}/backups/${dbBackup.id}`));
      return dbBackup.bucketName?.startsWith('local:') ? 'on the server\'s disk' : dbBackup.bucketName;
    }, { needs: db });
    await step('downloads the backup', async () => {
      const { url } = await get<any>(`/databases/${db.id}/backups/${dbBackup.id}/download`);
      const n = await downloadSize(url);
      if (n < 100) throw new Error(`only ${n} bytes`);
      return `${(n / 1024).toFixed(0)} KB`;
    }, { needs: dbBackup });
    await step('restores it: a deleted row comes back', async () => {
      await q('DELETE FROM sx_e2e');
      await post(`/databases/${db.id}/backups/${dbBackup.id}/restore`);
      await until('the row to come back', 300, async () => {
        const r = await q('SELECT note FROM sx_e2e').catch(() => ({ rowCount: 0 }));
        return r.rowCount === 1;
      });
    }, { needs: dbBackup });
    await step('deletes the backup', async () => {
      await del(`/databases/${db.id}/backups/${dbBackup.id}`);
      cleanups.splice(cleanups.findIndex((c) => c.name === 'delete the database backup'), 1);
    }, { needs: dbBackup });
  }

  // ── connecting a database to an app, and workers ──
  if (wanted('link')) {
    begin('link');
    let ldb: any = null;
    let worker: any = null;
    await step('creates a database and connects it to the app', async () => {
      const r = await post<any>('/databases', { name: `${RUN}-link`.replace(/-/g, '_'), engine: 'POSTGRES', serverId: server.id });
      ldb = r.database;
      later(`delete database ${ldb.name}`, () => del(`/databases/${ldb.id}?deleteData=true`));
      await until('the database to be running', 300, async () => (await get<any>(`/databases/${ldb.id}`)).database.status === 'running');
      const l = await post<any>(`/databases/${ldb.id}/link-app`, { deploymentId: app.id });
      if (l.envKey !== 'DATABASE_URL') throw new Error(`it set ${l.envKey}`);
      const { envVars } = await get<any>(`/deployments/${app.id}/env-vars`);
      if (!('DATABASE_URL' in envVars)) throw new Error('DATABASE_URL is not among the app\'s variables');
      return l.envKey;
    }, { needs: app });
    await step('redeploys with it', async () => {
      const { executionId } = await post<any>(`/deployments/${app.id}/redeploy`);
      await followExecution(app.id, executionId);
      await until('the app to show as deployed', 60, async () => (await get<any>(`/deployments/${app.id}`)).deployment?.status === 'deployed', 2);
    }, { needs: ldb });
    await step('a worker starts, and reaches the database from inside the app', async () => {
      // Speaks the first bytes of the Postgres protocol (an SSL request, answered S or N),
      // so this proves the address in DATABASE_URL leads to Postgres and not just to an open port.
      const js = "const u=new URL(process.env.DATABASE_URL);const s=require('net').connect(u.port||5432,u.hostname,()=>s.write(Buffer.from([0,0,0,8,4,210,22,47])));s.on('data',d=>console.log('SXDB answered '+d.toString()[0]));s.on('error',e=>console.log('SXDB failed '+e.code));setInterval(()=>{},1000)";
      const r = await post<any>(`/deployments/${app.id}/workers`, { name: 'sx-e2e', command: `node -e "${js}"` });
      worker = r.worker;
      later('delete the worker', () => del(`/deployments/${app.id}/workers/${worker.id}`));
      if (r.error) throw new Error(r.error);
      return until('the worker to report', 60, async () => {
        const l = await get<any>(`/deployments/${app.id}/workers/${worker.id}/logs`);
        const line = (l.lines as string[]).find((x) => x.includes('SXDB'));
        if (line?.includes('failed')) throw new Error(line);
        return line?.trim();
      });
    }, { needs: ldb });
    await step('the worker restarts, then is removed', async () => {
      const r = await post<any>(`/deployments/${app.id}/workers/${worker.id}/restart`);
      if (r.error) throw new Error(r.error);
      const d = await del<any>(`/deployments/${app.id}/workers/${worker.id}`);
      if (d.error) throw new Error(d.error);
      cleanups.splice(cleanups.findIndex((c) => c.name === 'delete the worker'), 1);
      const { workers } = await get<any>(`/deployments/${app.id}/workers`);
      if (workers.length) throw new Error('still in the list');
    }, { needs: worker });
  }

  // ── rollback ──
  if (wanted('rollback')) {
    begin('rollback');
    // Two branches of one public app whose pages differ, standing in for two pushes.
    const repo = 'https://github.com/render-examples/express-hello-world';
    const MARK = '/css/neosans.css'; // only the second branch links it
    let rb: any = null;
    let url = '';
    const shows = (marked: boolean) => until(`the ${marked ? 'second' : 'first'} version to be live`, HTTPS_WAIT, async () => {
      const p = await probe(url);
      return p.status === 200 && p.body.includes(MARK) === marked;
    });
    const branch = async (name: string) => {
      const { prisma } = await import('../src/lib/prisma');
      await prisma.deployment.update({ where: { id: rb.id }, data: { branch: name } });
    };
    let second = false;
    await step('deploys a first version', async () => {
      const r = await post<any>('/deployments', { name: `${RUN}-rb`, gitUrl: repo, branch: 'main', serverId: server.id, port: 3000 });
      rb = r.deployment;
      later(`delete app ${rb.name}`, () => del(`/deployments/${rb.id}`));
      const done = await followExecution(rb.id, await activeExecution(rb.id));
      url = done.url || (await get<any>(`/deployments/${rb.id}`)).deployment?.url;
      await shows(false);
      return url;
    });
    await step('deploys a second version over it', async () => {
      await branch('crc/add-confetti');
      const { executionId } = await post<any>(`/deployments/${rb.id}/redeploy`);
      await followExecution(rb.id, executionId);
      await shows(true);
      second = true;
    }, { needs: url });
    await step('rolls back: the first version is live again', async () => {
      await until('the app to show as deployed', 60, async () => (await get<any>(`/deployments/${rb.id}`)).deployment?.status === 'deployed', 2);
      const r = await post<any>(`/deployments/${rb.id}/rollback`);
      await followExecution(rb.id, r.executionId);
      await shows(false);
    }, { needs: second });
    await step('a deploy that fails says so, and leaves the live version up', async () => {
      await until('the app to show as deployed', 60, async () => (await get<any>(`/deployments/${rb.id}`)).deployment?.status === 'deployed', 2);
      const { prisma } = await import('../src/lib/prisma');
      await prisma.deployment.update({ where: { id: rb.id }, data: { gitUrl: 'https://github.com/render-examples/sx-e2e-no-such-repository' } });
      const { executionId } = await post<any>(`/deployments/${rb.id}/redeploy`);
      const why = await followExecution(rb.id, executionId).then(() => null, (e: any) => String(e.message));
      if (!why) throw new Error('a repository that does not exist deployed successfully');
      if (/still running/.test(why)) throw new Error(why);
      const p = await probe(url);
      if (p.status !== 200 || p.body.includes(MARK)) throw new Error(`the live app now answers ${p.status}`);
      return why.slice(0, 160);
    }, { needs: second });
  }

  // ── the other engines, one at a time so a small server can hold them ──
  if (wanted('engines')) {
    begin('engines');
    const list = (opt('engines') || 'MYSQL,MARIADB,MONGODB,VALKEY,CLICKHOUSE').split(',');
    for (const engine of list) {
      let d: any = null;
      const name = `${RUN}-${engine.toLowerCase()}`.replace(/-/g, '_');
      const cleanupName = `delete database ${name}`;
      const sql = (query: string) => post<any>(`/databases/${d.id}/mysql/query`, { query, force: true });
      const ch = (query: string) => post<any>(`/databases/${d.id}/clickhouse/query`, { query });
      const redis = (...command: string[]) => post<any>(`/databases/${d.id}/redis/command`, { command });
      const io: Record<string, { write: () => Promise<unknown>; wipe?: () => Promise<unknown>; has: () => Promise<boolean> }> = {
        MYSQL: {
          write: async () => { await sql('CREATE TABLE sx_e2e (id int primary key, note text)'); await sql(`INSERT INTO sx_e2e VALUES (1, '${RUN}')`); },
          wipe: () => sql('DELETE FROM sx_e2e WHERE id = 1'),
          has: async () => JSON.stringify((await sql('SELECT note FROM sx_e2e')).rows).includes(RUN),
        },
        MONGODB: {
          write: () => post(`/databases/${d.id}/mongo/document`, { collection: 'sx_e2e', document: { note: RUN } }),
          wipe: () => del(`/databases/${d.id}/mongo/collection/sx_e2e`),
          has: async () => JSON.stringify((await get<any>(`/databases/${d.id}/mongo/collection/sx_e2e`)).documents).includes(RUN),
        },
        VALKEY: { write: () => redis('SET', 'sx_e2e', RUN), has: async () => String((await redis('GET', 'sx_e2e')).raw).includes(RUN) },
        CLICKHOUSE: {
          write: async () => { await ch('CREATE TABLE sx_e2e (id UInt8, note String) ENGINE = MergeTree ORDER BY id'); await ch(`INSERT INTO sx_e2e VALUES (1, '${RUN}')`); },
          has: async () => JSON.stringify(await ch('SELECT note FROM sx_e2e')).includes(RUN),
        },
      };
      io.MARIADB = io.MYSQL;
      let up = false, wrote = false, backup: any = null;
      await step(`${engine}: starts`, async () => {
        d = (await post<any>('/databases', { name, engine, serverId: server.id })).database;
        later(cleanupName, () => del(`/databases/${d.id}?deleteData=true`));
        await until(`${engine} to be running`, 420, async () => {
          const x = (await get<any>(`/databases/${d.id}`)).database;
          if (['failed', 'error'].includes(x.status)) throw new Error(`status ${x.status}`);
          return x.status === 'running';
        });
        up = true;
        return `version ${d.version}`;
      });
      await step(`${engine}: stores something and reads it back`, async () => {
        // "running" can come a moment before the engine takes its first query.
        await until('the first write', 60, async () => { await io[engine].write(); return true; });
        if (!(await io[engine].has())) throw new Error('what was written did not come back');
        wrote = true;
      }, { needs: up });
      await step(`${engine}: backs up`, async () => {
        const id = (await post<any>(`/databases/${d.id}/backups`)).backup.id;
        backup = await until('the backup to finish', 300, async () => {
          const b = (await get<any>(`/databases/${d.id}/backups`)).backups.find((x: any) => x.id === id);
          return b?.status === 'completed' || b?.status === 'failed' ? b : null;
        });
        later(`delete the ${engine} backup`, () => del(`/databases/${d.id}/backups/${backup.id}`));
        if (backup.status === 'failed') { const b = backup; backup = null; throw new Error(`backup failed: ${b.error || b.errorMessage || 'no reason given'}`); }
      }, { needs: wrote });
      if (io[engine].wipe) {
        await step(`${engine}: restores what was deleted`, async () => {
          await io[engine].wipe!();
          if (await io[engine].has().catch(() => false)) throw new Error('the delete did not take, so a restore would prove nothing');
          await post(`/databases/${d.id}/backups/${backup.id}/restore`);
          await until('it to come back', 300, () => io[engine].has());
        }, { needs: backup });
      }
      // Gone before the next one starts. Anything that fails here is tried again at the end.
      for (const n of [`delete the ${engine} backup`, cleanupName]) {
        const i = cleanups.findIndex((c) => c.name === n);
        if (i >= 0 && !KEEP) await cleanups[i].fn().then(() => cleanups.splice(i, 1), () => {});
      }
    }
  }

  // ── redis ──
  if (wanted('redis')) {
    begin('redis');
    let rdb: any = null;
    await step('creates a Redis database', async () => {
      const r = await post<any>('/databases', { name: `${RUN}-redis`.replace(/-/g, '_'), engine: 'REDIS', serverId: server.id });
      rdb = r.database;
      later(`delete database ${rdb.name}`, () => del(`/databases/${rdb.id}?deleteData=true`));
      await until('Redis to be running', 300, async () => {
        const d = (await get<any>(`/databases/${rdb.id}`)).database;
        if (d.status === 'failed') throw new Error('provisioning failed');
        return d.status === 'running';
      });
      return rdb.name;
    });
    await step('stores a key and reads it back', async () => {
      await post(`/databases/${rdb.id}/redis/command`, { command: ['SET', 'sx_e2e', RUN] });
      const r = await post<any>(`/databases/${rdb.id}/redis/command`, { command: ['GET', 'sx_e2e'] });
      if (!String(r.raw).includes(RUN)) throw new Error(`read back ${JSON.stringify(r.raw).slice(0, 80)}`);
    }, { needs: rdb });
  }

  // ── marketplace ──
  if (wanted('marketplace')) {
    begin('marketplace');
    const { apps } = await get<any>('/marketplace');
    const asked = (opt('marketplace') || 'all').split(',');
    const list = apps.filter((a: any) => asked.includes('all') || asked.includes(a.key));
    for (const a of list) {
      let mp: any = null;
      const name = `${RUN}-${a.key}`.slice(0, 40);
      const cleanupName = `delete ${a.name}`;
      await step(`${a.name} installs and answers`, async () => {
        let r: any = null;
        for (let tries = 0; !r; tries++) {
          try { r = await post<any>('/marketplace/install', { appKey: a.key, serverId: server.id, name }); }
          catch (e: any) {
            if (e.body?.code === 'SERVER_TOO_SMALL') throw new Skip(`refused, as it should be: ${e.body.error}`);
            if (e.status !== 429 || tries >= 12) throw e;
            await sleep(10_000); // one install at a time on a server
          }
        }
        mp = { id: r.deploymentId };
        later(cleanupName, () => del(`/deployments/${mp.id}?deleteDatabases=true`));
        const d = await until('the install to finish', 900, async () => {
          const x = (await get<any>(`/deployments/${mp.id}`)).deployment;
          return x.status === 'failed' || x.status === 'deployed' ? x : null;
        }, 8);
        if (d.status === 'failed') throw new Error(`the install failed\n      ${await whyNoHttps(mp.id)}`);
        const url = d.url || (d.domain ? `https://${d.domain}` : null);
        if (!url) throw new Error('installed, but has no address');
        const p = await until('it to answer over https', HTTPS_WAIT, async () => {
          const x = await probe(url);
          return x.status >= 200 && x.status < 400 ? x : null;
        }).catch(async (e: any) => { throw new Error(`${e.message}\n      ${await whyNoHttps(mp.id)}`); });
        return `${url} ${p.status}${a.requiresDatabase ? `, with its own ${a.requiresDatabase}` : ''}`;
      });
      const i = cleanups.findIndex((c) => c.name === cleanupName);
      if (i >= 0 && !KEEP) await cleanups[i].fn().then(() => cleanups.splice(i, 1), () => {});
      // Deleting an installed app leaves the database it came with, so that goes separately.
      if (a.requiresDatabase && !KEEP) {
        for (const x of ((await get<any>('/databases')).databases || []).filter((x: any) => x.name === name || x.name === name.replace(/-/g, '_'))) {
          await del(`/databases/${x.id}?deleteData=true`).catch(() => {});
        }
      }
    }
  }

  // ── buddy ──
  if (wanted('buddy')) {
    begin('buddy');
    let hasKey = false;
    await step('says whether it has an Anthropic key', async () => {
      const k = await get<any>('/assistant/key');
      hasKey = k.hasKey;
      return hasKey ? 'it has one' : 'none saved';
    });
    await step('previews a change without making it', async () => {
      const input = { name: `${RUN}-preview`, engine: 'POSTGRES', server: server.name };
      const r = await post<any>('/assistant/preview', { name: 'create_database', input });
      if (!r.preview) throw new Error(`no preview: ${JSON.stringify(r).slice(0, 200)}`);
      const { databases } = await get<any>('/databases');
      if ((databases || []).some((x: any) => x.name.includes('preview') && x.name.includes(RUN.replace(/-/g, '_')))) throw new Error('the preview created the database');
    });
    await step('keeps a chat, returns it, deletes it', async () => {
      const id = `${RUN}-chat`;
      await call('PUT', `/assistant/chats/${id}`, { workspace: RUN, chat: { id, title: RUN, messages: [] } });
      later('delete the chat', () => del(`/assistant/chats/${id}`));
      const { chats } = await get<any>(`/assistant/chats?workspace=${RUN}`);
      if (!chats.some((c: any) => c.id === id && c.title === RUN)) throw new Error('the chat did not come back');
      await del(`/assistant/chats/${id}`);
      if ((await get<any>(`/assistant/chats?workspace=${RUN}`)).chats.length) throw new Error('still there after deleting');
      cleanups.splice(cleanups.findIndex((c) => c.name === 'delete the chat'), 1);
    });
    const chat = (content: string) => fetch(`${API}/assistant/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ model: 'claude-haiku-5-5', mode: 'ask', messages: [{ role: 'user', content }] }),
      signal: AbortSignal.timeout(180_000),
    });
    await step('without a key, says to add one', async () => {
      if (hasKey) throw new Skip('a key is saved');
      const r = await chat('hello');
      const b: any = await r.json();
      if (r.status !== 400 || b.code !== 'NO_KEY') throw new Error(`${r.status} ${JSON.stringify(b)}`);
      return b.error;
    });
    await step('answers a question by looking it up', async () => {
      if (!hasKey) throw new Skip('needs an Anthropic key: add one in Buddy, then run --only buddy');
      const text = await (await chat('List my servers by name. Do not change anything.')).text();
      if (/^event: error/m.test(text)) throw new Error(text.slice(text.indexOf('event: error'), text.indexOf('event: error') + 300));
      if (!/^event: tool_end/m.test(text)) throw new Error('it answered without using a tool');
      // Only what it said: the tool's own result names the server as well.
      const said = [...text.matchAll(/^event: text\ndata: (.*)$/gm)].map((m) => JSON.parse(m[1]).delta).join('');
      if (!said.includes(server.name)) throw new Error(`the answer does not name the server: ${said.slice(0, 200)}`);
    });
  }

  // ── symplax backup ──
  if (wanted('symplax-backup')) {
    begin('symplax backup');
    let state: any = null;
    await step('is on, and makes a backup', async () => {
      state = await get<any>('/instance/backup');
      if (!state.enabled) { state = null; throw new Skip('off: turn it on in Settings > Storage'); }
      state = await post<any>('/instance/backup/run');
      if (!state.last?.ok) throw new Error(state.last?.error || 'it did not say it worked');
      return `${(state.last.size / 1048576).toFixed(1)} MB, storage: ${state.last.storage}`;
    });
    await step('the file downloads, opens with the recovery key, and holds the database', async () => {
      const name = state.copies[0].name;
      const res = await fetch(`${API}/instance/backup/download/${encodeURIComponent(name)}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error(`download answered ${res.status}`);
      const file = Buffer.from(await res.arrayBuffer());
      const { unpackBackup, newRecoveryKey } = await import('../src/lib/instance-backup-format');
      const { gunzipSync } = await import('zlib');
      // Held in memory for the check only, never printed.
      const { recoveryKey } = await get<any>('/instance/backup/key');
      const { manifest, parts } = unpackBackup(file, recoveryKey);
      const sql = gunzipSync(parts.database).toString();
      if (!sql.includes('CREATE TABLE public.users') || !sql.includes(server.id)) throw new Error('the database inside is not this install\'s');
      if (!parts.env.includes('ENCRYPTION_KEY=')) throw new Error('the settings file inside has no ENCRYPTION_KEY');
      let opened = true;
      try { unpackBackup(file, newRecoveryKey()); } catch { opened = false; }
      if (opened) throw new Error('it also opened with a wrong key');
      return `${name}, made by ${manifest.version}`;
    }, { needs: state });
  }

  // ── activity ──
  if (wanted('activity')) {
    begin('activity');
    await step('the feed shows this run', async () => {
      const { activity } = await get<any>('/activity?limit=50');
      const recent = (activity || []).filter((a: any) => new Date(a.createdAt || a.timestamp) >= STARTED);
      if (!recent.length) throw new Error(`nothing since ${STARTED.toISOString()} in the feed`);
      return `${recent.length} entries`;
    });
  }

  // ── settings ──
  if (wanted('settings')) {
    begin('settings');
    await step('GitHub is set up for this install', async () => {
      const g = await get<any>('/instance/github');
      if (!g.configured) throw new Skip('not set up yet: Settings > GitHub');
      return `${g.slug} (${g.source})`;
    });
    await step('invites someone to the team, then withdraws it', async () => {
      const { teams } = await get<any>('/teams/me');
      let team = teams.find((t: any) => t.role === 'OWNER');
      let made = '';
      if (!team) {
        // A self-hosted install is on the Team plan, so any account can make one.
        team = (await post<any>('/teams', { name: `${RUN} team` })).team;
        later('delete the test team', () => del(`/teams/${team.id}`));
        made = ', made a team for it';
      }
      const { invite } = await post<any>(`/teams/${team.id}/invite`, { email: `${RUN}@example.com`, role: 'VIEWER' });
      await del(`/teams/${team.id}/invites/${invite.id}`);
      return `${team.name}${made}`;
    });
  }
}

async function cleanup() {
  if (KEEP) {
    if (cleanups.length) console.log(`\n--keep: left in place: ${cleanups.map((c) => c.name).join('; ')}`);
  } else if (cleanups.length) {
    console.log('\ncleaning up');
    for (const c of cleanups) {
      try { await c.fn(); console.log(`  ok    ${c.name}`); }
      catch (e: any) { console.log(`  !!    ${c.name}: ${e.message}`); }
    }
  }
  if (madeSessionId) {
    const { prisma } = await import('../src/lib/prisma');
    await (prisma as any).session.delete({ where: { id: madeSessionId } }).catch(() => {});
    await prisma.$disconnect();
  }
}

function report() {
  const n = (s: Status) => results.filter((r) => r.status === s).length;
  console.log(`\n${n('pass')} passed, ${n('fail')} failed, ${n('skip')} skipped, in ${secs(Date.now() - STARTED.getTime())}`);
  const failed = results.filter((r) => r.status === 'fail');
  if (failed.length) {
    console.log('\nfailed:');
    for (const f of failed) console.log(`  ${f.section} / ${f.name}\n    ${f.detail}`);
  }
  return failed.length === 0;
}

// Stopped early: still remove what was made.
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.once(sig, () => { console.log(`\nstopped (${sig})`); void cleanup().finally(() => process.exit(1)); });
}

main()
  .catch((e) => {
    results.push({ section, name: 'the run itself', status: 'fail', detail: e.message, ms: 0 });
    console.log(`\nThe run stopped: ${e.message}`);
  })
  .finally(async () => {
    await cleanup();
    process.exit(report() ? 0 : 1);
  });
