/**
 * The free address an app gets until it has a domain of its own. Mirrors
 * server/src/lib/free-domain.ts: <app>.symplax.app when hosted, and on a
 * self-hosted install <app>.<1-2-3-4>.sslip.io, which needs no DNS setup but
 * rests on a free public service, so it is shown as temporary.
 */
export function freeZoneFor(selfHosted: boolean, serverIp?: string | null): string | null {
  if (!selfHosted) return 'symplax.app';
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec((serverIp || '').trim());
  return m ? `${m.slice(1).join('-')}.sslip.io` : null;
}

export function isTemporaryDomain(host: string | null | undefined): boolean {
  return !!host && /\.\d{1,3}-\d{1,3}-\d{1,3}-\d{1,3}\.sslip\.io$/i.test(host);
}
