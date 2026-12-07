/**
 * A new app gets HTTPS when its first deploy goes live, not up to ten minutes later.
 *
 * Two things made a customer's fresh deploy look dead. The build path sent nginx
 * only the custom domain, so the app's symplax.app address had no server block and
 * Cloudflare showed 521. And the custom domain's certificate waited for the
 * ten-minute sweep. Now every deploy path sends every name, and a deploy going
 * live asks for any certificate the app is missing.
 *
 * TLS and DNS are stood in for, so this never depends on the network.
 * Needs a THROWAWAY database; refuses unless its name contains "scratch".
 *
 *     DATABASE_URL=postgres://.../symplax_scratch npx tsx tests/https-after-deploy.test.ts
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { EventEmitter } from 'events';
import tls from 'tls';
import dns from 'dns/promises';

const dbName = (process.env.DATABASE_URL || '').split('?')[0].split('/').pop() || '';
if (!dbName.includes('scratch')) {
  console.error(`refusing to run: the database "${dbName}" is not a scratch database, and this test deletes every row it touches`);
  process.exit(1);
}
process.env.ENCRYPTION_KEY ||= 'a'.repeat(64);
process.env.APP_DOMAIN = 'symplax.app';

let passed = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

// Which names already serve HTTPS, and where each name points.
const serving = new Set<string>();
const pointsAt: Record<string, string> = {};
(tls as any).connect = (opts: { servername: string }, onSecure: () => void) => {
  const socket: any = new EventEmitter();
  socket.destroy = () => {};
  setImmediate(() => (serving.has(opts.servername) ? onSecure() : socket.emit('error', new Error('ECONNREFUSED'))));
  return socket;
};
const fakeResolve4 = async (host: string) => { if (!pointsAt[host]) throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }); return [pointsAt[host]]; };
(dns as any).resolve4 = fakeResolve4;
// The sweep asks public resolvers first, through a Resolver of its own.
(dns as any).Resolver.prototype.resolve4 = fakeResolve4;

async function main() {
  const { prisma } = await import('../src/lib/prisma');
  const db = prisma as any;
  const { encrypt } = await import('../src/lib/encryption');
  const { requestCertificatesAfterDeploy } = await import('../src/services/ssl-retry.service');

  const tables = ['serverAction', 'deployment', 'server', 'user'];
  const wipe = async () => { for (const t of tables) await db[t].deleteMany({}).catch(() => {}); };
  await wipe();
  const user = await db.user.create({ data: { email: 'h@scratch.test', password: 'x', name: 'h', emailVerified: true } });
  const box = await db.server.create({ data: { name: 'box', ipAddress: '62.0.0.9', userId: user.id, status: 'online', password: encrypt('x'), agentSecret: encrypt('y') } });
  const mkApp = (name: string, domain: string | null, extra: any = {}) => db.deployment.create({ data: { name, userId: user.id, serverId: box.id, gitUrl: 'https://github.com/a/b', branch: 'main', status: 'deployed', subdomain: `${name}.symplax.app`, domain: domain ?? `${name}.symplax.app`, envVars: {}, ...extra } });
  const requests = async (appId: string) => (await db.serverAction.findMany({ where: { type: 'enable_ssl', payload: { path: ['appId'], equals: appId } } })).map((a: any) => a.payload.domain).sort();

  // ── a new app with a custom domain pointed at its server ─────────────
  pointsAt['api.vyrdly.test'] = '62.0.0.9';
  serving.add('studyx.symplax.app'); // Cloudflare's edge answers for our names
  const fresh = await mkApp('studyx', 'api.vyrdly.test');
  await requestCertificatesAfterDeploy(fresh.id);
  check('as the first deploy goes live, the custom domain\'s certificate is asked for at once', JSON.stringify(await requests(fresh.id)) === JSON.stringify(['api.vyrdly.test']), JSON.stringify(await requests(fresh.id)));
  check('and the attempt is stamped, so the sweep does not ask again on top', !!(await db.deployment.findUnique({ where: { id: fresh.id } })).sslLastAttemptAt);

  // ── a second deploy a minute later ───────────────────────────────────
  await requestCertificatesAfterDeploy(fresh.id);
  check('a deploy straight after does not ask twice while the first request may be running', (await requests(fresh.id)).length === 1);

  // ── the deploy after the certificate exists ──────────────────────────
  serving.add('api.vyrdly.test');
  await db.deployment.update({ where: { id: fresh.id }, data: { sslLastAttemptAt: new Date(Date.now() - 3600_000) } });
  await requestCertificatesAfterDeploy(fresh.id);
  check('once it serves HTTPS, later deploys ask for nothing', (await requests(fresh.id)).length === 1);

  // ── a custom domain not pointed here yet ─────────────────────────────
  const early = await mkApp('early', 'shop.elsewhere.test');
  serving.add('early.symplax.app');
  await requestCertificatesAfterDeploy(early.id);
  check('a domain whose DNS points elsewhere is not asked for, which would only burn a rate-limit slot', (await requests(early.id)).length === 0);

  // ── our own subdomain with no certificate behind it ──────────────────
  const bare = await mkApp('bare', null);
  await requestCertificatesAfterDeploy(bare.id);
  check('a symplax.app address that does not serve HTTPS is asked for, whatever its DNS says', JSON.stringify(await requests(bare.id)) === JSON.stringify(['bare.symplax.app']));

  // ── never fails a deploy ─────────────────────────────────────────────
  let threw = false;
  try { await requestCertificatesAfterDeploy('no-such-app'); } catch { threw = true; }
  check('an app that is gone is a no-op, not an error', !threw);

  // ── wired in, on every path ──────────────────────────────────────────
  const src = (f: string) => readFileSync(join(__dirname, '../src', f), 'utf8');
  check('the agent result handler asks for certificates when a deploy goes live', /if \(data\.status === 'completed'\) \{[^}]*requestCertificatesAfterDeploy\(deploymentId\)/.test(src('routes/agent.routes.ts')));
  const build = src('routes/build.routes.ts');
  check('the build path sends nginx every name, not only the custom domain', /type: 'app_pull_deploy',[\s\S]{0,900}domains: DeploymentService\.domainsFor\(deployment\)/.test(build));
  const dep = src('routes/deployment.routes.ts');
  check('so does redeploying the last image, and rolling back', (dep.match(/domains: DeploymentService\.domainsFor\(deployment\)/g) || []).length >= 2);

  await wipe();
  await prisma.$disconnect();
  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
