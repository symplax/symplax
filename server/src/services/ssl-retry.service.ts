import cron from 'node-cron';
import dns from 'dns/promises';
import tls from 'tls';
import { prisma } from '../lib/prisma';
import { redirectsFor, ALIAS_MIN_AGENT_VERSION } from '../lib/domain-alias';
import { meetsMinimumVersion } from '../lib/marketplace-catalog';
import { sendEmail } from '../lib/email';
import { getUserNotifPrefs } from '../lib/user-prefs';
import { getCertificateExpiringTemplate, getCertificateStuckTemplate } from '../templates/email-templates';

/**
 * Give an app HTTPS as soon as its DNS finally points at us.
 *
 * Certificates are only ever attempted during a deploy. When someone adds a
 * custom domain, its DNS almost always still points at wherever the app used
 * to live, so the certificate request fails - and then nothing ever tries
 * again. They fix the DNS record an hour later, nothing happens, and they
 * have no way to know a redeploy is what they are missing. Two users have now
 * reached support with a dead HTTPS site for exactly this reason, and both
 * times the fix was a command someone ran by hand.
 *
 * So: notice that the DNS now resolves to the app's own server, and ask for
 * the certificate without anyone having to redeploy or ask.
 */

const CHECK_CRON = '*/10 * * * *';

/**
 * A domain added in the last hour is looked at every minute: someone is usually
 * sitting on the Domains card waiting for it. After that, the ten-minute sweep.
 */
const FAST_CHECK_CRON = '* * * * *';
const FAST_WINDOW_MS = 60 * 60 * 1000;
/** Let's Encrypt allows five failed validations per name per hour. */
const FAST_RETRY_AFTER_MS = 15 * 60 * 1000;

/** Pointing here for this long with no HTTPS means the self-healing has not worked. */
const STUCK_AFTER_MS = 30 * 60 * 1000;
/**
 * Renewal is ours. certbot's own timer comes with the OS package and usually renews at
 * 30 days left, but it is not enabled everywhere and nothing reported on it. From 25
 * days Symplax asks for itself: enable_ssl runs certbot, which renews a certificate
 * that is due and leaves one that is not, and reports the new expiry.
 */
const RENEW_DAYS = 25;
/** Eleven days of hourly attempts have failed by here, so a person needs to look. */
const EXPIRY_ALERT_DAYS = 14;
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || process.env.EMAIL_FROM_ADDRESS || 'hello@symplax.com';
/** The "still has no HTTPS" email goes to owners too. Wording approved by David 2026-11-05. */
const NOTIFY_OWNERS = true;

/**
 * Wait this long between attempts for the same app.
 *
 * Let's Encrypt rate-limits failures, and the common case here is a domain
 * that will not resolve correctly for hours or days. Retrying every ten
 * minutes would spend that budget on a question whose answer has not changed.
 */
const RETRY_AFTER_MS = 60 * 60 * 1000;

/** How long a certificate request may still be running after it was sent. */
const IN_FLIGHT_MS = 3 * 60 * 1000;

/**
 * Does this name actually serve HTTPS?
 *
 * Asked rather than inferred, because sslEnabled lies. The agent sets it when
 * certbot reports a certificate issued, which is not the same as the site
 * serving it: certbot can obtain a certificate for a name and then find no
 * nginx server block to install it into, leaving the app with a valid
 * certificate on disk, no 443 listener, and sslEnabled true. That happened to
 * a live app, and because this sweep filtered on the flag it would never have
 * looked at it again.
 */
export async function servesHttps(host: string, opts: { port?: number; ca?: string } = {}): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = tls.connect(
      {
        host,
        port: opts.port ?? 443,
        ...(opts.ca ? { ca: opts.ca } : {}),
        servername: host,
        timeout: 8000,
        // Validated, not merely answered.
        //
        // This was `rejectUnauthorized: false`, which made the check "is
        // something listening on 443" rather than "does this name serve a
        // certificate a browser would accept". Those differ in exactly the
        // case this sweep exists for.
        //
        // What happened: an app had a certificate for its symplax.app
        // subdomain, then someone added a custom domain. nginx answered 443
        // for the new name using the old certificate, the handshake succeeded
        // because nothing was being verified, and the sweep concluded the new
        // domain was already fine. It skipped it every ten minutes for four
        // days while the customer's site showed a certificate error, and the
        // one thing that could have healed it was the thing deciding not to.
        //
        // Verifying means a certificate that is self-signed, expired, or
        // issued for a different name all read as "not serving HTTPS", which
        // is what a visitor sees and therefore what this should act on.
        rejectUnauthorized: true,
      },
      () => { socket.destroy(); resolve(true); }
    );
    // Covers a failed handshake and a rejected certificate alike. The
    // distinction does not matter here: both mean this name does not serve
    // HTTPS that anyone can use, and both want a certificate requested.
    socket.on('error', () => { socket.destroy(); resolve(false); });
    socket.on('timeout', () => { socket.destroy(); resolve(false); });
  });
}

