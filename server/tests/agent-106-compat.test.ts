/**
 * The agent identity and ownership checks accept everything a live 2.1.106 agent sends.
 *
 * 2.1.106 is the agent on production servers. The new checks (a request names only the server it is signed as; logs,
 * events and states only for an app, database, action or cron job on that server or given to it in an action) must
 * not refuse any of its real requests, or every live server would stop reporting the moment the API is deployed.
 *
 * The agent's own code makes the requests: its main loop runs for a while (pending actions, metrics, database port
 * check), it takes and answers an action, its stream_command sends logs, and its cron poster reports a run. All of it
 * from the rendered 2.1.106 agent, in a throwaway container, against these routes on a real Postgres. A server with no
 * secret of its own (the legacy path) is covered, and a request for another server is shown to be refused.
 *
 * Needs Docker and a THROWAWAY database; refuses unless its name contains "scratch".
 *
 *     DATABASE_URL=postgres://.../symplax_scratch npx tsx tests/agent-106-compat.test.ts
 */
import http from 'http';
import { mkdtempSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawnSync } from 'child_process';

const dbName = (process.env.DATABASE_URL || '').split('?')[0].split('/').pop() || '';
if (!dbName.includes('scratch')) {
  console.error(`refusing to run: the database "${dbName}" is not a scratch database, and this test deletes every row it touches`);
  process.exit(1);
}
process.env.ENCRYPTION_KEY ||= 'a'.repeat(64);
process.env.JWT_SECRET ||= 'scratch-jwt-secret-for-agent-compat';
process.env.AGENT_SECRET = 'scratch-global-agent-secret';

let passed = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail: unknown = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}  ${JSON.stringify(detail)?.slice(0, 600)}`); }
}

const INSIDE = String.raw`
import os, sys, json, threading, time, subprocess
cfg = json.load(open('/work/cfg.json'))
os.environ.update({'SYMPLAX_API_URL': cfg['api'], 'SYMPLAX_SERVER_ID': cfg['server'], 'SYMPLAX_AGENT_SECRET': cfg['secret'], 'SYMPLAX_METRICS_INTERVAL': '3'})
sys.path.insert(0, '/work')
import agent
assert agent.VERSION == '2.1.106', agent.VERSION
out = {}
def mark(phase):
    try: agent.api_post('/agent/heartbeat', {'serverId': agent.SERVER_ID, 'probe': phase})
    except Exception as e: out.setdefault('markErrors', []).append(str(e))

# 1. The agent's own main loop: pending actions, an action answered, metrics, the database port check.
mark('loop')
threading.Thread(target=agent.main, daemon=True).start()
time.sleep(12)

# 2. Logs and events as the agent sends them while it deploys.
mark('reports')
agent.stream_command(['echo', 'log line for the app'], cfg['app'])
agent.stream_command(['echo', 'log line for the action'], cfg['action'])
agent.stream_command(['echo', 'log line for an app built here'], cfg['builtHere'])
for body in ({'deploymentId': cfg['app'], 'state': 'SUCCESS', 'runtimeLogs': []},):
    try: agent.api_post('/agent/deployment-event', body)
    except Exception as e: out.setdefault('errors', []).append('event: ' + str(e))
try: agent.api_post('/agent/database-log', {'databaseId': cfg['db'], 'message': 'Pulling POSTGRES image...'})
except Exception as e: out.setdefault('errors', []).append('database-log: ' + str(e))

# 3. The cron poster the agent writes beside each job, run as cron runs it.
mark('cron')
src = open('/work/agent.py').read()
start = src.index("poster = f'''") + len("poster = f'''")
end = src.index("\n'''", start)
poster = eval("f'''" + src[start:end] + "\n'''", {'job_id': cfg['cron']})
os.makedirs('/opt/symplax-agent', exist_ok=True)
open('/opt/symplax-agent/agent.env', 'w').write('SYMPLAX_API_URL=' + cfg['api'] + '\nSYMPLAX_SERVER_ID=' + cfg['server'] + '\nSYMPLAX_AGENT_SECRET=' + cfg['secret'] + '\n')
open('/work/poster.py', 'w').write(poster)
open('/tmp/cron.log', 'w').write('ran')
r = subprocess.run([sys.executable, '/work/poster.py', 'success', '2026-12-19T10:00:00Z', '2026-12-19T10:00:01Z', '/tmp/cron.log'], capture_output=True, text=True)
out['cronStderr'] = r.stderr

# 4. A server with no secret of its own: the global one, sent as x-agent-secret.
mark('legacy')
agent.SERVER_ID = cfg['legacy']
agent._current_secret = cfg['globalSecret']
try:
    agent.api_post('/agent/heartbeat', {'serverId': agent.SERVER_ID})
    agent.api_get('/agent/pending-actions?serverId=' + agent.SERVER_ID)
    agent.stream_command(['echo', 'legacy log'], cfg['legacyApp'])
