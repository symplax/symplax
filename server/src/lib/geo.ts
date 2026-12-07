import geoip from 'geoip-lite';

// Local, offline IP-to-country lookup (bundled MaxMind-derived database,
// updated via `npm update geoip-lite`) - no external API call, no rate limit,
// no per-request network latency. Previously this called ipapi.co's free
// tier, which silently returned HTTP 200 with an error payload once its
// quota was exceeded, indistinguishable from a genuine "not Nigeria" result -
// exactly the failure mode that under real signup/login volume made currency
// detection unreliable. This has no equivalent failure mode: a lookup either
// finds the IP in the local database or it doesn't.
// 172.16.0.0–172.31.255.255 is the real RFC1918 private range - a bare
// startsWith('172.') is far broader than that and was catching real, public,
// geolocatable IPs too (e.g. carrier-grade NAT ranges like T-Mobile US's
// 172.32–172.63 block), silently defaulting anyone on one of those to USD
// without ever attempting a real lookup.
const isPrivate172 = (ip: string): boolean => {
  const match = ip.match(/^172\.(\d{1,3})\./);
  if (!match) return false;
  const second = parseInt(match[1], 10);
  return second >= 16 && second <= 31;
};

export const detectCurrency = async (ip?: string): Promise<string> => {
  // Strip IPv4-mapped IPv6 prefix (e.g. ::ffff:1.2.3.4 → 1.2.3.4)
  const cleaned = ip?.replace(/^::ffff:/, '');

  // Local / missing IP - skip lookup
  if (!cleaned || cleaned === '::1' || cleaned === '127.0.0.1' || cleaned.startsWith('10.') || cleaned.startsWith('192.168.') || isPrivate172(cleaned)) {
    return 'USD';
  }

  const result = geoip.lookup(cleaned);
  if (!result) {
    console.warn(`[Geo] No local geoip match for ${cleaned} — defaulting to USD (not a real detection)`);
    return 'USD';
  }

  return result.country === 'NG' ? 'NGN' : 'USD';
};