/**
 * Public resolvers, not this machine's. Let's Encrypt asks the domain's own
 * nameservers, so a cached answer here says nothing about whether a certificate
 * would be issued, and the host's resolver holds an old record for as long as its
 * old TTL. A customer moved a record off Vercel: every public resolver had the new
 * address within a minute, and this sweep went on seeing Vercel for another half
 * hour, so the site sat on HTTP with nothing wrong.
 */
const publicDns = new dns.Resolver({ timeout: 4000, tries: 2 });
publicDns.setServers(['1.1.1.1', '8.8.8.8']);

/** What the internet sees for a hostname, or the local answer if that lookup fails. */
export async function publicResolve4(host: string): Promise<string[]> {
  try {
    return await publicDns.resolve4(host);
  } catch (err: any) {
    // A name that does not exist is an answer. Anything else (a blocked or slow
    // resolver) is not, so fall back to this machine's view.
    if (err?.code === 'ENOTFOUND' || err?.code === 'ENODATA') throw err;
    return dns.resolve4(host);
  }
}

/**
 * Does a CAA record forbid Let's Encrypt for this name?
 *
 * CAA is inherited: the closest name that has any records decides, walking up.
 * Any lookup failure reads as "not blocked", so a slow resolver never stops a
 * certificate from being attempted.
 */
export async function caaBlocksLetsEncrypt(host: string): Promise<boolean> {
  const labels = host.split('.');
  for (let i = 0; i < labels.length - 1; i++) {
    let records: { issue?: string }[] = [];
    try {
      records = await publicDns.resolveCaa(labels.slice(i).join('.'));
    } catch {
      continue;
    }
    const issuers = records.filter((r) => r.issue !== undefined).map((r) => String(r.issue).split(';')[0].trim().toLowerCase());
    if (issuers.length) return !issuers.includes('letsencrypt.org');
    if (records.length) return false;
  }
  return false;
}

/**
 * What can stop a certificate even when the A record is right.
 *
 * An AAAA record is only a warning: Let's Encrypt prefers IPv6, so one pointing
 * somewhere else that answers fails validation, but it may be this server.
 */
export async function domainBlockers(host: string): Promise<{ ipv6: string[]; caaBlocked: boolean }> {
  const [ipv6, caaBlocked] = await Promise.all([
    publicDns.resolve6(host).catch(() => [] as string[]),
    caaBlocksLetsEncrypt(host),
  ]);
  return { ipv6, caaBlocked };
}

/** Resolve a hostname to IPv4, treating any failure as "not pointing here". */
async function resolvesTo(host: string, ip: string): Promise<boolean> {
  try {
    const addresses = await publicResolve4(host);
    return addresses.includes(ip);
  } catch {
    return false;
  }
}

/**
 * Records a certificate the agent says it installed. The app's own HTTPS state is about its own
 * address: a certificate for its www or free address once marked the whole app as secured, put
 * that certificate's expiry on the Domains card, and cleared the error of the domain that had
 * just failed. Returns whether this one was the app's own.
 */
export async function recordIssuedCertificate(appId: string, name: string, expiryDate?: string | null): Promise<boolean> {
  const expires = expiryDate ? new Date(expiryDate) : null;
  const { count } = await prisma.deployment.updateMany({
    where: { id: appId, domain: name },
    data: {
      sslEnabled: true,
      sslIssuedAt: new Date(),
      sslLastError: null,
      ...(expires && !Number.isNaN(expires.getTime()) ? { sslExpiresAt: expires } : {}),
    },
  });
  return count > 0;
}

type CertificateCandidate = {
  id: string; name: string; domain: string | null; subdomain: string | null; serverId: string;
  redirectWww: boolean;
  server: { ipAddress: string; agentVersion: string | null } | null;
};

/**
 * Ask for a certificate for every name of this app that does not serve HTTPS yet.
 * Returns how many were requested. Shared by the sweep and by a deploy going live.
 */
