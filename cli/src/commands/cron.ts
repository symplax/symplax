import { Api, CliError } from '../api.js';
import { findApp, pick, type App } from '../resolve.js';
import { c, dot, json, jsonMode, print, success, table } from '../output.js';

interface CronRun { id: string; status: string; output: string | null; startedAt: string; completedAt: string | null }
interface CronJob { id: string; name: string; command: string; schedule: string; status: string; pausedForBilling?: boolean; lastRunAt: string | null; lastRunStatus: string | null; runs?: CronRun[] }
interface CronList { jobs: CronJob[]; plan: string; limit: number; count: number }

type Opts = { apiUrl?: string };

async function jobsOf(api: Api, app: App) {
  return api.get<CronList>(`/deployments/${app.id}/cron-jobs`);
}

async function findJob(api: Api, appQuery: string, jobQuery: string, verb: string) {
  const app = await findApp(api, appQuery, `cron ${verb}`);
  const { jobs } = await jobsOf(api, app);
  return { app, job: pick(jobs, jobQuery, 'cron job') };
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : 'never');
const runDot = (status: string | null) => (status === 'success' ? dot('success') : status === 'failed' ? dot('failed') : dot(status ?? 'pending'));

export async function listCron(query: string | undefined, opts: Opts) {
  const api = new Api(opts);
  const app = await findApp(api, query, 'cron');
  const res = await jobsOf(api, app);
  if (jsonMode) return json({ app: app.name, ...res, jobs: res.jobs.map(({ runs: _runs, ...j }) => j) });
  if (res.jobs.length === 0) {
    print(c.dim(`${app.name} has no cron jobs.`));
    if (res.limit === 0) print(c.dim('Cron jobs need the Pro plan or higher.'));
    else print(c.dim(`Add one: symplax cron add ${app.name} --schedule "*/10 * * * *" --command "..."`));
    return;
  }
  table(['', 'NAME', 'SCHEDULE', 'STATUS', 'LAST RUN', 'COMMAND'], res.jobs.map((j) => [
    j.status === 'paused' ? c.dim('○') : runDot(j.lastRunStatus), c.bold(j.name), j.schedule,
    j.status === 'paused' ? c.yellow(j.pausedForBilling ? 'paused (billing)' : 'paused') : 'active',
    j.lastRunAt ? `${j.lastRunStatus ?? ''} ${c.dim(when(j.lastRunAt))}` : c.dim('never'), c.dim(j.command),
  ]));
}

export async function addCron(query: string, opts: Opts & { schedule: string; command: string; name?: string }) {
  const api = new Api(opts);
  const app = await findApp(api, query, 'cron add');
  const name = opts.name ?? opts.command.trim().split(/\s+/).slice(0, 3).join(' ').slice(0, 40);
  const { job } = await api.post<{ job: CronJob }>(`/deployments/${app.id}/cron-jobs`, { name, schedule: opts.schedule, command: opts.command });
  if (jsonMode) return json({ app: app.name, job });
  success(`Added ${c.bold(job.name)} to ${c.bold(app.name)}, on ${c.cyan(job.schedule)}. See its runs with \`symplax cron logs ${app.name} "${job.name}"\`.`);
}

export async function editCron(appQuery: string, jobQuery: string, opts: Opts & { schedule?: string; command?: string; name?: string }) {
  const body = { ...(opts.schedule ? { schedule: opts.schedule } : {}), ...(opts.command ? { command: opts.command } : {}), ...(opts.name ? { name: opts.name } : {}) };
  if (Object.keys(body).length === 0) throw new CliError('Say what to change: --schedule, --command or --name.', 2);
  const api = new Api(opts);
  const { app, job } = await findJob(api, appQuery, jobQuery, 'edit');
  const res = await api.patch<{ job: CronJob }>(`/deployments/${app.id}/cron-jobs/${job.id}`, body);
  if (jsonMode) return json({ app: app.name, job: res.job });
  success(`Updated ${c.bold(res.job.name)} on ${c.bold(app.name)}: ${c.cyan(res.job.schedule)} ${c.dim(res.job.command)}`);
}

/** Pause and resume are one toggle in the API; asking for the state it is already in changes nothing. */
async function setPaused(appQuery: string, jobQuery: string, paused: boolean, opts: Opts) {
  const api = new Api(opts);
  const { app, job } = await findJob(api, appQuery, jobQuery, paused ? 'pause' : 'resume');
  const already = (job.status === 'paused') === paused;
  if (!already) await api.post(`/deployments/${app.id}/cron-jobs/${job.id}/toggle`);
  if (jsonMode) return json({ app: app.name, job: job.name, status: paused ? 'paused' : 'active', changed: !already });
  if (already) return print(c.dim(`${job.name} is already ${paused ? 'paused' : 'active'}.`));
  success(`${paused ? 'Paused' : 'Resumed'} ${c.bold(job.name)} on ${c.bold(app.name)}.`);
}
export const pauseCron = (a: string, j: string, o: Opts) => setPaused(a, j, true, o);
export const resumeCron = (a: string, j: string, o: Opts) => setPaused(a, j, false, o);

export async function cronLogs(appQuery: string, jobQuery: string, opts: Opts & { limit?: string }) {
  const api = new Api(opts);
  const { app, job } = await findJob(api, appQuery, jobQuery, 'logs');
  const limit = Math.min(Math.max(parseInt(opts.limit ?? '10', 10) || 10, 1), 50);
  const runs = (job.runs ?? []).slice(0, limit);
  if (jsonMode) return json({ app: app.name, job: job.name, runs });
  if (runs.length === 0) return print(c.dim(`${job.name} has not run yet. It runs on ${job.schedule}.`));
  // Oldest first, so the latest run ends up next to the prompt.
  for (const r of [...runs].reverse()) {
    const took = r.completedAt ? ` ${c.dim(`${Math.max(0, Math.round((Date.parse(r.completedAt) - Date.parse(r.startedAt)) / 1000))}s`)}` : '';
    print(`${runDot(r.status)} ${c.bold(when(r.startedAt))}  ${r.status}${took}`);
    const out = (r.output ?? '').trimEnd();
    if (out) for (const l of out.split('\n')) print(`  ${c.dim('│')} ${l}`);
  }
}

export async function removeCron() {
  throw new CliError('API keys cannot delete anything, so remove a cron job in the dashboard (the app, then Cron Jobs). To stop it from here, use `symplax cron pause`.', 1);
}
