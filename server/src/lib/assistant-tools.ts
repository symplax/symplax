import type Anthropic from '@anthropic-ai/sdk';

/**
 * The dashboard Agent's tools: the same set as `symplax mcp` (cli/src/mcp.ts), run
 * on the server for the signed-in person.
 *
 * Each tool calls Symplax's own API over loopback with the person's session, rather
 * than reaching into services directly. That keeps one place deciding who may do
 * what: a viewer's agent is refused exactly where the viewer would be, and nothing
 * here needs its own permission logic. Keep the two lists in step when adding one.
 */

export interface ToolContext {
  /** The caller's own Authorization header, forwarded as is. */
  authorization: string;
  teamId: string | null;
}

export class ToolError extends Error {}

const API_BASE = () => `http://127.0.0.1:${process.env.PORT || 3001}/api`;

class LoopbackApi {
  constructor(private ctx: ToolContext) {}
  private async request<T>(method: string, path: string, body?: unknown, timeoutMs = 60_000): Promise<T> {
    const res = await fetch(API_BASE() + path, {
      method,
      headers: {
        Authorization: this.ctx.authorization,
        'Content-Type': 'application/json',
        ...(this.ctx.teamId ? { 'x-team-id': this.ctx.teamId } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let data: any = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { error: text.slice(0, 300) }; }
    if (!res.ok) {
      // Some routes put a code in `error` and the words in `message`.
      const msg = (data?.message && data?.error === data?.code ? data.message : null) || data?.error || data?.message || `Request failed (${res.status})`;
      throw new ToolError(res.status === 403 && /PLAN_LIMIT_REACHED/.test(msg) ? 'Your plan does not allow this. Upgrade in Settings, Billing.' : msg);
    }
    return data as T;
  }
  get<T>(path: string) { return this.request<T>('GET', path); }
  post<T>(path: string, body: unknown = {}, timeoutMs?: number) { return this.request<T>('POST', path, body, timeoutMs); }
  patch<T>(path: string, body: unknown) { return this.request<T>('PATCH', path, body); }
}

type Api = LoopbackApi;
type Args = Record<string, any>;
interface Named { id: string; name: string }

/** By id, exact name in any case, or a unique start of a name; otherwise list what there is. */
function pick<T extends Named>(items: T[], query: unknown, kind: string): T {
  const raw = String(query ?? '').trim();
  const q = raw.toLowerCase();
  const byId = items.find((i) => i.id === raw);
  if (byId) return byId;
  const exact = items.filter((i) => i.name.toLowerCase() === q);
  if (exact.length === 1) return exact[0];
  const prefix = exact.length ? exact : items.filter((i) => i.name.toLowerCase().startsWith(q));
  if (prefix.length === 1) return prefix[0];
  const names = (prefix.length > 1 ? prefix : items).map((i) => i.name).slice(0, 15).join(', ');
  if (prefix.length > 1) throw new ToolError(`More than one ${kind} matches "${raw}": ${names}.`);
  if (!items.length) throw new ToolError(`There are no ${kind}s in this workspace.`);
  throw new ToolError(`No ${kind} called "${raw}". The ${kind}s are: ${names}.`);
}

function repoUrl(input: string): string {
  const s = input.trim().replace(/\/+$/, '');
  const m = s.match(/^(?:https?:\/\/)?(?:www\.)?github\.com[/:]([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i)
    ?? s.match(/^git@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i)
    ?? s.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/);
  if (!m) throw new ToolError(`"${input}" is not a GitHub repository. Use owner/repo or its https://github.com/ address.`);
  return `https://github.com/${m[1]}/${m[2]}.git`;
}

function parseEnv(text: string): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = line.replace(/^export\s+/, '').match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) throw new ToolError(`"${line}" is not KEY=value.`);
    let v = m[2];
    const q = v[0];
    if ((q === '"' || q === "'") && v.lastIndexOf(q) > 0) v = v.slice(1, v.lastIndexOf(q));
    else v = v.replace(/\s+#.*$/, '');
    vars[m[1]] = v;
  }
  return vars;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const urlOf = (a: any) => (a.domain || a.subdomain ? `https://${a.domain || a.subdomain}` : null);
const apps = async (api: Api) => (await api.get<{ deployments: any[] }>('/deployments')).deployments;
const app = async (api: Api, name: unknown) => pick(await apps(api), name, 'app');
const servers = async (api: Api) => (await api.get<{ servers: any[] }>('/servers')).servers;
const databases = async (api: Api) => (await api.get<{ databases: any[] }>('/databases')).databases;
const oneServer = async (api: Api, name: unknown) => {
  const all = await servers(api);
  if (name) return pick(all, name, 'server');
  if (all.length === 1) return all[0];
  throw new ToolError(all.length ? `There is more than one server. Say which: ${all.map((s) => s.name).join(', ')}.` : 'There are no servers in this workspace.');
};

/** Follow one deploy until it ends or the time runs out. */
async function waitFor(api: Api, appId: string, executionId: string, seconds: number) {
  const deadline = Date.now() + seconds * 1000;
  let after = '';
  const lines: string[] = [];
  let last: any = null;
  while (Date.now() < deadline) {
    last = await api.get(`/deployments/${appId}/executions/${encodeURIComponent(executionId)}${after ? `?after=${encodeURIComponent(after)}` : ''}`);
    for (const l of last.logs) if (!String(l.message).startsWith('EVENT:')) lines.push(l.message);
    if (last.logs.length) after = last.logs[last.logs.length - 1].id;
    if (last.execution.finished) break;
    await sleep(3000);
  }
  return {
    executionId, status: last?.execution.status ?? 'UNKNOWN', finished: !!last?.execution.finished,
    failedPhase: last?.execution.failedPhase ?? null, failureInsight: last?.execution.failureInsight ?? null,
    url: last?.url ?? null, logTail: lines.slice(-60),
    ...(last?.execution.finished ? {} : { next: 'Still running. Call wait_for_deploy with this executionId.' }),
  };
}

const s = (description: string) => ({ type: 'string', description });
const n = (description: string) => ({ type: 'number', description });

export interface AssistantTool {
  name: string;
  title: string;
  description: string;
  properties: Record<string, unknown>;
  required?: string[];
  /** Changes something: in "ask first" mode the person approves it before it runs. */
  writes?: boolean;
  /** Asked about even in "just do it" mode: it runs any command inside the app. */
  alwaysAsk?: boolean;
  /** Says what it is about to do, for the approval card. */
  summary?: (a: Args) => string;
  run: (api: Api, a: Args) => Promise<unknown>;
}

export const ASSISTANT_TOOLS: AssistantTool[] = [
  { name: 'list_apps', title: 'List apps', description: 'Every app with its status, live URL and server.', properties: {},
    run: async (api) => (await apps(api)).map((a) => ({ name: a.name, status: a.status, url: urlOf(a), server: a.server?.name ?? null, branch: a.branch ?? null })) },
  { name: 'get_app', title: 'Get an app', description: 'One app\'s settings and status: repo, branch, port, release command, linked database, last deploy.',
    properties: { app: s('App name or id') }, required: ['app'],
    run: async (api, a) => {
      const found = await app(api, a.app);
      const d = await api.get<any>(`/deployments/${found.id}`);
      const x = d.deployment;
      return { name: x.name, status: x.status, url: urlOf(x), gitUrl: x.gitUrl, branch: x.branch, rootPath: x.rootPath, port: x.port, releaseCommand: x.releaseCommand, autoDeploy: x.autoDeploy, deployedAt: x.deployedAt, activeExecutionId: d.activeExecutionId, linkedDatabase: d.linkedDatabase?.name ?? null, lastFailure: d.failureInsight ?? null };
    } },
  { name: 'deploy_app', title: 'Deploy an app', writes: true, summary: (a) => `Deploy ${a.app}`,
    description: 'Deploy the latest commit of an app\'s branch and wait up to wait_seconds (default 120) for the result and the end of the log.',
    properties: { app: s('App name or id'), wait_seconds: n('0 to 300, default 120') }, required: ['app'],
    run: async (api, a) => {
      const found = await app(api, a.app);
      const { executionId } = await api.post<any>(`/deployments/${found.id}/redeploy`);
      return { app: found.name, ...(await waitFor(api, found.id, executionId, Math.min(Math.max(Number(a.wait_seconds ?? 120), 0), 300))) };
    } },
  { name: 'wait_for_deploy', title: 'Wait for a deploy', description: 'Keep following a deploy started earlier.',
    properties: { app: s('App name or id'), execution_id: s('The executionId a deploy returned'), wait_seconds: n('Up to 300, default 120') }, required: ['app', 'execution_id'],
    run: async (api, a) => { const found = await app(api, a.app); return { app: found.name, ...(await waitFor(api, found.id, String(a.execution_id), Math.min(Math.max(Number(a.wait_seconds ?? 120), 0), 300))) }; } },
  { name: 'get_logs', title: 'Read app logs', description: 'The running app\'s recent output, newest last.',
    properties: { app: s('App name or id'), lines: n('Up to 1000, default 150') }, required: ['app'],
    run: async (api, a) => { const found = await app(api, a.app); return { app: found.name, ...(await api.get<object>(`/deployments/${found.id}/logs?tail=${Math.min(Math.max(Number(a.lines ?? 150) || 150, 1), 1000)}`)) }; } },
  { name: 'restart_app', title: 'Restart an app', writes: true, summary: (a) => `Restart ${a.app}`, description: 'Restart the app\'s container without rebuilding.',
    properties: { app: s('App name or id') }, required: ['app'],
    run: async (api, a) => { const found = await app(api, a.app); await api.post(`/deployments/${found.id}/restart`); return { app: found.name, restarting: true }; } },
  { name: 'rollback_app', title: 'Roll back an app', writes: true, summary: (a) => `Roll ${a.app} back to its previous good version`,
    description: 'Put the previous good version back live. The database is not rolled back.',
    properties: { app: s('App name or id') }, required: ['app'],
    run: async (api, a) => { const found = await app(api, a.app); const r = await api.post<any>(`/deployments/${found.id}/rollback`); return { app: found.name, ...(await waitFor(api, found.id, r.executionId, 120)) }; } },
  { name: 'create_app', title: 'Create an app', writes: true, summary: (a) => `Create the app ${a.name} from ${a.repo}${a.database ? `, linked to ${a.database}` : ''}`,
    description: 'Create an app from a GitHub repository and start its first deploy. Pass database to link one so its address is set before the first build. Returns the executionId to follow with wait_for_deploy.',
    properties: { name: s('App name; its address is https://<name>.symplax.app'), repo: s('owner/repo or a GitHub URL'), server: s('Server name, needed with more than one'), branch: s('Default main'), port: n('Default 3000'), root_path: s('Folder of the app, for a monorepo'), release_command: s('Runs before each new version, e.g. a migration; its tool must be a dependency, not a devDependency'), database: s('Database name or id to link'), env: s('KEY=value per line') },
    required: ['name', 'repo'],
    run: async (api, a) => {
      const server = await oneServer(api, a.server);
      const database = a.database ? pick(await databases(api), a.database, 'database') : undefined;
      const { deployment } = await api.post<any>('/deployments', {
        name: a.name, gitUrl: repoUrl(String(a.repo)), serverId: server.id,
        ...(a.branch ? { branch: a.branch } : {}), ...(a.port ? { port: Number(a.port) } : {}), ...(a.root_path ? { rootPath: a.root_path } : {}),
        ...(a.release_command ? { releaseCommand: a.release_command } : {}), ...(a.env ? { envVars: parseEnv(String(a.env)) } : {}), ...(database ? { databaseId: database.id } : {}),
      });
      let executionId: string | null = null;
      for (let i = 0; i < 20 && !executionId; i++) { executionId = (await api.get<any>(`/deployments/${deployment.id}`)).activeExecutionId; if (!executionId) await sleep(1000); }
      return { app: deployment.name, server: server.name, database: database?.name ?? null, executionId };
    } },
  { name: 'list_env', title: 'List environment variables', description: 'An app\'s variables. Values show only to owners and admins, and secret-looking ones (keys, tokens, passwords, connection URLs) always show as "hidden".',
    properties: { app: s('App name or id') }, required: ['app'],
    run: async (api, a) => {
      const found = await app(api, a.app);
      const { envVars, masked } = await api.get<any>(`/deployments/${found.id}/env-vars`);
      return { app: found.name, valuesHidden: masked, envVars: Object.fromEntries(Object.entries(envVars as Record<string, string>).map(([k, v]) => [k, shown(k, v) === 'hidden' ? 'hidden' : v])) };
    } },
  { name: 'set_env', title: 'Set environment variables', writes: true, summary: (a) => `Set ${Object.keys(safeEnv(a.env)).join(', ') || 'variables'} on ${a.app}`,
    description: 'Add or change variables, keeping the rest. Applies on the next deploy.',
    properties: { app: s('App name or id'), env: s('KEY=value per line') }, required: ['app', 'env'],
    run: async (api, a) => editEnv(api, a.app, (v) => Object.assign(v, parseEnv(String(a.env)))) },
  { name: 'unset_env', title: 'Remove environment variables', writes: true, summary: (a) => `Remove ${(a.keys ?? []).join(', ')} from ${a.app}`,
    description: 'Remove variables by name. Applies on the next deploy.',
    properties: { app: s('App name or id'), keys: { type: 'array', items: { type: 'string' }, description: 'Variable names' } }, required: ['app', 'keys'],
    run: async (api, a) => editEnv(api, a.app, (v) => { for (const k of a.keys ?? []) delete v[k]; }) },
  { name: 'list_databases', title: 'List databases', description: 'Every database with engine, version, status and server.', properties: {},
    run: async (api) => (await databases(api)).map((d) => ({ name: d.name, engine: d.engine, version: d.version, status: d.status, server: d.server?.name ?? null })) },
  { name: 'create_database', title: 'Create a database', writes: true, summary: (a) => `Create a ${String(a.engine).toLowerCase()} database called ${a.name}`,
    description: 'Create a managed database on a server. Ready in about a minute.',
    properties: { name: s('Database name'), engine: { type: 'string', enum: ['POSTGRES', 'MYSQL', 'MARIADB', 'MONGODB', 'REDIS', 'VALKEY', 'CLICKHOUSE'], description: 'Engine' }, version: s('Engine version, optional'), server: s('Server name, needed with more than one') },
    required: ['name', 'engine'],
    run: async (api, a) => {
      const server = await oneServer(api, a.server);
      const { database } = await api.post<any>('/databases', { name: a.name, engine: String(a.engine).toUpperCase(), serverId: server.id, ...(a.version ? { version: String(a.version) } : {}) });
      return { name: database.name, status: database.status, server: server.name };
    } },
  { name: 'link_database', title: 'Link a database to an app', writes: true, summary: (a) => `Link ${a.database} to ${a.app}`,
    description: 'Set the app\'s connection variable (DATABASE_URL, MYSQL_URL, REDIS_URL...), with the internal address on the same server or the public one from another server. Refused across servers while the database\'s public access is off. Also the fix for an app holding an address it cannot reach. Applies on the next deploy.',
    properties: { database: s('Database name or id'), app: s('App name or id') }, required: ['database', 'app'],
    run: async (api, a) => { const db = pick(await databases(api), a.database, 'database'); const found = await app(api, a.app); return api.post(`/databases/${db.id}/link-app`, { deploymentId: found.id }); } },
  { name: 'list_cron_jobs', title: 'List cron jobs', description: 'An app\'s cron jobs, their schedule and recent runs with output.',
    properties: { app: s('App name or id') }, required: ['app'],
    run: async (api, a) => {
      const found = await app(api, a.app);
      const r = await api.get<any>(`/deployments/${found.id}/cron-jobs`);
      return { app: found.name, plan: r.plan, limit: r.limit, jobs: r.jobs.map((j: any) => ({ name: j.name, schedule: j.schedule, command: j.command, status: j.status, lastRunAt: j.lastRunAt, lastRunStatus: j.lastRunStatus, recentRuns: (j.runs ?? []).slice(0, 5).map((x: any) => ({ status: x.status, startedAt: x.startedAt, output: String(x.output ?? '').slice(-800) })) })) };
    } },
  { name: 'add_cron_job', title: 'Add a cron job', writes: true, alwaysAsk: true, summary: (a) => `Run "${a.command}" on ${a.app} at ${a.schedule}`,
    description: 'Run a command inside the app on a five-field cron schedule. Pro plan or higher.',
    properties: { app: s('App name or id'), schedule: s('e.g. */10 * * * *'), command: s('e.g. node jobs/sync.js'), name: s('A name for it') }, required: ['app', 'schedule', 'command'],
    run: async (api, a) => { const found = await app(api, a.app); return api.post(`/deployments/${found.id}/cron-jobs`, { name: a.name ?? String(a.command).split(/\s+/).slice(0, 3).join(' ').slice(0, 40), schedule: a.schedule, command: a.command }); } },
  { name: 'set_cron_job_paused', title: 'Pause or resume a cron job', writes: true, summary: (a) => `${a.paused ? 'Pause' : 'Resume'} the cron job ${a.job} on ${a.app}`,
    description: 'Pause a cron job, or resume one. Deleting is done in the dashboard.',
    properties: { app: s('App name or id'), job: s('Job name'), paused: { type: 'boolean', description: 'true to pause, false to resume' } }, required: ['app', 'job', 'paused'],
    run: async (api, a) => {
      const found = await app(api, a.app);
      const job: any = pick((await api.get<any>(`/deployments/${found.id}/cron-jobs`)).jobs, a.job, 'cron job');
      const want = a.paused ? 'paused' : 'active';
      if (job.status !== want) await api.post(`/deployments/${found.id}/cron-jobs/${job.id}/toggle`);
      return { app: found.name, job: job.name, status: want, changed: job.status !== want };
    } },
  { name: 'domain_status', title: 'Check a domain', description: 'The app\'s domain, where its DNS points, the record to create, and whether HTTPS works. alias is its www half (or root half), which redirects to it and has its own optional record.',
    properties: { app: s('App name or id') }, required: ['app'],
    run: async (api, a) => { const found = await app(api, a.app); return { app: found.name, ...(await api.get<object>(`/deployments/${found.id}/domain-status`)) }; } },
  { name: 'set_domain', title: 'Set a custom domain', writes: true, summary: (a) => `Use ${a.domain} for ${a.app}`,
    description: 'Use your own domain for an app. HTTPS follows once DNS points at the server. A root domain (example.com) also gets www.example.com redirecting to it, and the reverse.',
    properties: { app: s('App name or id'), domain: s('e.g. api.example.com'), www: { type: 'boolean', description: 'true (the default) to also answer on the www or root half and redirect it here, false to turn that off' } }, required: ['app', 'domain'],
    run: async (api, a) => {
      const found = await app(api, a.app);
      await api.patch(`/deployments/${found.id}`, { domain: String(a.domain).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, ''), ...(typeof a.www === 'boolean' ? { redirectWww: a.www } : {}) });
      return { app: found.name, ...(await api.get<object>(`/deployments/${found.id}/domain-status`)) };
    } },
  { name: 'clean_server', title: 'Clean up a server', writes: true, summary: (a) => `Clean up ${a.server ?? 'the server'}`,
    description: 'Free disk space on a server: removes unused Docker images, build cache and leftover stopped containers. Never touches running or stopped apps, databases, or any data. Takes up to three minutes.',
    properties: { server: s('Server name or id, needed with more than one') },
    run: async (api, a) => {
      const found = await oneServer(api, a.server);
      const r = await api.post<any>(`/servers/${found.id}/docker-prune`, {}, 200_000);
      return { server: found.name, result: r?.message ?? 'Cleanup complete' };
    } },
  { name: 'read_docs', title: 'Read the docs', description: 'Symplax\'s documentation, for how anything in Symplax works: pricing, imports, backups, teams, the CLI, limits. With no page, the list of every page and what it covers; then read one by its path, e.g. import/railway.',
    properties: { page: s('Page path from the list, e.g. apps/domains. Leave out for the list.') },
    run: async (_api, a) => readDocs(a.page) },
  { name: 'list_servers', title: 'List servers', description: 'Every server with status and IP. get_server has one server\'s details.', properties: {},
    run: async (api) => (await servers(api)).map((x) => ({ name: x.name, status: x.status, ip: x.ipAddress })) },
  { name: 'get_server', title: 'Get a server', description: 'One server: OS, size, latest CPU/memory/disk readings, its apps and databases, and for a server bought through Symplax its monthly bandwidth allowance and use.',
    properties: { server: s('Server name or id') }, required: ['server'],
    run: async (api, a) => {
      const found = pick(await servers(api), a.server, 'server');
      const { server: x } = await api.get<any>(`/servers/${found.id}`);
      const m = x.metrics?.[0];
      const gb = (b: number) => Math.round((b / 1e9) * 10) / 10;
      return {
        name: x.name, status: x.status, ip: x.ipAddress, os: x.os, agentVersion: x.agentVersion, boughtThroughSymplax: !!x.isProvisioned,
        size: { cpuCores: x.cpuCores, memoryMb: x.memoryMb, diskGb: x.diskGb },
        latestReading: m ? { at: m.timestamp, cpuPercent: m.cpuUsage, memoryPercent: m.memoryUsage, diskPercent: m.diskUsage } : null,
        bandwidth: x.traffic ? { includedPerMonthGb: gb(x.traffic.includedBytes), outgoingThisMonthGb: gb(x.traffic.outgoingBytes), incomingThisMonthGb: gb(x.traffic.ingoingBytes), note: 'Only outgoing traffic counts toward the allowance.' }
          : x.isProvisioned ? null : 'Set by the provider hosting this connected server, not known to Symplax.',
        apps: (x.deployments ?? []).map((d: any) => ({ name: d.name, status: d.status })),
        databases: await databases(api).then((all) => all.filter((d) => d.server?.id === found.id).map((d) => ({ name: d.name, engine: d.engine, status: d.status }))).catch(() => 'not shown'),
      };
    } },
];

const DOCS = 'https://docs.symplax.com';

/** Straight from docs.symplax.com, never through the API: anyone may read the docs. Only page paths, so nothing else can be fetched. */
async function readDocs(page: unknown) {
  const path = String(page ?? '').trim().replace(/^https:\/\/docs\.symplax\.com\//, '').replace(/^\/+|\.md$|\/+$/g, '');
  if (path && !/^[a-z0-9-]+(\/[a-z0-9-]+)*$/.test(path)) throw new ToolError(`"${page}" is not a docs page. Call read_docs with no page for the list.`);
  const res = await fetch(`${DOCS}/${path ? `${path}.md` : 'llms.txt'}`, { signal: AbortSignal.timeout(15_000) });
  if (res.status === 404) throw new ToolError(`There is no docs page "${path}". Call read_docs with no page for the list.`);
  if (!res.ok) throw new ToolError(`The docs did not load (${res.status}). Point the user to ${DOCS}.`);
  // Every page opens with a note telling assistants where the index is; this tool already says so.
  const text = (await res.text()).replace(/^(>.*\n)+\n?/, '').replaceAll(`${DOCS}/`, '').replace(/\.md\)/g, ')');
  return { url: `${DOCS}/${path}`, content: text.length > 20_000 ? `${text.slice(0, 20_000)}\n...(cut short)` : text };
}

function safeEnv(text: unknown): Record<string, string> { try { return parseEnv(String(text ?? '')); } catch { return {}; } }

async function editEnv(api: Api, appName: unknown, edit: (v: Record<string, string>) => void) {
  const found = await app(api, appName);
  const { envVars } = await api.get<any>(`/deployments/${found.id}/env-vars`);
  const next = { ...envVars };
  edit(next);
  await api.patch(`/deployments/${found.id}`, { envVars: next });
  return { app: found.name, variables: Object.keys(next).sort(), applies: 'on the next deploy' };
}

/** The tool list as the API takes it. Stable order and content, so it caches. */
export const ANTHROPIC_TOOLS: Anthropic.Tool[] = ASSISTANT_TOOLS.map((t) => ({
  name: t.name,
  description: t.description,
  input_schema: { type: 'object', properties: t.properties, ...(t.required ? { required: t.required } : {}) } as Anthropic.Tool.InputSchema,
  eager_input_streaming: true,
}));

/**
 * With eager input streaming the API no longer validates tool input, and the SDK's
 * tolerant parser can hand back a truncated object. Check what the schema promises
 * before running anything.
 */
export function invalidInput(tool: AssistantTool, input: unknown): string | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'input is not an object';
  const a = input as Args;
  for (const k of tool.required ?? []) if (a[k] === undefined || a[k] === null || a[k] === '') return `missing ${k}`;
  for (const [k, spec] of Object.entries(tool.properties) as [string, any][]) {
    if (a[k] === undefined) continue;
    const t = spec.type === 'array' ? (Array.isArray(a[k]) ? 'array' : typeof a[k]) : typeof a[k];
    if (t !== spec.type) return `${k} should be a ${spec.type}`;
    if (spec.enum && !spec.enum.includes(a[k])) return `${k} must be one of ${spec.enum.join(', ')}`;
  }
  return null;
}

// ── previews ─────────────────────────────────────────────────────────────────

/**
 * What a change will actually do, read from the real state before the person is
 * asked. "Deploy shop" was not enough to decide on: a deploy that runs a migration
 * and one that does not looked the same, and a variable change hid its values.
 * Nothing here is guessed: the commit comes from GitHub, the release command and
 * variables from the app, the rollback target from its history.
 */
export interface Preview {
  title: string;
  rows: [string, string][];
  diff?: { op: '+' | '~' | '-'; key: string; from?: string; to?: string }[];
  warning?: string;
  note?: string;
}

/** Values whose name says they are secret are never shown, even to someone who may read them. */
const SECRETISH = /(SECRET|TOKEN|PASSWORD|PASSWD|PASS|PRIVATE|KEY|CREDENTIAL|AUTH|DSN|_URL$|DATABASE_URL|CONNECTION)/i;
const MASK = '•'.repeat(8);
const shown = (key: string, v: string | undefined) => (v === undefined ? undefined : v === MASK || SECRETISH.test(key) ? 'hidden' : v.length > 60 ? `${v.slice(0, 57)}...` : v);
const short = (sha?: string | null) => (sha ? sha.slice(0, 7) : null);

export async function previewFor(ctx: ToolContext, name: string, input: Args): Promise<Preview | null> {
  const api = new LoopbackApi(ctx);
  try {
    switch (name) {
      case 'deploy_app': {
        const found = await app(api, input.app);
        const [d, c] = await Promise.all([api.get<any>(`/deployments/${found.id}`), api.get<any>(`/deployments/${found.id}/next-commit`).catch(() => null)]);
        const release: string | null = d.deployment.releaseCommand || null;
        const rows: [string, string][] = [];
        if (c?.next) rows.push(['Code', `${short(c.next.sha)} "${c.next.message}" (${c.branch})`]);
        else rows.push(['Code', `latest commit on ${d.deployment.branch || 'main'}`]);
        if (c?.next && c.liveSha && c.next.sha === c.liveSha) rows.push(['Live now', 'the same commit, so this rebuilds what is already running']);
        else if (c?.liveSha) rows.push(['Live now', short(c.liveSha)!]);
        rows.push(['Runs', release ?? 'no release command']);
        return {
          title: `Deploy ${found.name}`,
          rows,
          ...(release ? { warning: 'The release command can change your database. Rolling the app back later will not undo that.' } : {}),
          note: 'The current version keeps serving until the new one passes its health check.',
        };
      }
      case 'rollback_app': {
        const found = await app(api, input.app);
        const d = await api.get<any>(`/deployments/${found.id}`);
        const good = (d.history ?? []).filter((h: any) => h.isSuccessful);
        const live = good[0];
        const target = good.find((h: any) => h.imageUri !== live?.imageUri);
        if (!target) return { title: `Roll back ${found.name}`, rows: [['To', 'nothing: there is no earlier good version']], warning: 'This will fail: there is no earlier version to go back to.' };
        const label = (h: any) => `${short(h.commitSha) ?? 'unknown'}${h.commitMessage ? ` "${h.commitMessage}"` : ''}`;
        return {
          title: `Roll back ${found.name}`,
          rows: [['From', `${label(live)} (live now)`], ['To', `${label(target)}, ${new Date(target.createdAt).toLocaleDateString()}`]],
          warning: 'Database changes made since then stay as they are.',
        };
      }
      case 'set_env': case 'unset_env': {
        const found = await app(api, input.app);
        const { envVars } = await api.get<any>(`/deployments/${found.id}/env-vars`);
        const before = envVars as Record<string, string>;
        const diff: Preview['diff'] = [];
        if (name === 'set_env') {
          for (const [k, v] of Object.entries(safeEnv(input.env))) {
            if (!(k in before)) diff.push({ op: '+', key: k, to: shown(k, v) });
            else if (before[k] !== v) diff.push({ op: '~', key: k, from: shown(k, before[k]), to: shown(k, v) });
          }
        } else {
          for (const k of (input.keys ?? []) as string[]) if (k in before) diff.push({ op: '-', key: k, from: shown(k, before[k]) });
        }
        return {
          title: `${name === 'set_env' ? 'Change' : 'Remove'} variables on ${found.name}`,
          rows: [],
          diff,
          note: diff.length ? 'Applies on the next deploy.' : 'Nothing would change: the values are already like this.',
        };
      }
      case 'restart_app': {
        const found = await app(api, input.app);
        return { title: `Restart ${found.name}`, rows: [['What happens', 'The running container restarts with the same code. It is unavailable for a few seconds.']] };
      }
      case 'create_app': {
        const rows: [string, string][] = [['Repository', String(input.repo)], ['Branch', input.branch || 'main']];
        if (input.server) rows.push(['Server', String(input.server)]);
        if (input.database) rows.push(['Database', `${input.database}, linked before the first build`]);
        if (input.release_command) rows.push(['Runs', String(input.release_command)]);
        const env = Object.keys(safeEnv(input.env));
        if (env.length) rows.push(['Variables', env.join(', ')]);
        return { title: `Create ${input.name}`, rows, note: `Its address will be https://${String(input.name).toLowerCase()}.symplax.app. The first deploy starts at once.` };
      }
      case 'create_database':
        return { title: `Create the database ${input.name}`, rows: [['Engine', `${String(input.engine).toLowerCase()}${input.version ? ` ${input.version}` : ''}`], ...(input.server ? [['Server', String(input.server)] as [string, string]] : [])], note: 'Ready in about a minute. It starts empty.' };
      case 'link_database': {
        const db = pick(await databases(api), input.database, 'database');
        const found = await app(api, input.app);
        const key = ({ REDIS: 'REDIS_URL', VALKEY: 'REDIS_URL', MYSQL: 'MYSQL_URL', MARIADB: 'MYSQL_URL', MONGODB: 'MONGODB_URL', CLICKHOUSE: 'CLICKHOUSE_URL', RABBITMQ: 'AMQP_URL' } as Record<string, string>)[db.engine] ?? 'DATABASE_URL';
        const { envVars } = await api.get<any>(`/deployments/${found.id}/env-vars`);
        const exists = key in (envVars ?? {});
        return {
          title: `Link ${db.name} to ${found.name}`,
          rows: [],
          diff: [{ op: exists ? '~' : '+', key, from: exists ? 'hidden' : undefined, to: 'hidden' }],
          ...(exists ? { warning: `${found.name} already has ${key}. Its value is replaced, so the app stops using whatever it pointed at before.` } : {}),
          note: 'Applies on the next deploy.',
        };
      }
      case 'add_cron_job':
        return { title: `Add a cron job to ${input.app}`, rows: [['Runs', String(input.command)], ['When', String(input.schedule)]], note: 'It runs inside the app, with its variables.' };
      case 'set_cron_job_paused':
        return { title: `${input.paused ? 'Pause' : 'Resume'} the cron job ${input.job}`, rows: [['App', String(input.app)]] };
      case 'clean_server': {
        const found = await oneServer(api, input.server);
        const st = await api.post<any>(`/servers/${found.id}/docker-stats`).catch(() => null);
        const rows: [string, string][] = [];
        if (st?.disk?.used) rows.push(['Disk', `${st.disk.used} of ${st.disk.size} used (${st.disk.pct})`]);
        const free = (['images', 'build cache'] as const).map((k) => st?.docker?.[k]?.reclaimable && !/^0(\.0)?\s*B$/i.test(st.docker[k].reclaimable) ? `${st.docker[k].reclaimable} of ${k}` : null).filter(Boolean);
        rows.push(['Frees', free.length ? `up to ${free.join(', ')}` : 'little or nothing: there is not much to clear']);
        return { title: `Clean up ${found.name}`, rows, note: 'Removes unused images, build cache and leftover containers. Apps, databases and their data are not touched, running or stopped.' };
      }
      case 'set_domain': {
        const found = await app(api, input.app);
        return { title: `Use ${input.domain} for ${found.name}`, rows: [['Now', found.domain || found.subdomain || 'its symplax.app address']], note: `HTTPS is set up once the domain\'s DNS points at the server. The symplax.app address keeps working.${input.www === false ? ' No www redirect.' : ' A root domain also gets its www half, redirecting to it.'}` };
      }
      default:
        return null;
    }
  } catch {
    return null;
  }
}

export async function runTool(ctx: ToolContext, name: string, input: Args): Promise<{ ok: boolean; result: string }> {
  const tool = ASSISTANT_TOOLS.find((t) => t.name === name);
  if (!tool) return { ok: false, result: `Unknown tool ${name}.` };
  const bad = invalidInput(tool, input);
  if (bad) return { ok: false, result: `Invalid input: ${bad}.` };
  try {
    const out = await tool.run(new LoopbackApi(ctx), input);
    const text = JSON.stringify(out, null, 1);
    return { ok: true, result: text.length > 24_000 ? text.slice(0, 24_000) + '\n...(cut short)' : text };
  } catch (err) {
    return { ok: false, result: err instanceof Error ? err.message : String(err) };
  }
}
