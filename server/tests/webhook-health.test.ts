/**
 * Auto-deploy's GitHub hooks: kept alive, and refused when unsigned.
 *
 * Nothing looked at an app's hook after it was made. A hook deleted on GitHub, one
 * GitHub had switched off, or one never made at all (its creation threw its error
 * away) left "Auto Deploy: Active" on an app that never deployed again. And every
 * app's hook had the same address, and making one deleted any hook at that
 * address, so two apps from one repository deleted each other's hooks.
 *
 * Runs the check against a fake GitHub, and the push handler for real, on a real
 * Postgres. Needs a THROWAWAY database; refuses unless its name contains "scratch".
 *
 *     DATABASE_URL=postgres://.../symplax_scratch npx tsx tests/webhook-health.test.ts
 */
import http from 'http';
import crypto from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';

const dbName = (process.env.DATABASE_URL || '').split('?')[0].split('/').pop() || '';
if (!dbName.includes('scratch')) {
  console.error(`refusing to run: the database "${dbName}" is not a scratch database, and this test deletes every row it touches`);
  process.exit(1);
}
process.env.ENCRYPTION_KEY ||= 'a'.repeat(64);
process.env.JWT_SECRET ||= 'scratch-jwt-secret-for-webhook-tests';
const APP_URL = 'https://api.example.test';
process.env.APP_URL = APP_URL;

let passed = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

// ── a fake GitHub ─────────────────────────────────────────────────────────
type Hook = { id: number; active: boolean; url: string; secret: string };
const repos = new Map<string, Hook[]>(); // "owner/repo" -> hooks
const reachable = new Set<string>();     // repos Symplax can see
const hooksForbidden = new Set<string>(); // repos it can see but not manage hooks on
let nextId = 100;
let githubDown = false;
const err = (status: number) => Object.assign(new Error(`GitHub ${status}`), { status });

