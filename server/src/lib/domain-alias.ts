/**
 * The other half of a custom domain: www.example.com for example.com, or
 * example.com for www.example.com.
 *
 * Most people type www, and Symplax served only the exact name an app was
 * given, so a customer on example.com had to forward www at their registrar
 * by hand. Now the app answers on both and the other one redirects.
 *
 * Only for a domain that is a site's root (or its www): app.example.com is a
 * deliberate subdomain, and nobody means www.app.example.com.
 */

/** Second-level labels under which the registrable name has three parts: example.co.uk, example.com.ng. */
const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gov', 'edu', 'ac', 'ltd', 'plc', 'sch', 'mil', 'nom', 'me']);

function isRoot(host: string): boolean {
  const labels = host.split('.');
  if (labels.length === 2) return true;
  return labels.length === 3 && labels[2].length === 2 && SECOND_LEVEL.has(labels[1]);
}

/** The name that redirects to `domain`, or null when it has none. */
export function domainAliasFor(domain: string | null | undefined): string | null {
  if (!domain) return null;
  const host = domain.toLowerCase();
  const zone = `.${process.env.APP_DOMAIN || 'symplax.app'}`;
  if (host.endsWith(zone)) return null;
  if (host.startsWith('www.')) return isRoot(host.slice(4)) ? host.slice(4) : null;
  return isRoot(host) ? `www.${host}` : null;
}

/** What the agent writes: each alias and where it sends people. Empty when turned off. */
export function redirectsFor(deployment: { domain?: string | null; redirectWww?: boolean | null }): { from: string; to: string }[] {
  if (deployment.redirectWww === false) return [];
  const alias = domainAliasFor(deployment.domain);
  return alias ? [{ from: alias, to: deployment.domain!.toLowerCase() }] : [];
}

/**
 * Agents before this must not be asked for an alias certificate. 2.1.52 wrote the
 * redirect only on a deploy, so a certificate asked for before one went to
 * nginx's default site; 2.1.53 writes it with the certificate request and refuses
 * a name no site answers to.
 */
export const ALIAS_MIN_AGENT_VERSION = '2.1.53';

/**
 * The Name to type into a DNS provider: "@" for example.com, "www" for
 * www.example.com, "api" for api.example.com. Taking the first label, as this
 * used to, told someone adding example.com to create a record named "example".
 */
export function dnsRecordName(host: string): string {
  const labels = host.toLowerCase().split('.');
  for (let i = 0; i < labels.length - 1; i++) {
    if (isRoot(labels.slice(i).join('.'))) return i === 0 ? '@' : labels.slice(0, i).join('.');
  }
  return labels[0];
}
