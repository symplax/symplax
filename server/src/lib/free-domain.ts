/**
 * The free address every app gets until it has a domain of its own.
 *
 * Hosted: <app>.symplax.app, a record Symplax creates in its own Cloudflare zone.
 *
 * Self-hosted: there is no zone to create records in, so the address is
 * <app>.<1-2-3-4>.sslip.io. sslip.io answers any name ending in an IP address
 * with that address, so it works with no DNS setup at all, and because sslip.io
 * is on the public suffix list each server's names get their own Let's Encrypt
 * certificates and rate limit. It depends on a free public service Symplax does
 * not run, so it is shown as temporary: the lasting answer is the owner's own
 * domain.
 */
import { isSelfHosted } from './instance';

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** The zone an app's free name sits under on this server, or null when there is none. */
export function freeZoneFor(serverIp: string | null | undefined, env: NodeJS.ProcessEnv = process.env): string | null {
  if (!isSelfHosted(env)) return env.APP_DOMAIN || 'symplax.app';
  const m = IPV4.exec((serverIp || '').trim());
  if (!m || m.slice(1).some((o) => Number(o) > 255)) return null;
  return `${m.slice(1).join('-')}.sslip.io`;
}

/** A free sslip.io address, which the dashboard labels temporary. */
export function isTemporaryDomain(host: string | null | undefined): boolean {
  return !!host && /\.\d{1,3}-\d{1,3}-\d{1,3}-\d{1,3}\.sslip\.io$/i.test(host);
}
