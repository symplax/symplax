/**
 * HTTPS healing itself, and saying so when it cannot: public DNS over the host's
 * cache, CAA, the one-minute sweep for new domains, and the stuck and expiry alerts.
 *
 * Needs a THROWAWAY database; refuses unless its name contains "scratch".
 *
 *     DATABASE_URL=postgres://.../symplax_scratch npx tsx tests/ssl-watch.test.ts
 */
import { EventEmitter } from 'events';
import fs from 'fs';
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

const serving = new Set<string>();
const publicDnsAnswers: Record<string, string> = {};
const caa: Record<string, { issue?: string; issuewild?: string }[]> = {};
const aaaa: Record<string, string[]> = {};
(tls as any).connect = (opts: { servername: string }, onSecure: () => void) => {
  const socket: any = new EventEmitter();
  socket.destroy = () => {};
  setImmediate(() => (serving.has(opts.servername) ? onSecure() : socket.emit('error', new Error('ECONNREFUSED'))));
  return socket;
};
// The host's own resolver is stale: it never has the new record.
(dns as any).resolve4 = async () => ['216.198.79.65'];
(dns as any).Resolver.prototype.resolve4 = async (host: string) => {
  if (!publicDnsAnswers[host]) throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' });
  return [publicDnsAnswers[host]];
};
(dns as any).Resolver.prototype.resolve6 = async (host: string) => { if (!aaaa[host]) throw new Error('ENODATA'); return aaaa[host]; };
(dns as any).Resolver.prototype.resolveCaa = async (host: string) => { if (!caa[host]) throw new Error('ENODATA'); return caa[host]; };

const IP = '62.0.0.9';
const MIN = 60_000;

