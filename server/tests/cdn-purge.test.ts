/**
 * After a deploy, Cloudflare stops serving the old version's files.
 *
 * Every *.symplax.app name is proxied through Cloudflare, which keeps what an app
 * marks cacheable. Next.js marks its share image `immutable` for a year, so a
 * redeploy kept showing the old one. The purge runs when a deploy goes live.
 *
 *     npx tsx tests/cdn-purge.test.ts
 */
process.env.CLOUDFLARE_API_TOKEN = 'cf-test-token';
process.env.CLOUDFLARE_ZONE_ID = 'zone123';
process.env.APP_DOMAIN = 'symplax.app';

import { readFileSync } from 'fs';
import { join } from 'path';

let passed = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

async function main() {
  const sent: { url: string; init: any }[] = [];
  let reply: () => Promise<Response> = async () => new Response(JSON.stringify({ success: true }), { status: 200 });
  (globalThis as any).fetch = async (url: string, init: any) => { sent.push({ url, init }); return reply(); };
  const logged: string[] = [];
  console.error = (...a: unknown[]) => { logged.push(a.join(' ')); };
  const { purgeAppCache } = await import('../src/services/cloudflare.service');

  await purgeAppCache(['shop.symplax.app', 'shop.example.com', null, 'shop.symplax.app']);
  check('it purges the app\'s symplax.app address from this zone', sent.length === 1 && sent[0].url === 'https://api.cloudflare.com/client/v4/zones/zone123/purge_cache' && sent[0].init.method === 'POST');
  check('by hostname, once each, leaving custom domains alone: they are not on this zone', JSON.stringify(JSON.parse(sent[0].init.body)) === JSON.stringify({ hosts: ['shop.symplax.app'] }), sent[0]?.init.body);
  check('with the zone token', sent[0].init.headers.Authorization === 'Bearer cf-test-token');

  sent.length = 0;
  await purgeAppCache(['shop.example.com', null, undefined, 'evil.symplax.app.example.com']);
  check('nothing on this zone, nothing sent', sent.length === 0);

  reply = async () => new Response(JSON.stringify({ success: false, errors: [{ message: 'Authentication error' }] }), { status: 403 });
  let threw = false;
  try { await purgeAppCache(['shop.symplax.app']); } catch { threw = true; }
  check('a refused purge never fails the deploy, and is logged with Cloudflare\'s reason', !threw && logged.some((l) => /Authentication error/.test(l) && /shop\.symplax\.app/.test(l)), logged.join(' | '));
  reply = async () => { throw new Error('network down'); };
  threw = false;
  try { await purgeAppCache(['shop.symplax.app']); } catch { threw = true; }
  check('nor does an unreachable Cloudflare', !threw && logged.some((l) => /network down/.test(l)));

  const agentSrc = readFileSync(join(__dirname, '../src/routes/agent.routes.ts'), 'utf8');
  check('the agent result handler purges when a deploy or rollback goes live', /if \(data\.status === 'completed'\) \{\s*void purgeAppCache\(\[\(updatedDeployment as any\)\.subdomain, \(updatedDeployment as any\)\.domain\]\);/.test(agentSrc));

  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}
main().catch((e) => { process.stdout.write(String(e) + '\n'); process.exit(1); });