async function main() {
  const { prisma } = await import('../src/lib/prisma');
  const db = prisma as any;
  const svc = await import('../src/services/webhook-health.service');
  const { GitHubService } = await import('../src/services/github.service');

  const gh: import('../src/services/webhook-health.service').GitHubHooks = {
    async tokenFor(_userId, owner, repo) { return reachable.has(`${owner}/${repo}`) ? 'tok' : null; },
    async getHook(_t, owner, repo, hookId) {
      if (githubDown) throw err(502);
      const key = `${owner}/${repo}`;
      if (!reachable.has(key)) throw new svc.RepoUnreachable(404);
      if (hooksForbidden.has(key)) throw err(404); // GitHub hides hooks it will not show
      return (repos.get(key) ?? []).find((h) => h.id === hookId) ?? null;
    },
    async createHook(_t, owner, repo, url, secret) {
      const key = `${owner}/${repo}`;
      if (hooksForbidden.has(key)) throw err(404);
      // As GitHubService.setupWebhook: replaces a hook at exactly this address.
      const list = (repos.get(key) ?? []).filter((h) => h.url !== url);
      const hook = { id: nextId++, active: true, url, secret };
      repos.set(key, [...list, hook]);
      return { id: hook.id };
    },
    async repairHook(_t, owner, repo, hookId, url, secret) {
      const h = (repos.get(`${owner}/${repo}`) ?? []).find((x) => x.id === hookId)!;
      Object.assign(h, { active: true, url, secret });
    },
  };

  for (const t of ['deploymentExecution', 'deployment', 'server', 'user']) await db[t].deleteMany({}).catch(() => {});
  const user = await db.user.create({ data: { email: 'hooks@scratch.test', password: 'x', name: 'hooks', emailVerified: true } });
  const server = await db.server.create({ data: { name: 'box', ipAddress: '10.9.0.1', userId: user.id, status: 'online' } });
  const mkApp = (name: string, repo: string, extra: Record<string, any> = {}) => db.deployment.create({
    data: { name, userId: user.id, serverId: server.id, gitUrl: `https://github.com/acme/${repo}.git`, branch: 'main', status: 'deployed', autoDeploy: true, ...extra },
  });
  const seedHook = (repo: string, h: Partial<Hook> = {}) => {
    const hook: Hook = { id: nextId++, active: true, url: `${APP_URL}/api/webhooks/github`, secret: 'old', ...h };
    repos.set(`acme/${repo}`, [...(repos.get(`acme/${repo}`) ?? []), hook]);
    return hook;
  };
  const row = (id: string) => db.deployment.findUnique({ where: { id } });

  // ── the check ─────────────────────────────────────────────────────────
  reachable.add('acme/fine'); const fineHook = seedHook('fine');
  const fine = await mkApp('fine', 'fine', { webhookId: fineHook.id, webhookSecret: 'old' });
  const r1 = await svc.checkDeploymentWebhook(fine, gh);
  check('a working hook (at the old shared address) is left alone', r1.outcome === 'ok' && (await row(fine.id)).webhookSecret === 'old' && repos.get('acme/fine')!.length === 1, JSON.stringify(r1));
  check('and recorded as fine', (await row(fine.id)).webhookState === 'ok' && (await row(fine.id)).webhookProblem === null);

  reachable.add('acme/gone');
  const gone = await mkApp('gone', 'gone', { webhookId: 9999, webhookSecret: 'old' });
  const r2 = await svc.checkDeploymentWebhook(gone, gh);
  const goneRow = await row(gone.id);
  const goneHook = repos.get('acme/gone')?.[0];
  check('a hook deleted on GitHub is made again', r2.outcome === 'created' && !!goneHook && goneRow.webhookId === goneHook.id, JSON.stringify(r2));
  check('at an address of its own', goneHook?.url === `${APP_URL}/api/webhooks/github?app=${gone.id}`, goneHook?.url);
  check('with a new secret, stored and given to GitHub', !!goneRow.webhookSecret && goneRow.webhookSecret !== 'old' && goneHook?.secret === goneRow.webhookSecret);

  reachable.add('acme/never');
  const never = await mkApp('never', 'never');
  const r3 = await svc.checkDeploymentWebhook(never, gh);
  check('auto-deploy on but no hook ever made: one is made', r3.outcome === 'created' && (await row(never.id)).webhookId === repos.get('acme/never')?.[0]?.id, JSON.stringify(r3));

  reachable.add('acme/off'); const offHook = seedHook('off', { active: false });
  const off = await mkApp('off', 'off', { webhookId: offHook.id, webhookSecret: 'old' });
  const r4 = await svc.checkDeploymentWebhook(off, gh);
  check('a hook GitHub switched off is switched back on', r4.outcome === 'repaired' && offHook.active && offHook.id === (await row(off.id)).webhookId, JSON.stringify(r4));
  check('and its secret is renewed on both sides', offHook.secret === (await row(off.id)).webhookSecret && offHook.secret !== 'old');

  reachable.add('acme/moved'); const movedHook = seedHook('moved', { url: 'https://old-api.example.test/api/webhooks/github' });
  const moved = await mkApp('moved', 'moved', { webhookId: movedHook.id, webhookSecret: 'old' });
  const r5 = await svc.checkDeploymentWebhook(moved, gh);
  check('a hook calling an old address is pointed here', r5.outcome === 'repaired' && movedHook.url === `${APP_URL}/api/webhooks/github?app=${moved.id}`, JSON.stringify(r5));

  const lost = await mkApp('lost', 'lost', { webhookId: 5, webhookSecret: 'old' });
  const r6 = await svc.checkDeploymentWebhook(lost, gh);
  const lostRow = await row(lost.id);
  check('a repository Symplax cannot reach is not touched', r6.outcome === 'no_access' && lostRow.webhookId === 5 && lostRow.webhookSecret === 'old', JSON.stringify(r6));
  check('and the app says why, for the CI/CD tab', lostRow.webhookState === 'no_access' && /cannot reach this repository/.test(lostRow.webhookProblem ?? ''), lostRow.webhookProblem);

  reachable.add('acme/locked'); hooksForbidden.add('acme/locked');
  const locked = await mkApp('locked', 'locked', { webhookId: 7, webhookSecret: 'old' });
  const r7 = await svc.checkDeploymentWebhook(locked, gh);
  check('a repository it can see but not add hooks to says that, not "disconnected"', r7.outcome === 'no_access' && /not allowed to manage its webhooks/.test((await row(locked.id)).webhookProblem ?? ''), JSON.stringify(r7));

  hooksForbidden.delete('acme/locked');
  await svc.checkDeploymentWebhook({ ...locked, webhookId: 7 }, gh);
  check('once access is given, the next check fixes it and clears the warning', (await row(locked.id)).webhookState === 'ok' && (await row(locked.id)).webhookProblem === null);

  githubDown = true;
  const before = await row(fine.id);
  const r8 = await svc.checkDeploymentWebhook(fine, gh);
  githubDown = false;
  check('a GitHub outage changes nothing and is tried again later', r8.outcome === 'error' && (await row(fine.id)).webhookState === before.webhookState && (await row(fine.id)).webhookId === before.webhookId, JSON.stringify(r8));

  // ── two apps from one repository ──────────────────────────────────────
  reachable.add('acme/mono');
  const fe = await mkApp('web', 'mono', { rootPath: 'apps/web' });
  const be = await mkApp('api', 'mono', { rootPath: 'apps/api' });
  await svc.checkDeploymentWebhook(fe, gh);
  await svc.checkDeploymentWebhook(be, gh);
  const monoHooks = repos.get('acme/mono') ?? [];
  check('two apps from one repository each keep a hook', monoHooks.length === 2 && new Set(monoHooks.map((h) => h.id)).size === 2, JSON.stringify(monoHooks.map((h) => h.url)));
  const feId = (await row(fe.id)).webhookId;
  await svc.checkDeploymentWebhook({ ...fe, webhookId: null }, gh); // turned off and on again
  const beRow = await row(be.id);
  check('the second app\'s hook is still on GitHub after the first is remade', (repos.get('acme/mono') ?? []).some((h) => h.id === beRow.webhookId), `be ${beRow.webhookId}, hooks ${JSON.stringify(repos.get('acme/mono'))}`);
  check('and the first app has its own, new one', (await row(fe.id)).webhookId !== feId && (repos.get('acme/mono') ?? []).length === 2);

  // ── a dry run changes nothing ─────────────────────────────────────────
  reachable.add('acme/dry');
  const dry = await mkApp('dry', 'dry');
  const all = await svc.checkAllWebhooks(gh, { dryRun: true });
  check('a dry run reports what it would do', all.find((r) => r.deploymentId === dry.id)?.outcome === 'created');
  check('and does it to nothing', !repos.has('acme/dry') && (await row(dry.id)).webhookId === null && (await row(dry.id)).webhookState === null);

  // ── the push handler ──────────────────────────────────────────────────
  const { DeploymentService } = await import('../src/services/deployment.service');
  const triggered: string[] = [];
  (DeploymentService as any).triggerDeployment = async (id: string) => { triggered.push(id); };
  const express = (await import('express')).default;
  const app = express();
  app.use(express.json({ verify: (req: any, _res, buf) => { req.rawBody = buf; } }));
  app.use('/api/webhooks', require('../src/routes/webhook.routes').default);
  const srv = http.createServer(app);
  await new Promise<void>((res) => srv.listen(0, res));
  const port = (srv.address() as any).port;
  const push = (repo: string, secret: string | null) => new Promise<number>((resolve) => {
    const body = JSON.stringify({ ref: 'refs/heads/main', repository: { clone_url: `https://github.com/acme/${repo}.git` }, commits: [], head_commit: { id: 'abc', message: 'x', author: { name: 'a' } }, pusher: { name: 'a' } });
    const headers: Record<string, string | number> = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'x-github-event': 'push' };
    if (secret) headers['x-hub-signature-256'] = `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;
    const req = http.request({ port, path: `/api/webhooks/github?app=x`, method: 'POST', headers }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode || 0)); });
    req.write(body); req.end();
  });

  const noSecret = await mkApp('nosecret', 'open'); // auto-deploy on, hook never made
  triggered.length = 0;
  await push('open', null);
  check('an unsigned push is refused for an app with no secret', !triggered.includes(noSecret.id), JSON.stringify(triggered));
  await push('open', 'guessed');
  check('so is one signed with any other secret', !triggered.includes(noSecret.id));

  const goneSecret = (await row(gone.id)).webhookSecret;
  triggered.length = 0;
  await push('gone', goneSecret);
  check('a push signed with the app\'s own secret deploys it', triggered.includes(gone.id), JSON.stringify(triggered));
  await push('gone', 'old');
  check('the secret it had before the repair no longer works', triggered.filter((t) => t === gone.id).length === 1);

  // ── wiring ────────────────────────────────────────────────────────────
  const index = readFileSync(join(__dirname, '../src/index.ts'), 'utf8');
  check('the check runs on the live server only', /^if \(LIVE\) startWebhookHealthCheck\(\);/m.test(index));
  const routes = readFileSync(join(__dirname, '../src/routes/deployment.routes.ts'), 'utf8');
  check('every hook Symplax makes has its app\'s own address', !routes.includes('/api/webhooks/github`') && (routes.match(/webhookUrlFor\(deployment\.id\)/g) ?? []).length === 2);
  check('a hook that could not be made is no longer thrown away silently', !/catch \{\s*\/\/ Webhook registration is best-effort/.test(routes));

  srv.close();
  for (const t of ['deploymentExecution', 'deployment', 'server', 'user']) await db[t].deleteMany({}).catch(() => {});
  await prisma.$disconnect();
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