async function requestMissingCertificates(app: CertificateCandidate): Promise<number> {
  const ip = app.server?.ipAddress;
  if (!ip) return 0;

  // Which names are worth asking for a certificate for.
  //
  // A custom domain has to resolve to this server first. Asking for one
  // that points somewhere else is guaranteed to fail and spends a
  // rate-limit slot, which is the whole reason this backs off at all.
  //
  // Our own subdomains are exempt from that check, and they have to be.
  // Every *.symplax.app name is proxied through Cloudflare, so it resolves
  // to Cloudflare and never to the server - a DNS match would never happen
  // and the free subdomain could never self-heal, which is precisely the
  // case that sent two users to support. We created that record ourselves
  // pointing at this machine, and HTTP-01 validation does pass through the
  // proxy (confirmed by issuing one this way by hand), so the honest check
  // is "is this ours", not "does DNS match".
  const zone = `.${process.env.APP_DOMAIN || 'symplax.app'}`;
  const names: { name: string; why: string }[] = [];
  // Deduped: domain and subdomain hold the same value whenever no custom
  // domain is set, and without this that app gets two identical certificate
  // requests every sweep.
  //
  // The www redirect is a name of its own with its own certificate, asked for
  // only from agents that write its nginx block: certbot --nginx on a name no
  // block serves would graft it onto whichever block it picks.
  const aliases = meetsMinimumVersion(app.server?.agentVersion, ALIAS_MIN_AGENT_VERSION) ? redirectsFor(app).map((r) => r.from) : [];
  const unique = [...new Set([app.domain, app.subdomain, ...aliases].filter(Boolean) as string[])];
  for (const name of unique) {
    // Already serving HTTPS: nothing to do, whatever the flag says.
    if (await servesHttps(name)) continue;
    if (name.endsWith(zone)) names.push({ name, why: 'our subdomain, not serving HTTPS' });
    else if (await resolvesTo(name, ip)) {
      // Certain to fail, so not worth a rate-limit slot. The Domains card says why.
      if (await caaBlocksLetsEncrypt(name)) { console.log(`[ssl-retry] ${app.name}: CAA forbids Let's Encrypt for ${name}`); continue; }
      names.push({ name, why: `resolves to ${ip}, not serving HTTPS` });
    }
  }
  if (names.length === 0) return 0;

  // Stamped before dispatching, not after. The agent runs this
  // asynchronously, so waiting for a result would let the next sweep start
  // a second request for the same app while the first is still going.
  await prisma.deployment.update({
    where: { id: app.id },
    data: { sslLastAttemptAt: new Date() },
  });

  for (const { name, why } of names) {
    await prisma.serverAction.create({
      data: {
        serverId: app.serverId,
        type: 'enable_ssl',
        status: 'pending',
        // The redirects ride along so the agent writes the www file before
        // certbot looks for a site answering to it.
        payload: { domain: name, appId: app.id, redirects: redirectsFor(app) },
      },
    });
    console.log(`[ssl-retry] ${app.name}: requesting a certificate for ${name} (${why})`);
  }
  return names.length;
}

/**
 * Right after a deploy goes live, rather than at the next sweep.
 *
 * A new app has no certificate, so until one is issued Cloudflare cannot reach
 * its symplax.app address (521) and its custom domain has no HTTPS at all. The
 * sweep runs every ten minutes, so a customer who had just deployed watched a
 * dead site for up to ten minutes and reasonably concluded the deploy broke it.
 *
 * Costs one TLS probe per name on an app that already has HTTPS, which is every
 * deploy after the first. Skipped while a request from the last few minutes may
 * still be running, so two deploys in a row do not ask twice.
 */
export async function requestCertificatesAfterDeploy(deploymentId: string): Promise<void> {
  try {
    const app = await prisma.deployment.findUnique({
      where: { id: deploymentId },
      select: { id: true, name: true, domain: true, subdomain: true, redirectWww: true, serverId: true, sslLastAttemptAt: true, server: { select: { ipAddress: true, agentVersion: true } } },
    });
    if (!app?.domain && !app?.subdomain) return;
    if (app.sslLastAttemptAt && Date.now() - app.sslLastAttemptAt.getTime() < IN_FLIGHT_MS) return;
    await requestMissingCertificates(app);
  } catch (err) {
    console.error('[ssl-retry] after-deploy check failed:', err);
  }
}

/**
 * One pass. Exported so it can be driven from a test or run by hand.
 */
