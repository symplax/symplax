/**
 * Background apps on the server side: what a deploy tells the agent, and what
 * the routes allow.
 *
 * The agent side runs on real Docker in run_background_apps_tests.py. This
 * checks the half that decides what the agent is asked to do: a background app
 * must reach it with no port and no domains on every path that deploys or rolls
 * back, or an agent would wait for a port that never opens.
 *
 *     npx tsx tests/background-apps.test.ts
 */
import fs from 'fs';
import path from 'path';
import { trafficFor, serverRunsBackgroundApps } from '../src/lib/background-app';
import { generateFailureInsight } from '../src/lib/failure-insight';

let passed = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}
const read = (p: string) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

// ── the override itself ──────────────────────────────────────────────────
{
  const web = { appPort: 3000, domain: 'a.symplax.app', domains: ['a.symplax.app'], redirects: [{ from: 'x', to: 'y' }] };
  const bg = { ...web, ...trafficFor({ background: true }) };
  check('a background app reaches the agent with no port, no domain and no redirects',
    bg.appPort === null && bg.domain === null && bg.domains.length === 0 && bg.redirects.length === 0 && (bg as any).background === true, JSON.stringify(bg));
  check('a web app is left exactly as it was', JSON.stringify({ ...web, ...trafficFor({ background: false }) }) === JSON.stringify(web)
    && JSON.stringify({ ...web, ...trafficFor({}) }) === JSON.stringify(web));
}

// ── only on an agent that can run one ────────────────────────────────────
check('agent 2.1.57 runs background apps', serverRunsBackgroundApps('2.1.57') && serverRunsBackgroundApps('2.2.0'));
check('2.1.56, or an unknown version, does not', !serverRunsBackgroundApps('2.1.56') && !serverRunsBackgroundApps(null));

// ── every path that deploys or rolls back applies it ─────────────────────
// A new path that builds an app_pull_deploy or app_rollback payload and forgets
// the override would send a background app to the web path. The retry in
// agent.routes copies the original payload, so it inherits it.
{
  const files = ['src/routes/build.routes.ts', 'src/routes/deployment.routes.ts', 'src/services/deployment.service.ts', 'src/routes/agent.routes.ts', 'src/routes/marketplace.routes.ts', 'src/routes/webhook.routes.ts'];
  for (const f of files) {
    const src = read(f);
    const sites = [...src.matchAll(/type: '(app_pull_deploy|app_rollback)',\s*\n/g)];
    for (const site of sites) {
      // The payload that follows this action type, up to the end of its create call.
      const rest = src.slice(site.index!, site.index! + 4000);
      const payload = rest.slice(0, rest.indexOf("status: 'pending'"));
      const ok = payload.includes('...trafficFor(') || payload.includes('...(action.payload as any)');
      check(`${f}: the ${site[1]} payload at offset ${site.index} applies the background override`, ok);
    }
  }
}

// ── no address, and no domain later ──────────────────────────────────────
{
  const svc = read('src/services/deployment.service.ts');
  const assign = svc.slice(svc.indexOf('static async assignDomainIfMissing'), svc.indexOf('static domainsFor'));
  check('a background app is never given a free subdomain', /if \(deployment\.background\) return null;/.test(assign));
  const routes = read('src/routes/deployment.routes.ts');
  const patch = routes.slice(routes.indexOf("router.patch('/:id',"), routes.indexOf("router.patch('/:id',") + 9000);
  check('a domain or port cannot be added to one afterwards', /existing\.background && \(\(domain/.test(patch));
  const create = routes.slice(routes.indexOf("router.post('/', checkPlanLimit('maxContainers')"), routes.indexOf("router.post('/', checkPlanLimit('maxContainers')") + 6000);
  check('creating one refuses a domain, and a server whose agent cannot run it',
    create.includes('serverRunsBackgroundApps(server.agentVersion)') && create.includes('cannot have a domain'));
  check('and is not handed a PORT it would never use', /if \(data\.background\) \{\s*finalPort = null;/.test(create));
}

// ── what the dashboard says when one does not keep running ───────────────
{
  const exited = generateFailureInsight({ failReason: 'BACKGROUND_EXITED', checks: [] });
  check('a job that finished is told about cron jobs, and shown, not hidden as a guess',
    exited.category === 'background_exited' && /cron job/.test(exited.suggestion) && !exited.inferred);
  const crashed = generateFailureInsight({ failReason: 'BACKGROUND_CRASHED', checks: [] });
  check('a crash points at its last lines and the likeliest cause', /last lines/.test(crashed.suggestion) && /variable/.test(crashed.suggestion) && !crashed.inferred);
  check('neither talks about ports', !/port/i.test(JSON.stringify([exited, crashed])));
  check('no em dashes', !JSON.stringify([exited, crashed]).includes('—'));
}

console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
