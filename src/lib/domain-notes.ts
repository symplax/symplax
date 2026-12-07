// Shared by the Domains card and the new-app form's domain hint.

/** What is in the way, once DNS points here. Null when only waiting for the certificate. */
export function blockerNote(name: string, s: { ipv6?: string[]; caaBlocked?: boolean; lastError?: string | null }): string | null {
  if (s.caaBlocked) return `A CAA record on this domain does not allow Let's Encrypt, so no certificate can be issued. Add letsencrypt.org to it at your DNS provider.`;
  if (s.ipv6?.length) return `${name} also has an IPv6 (AAAA) record, ${s.ipv6.join(', ')}. If that is not this server, remove it: certificate checks try it first.`;
  if (s.lastError) return `The last attempt failed: ${s.lastError} Symplax tries again on its own.`;
  return null;
}
