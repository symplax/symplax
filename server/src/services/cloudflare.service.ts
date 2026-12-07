const CF_TOKEN  = process.env.CLOUDFLARE_API_TOKEN!;
const CF_ZONE   = process.env.CLOUDFLARE_ZONE_ID!;
const APP_DOMAIN = process.env.APP_DOMAIN || 'symplax.app';

const cfHeaders = {
  'Authorization': `Bearer ${CF_TOKEN}`,
  'Content-Type': 'application/json',
};

const cfApi = (path: string) =>
  `https://api.cloudflare.com/client/v4/zones/${CF_ZONE}${path}`;

export async function createSubdomain(name: string, ip: string): Promise<void> {
  if (!CF_TOKEN || !CF_ZONE) return;

  // Check if record already exists
  const existing = await fetch(
    cfApi(`/dns_records?type=A&name=${name}.${APP_DOMAIN}`),
    { headers: cfHeaders }
  ).then(r => r.json()) as { result?: { id: string }[] };

  if (existing.result && existing.result.length > 0) {
    // Update existing
    const id = existing.result[0].id;
    await fetch(cfApi(`/dns_records/${id}`), {
      method: 'PUT',
      headers: cfHeaders,
      body: JSON.stringify({ type: 'A', name: `${name}.${APP_DOMAIN}`, content: ip, proxied: true, ttl: 1 }),
    });
  } else {
    // Create new
    await fetch(cfApi('/dns_records'), {
      method: 'POST',
      headers: cfHeaders,
      body: JSON.stringify({ type: 'A', name: `${name}.${APP_DOMAIN}`, content: ip, proxied: true, ttl: 1 }),
    });
  }
}

export async function deleteSubdomain(name: string): Promise<void> {
  if (!CF_TOKEN || !CF_ZONE) return;

  const existing = await fetch(
    cfApi(`/dns_records?type=A&name=${name}.${APP_DOMAIN}`),
    { headers: cfHeaders }
  ).then(r => r.json()) as { result?: { id: string }[] };

  if (existing.result && existing.result.length > 0) {
    await fetch(cfApi(`/dns_records/${existing.result[0].id}`), {
      method: 'DELETE',
      headers: cfHeaders,
    });
  }
}

/**
 * Drop what Cloudflare has cached for an app's *.symplax.app address.
 *
 * Every such name is proxied, and Cloudflare keeps whatever the app marks
 * cacheable. Next.js marks its metadata and hashed files `immutable` for a year,
 * so after a deploy the old share image (and anything else marked so) kept being
 * served from the edge. Called when a deploy or rollback goes live. Custom
 * domains are not on this zone, so they are left out.
 *
 * Never throws: a failed purge leaves stale files, not a failed deploy.
 */
export async function purgeAppCache(hosts: (string | null | undefined)[]): Promise<void> {
  if (!CF_TOKEN || !CF_ZONE) return;
  const ours = [...new Set(hosts.filter((h): h is string => !!h && h.endsWith(`.${APP_DOMAIN}`)))];
  if (ours.length === 0) return;
  try {
    const res = await fetch(cfApi('/purge_cache'), {
      method: 'POST',
      headers: cfHeaders,
      body: JSON.stringify({ hosts: ours }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = await res.json().catch(() => null) as { success?: boolean; errors?: { message?: string }[] } | null;
    if (!res.ok || !body?.success) {
      console.error(`[Cloudflare] cache purge for ${ours.join(', ')} failed (${res.status}): ${body?.errors?.map((e) => e.message).join('; ') || 'no detail'}`);
    }
  } catch (err: any) {
    console.error(`[Cloudflare] cache purge for ${ours.join(', ')} failed: ${err?.message || err}`);
  }
}

export function buildSubdomainName(appName: string): string {
  return appName
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 63);
}

export function getTestDomain(appName: string): string {
  return `${buildSubdomainName(appName)}.${APP_DOMAIN}`;
}