async function main() {
  const { prisma } = await import('../src/lib/prisma');
  const db = prisma as any;
  const { encrypt } = await import('../src/lib/encryption');
  const { runSslRetrySweep, runSslWatch, caaBlocksLetsEncrypt, domainBlockers } = await import('../src/services/ssl-retry.service');

  for (const t of ['serverAction', 'deployment', 'server', 'user']) await db[t].deleteMany({}).catch(() => {});
  const user = await db.user.create({ data: { email: 'h@scratch.test', password: 'x', name: 'h', emailVerified: true } });
  const box = await db.server.create({ data: { name: 'box', ipAddress: IP, userId: user.id, status: 'online', password: encrypt('x'), agentSecret: encrypt('y') } });
  const app = (domain: string, extra: object = {}) => db.deployment.create({ data: { name: domain, status: 'deployed', serverId: box.id, userId: user.id, domain, ...extra } });
  const requests = async () => (await db.serverAction.findMany({ where: { type: 'enable_ssl' } })).map((a: any) => a.payload.domain);

  // ── public DNS, not this host's cache ────────────────────────────────
  publicDnsAnswers['moved.example.com'] = IP;
  await app('moved.example.com');
  await runSslRetrySweep();
  check('a domain public DNS has moved here is asked for, whatever the host has cached', (await requests()).includes('moved.example.com'));

  // ── CAA ──────────────────────────────────────────────────────────────
  caa['example.org'] = [{ issue: 'pki.goog' }];
  check('a CAA on the parent that leaves out Let\'s Encrypt blocks it', await caaBlocksLetsEncrypt('api.example.org'));
  caa['example.net'] = [{ issue: 'pki.goog' }, { issue: 'letsencrypt.org; validationmethods=http-01' }];
  check('one that lists it does not', !(await caaBlocksLetsEncrypt('api.example.net')));
  caa['example.io'] = [{ issuewild: 'pki.goog' }];
  check('a wildcard-only CAA does not block an ordinary name', !(await caaBlocksLetsEncrypt('api.example.io')));
  check('no CAA at all does not block', !(await caaBlocksLetsEncrypt('api.nothing.dev')));
  caa['api.example.dev'] = [{ issue: 'letsencrypt.org' }]; caa['example.dev'] = [{ issue: 'pki.goog' }];
  check('the closest name decides', !(await caaBlocksLetsEncrypt('api.example.dev')));
  publicDnsAnswers['api.example.org'] = IP;
  await app('api.example.org');
  await runSslRetrySweep();
  check('a blocked name spends no rate-limit slot', !(await requests()).includes('api.example.org'));
  aaaa['six.example.com'] = ['2a00::1'];
  const b = await domainBlockers('six.example.com');
  check('an AAAA record is reported', b.ipv6[0] === '2a00::1' && !b.caaBlocked);

  // ── the one-minute sweep ─────────────────────────────────────────────
  publicDnsAnswers['fresh.example.com'] = IP; publicDnsAnswers['old.example.com'] = IP;
  const now = Date.now();
  await app('fresh.example.com', { domainSetAt: new Date(now - 5 * MIN) });
  await app('old.example.com', { domainSetAt: new Date(now - 3 * 60 * MIN) });
  await runSslRetrySweep({ recentOnly: true });
  const after = await requests();
  check('a domain added in the last hour is picked up by the fast sweep', after.includes('fresh.example.com'));
  check('an older one waits for the ten-minute sweep', !after.includes('old.example.com'));
  await db.serverAction.deleteMany({});
  await runSslRetrySweep({ recentOnly: true });
  check('and the fast sweep backs off after an attempt', !(await requests()).includes('fresh.example.com'));
  await db.deployment.updateMany({ where: { domain: 'fresh.example.com' }, data: { sslLastAttemptAt: new Date(now - 16 * MIN) } });
  await runSslRetrySweep({ recentOnly: true });
  check('for 15 minutes, not an hour', (await requests()).includes('fresh.example.com'));

  // ── the watch ────────────────────────────────────────────────────────
  await db.deployment.deleteMany({});
  const sent: any[] = [];
  const send = (async (m: any) => { sent.push(m); return { success: true }; }) as any;
  const row = (id: string) => db.deployment.findUnique({ where: { id } });
  publicDnsAnswers['stuck.example.com'] = IP;
  const stuck = await app('stuck.example.com', { sslLastError: 'Timeout during connect' });
  await runSslWatch({ send, notifyOwners: false, now });
  check('the first look starts the clock and alerts nobody', sent.length === 0 && !!(await row(stuck.id)).sslStuckSince);
  await runSslWatch({ send, notifyOwners: false, now: now + 29 * MIN });
  check('still nothing at 29 minutes', sent.length === 0);
  await runSslWatch({ send, notifyOwners: false, now: now + 31 * MIN });
  check('at 30 minutes David is told, with the reason', sent.length === 1 && /no HTTPS/.test(sent[0].subject) && /Timeout during connect/.test(sent[0].html), JSON.stringify(sent.map((m) => m.subject)));
  check('owners can be left out', !sent.some((m) => m.to === user.email));
  await runSslWatch({ send, notifyOwners: false, now: now + 41 * MIN });
  check('once, not on every sweep', sent.length === 1);
  serving.add('stuck.example.com');
  await runSslWatch({ send, notifyOwners: false, now: now + 50 * MIN, expiry: async () => new Date(now + 80 * 86_400_000) });
  const healed = await row(stuck.id);
  check('HTTPS working clears it, so a later problem alerts again', !healed.sslStuckSince && !healed.sslStuckAlertedAt);
  await db.deployment.delete({ where: { id: stuck.id } });

  sent.length = 0;
  publicDnsAnswers['elsewhere.example.com'] = '9.9.9.9';
  const away = await app('elsewhere.example.com', { sslStuckSince: new Date(now - 90 * MIN) });
  await runSslWatch({ send, notifyOwners: false, now });
  check('a domain pointing elsewhere is waiting on DNS, not stuck', sent.length === 0 && !(await row(away.id)).sslStuckSince);
  await db.deployment.delete({ where: { id: away.id } });

  serving.add('renew.example.com');
  const renew = await app('renew.example.com');
  await db.serverAction.deleteMany({});
  await runSslWatch({ send, notifyOwners: false, now, expiry: async () => new Date(now + 40 * 86_400_000) });
  check('40 days left is left alone', (await requests()).length === 0);
  check('and the real expiry is recorded for the card', (await row(renew.id)).sslExpiresAt?.getTime() === now + 40 * 86_400_000);
  await runSslWatch({ send, notifyOwners: false, now, expiry: async () => new Date(now + 20 * 86_400_000) });
  check('20 days left is renewed by Symplax, and nobody is told', (await requests()).join() === 'renew.example.com' && sent.length === 0);
  await runSslWatch({ send, notifyOwners: false, now: now + 10 * MIN, expiry: async () => new Date(now + 20 * 86_400_000) });
  check('at most once an hour', (await requests()).length === 1);
  await runSslWatch({ send, notifyOwners: false, now: now + 61 * MIN, expiry: async () => new Date(now + 20 * 86_400_000) });
  check('and it keeps trying', (await requests()).length === 2);
  await runSslWatch({ send, now, notifyOwners: true, expiry: async () => new Date(now + 10 * 86_400_000) });
  check('10 days left tells David, not the customer', sent.length === 1 && /expires in 10 days/.test(sent[0].subject) && sent[0].to !== user.email);
  await runSslWatch({ send, notifyOwners: false, now, expiry: async () => new Date(now + 10 * 86_400_000) });
  check('told once', sent.length === 1);
  await runSslWatch({ send, notifyOwners: false, now, expiry: async () => new Date(now + 85 * 86_400_000) });
  check('a renewal re-arms it', !(await row(renew.id)).sslExpiryAlertedAt);
  await db.deployment.delete({ where: { id: renew.id } });

  sent.length = 0;
  publicDnsAnswers['owner.example.com'] = IP;
  const owned = await app('owner.example.com', { sslStuckSince: new Date(now - 40 * MIN) });
  await runSslWatch({ send, now, notifyOwners: true });
  check('with owners on, the owner is told too', sent.some((m) => m.to === user.email));
  check('owners are on by default', /const NOTIFY_OWNERS = true/.test(fs.readFileSync(`${__dirname}/../src/services/ssl-retry.service.ts`, 'utf8')));
  await db.deployment.delete({ where: { id: owned.id } });

  const free = await app('free.symplax.app', { sslStuckSince: new Date(now - 90 * MIN), sslExpiresAt: new Date(now + 20 * 86_400_000) });
  sent.length = 0;
  await db.serverAction.deleteMany({});
  await runSslWatch({ send, notifyOwners: false, now });
  check('our own subdomains never alert', sent.length === 0);
  check('but are renewed from the recorded expiry', (await requests()).join() === 'free.symplax.app');
  await db.deployment.delete({ where: { id: free.id } });

  // ── order ────────────────────────────────────────────────────────────
  const read = (f: string) => fs.readFileSync(`${__dirname}/../src/${f}`, 'utf8');
  const route = read('routes/deployment.routes.ts');
  const updateBlock = route.slice(route.indexOf("type: 'app_update_domain'"), route.indexOf('[Domain Update] Failed to queue nginx update action'));
  check('saving a domain no longer queues a certificate beside the nginx change', !/triggerSsl/.test(updateBlock));
  check('the certificate waits for the agent to finish nginx', /action\.type === 'app_update_domain' && data\.status === 'completed'[\s\S]{0,200}requestCertificatesAfterDeploy/.test(read('routes/agent.routes.ts')));

  console.log(`\n${passed} passed, ${failures.length} failed`);
  await prisma.$disconnect();
  process.exit(failures.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
