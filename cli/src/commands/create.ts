import { Api, CliError } from '../api.js';
import { chooseServer, pick, type App, type Database } from '../resolve.js';
import { c, json, jsonMode, spinner, success } from '../output.js';
import { followDeploy } from './apps.js';
import { parsePairs, readEnvFile } from './env.js';

/** owner/repo, a GitHub URL with or without .git, or git@github.com:owner/repo. */
export function repoUrl(input: string): string {
  const s = input.trim().replace(/\/+$/, '');
  const m = s.match(/^(?:https?:\/\/)?(?:www\.)?github\.com[/:]([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i)
    ?? s.match(/^git@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i)
    ?? s.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/);
  if (!m) throw new CliError(`"${input}" is not a GitHub repository. Use owner/repo or its https://github.com/ address.`, 2);
  return `https://github.com/${m[1]}/${m[2]}.git`;
}

interface CreateOpts {
  repo: string; branch?: string; server?: string; port?: string; root?: string; release?: string;
  db?: string; env?: string[]; envFile?: string; follow?: boolean; timeout?: string; apiUrl?: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function createApp(name: string, opts: CreateOpts) {
  const gitUrl = repoUrl(opts.repo);
  const envVars = { ...(opts.envFile ? readEnvFile(opts.envFile) : {}), ...parsePairs(opts.env ?? []) };
  const port = opts.port === undefined ? undefined : Number(opts.port);
  if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) throw new CliError(`--port must be a number from 1 to 65535.`, 2);

  const api = new Api(opts);
  const server = await chooseServer(api, opts.server, 'an app');
  let database: Database | undefined;
  if (opts.db) {
    const { databases } = await api.get<{ databases: Database[] }>('/databases');
    database = pick(databases, opts.db, 'database');
  }

  const { deployment } = await api.post<{ deployment: App }>('/deployments', {
    name, gitUrl, serverId: server.id,
    ...(opts.branch ? { branch: opts.branch } : {}),
    ...(port ? { port } : {}),
    ...(opts.root ? { rootPath: opts.root } : {}),
    ...(opts.release ? { releaseCommand: opts.release } : {}),
    ...(Object.keys(envVars).length ? { envVars } : {}),
    ...(database ? { databaseId: database.id } : {}),
  });
  const app: App = { ...deployment, name: deployment.name ?? name };

  // The first deploy starts on its own. Its id appears once the build is queued, or at
  // once when it waits for a database that is still starting.
  const spin = jsonMode || opts.follow === false ? null : spinner('Starting the first deploy');
  let executionId: string | null = null;
  try {
    for (let i = 0; opts.follow !== false && i < 30 && !executionId; i++) {
      executionId = (await api.get<{ activeExecutionId: string | null }>(`/deployments/${app.id}`)).activeExecutionId;
      if (!executionId) await sleep(1000);
    }
  } finally { spin?.stop(); }

  const linked = database ? ` with ${c.bold(database.name)} linked` : '';
  if (opts.follow === false || !executionId) {
    if (jsonMode) return json({ app: app.name, id: app.id, server: server.name, database: database?.name ?? null, executionId });
    return success(`Created ${c.bold(app.name)} on ${c.bold(server.name)}${linked}. Its first deploy has started; check it with \`symplax apps\` or in the dashboard.`);
  }
  if (!jsonMode) success(`Created ${c.bold(app.name)} on ${c.bold(server.name)}${linked}.`);
  await followDeploy(api, app, executionId, opts);
}
