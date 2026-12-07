import { createInterface } from 'node:readline';
import { Api, CliError } from './api.js';
import { pick, type App, type Database, type Server } from './resolve.js';
import { parseDotenv } from './commands/env.js';
import { repoUrl } from './commands/create.js';

/**
 * `symplax mcp`: Symplax as tools for an AI assistant (Claude Code, Cursor, Codex...).
 *
 * The Model Context Protocol over stdio: one JSON-RPC message per line in, one per
 * line out. Written by hand rather than with the SDK, because the part a server
 * needs is small (initialize, tools/list, tools/call) and the CLI stays at two
 * dependencies.
 *
 * Every tool is one or two API calls made with the same key as the CLI, so a tool
 * can only do what that key's scopes allow; a missing scope comes back as a tool
 * error that says which. Nothing here may write to stdout except protocol messages.
 */

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];

type Args = Record<string, any>;
interface Tool {
  name: string;
  title: string;
  description: string;
  input: Record<string, { type: string; description: string; items?: { type: string }; enum?: string[] }>;
  required?: string[];
  /** Changes something. Clients use this to ask before running it. */
  writes?: boolean;
  destructive?: boolean;
  run: (api: Api, args: Args) => Promise<unknown>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const app = async (api: Api, name: string) => pick((await api.get<{ deployments: App[] }>('/deployments')).deployments, String(name ?? ''), 'app');
const urlOf = (a: { domain?: string | null; subdomain?: string | null }) => (a.domain || a.subdomain ? `https://${a.domain || a.subdomain}` : null);
const brief = (a: App) => ({ id: a.id, name: a.name, status: a.status, url: urlOf(a), server: a.server?.name ?? null, branch: a.branch ?? null });

interface Execution { execution: { status: string; finished: boolean; failedPhase: string | null; failureInsight?: unknown }; logs: { id: string; message: string }[]; url: string | null }

/** Poll one deploy until it ends or the time runs out; return status and the lines seen. */
async function waitFor(api: Api, appId: string, executionId: string, seconds: number) {
  const deadline = Date.now() + seconds * 1000;
  let after = '';
  const lines: string[] = [];
  let last: Execution | null = null;
  while (Date.now() < deadline) {
    last = await api.get<Execution>(`/deployments/${appId}/executions/${executionId}${after ? `?after=${encodeURIComponent(after)}` : ''}`);
    for (const l of last.logs) if (!l.message.startsWith('EVENT:')) lines.push(l.message);
    if (last.logs.length) after = last.logs[last.logs.length - 1].id;
    if (last.execution.finished) break;
    await sleep(3000);
  }
  return {
    executionId,
    status: last?.execution.status ?? 'UNKNOWN',
    finished: !!last?.execution.finished,
    failedPhase: last?.execution.failedPhase ?? null,
    failureInsight: last?.execution.failureInsight ?? null,
    url: last?.url ?? null,
    // The end of the log is where a failure explains itself; the whole build is noise here.
    logTail: lines.slice(-60),
    ...(last?.execution.finished ? {} : { next: 'Still running. Call wait_for_deploy again with this executionId.' }),
  };
}

const TOOLS: Tool[] = [
  {
    name: 'list_apps', title: 'List apps', description: 'Every app in the workspace with its status, live URL and server.',
    input: {}, run: async (api) => (await api.get<{ deployments: App[] }>('/deployments')).deployments.map(brief),
  },
  {
    name: 'get_app', title: 'Get an app', description: 'One app\'s settings and status: branch, port, release command, linked database, last deploy.',
    input: { app: { type: 'string', description: 'App name or id' } }, required: ['app'],
    run: async (api, a) => {
      const found = await app(api, a.app);
      const d = await api.get<{ deployment: any; activeExecutionId: string | null; linkedDatabase?: any }>(`/deployments/${found.id}`);
      const x = d.deployment;
      return { ...brief(found), gitUrl: x.gitUrl, rootPath: x.rootPath, port: x.port, releaseCommand: x.releaseCommand, healthCheckPath: x.healthCheckPath, autoDeploy: x.autoDeploy, deployedAt: x.deployedAt, activeExecutionId: d.activeExecutionId, linkedDatabase: d.linkedDatabase?.name ?? null };
    },
  },
  {
    name: 'deploy_app', title: 'Deploy an app', writes: true,
    description: 'Deploy the latest commit of an app\'s branch. Waits up to wait_seconds (default 120) and returns the status and the end of the log; if it is still running, call wait_for_deploy.',
    input: { app: { type: 'string', description: 'App name or id' }, wait_seconds: { type: 'number', description: 'How long to wait for the result, 0 to 600. Default 120.' } }, required: ['app'],
    run: async (api, a) => {
      const found = await app(api, a.app);
      const { executionId } = await api.post<{ executionId: string }>(`/deployments/${found.id}/redeploy`);
      return { app: found.name, ...(await waitFor(api, found.id, executionId, Math.min(Math.max(Number(a.wait_seconds ?? 120), 0), 600))) };
    },
  },
  {
    name: 'wait_for_deploy', title: 'Wait for a deploy', description: 'Keep following a deploy started earlier, until it finishes or wait_seconds passes.',
    input: { app: { type: 'string', description: 'App name or id' }, execution_id: { type: 'string', description: 'The executionId a deploy returned' }, wait_seconds: { type: 'number', description: 'How long to wait, up to 600. Default 120.' } },
    required: ['app', 'execution_id'],
    run: async (api, a) => {
      const found = await app(api, a.app);
      return { app: found.name, ...(await waitFor(api, found.id, String(a.execution_id), Math.min(Math.max(Number(a.wait_seconds ?? 120), 0), 600))) };
    },
  },
  {
    name: 'get_logs', title: 'Read app logs', description: 'The running app\'s recent output (stdout and stderr), newest last.',
    input: { app: { type: 'string', description: 'App name or id' }, lines: { type: 'number', description: 'How many lines, up to 2000. Default 200.' } }, required: ['app'],
    run: async (api, a) => {
      const found = await app(api, a.app);
      const tail = Math.min(Math.max(Number(a.lines ?? 200) || 200, 1), 2000);
      return { app: found.name, ...(await api.get<{ lines: string[] }>(`/deployments/${found.id}/logs?tail=${tail}`)) };
    },
  },
  {
    name: 'restart_app', title: 'Restart an app', writes: true, description: 'Restart the app\'s container without rebuilding.',
    input: { app: { type: 'string', description: 'App name or id' } }, required: ['app'],
    run: async (api, a) => { const found = await app(api, a.app); await api.post(`/deployments/${found.id}/restart`); return { app: found.name, restarting: true }; },
  },
  {
    name: 'rollback_app', title: 'Roll back an app', writes: true, destructive: true,
    description: 'Put the previous good version of an app back live. The database is not rolled back.',
    input: { app: { type: 'string', description: 'App name or id' } }, required: ['app'],
    run: async (api, a) => {
      const found = await app(api, a.app);
      const r = await api.post<{ executionId: string }>(`/deployments/${found.id}/rollback`);
      return { app: found.name, ...(await waitFor(api, found.id, r.executionId, 120)) };
    },
  },
  {
    name: 'create_app', title: 'Create an app', writes: true,
    description: 'Create an app from a GitHub repository and start its first deploy. Pass database to link one, so DATABASE_URL (or MYSQL_URL, REDIS_URL...) is set before the first build. Returns at once with the executionId; follow it with wait_for_deploy.',
    input: {
      name: { type: 'string', description: 'App name; its free address is https://<name>.symplax.app' },
      repo: { type: 'string', description: 'owner/repo or a GitHub URL' },
      server: { type: 'string', description: 'Server name or id. Needed when there is more than one.' },
      branch: { type: 'string', description: 'Default main' },
      port: { type: 'number', description: 'Port the app listens on. Default 3000.' },
      root_path: { type: 'string', description: 'Folder the app is in, for a monorepo' },
      release_command: { type: 'string', description: 'Runs before each new version starts, e.g. a migration. It runs in the final image, so its tool must be a dependency, not a devDependency.' },
      database: { type: 'string', description: 'Database name or id to link' },
      env: { type: 'string', description: 'Environment variables in .env format (KEY=value per line)' },
    },
    required: ['name', 'repo'],
    run: async (api, a) => {
      const { servers } = await api.get<{ servers: Server[] }>('/servers');
      const server = a.server ? pick(servers, a.server, 'server') : servers.length === 1 ? servers[0] : null;
      if (!server) throw new CliError(servers.length ? `More than one server. Pass server, one of: ${servers.map((s) => s.name).join(', ')}.` : 'There are no servers in this workspace.');
      const database = a.database ? pick((await api.get<{ databases: Database[] }>('/databases')).databases, a.database, 'database') : undefined;
      const { deployment } = await api.post<{ deployment: App }>('/deployments', {
        name: a.name, gitUrl: repoUrl(String(a.repo)), serverId: server.id,
        ...(a.branch ? { branch: a.branch } : {}), ...(a.port ? { port: Number(a.port) } : {}),
        ...(a.root_path ? { rootPath: a.root_path } : {}), ...(a.release_command ? { releaseCommand: a.release_command } : {}),
        ...(a.env ? { envVars: parseDotenv(String(a.env), 'env') } : {}), ...(database ? { databaseId: database.id } : {}),
      });
      let executionId: string | null = null;
      for (let i = 0; i < 20 && !executionId; i++) {
        executionId = (await api.get<{ activeExecutionId: string | null }>(`/deployments/${deployment.id}`)).activeExecutionId;
        if (!executionId) await sleep(1000);
      }
      return { app: deployment.name ?? a.name, id: deployment.id, server: server.name, database: database?.name ?? null, executionId, next: executionId ? 'Call wait_for_deploy with this executionId to follow the first deploy.' : 'The first deploy is queued.' };
    },
  },
  {
    name: 'list_env', title: 'List environment variables', description: 'An app\'s variables. Values are shown only if the login has the secrets:read scope; otherwise they read "hidden".',
    input: { app: { type: 'string', description: 'App name or id' } }, required: ['app'],
    run: async (api, a) => {
      const found = await app(api, a.app);
      const { envVars, masked } = await api.get<{ envVars: Record<string, string>; masked: boolean }>(`/deployments/${found.id}/env-vars`);
      return { app: found.name, valuesHidden: masked, envVars: Object.fromEntries(Object.entries(envVars).map(([k, v]) => [k, v === '•'.repeat(8) ? 'hidden' : v])) };
    },
  },
  {
    name: 'set_env', title: 'Set environment variables', writes: true,
    description: 'Add or change variables, keeping the rest. Applies on the next deploy.',
    input: { app: { type: 'string', description: 'App name or id' }, env: { type: 'string', description: 'KEY=value per line, .env format' } }, required: ['app', 'env'],
    run: async (api, a) => editEnv(api, a.app, (v) => Object.assign(v, parseDotenv(String(a.env), 'env'))),
  },
  {
    name: 'unset_env', title: 'Remove environment variables', writes: true, destructive: true,
    description: 'Remove variables by name. Applies on the next deploy.',
    input: { app: { type: 'string', description: 'App name or id' }, keys: { type: 'array', items: { type: 'string' }, description: 'Variable names' } }, required: ['app', 'keys'],
    run: async (api, a) => editEnv(api, a.app, (v) => { for (const k of a.keys ?? []) delete v[k]; }),
  },
  {
    name: 'list_databases', title: 'List databases', description: 'Every database with engine, version, status and server.',
    input: {}, run: async (api) => (await api.get<{ databases: Database[] }>('/databases')).databases.map((d) => ({ id: d.id, name: d.name, engine: d.engine, version: d.version, status: d.status, server: d.server?.name ?? null })),
  },
  {
    name: 'create_database', title: 'Create a database', writes: true,
    description: 'Create a managed database on a server. Ready in about a minute; pass it to create_app or link_database.',
    input: {
      name: { type: 'string', description: 'Database name' },
      engine: { type: 'string', description: 'Engine', enum: ['POSTGRES', 'MYSQL', 'MARIADB', 'MONGODB', 'REDIS', 'VALKEY', 'CLICKHOUSE'] },
      version: { type: 'string', description: 'Engine version, e.g. 17. Optional.' },
      server: { type: 'string', description: 'Server name or id. Needed when there is more than one.' },
    },
    required: ['name', 'engine'],
    run: async (api, a) => {
      const { servers } = await api.get<{ servers: Server[] }>('/servers');
      const server = a.server ? pick(servers, a.server, 'server') : servers.length === 1 ? servers[0] : null;
      if (!server) throw new CliError(`More than one server. Pass server, one of: ${servers.map((s) => s.name).join(', ')}.`);
      const { database } = await api.post<{ database: Database }>('/databases', { name: a.name, engine: String(a.engine).toUpperCase(), serverId: server.id, ...(a.version ? { version: String(a.version) } : {}) });
      return { id: database.id, name: database.name ?? a.name, status: database.status ?? 'provisioning', server: server.name };
    },
  },
  {
    name: 'link_database', title: 'Link a database to an app', writes: true,
    description: 'Set the app\'s connection variable (DATABASE_URL for Postgres, MYSQL_URL, MONGODB_URL, REDIS_URL...). Applies on the next deploy.',
    input: { database: { type: 'string', description: 'Database name or id' }, app: { type: 'string', description: 'App name or id' } }, required: ['database', 'app'],
    run: async (api, a) => {
      const db = pick((await api.get<{ databases: Database[] }>('/databases')).databases, a.database, 'database');
      const found = await app(api, a.app);
      return api.post(`/databases/${db.id}/link-app`, { deploymentId: found.id });
    },
  },
  {
    name: 'list_cron_jobs', title: 'List cron jobs', description: 'An app\'s cron jobs with schedule, status and their recent runs with output.',
    input: { app: { type: 'string', description: 'App name or id' } }, required: ['app'],
    run: async (api, a) => {
      const found = await app(api, a.app);
      const r = await api.get<{ jobs: any[]; plan: string; limit: number }>(`/deployments/${found.id}/cron-jobs`);
      return { app: found.name, plan: r.plan, limit: r.limit, jobs: r.jobs.map((j) => ({ id: j.id, name: j.name, schedule: j.schedule, command: j.command, status: j.status, lastRunAt: j.lastRunAt, lastRunStatus: j.lastRunStatus, recentRuns: (j.runs ?? []).slice(0, 5).map((x: any) => ({ status: x.status, startedAt: x.startedAt, output: (x.output ?? '').slice(-1000) })) })) };
    },
  },
  {
    name: 'add_cron_job', title: 'Add a cron job', writes: true,
    description: 'Run a command inside the app on a schedule (five-field cron). Needs the Pro plan or higher.',
    input: { app: { type: 'string', description: 'App name or id' }, schedule: { type: 'string', description: 'e.g. */10 * * * *' }, command: { type: 'string', description: 'e.g. node jobs/sync.js' }, name: { type: 'string', description: 'A name for it' } },
    required: ['app', 'schedule', 'command'],
    run: async (api, a) => {
      const found = await app(api, a.app);
      return api.post(`/deployments/${found.id}/cron-jobs`, { name: a.name ?? String(a.command).split(/\s+/).slice(0, 3).join(' ').slice(0, 40), schedule: a.schedule, command: a.command });
    },
  },
  {
    name: 'set_cron_job_paused', title: 'Pause or resume a cron job', writes: true,
    description: 'Pause a cron job, or resume a paused one. Deleting is done in the dashboard.',
    input: { app: { type: 'string', description: 'App name or id' }, job: { type: 'string', description: 'Job name or id' }, paused: { type: 'boolean', description: 'true to pause, false to resume' } },
    required: ['app', 'job', 'paused'],
    run: async (api, a) => {
      const found = await app(api, a.app);
      const job = pick((await api.get<{ jobs: any[] }>(`/deployments/${found.id}/cron-jobs`)).jobs, a.job, 'cron job');
      const want = a.paused ? 'paused' : 'active';
      if (job.status !== want) await api.post(`/deployments/${found.id}/cron-jobs/${job.id}/toggle`);
      return { app: found.name, job: job.name, status: want, changed: job.status !== want };
    },
  },
  {
    name: 'domain_status', title: 'Check a domain', description: 'The app\'s domain, where its DNS points now, the record to create, and whether HTTPS works. alias is its www half (or root half), which redirects to it and has its own optional record.',
    input: { app: { type: 'string', description: 'App name or id' } }, required: ['app'],
    run: async (api, a) => { const found = await app(api, a.app); return { app: found.name, ...(await api.get<object>(`/deployments/${found.id}/domain-status`)) }; },
  },
  {
    name: 'set_domain', title: 'Set a custom domain', writes: true,
    description: 'Use your own domain for an app. HTTPS is set up once its DNS points at the server; domain_status says which record to create. A root domain (example.com) also gets www.example.com redirecting to it, and the reverse.',
    input: { app: { type: 'string', description: 'App name or id' }, domain: { type: 'string', description: 'e.g. api.example.com' }, www: { type: 'boolean', description: 'true (the default) to also answer on the www or root half and redirect it here, false to turn that off' } }, required: ['app', 'domain'],
    run: async (api, a) => {
      const found = await app(api, a.app);
      const host = String(a.domain).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
      await api.patch(`/deployments/${found.id}`, { domain: host, ...(typeof a.www === 'boolean' ? { redirectWww: a.www } : {}) });
      return { app: found.name, ...(await api.get<object>(`/deployments/${found.id}/domain-status`)) };
    },
  },
  {
    name: 'list_servers', title: 'List servers', description: 'Every server with status and IP address. Use get_server for one server\'s readings, apps and bandwidth.',
    input: {}, run: async (api) => (await api.get<{ servers: Server[] }>('/servers')).servers.map((s) => ({ id: s.id, name: s.name, status: s.status, ip: s.ipAddress })),
  },
  {
    name: 'get_server', title: 'Get a server',
    description: 'One server in detail: OS, size, the latest CPU, memory and disk readings, the apps and databases on it, and, for a server bought through Symplax, its monthly bandwidth allowance and how much is used.',
    input: { server: { type: 'string', description: 'Server name or id' } }, required: ['server'],
    run: async (api, a) => {
      const found = pick((await api.get<{ servers: Server[] }>('/servers')).servers, a.server, 'server');
      const { server: s } = await api.get<{ server: any }>(`/servers/${found.id}`);
      const m = s.metrics?.[0];
      const gb = (b: number) => Math.round((b / 1e9) * 10) / 10;
      return {
        name: s.name, status: s.status, ip: s.ipAddress, os: s.os ?? null, agentVersion: s.agentVersion ?? null, lastSeen: s.lastSeen ?? null,
        boughtThroughSymplax: !!s.isProvisioned,
        size: { cpuCores: s.cpuCores ?? null, memoryMb: s.memoryMb ?? null, diskGb: s.diskGb ?? null },
        latestReading: m ? { at: m.timestamp, cpuPercent: m.cpuUsage, memoryPercent: m.memoryUsage, diskPercent: m.diskUsage } : null,
        bandwidth: s.traffic
          ? { includedPerMonthGb: gb(s.traffic.includedBytes), outgoingThisMonthGb: gb(s.traffic.outgoingBytes), incomingThisMonthGb: gb(s.traffic.ingoingBytes), note: 'Only outgoing traffic counts toward the allowance.' }
          : (s.isProvisioned ? null : 'Not known to Symplax: this server was connected, so its bandwidth is set by the provider hosting it.'),
        apps: (s.deployments ?? []).map((d: any) => ({ name: d.name, status: d.status })),
        databases: await api.get<{ databases: Database[] }>('/databases')
          .then((r) => r.databases.filter((d) => d.server?.id === found.id).map((d) => ({ name: d.name, engine: d.engine, status: d.status })))
          .catch((e) => `Not shown: ${e instanceof Error ? e.message : e}`),
      };
    },
  },
  {
    name: 'preview_change', title: 'Preview a change',
    description: 'What a change would do, before making it: the commit a deploy ships and the command it runs, a before and after for variables (secrets hidden), the version a rollback goes back to. Call it with the change tool\'s name and the same arguments, and show the result to the user before you make the change. Changes nothing.',
    input: { tool: { type: 'string', description: 'The change tool, e.g. deploy_app, set_env, rollback_app' }, arguments: { type: 'object', description: 'The same arguments you would pass to that tool' } as any },
    required: ['tool'],
    run: async (api, a) => {
      const r = await api.post<{ preview: Preview | null; note?: string }>('/assistant/preview', { name: a.tool, input: a.arguments ?? {} });
      return r.preview ? renderPreview(r.preview) : (r.note ?? 'No preview available for this change.');
    },
  },
  {
    name: 'whoami', title: 'Who am I', description: 'The account, workspace and scopes this login has. Call it when a tool says a scope is missing.',
    input: {}, run: async (api) => api.get('/me'),
  },
];

interface Preview { title: string; rows: [string, string][]; diff?: { op: '+' | '~' | '-'; key: string; from?: string; to?: string }[]; warning?: string; note?: string }

/** The preview as the person should read it in the assistant's chat. */
function renderPreview(p: Preview): string {
  const lines = [p.title];
  for (const [k, v] of p.rows) lines.push(`  ${k}: ${v}`);
  for (const d of p.diff ?? []) lines.push(d.op === '+' ? `  + ${d.key} = ${d.to}` : d.op === '-' ? `  - ${d.key} (was ${d.from})` : `  ~ ${d.key}: ${d.from} -> ${d.to}`);
  if (p.warning) lines.push(`  Warning: ${p.warning}`);
  if (p.note) lines.push(`  ${p.note}`);
  return lines.join('\n');
}

/** The API takes the whole map; hidden values sent back as they came are kept. */
async function editEnv(api: Api, appName: string, edit: (v: Record<string, string>) => void) {
  const found = await app(api, appName);
  const { envVars } = await api.get<{ envVars: Record<string, string> }>(`/deployments/${found.id}/env-vars`);
  const next = { ...envVars };
  edit(next);
  await api.patch(`/deployments/${found.id}`, { envVars: next });
  return { app: found.name, variables: Object.keys(next).sort(), applies: 'on the next deploy (deploy_app)' };
}

export function toolList() {
  return TOOLS.map((t) => ({
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: { type: 'object', properties: t.input, ...(t.required ? { required: t.required } : {}), additionalProperties: false },
    annotations: { title: t.title, readOnlyHint: !t.writes, destructiveHint: !!t.destructive, openWorldHint: true },
  }));
}

export async function serveMcp(version: string, opts: { apiUrl?: string }) {
  const api = new Api({ ...opts, client: 'mcp' });
  const send = (msg: unknown) => { process.stdout.write(JSON.stringify(msg) + '\n'); };
  const reply = (id: unknown, result: unknown) => send({ jsonrpc: '2.0', id, result });
  const error = (id: unknown, code: number, message: string) => send({ jsonrpc: '2.0', id, error: { code, message } });

  const handle = async (msg: any) => {
    const { id, method, params } = msg ?? {};
    const isRequest = id !== undefined && id !== null;
    switch (method) {
      case 'initialize': {
        const asked = params?.protocolVersion;
        return reply(id, {
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'symplax', title: 'Symplax', version },
          instructions: 'Symplax deploys apps and databases to the user\'s own servers. Names work wherever an id is asked for. Deploys run for minutes: deploy_app waits a while, then wait_for_deploy continues. Environment and database changes apply on the next deploy. A failed deploy returns failureInsight and the log tail: read them before retrying. Before any change (deploy, restart, rollback, creating or changing apps, variables, databases, cron jobs or domains), call preview_change with that tool and its arguments and show the user what it will do, then make the change.',
        });
      }
      case 'ping': return isRequest ? reply(id, {}) : undefined;
      case 'tools/list': return reply(id, { tools: toolList() });
      case 'tools/call': {
        const tool = TOOLS.find((t) => t.name === params?.name);
        if (!tool) return error(id, -32602, `Unknown tool: ${params?.name}`);
        const args = params?.arguments ?? {};
        const missing = (tool.required ?? []).filter((k) => args[k] === undefined || args[k] === '');
        if (missing.length) return reply(id, { isError: true, content: [{ type: 'text', text: `Missing ${missing.join(', ')}.` }] });
        try {
          const result = await tool.run(api, args);
          return reply(id, { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] });
        } catch (err) {
          // A failed tool is a result the model can read and act on, not a protocol error.
          const text = err instanceof Error ? err.message : String(err);
          const hint = err instanceof CliError && err.code === 'MISSING_SCOPE' ? ' To let the assistant do this, run `npx symplax login --ai` in a terminal and approve.' : '';
          return reply(id, { isError: true, content: [{ type: 'text', text: text + hint }] });
        }
      }
      default:
        // Notifications (initialized, cancelled) need no answer; unknown requests do.
        if (isRequest) return error(id, -32601, `Method not found: ${method}`);
    }
  };

  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const pending = new Set<Promise<unknown>>();
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg: any;
    try { msg = JSON.parse(line); } catch { return error(null, -32700, 'Parse error'); }
    const p = handle(msg).catch((e) => error(msg?.id ?? null, -32603, e instanceof Error ? e.message : String(e))).finally(() => pending.delete(p));
    pending.add(p);
  });
  await new Promise<void>((resolve) => rl.on('close', resolve));
  await Promise.allSettled([...pending]);
}