except Exception as e:
    out.setdefault('errors', []).append('legacy: ' + str(e))

# 5. What it must not do: name another server, or report on another server's app.
agent.SERVER_ID = cfg['server']
agent._current_secret = cfg['secret']
mark('refused')
for call in (lambda: agent.api_get('/agent/pending-actions?serverId=' + cfg['other']),
             lambda: agent.api_post('/agent/deployment-logs', {'deploymentId': cfg['otherApp'], 'message': 'not mine'}),
             lambda: agent.api_post('/agent/database-log', {'databaseId': cfg['otherDb'], 'message': 'not mine'})):
    try: call()
    except Exception: pass
mark('end')
json.dump(out, open('/work/out.json', 'w'))
`;

async function main() {
  const { prisma } = await import('../src/lib/prisma');
  const db = prisma as any;
  const { encrypt } = await import('../src/services/encryption.service');
  const { initSocket } = await import('../src/lib/socket');
  const { agentScript } = await import('../src/lib/agent-template');

  const tables = ['cronJobRun', 'cronJob', 'serverActionLog', 'serverAction', 'deploymentLog', 'deploymentExecution', 'database', 'deployment', 'serverMetric', 'server', 'session', 'user'];
  const wipe = async () => { for (const t of tables) await db[t]?.deleteMany({}).catch(() => {}); };
  await wipe();

  const user = await db.user.create({ data: { email: 'compat@scratch.test', password: 'x', name: 'compat', emailVerified: true } });
  const stranger = await db.user.create({ data: { email: 'compat-other@scratch.test', password: 'x', name: 'other', emailVerified: true } });
  const secret = 'per-server-secret-106';
  const mkServer = (name: string, userId: string, agentSecret: string | null) =>
    db.server.create({ data: { name, ipAddress: `10.7.0.${name.length}`, userId, status: 'online', password: encrypt('x'), agentSecret: agentSecret ? encrypt(agentSecret) : null } });
  const box = await mkServer('box', user.id, secret);
  const legacy = await mkServer('legacybox', user.id, null);
  const other = await mkServer('otherbox!', stranger.id, 'their-secret');
  // Each with a deploy under way, as when the agent sends logs: they are kept on the app's active deploy.
  const mkApp = async (name: string, userId: string, serverId: string) => {
    const d = await db.deployment.create({ data: { name, userId, serverId, gitUrl: `https://github.com/a/${name}`, branch: 'main', status: 'deployed' } });
    const ex = await db.deploymentExecution.create({ data: { deploymentId: d.id } });
    return db.deployment.update({ where: { id: d.id }, data: { activeExecutionId: ex.id } });
  };
  const logsOf = (deploymentId: string) => db.deploymentLog.count({ where: { execution: { deploymentId } } });
  const app = await mkApp('site', user.id, box.id);
  const legacyApp = await mkApp('legacy-site', user.id, legacy.id);
  const otherApp = await mkApp('their-site', stranger.id, other.id);
  // An app that runs elsewhere but this server was given an action for (built here, or being removed after a move).
  const builtHere = await mkApp('built-here', user.id, other.id);
  await db.serverAction.create({ data: { serverId: box.id, type: 'app_remove', status: 'completed', payload: { appId: builtHere.id } } });
  const mkDb = (name: string, userId: string, serverId: string) =>
    db.database.create({ data: { name, engine: 'POSTGRES', version: '16', serverId, userId, containerName: `symplax_db_${name}`, port: 5432, password: encrypt('p') } });
  const database = await mkDb('main', user.id, box.id);
  const otherDb = await mkDb('theirs', stranger.id, other.id);
  const cron = await db.cronJob.create({ data: { deploymentId: app.id, serverId: box.id, userId: user.id, name: 'nightly', command: 'echo hi', schedule: '0 3 * * *' } });
  // An action the agent takes and answers in its loop. Unknown to it, so it answers quickly, as failed.
  const probe = await db.serverAction.create({ data: { serverId: box.id, type: 'compat_probe', status: 'pending', payload: { appId: app.id } } });
  const logged = await db.serverAction.create({ data: { serverId: box.id, type: 'app_restart', status: 'running', payload: { appId: app.id } } });

  // The API as index.ts mounts it, recording what each agent request got.
  const express = (await import('express')).default;
  const api = express();
  api.use(express.json({ limit: '10mb', verify: (req: any, _res, buf) => { req.rawBody = buf; } }));
  type Seen = { phase: string; method: string; url: string; status: number; server: string };
  const seen: Seen[] = [];
  let phase = 'start';
  api.use((req, res, next) => {
    if (req.path === '/api/agent/heartbeat' && req.body?.probe) phase = req.body.probe;
    const at = phase;
    const json = res.json.bind(res);
    let said = '';
    (res as any).json = (b: any) => { said = String(b?.error ?? b?.message ?? ''); return json(b); };
    res.on('finish', () => seen.push({ phase: at, method: req.method, url: req.originalUrl.split('?')[0], status: res.statusCode, server: String(req.header('x-server-id') ?? ''), said } as any));
    next();
  });
  api.use('/api/agent', require('../src/routes/agent.routes').default);
  const srv = http.createServer(api);
  initSocket(srv);
  await new Promise<void>((res) => srv.listen(0, '0.0.0.0', res));
  const port = (srv.address() as any).port;

  const work = mkdtempSync(join(tmpdir(), 'agent106-'));
  writeFileSync(join(work, 'agent.py'), agentScript);
  writeFileSync(join(work, 'inside.py'), INSIDE);
  writeFileSync(join(work, 'cfg.json'), JSON.stringify({
    api: `http://host.docker.internal:${port}/api`, server: box.id, secret, legacy: legacy.id, globalSecret: process.env.AGENT_SECRET,
    app: app.id, action: logged.id, builtHere: builtHere.id, db: database.id, cron: cron.id, legacyApp: legacyApp.id,
    other: other.id, otherApp: otherApp.id, otherDb: otherDb.id,
  }));
  // Run asynchronously so this process keeps answering the agent's requests.
  const { spawn } = await import('child_process');
  const code = await new Promise<number>((resolve) => {
    const p = spawn('docker', ['run', '--rm', '--add-host=host.docker.internal:host-gateway', '-v', `${work}:/work`, 'python:3.12-slim', 'python3', '-u', '/work/inside.py'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    p.stderr.on('data', (c) => (err += c));
    p.on('close', (c) => { if (c) console.log(err.slice(-2000)); resolve(c ?? 1); });
  });
  check('the 2.1.106 agent ran to the end', code === 0);
  let out: any = {};
  try { out = JSON.parse(require('fs').readFileSync(join(work, 'out.json'), 'utf8')); } catch { /* reported below */ }

  const refusedAuth = (s: Seen) => s.status === 401 || s.status === 403;
  const allowedPhases = ['loop', 'reports', 'cron', 'legacy'];
  const ok = seen.filter((s) => allowedPhases.includes(s.phase));
  const kinds = (p: string) => [...new Set(seen.filter((s) => s.phase === p).map((s) => `${s.method} ${s.url}`))];
  check('none of its real requests is refused', ok.length > 0 && !ok.some(refusedAuth), ok.filter(refusedAuth));
  check('  and no request failed in the API', !ok.some((s) => s.status >= 500), ok.filter((s) => s.status >= 500));
  check('its loop asked for actions, sent metrics and read the database port list', ['GET /api/agent/pending-actions', `POST /api/agent/servers/${box.id}/metrics`, 'GET /api/agent/db-access'].every((k) => kinds('loop').includes(k)), kinds('loop'));
  check('it answered the action it took', (await db.serverAction.findUnique({ where: { id: probe.id } })).status === 'failed' && kinds('loop').includes('POST /api/agent/action-result'), kinds('loop'));
  check('the server shows as reporting, with its metrics', (await db.server.findUnique({ where: { id: box.id } })).agentVersion === '2.1.106', await db.server.findUnique({ where: { id: box.id }, select: { agentVersion: true } }));
  check('its deploy logs reach the app', (await logsOf(app.id)) > 0);
  check("  and the action's log", (await db.serverActionLog.count({ where: { actionId: logged.id } }).catch(() => -1)) > 0);
  check('  and an app it was given an action for', (await logsOf(builtHere.id)) > 0);
  check('its event, database log and cron run were taken', ['POST /api/agent/deployment-event', 'POST /api/agent/database-log'].every((k) => kinds('reports').includes(k)) && !out.errors, { reports: kinds('reports'), errors: out.errors });
  check("the cron poster's run was recorded", (await db.cronJobRun.count({ where: { cronJobId: cron.id } })) === 1 && kinds('cron').includes('POST /api/agent/cron-log'), { cron: seen.filter((s) => s.phase === 'cron'), stderr: out.cronStderr });
  check('a server with no secret of its own still reports', seen.filter((s) => s.phase === 'legacy' && s.server === legacy.id).length >= 3 && (await logsOf(legacyApp.id)) > 0, seen.filter((s) => s.phase === 'legacy'));
  const refused = seen.filter((s) => s.phase === 'refused' && s.url !== '/api/agent/heartbeat');
  check('but asking for another server\'s actions, or writing to its app or database, is refused', refused.length === 3 && refused.every(refusedAuth), refused);
  check('  and nothing was written there', (await logsOf(otherApp.id)) === 0);

  srv.close();
  rmSync(work, { recursive: true, force: true });
  await wipe();
  await prisma.$disconnect();
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
