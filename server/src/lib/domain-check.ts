/**
 * Where a custom domain points, asked before it is saved.
 *
 * A domain was accepted with no look at its DNS. Someone moving from another host
 * typed api.example.com while it still pointed at the old one; Symplax set it up,
 * the certificate could never be issued, and nothing said why. This answers, while
 * the domain is being typed, whether it already points at the chosen server, and if
 * not, the exact record to add. It never blocks: a domain is often added first and
 * pointed afterwards.
 */
import { publicResolve4, domainBlockers } from '../services/ssl-retry.service';
import { dnsRecordName } from './domain-alias';

export type DomainPointing =
  /** Its A record is this server. */
  | 'here'
  /** It resolves to Cloudflare's proxy, which hides where it really points. */
  | 'cloudflare'
  /** It resolves, to somewhere else (often the host being moved away from). */
  | 'elsewhere'
  /** It has no A record yet. */
  | 'missing';

export interface DomainCheck {
  domain: string;
  pointing: DomainPointing;
  resolvedTo: string[];
  requiredRecord: { type: 'A'; name: string; value: string; full: string };
  /** An AAAA record sends some visitors, and Let's Encrypt, somewhere else. */
  ipv6: string[];
  /** A CAA record that keeps Let's Encrypt from issuing for it. */
  caaBlocked: boolean;
}

// Cloudflare's published IPv4 ranges (cloudflare.com/ips-v4). A proxied record
// answers with these, never with the origin, so "points elsewhere" would be wrong.
const CLOUDFLARE_V4 = [
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18',
  '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17',
  '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
];

function ipToInt(ip: string): number | null {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return null;
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

export function isCloudflareIp(ip: string): boolean {
  const n = ipToInt(ip);
  if (n === null) return false;
  return CLOUDFLARE_V4.some((cidr) => {
    const [base, bits] = cidr.split('/');
    const mask = bits === '0' ? 0 : (~0 << (32 - Number(bits))) >>> 0;
    return ((n & mask) >>> 0) === ((ipToInt(base)! & mask) >>> 0);
  });
}

export function classifyPointing(resolvedTo: string[], serverIp: string): DomainPointing {
  if (resolvedTo.length === 0) return 'missing';
  if (resolvedTo.includes(serverIp)) return 'here';
  if (resolvedTo.every(isCloudflareIp)) return 'cloudflare';
  return 'elsewhere';
}

/** Lower case, no scheme, path or trailing dot: what someone pastes from a browser. */
export function normaliseDomain(input: string): string {
  return input.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/?#].*$/, '').replace(/\.$/, '');
}

export function isValidDomain(domain: string): boolean {
  return /^(?=.{1,253}$)(?!-)([a-z0-9-]{1,63}(?<!-)\.)+[a-z]{2,63}$/.test(domain);
}

export async function checkDomain(domain: string, serverIp: string): Promise<DomainCheck> {
  const [resolvedTo, blockers] = await Promise.all([
    // A name that does not exist yet is the common case, not an error.
    publicResolve4(domain).catch(() => [] as string[]),
    domainBlockers(domain),
  ]);
  return {
    domain,
    pointing: classifyPointing(resolvedTo, serverIp),
    resolvedTo,
    requiredRecord: { type: 'A', name: dnsRecordName(domain), value: serverIp, full: domain },
    ipv6: blockers.ipv6,
    caaBlocked: blockers.caaBlocked,
  };
}