export async function runSslRetrySweep(opts: { recentOnly?: boolean } = {}): Promise<{ checked: number; requested: number }> {
  const cutoff = new Date(Date.now() - (opts.recentOnly ? FAST_RETRY_AFTER_MS : RETRY_AFTER_MS));

  const candidates = await prisma.deployment.findMany({
    where: {
      // 'failed' belongs here as much as 'deployed'. A deploy that fails late
      // leaves the previous version running and serving traffic, so the app is
      // live and needs a certificate like any other. The app that prompted all
      // of this was in exactly that state, serving fine behind a failed
      // deploy, so a 'deployed'-only filter would have skipped the one case it
      // was written for.
      //
      // The cost is an occasional wasted attempt on an app that never deployed
      // at all and has no nginx block for certbot to attach to. That fails
      // cleanly and backs off for an hour.
      status: { in: ['deployed', 'failed'] },
      // Deliberately not filtered on sslEnabled. The flag only records that
      // certbot issued a certificate, not that the site serves one, and an
      // app was found live with a valid certificate on disk, no 443 listener
      // and the flag set to true. Port 443 is probed per name below instead.
      domain: { not: null },
      ...(opts.recentOnly ? { domainSetAt: { gte: new Date(Date.now() - FAST_WINDOW_MS) } } : {}),
      OR: [{ sslLastAttemptAt: null }, { sslLastAttemptAt: { lt: cutoff } }],
      server: { status: 'online' },
    },
    select: {
      id: true,
      name: true,
      domain: true,
      subdomain: true,
      redirectWww: true,
      serverId: true,
      server: { select: { ipAddress: true, agentVersion: true } },
    },
  });

  let requested = 0;
  for (const app of candidates) requested += await requestMissingCertificates(app);

  return { checked: candidates.length, requested };
}

/** When the certificate this name serves runs out, or null if it serves none we can read. */
function certificateExpiry(host: string): Promise<Date | null> {
  return new Promise((resolve) => {
    const socket = tls.connect({ host, port: 443, servername: host, timeout: 8000, rejectUnauthorized: true }, () => {
      const validTo = socket.getPeerCertificate()?.valid_to;
      socket.destroy();
      resolve(validTo ? new Date(validTo) : null);
    });
    socket.on('error', () => { socket.destroy(); resolve(null); });
    socket.on('timeout', () => { socket.destroy(); resolve(null); });
  });
}

/** Ask for a renewal, at most once an hour per app. */
async function requestRenewal(app: { id: string; name: string; domain: string | null; subdomain: string | null; serverId: string; redirectWww: boolean; sslLastAttemptAt: Date | null }, name: string, now: number): Promise<boolean> {
  if (app.sslLastAttemptAt && now - app.sslLastAttemptAt.getTime() < RETRY_AFTER_MS) return false;
  await prisma.deployment.update({ where: { id: app.id }, data: { sslLastAttemptAt: new Date(now) } });
  await prisma.serverAction.create({
    data: { serverId: app.serverId, type: 'enable_ssl', status: 'pending', payload: { domain: name, appId: app.id, redirects: redirectsFor(app) } },
  });
  console.log(`[ssl-watch] ${app.name}: renewing the certificate for ${name}`);
  return true;
}

type WatchDeps = { send?: typeof sendEmail; now?: number; notifyOwners?: boolean; expiry?: (host: string) => Promise<Date | null> };

/** To David always, and to the app's owner if this alert is theirs and they want deploy emails. */
async function alert(app: { id: string; name: string; userId: string }, subject: string, html: (name: string) => string, deps: WatchDeps, owner = true) {
  const send = deps.send ?? sendEmail;
  await send({ to: ADMIN_EMAIL, subject: `[Symplax ops] ${subject}`, html: html('David') });
  if (!owner || !(deps.notifyOwners ?? NOTIFY_OWNERS)) return;
  const prefs = await getUserNotifPrefs(app.userId);
  if (!prefs.deployments) return;
  const user = await prisma.user.findUnique({ where: { id: app.userId }, select: { email: true, name: true } });
  if (user?.email) await send({ to: user.email, subject, html: html(user.name || 'there') });
}

/**
 * The net under the sweep. It renews what is due, and says so when healing has not
 * worked:
 *
 * - Under 25 days left: Symplax renews it. Nobody is told; this is routine.
 * - Under 14 days left: renewal keeps failing, and David is told. Not the customer:
 *   a certificate is ours to keep alive, and there is nothing for them to do yet.
 * - Pointing at this server with no HTTPS for 30 minutes: David and the owner are
 *   told. That covers a certificate that really expired, too.
 *
 * A symplax.app name is answered by Cloudflare's certificate, so what the server
 * holds for one cannot be probed: it is renewed from the recorded expiry instead.
 */
