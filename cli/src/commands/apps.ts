import { Api, CliError } from '../api.js';
import { findApp, appUrl, type App } from '../resolve.js';
import { box, brand, c, dot, elapsed, info, json, jsonMode, link, print, spinner, success, table } from '../output.js';

export async function listApps(opts: { apiUrl?: string }) {
  const { deployments } = await new Api(opts).get<{ deployments: App[] }>('/deployments');
  if (jsonMode) return json(deployments);
  if (deployments.length === 0) return print('No apps in this workspace yet.');
  table(['', 'NAME', 'STATUS', 'SERVER', 'URL'], deployments.map((d) => { const u = appUrl(d); return [dot(d.status), c.bold(d.name), d.status, d.server?.name ?? '', u ? link(u) : c.dim('none')]; }));
}

interface Followed {
  execution: { status: string; finished: boolean; failedPhase: string | null; failureInsight?: { title?: string; summary?: string; fix?: string } | null };
  logs: { id: string; message: string; level: string }[];
  url: string | null;
}

const PHASES: Record<string, string> = {
  PREPARING: 'Preparing', BUILDING: 'Building', PULLING: 'Pulling the image', DELIVERING: 'Starting on your server', VERIFYING: 'Checking it is healthy',
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function deploy(query: string | undefined, opts: { follow?: boolean; apiUrl?: string; timeout?: string }) {
  const api = new Api(opts);
  const app = await findApp(api, query, 'deploy');
  const { executionId } = await api.post<{ executionId: string }>(`/deployments/${app.id}/redeploy`);

  if (opts.follow === false) {
    if (jsonMode) return json({ app: app.name, executionId, status: 'started' });
    return success(`Deploy of ${c.bold(app.name)} started. Follow it with \`symplax deploy ${app.name}\` next time, or in the dashboard.`);
  }
  await followDeploy(api, app, executionId, opts);
}

/** Follow one deploy to the end: a phase timeline, the build's lines, and the outcome. */
export async function followDeploy(api: Api, app: App, executionId: string, opts: { timeout?: string }) {
  info(`\n${brand()}  ${c.dim('deploying')} ${c.bold(app.name)}\n`);
  const started = Date.now();
  let phase = 'PREPARING';
  let phaseStarted = started;
  const spin = spinner(PHASES.PREPARING, () => elapsed(Date.now() - started));
  const deadline = Date.now() + Number(opts.timeout ?? 30) * 60_000;
  let after = '';
  let last: Followed | null = null;
  const lines: string[] = [];
  const onInterrupt = () => {
    spin.stop();
    info(`\nStopped following. The deploy carries on; check it with \`symplax apps\`.`);
    process.exit(130);
  };
  process.once('SIGINT', onInterrupt);
  try {
    while (Date.now() < deadline) {
      last = await api.get<Followed>(`/deployments/${app.id}/executions/${executionId}${after ? `?after=${encodeURIComponent(after)}` : ''}`);
      for (const l of last.logs) {
        lines.push(l.message);
        if (!l.message.startsWith('EVENT:')) spin.log(`${c.dim('│')} ${c.dim(l.message)}`);
      }
      if (last.logs.length) after = last.logs[last.logs.length - 1].id;
      // A timeline: each phase ticks off with how long it took when the next begins.
      const now = last.execution.status;
      if (now !== phase && PHASES[phase] && !(last.execution.finished && now === 'FAILED')) {
        spin.log(`${c.green('✓')} ${PHASES[phase]} ${c.dim(elapsed(Date.now() - phaseStarted))}`);
      }
      if (now !== phase) { phase = now; phaseStarted = Date.now(); }
      spin.update(PHASES[now] ?? now);
      if (last.execution.finished) break;
      await sleep(2000);
    }
  } finally {
    spin.stop();
    process.removeListener('SIGINT', onInterrupt);
  }

  if (!last?.execution.finished) throw new CliError(`Still deploying after ${opts.timeout ?? 30} minutes. It carries on; check it with \`symplax apps\`.`);
  const ok = last.execution.status === 'SUCCESS';
  if (jsonMode) {
    json({ app: app.name, executionId, status: last.execution.status, url: last.url, failedPhase: last.execution.failedPhase, insight: last.execution.failureInsight ?? null, logs: lines });
  } else if (ok) {
    print('');
    box([
      `${c.green('✓')} ${c.bold(app.name)} is live`,
      ...(last.url ? [link(last.url)] : []),
      c.dim(`deployed in ${elapsed(Date.now() - started)}`),
    ]);
  } else {
    const insight = last.execution.failureInsight;
    const phase = last.execution.failedPhase ? ` while ${(PHASES[last.execution.failedPhase] ?? last.execution.failedPhase).toLowerCase()}` : '';
    print('');
    box([
      `${c.red('✗')} ${c.bold(app.name)} failed${phase}`,
      ...(insight?.title ? [insight.title] : []),
      ...(insight?.fix ? [`${c.dim('Fix:')} ${insight.fix}`] : []),
    ], c.red);
  }
  if (!ok) process.exitCode = 1;
}

export async function logs(query: string | undefined, opts: { tail?: string; apiUrl?: string }) {
  const api = new Api(opts);
  const app = await findApp(api, query, 'logs');
  const tail = Math.min(Math.max(parseInt(opts.tail ?? '200', 10) || 200, 1), 2000);
  const spin = spinner(`Fetching logs for ${app.name}`);
  let res: { container: string; lines: string[] };
  try { res = await api.get(`/deployments/${app.id}/logs?tail=${tail}`); } finally { spin.stop(); }
  if (jsonMode) return json({ app: app.name, ...res });
  if (res.lines.length === 0) return print(c.dim('No log output yet.'));
  for (const l of res.lines) print(l);
}

export async function restart(query: string | undefined, opts: { apiUrl?: string }) {
  const api = new Api(opts);
  const app = await findApp(api, query, 'restart');
  const res = await api.post<{ actionId: string }>(`/deployments/${app.id}/restart`);
  if (jsonMode) return json({ app: app.name, restarting: true, actionId: res.actionId });
  success(`Restarting ${c.bold(app.name)}. Watch it with \`symplax logs ${app.name}\`.`);
}

export async function rollback(query: string | undefined, opts: { apiUrl?: string }) {
  const api = new Api(opts);
  const app = await findApp(api, query, 'rollback');
  const res = await api.post<{ executionId?: string; message?: string }>(`/deployments/${app.id}/rollback`);
  if (jsonMode) return json({ app: app.name, rollingBack: true, ...res });
  success(`Rolling ${c.bold(app.name)} back to its last good deploy.`);
}