export async function runSslWatch(deps: WatchDeps = {}): Promise<{ stuck: number; expiring: number; renewing: number }> {
  const now = deps.now ?? Date.now();
  const expiry = deps.expiry ?? certificateExpiry;
  const zone = `.${process.env.APP_DOMAIN || 'symplax.app'}`;
  const apps = await prisma.deployment.findMany({
    where: { status: { in: ['deployed', 'failed'] }, domain: { not: null }, server: { status: 'online' } },
    select: { id: true, name: true, userId: true, domain: true, subdomain: true, serverId: true, redirectWww: true, sslExpiresAt: true, sslLastAttemptAt: true, sslLastError: true, sslStuckSince: true, sslStuckAlertedAt: true, sslExpiryAlertedAt: true, server: { select: { ipAddress: true } } },
  });

  let stuck = 0;
  let expiring = 0;
  let renewing = 0;
  for (const app of apps) {
    const domain = app.domain!;
    const ip = app.server?.ipAddress;
    if (!ip) continue;
    try {
      if (domain.endsWith(zone)) {
        const left = app.sslExpiresAt ? (app.sslExpiresAt.getTime() - now) / 86_400_000 : Infinity;
        if (left < RENEW_DAYS && await requestRenewal(app, domain, now)) renewing++;
        continue;
      }
      if (await servesHttps(domain)) {
        if (app.sslStuckSince || app.sslStuckAlertedAt) {
          await prisma.deployment.update({ where: { id: app.id }, data: { sslStuckSince: null, sslStuckAlertedAt: null } });
        }
        const expires = await expiry(domain);
        if (!expires) continue;
        // certbot's own timer may have renewed it, so what the card shows follows the real certificate.
        if (app.sslExpiresAt?.getTime() !== expires.getTime()) {
          await prisma.deployment.update({ where: { id: app.id }, data: { sslExpiresAt: expires } });
        }
        const days = Math.floor((expires.getTime() - now) / 86_400_000);
        if (days < RENEW_DAYS && await requestRenewal(app, domain, now)) renewing++;
        if (days >= EXPIRY_ALERT_DAYS) {
          if (app.sslExpiryAlertedAt) await prisma.deployment.update({ where: { id: app.id }, data: { sslExpiryAlertedAt: null } });
        } else if (!app.sslExpiryAlertedAt) {
          await alert(app, `The HTTPS certificate for ${domain} expires in ${days} days`, (name) => getCertificateExpiringTemplate(name, app.name, domain, days, app.sslLastError), deps, false);
          await prisma.deployment.update({ where: { id: app.id }, data: { sslExpiryAlertedAt: new Date(now) } });
          expiring++;
        }
        continue;
      }

      if (!(await resolvesTo(domain, ip))) {
        // Waiting on the customer's DNS is not stuck.
        if (app.sslStuckSince) await prisma.deployment.update({ where: { id: app.id }, data: { sslStuckSince: null } });
        continue;
      }
      if (!app.sslStuckSince) {
        await prisma.deployment.update({ where: { id: app.id }, data: { sslStuckSince: new Date(now) } });
        continue;
      }
      if (!app.sslStuckAlertedAt && now - app.sslStuckSince.getTime() >= STUCK_AFTER_MS) {
        await alert(app, `${domain} still has no HTTPS`, (name) => getCertificateStuckTemplate(name, app.name, domain, app.sslLastError), deps);
        await prisma.deployment.update({ where: { id: app.id }, data: { sslStuckAlertedAt: new Date(now) } });
        stuck++;
      }
    } catch (err) {
      // One app's failure must not stop every other app being watched.
      console.error(`[ssl-watch] ${app.name}:`, err);
    }
  }
  return { stuck, expiring, renewing };
}

export function startSslRetryScheduler(): void {
  let fastRunning = false;
  cron.schedule(FAST_CHECK_CRON, () => {
    if (fastRunning) return;
    fastRunning = true;
    runSslRetrySweep({ recentOnly: true })
      .catch((err) => console.error('[ssl-retry] fast sweep failed:', err))
      .finally(() => { fastRunning = false; });
  });
  cron.schedule(CHECK_CRON, () => {
    runSslRetrySweep()
      .then(({ requested }) => {
        if (requested > 0) console.log(`[ssl-retry] requested ${requested} certificate(s)`);
      })
      .catch((err) => console.error('[ssl-retry] sweep failed:', err));
    runSslWatch().catch((err) => console.error('[ssl-watch] failed:', err));
  });
  console.log('[ssl-retry] scheduler started: new domains every minute, everything every 10 minutes');
}
