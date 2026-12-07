/**
 * How Symplax authenticates to a customer's server, in one place.
 *
 * This decision was copied into five files and written differently in most of
 * them. Two offered the password and never the key, two offered the key and
 * never the password, and each was a separate outage waiting to happen,
 * because whichever credential a given server had drifted on was the one that
 * site would insist on.
 *
 * Both costs went real. A customer who disabled password authentication was
 * unreachable for a day while Symplax held a key that worked, and the error
 * said "All configured authentication methods failed", which reads as wrong
 * credentials rather than as the right one never being tried. Separately, the
 * recovery screen told that customer their SSH configuration was refusing
 * root when nothing of the sort was true: recovery had its own copy that only
 * ever sent the password.
 *
 * Two rules, and the order is as load-bearing as the contents:
 *
 *  - Offer everything we hold. A stored credential that is stale must not
 *    stop a working one being tried.
 *  - Key first. ssh2 builds its default order as ['none', 'password',
 *    'publickey'], so simply listing both sends the password first; sshd then
 *    logs "Failed password for root" on every connection before the key
 *    succeeds. Those are the lines fail2ban counts, and five of them is the
 *    server's own hardening banning the control plane. Which happened.
 */

export interface SshCredentials {
  privateKey?: string | null;
  password?: string | null;
}

/**
 * The auth fields for an ssh2 connect config, ready to spread in.
 *
 * Returns null when there is nothing to offer, so callers fail with their own
 * message rather than ssh2's, which says methods failed when none were tried.
 */
export function sshAuthConfig(creds: SshCredentials): {
  privateKey?: string;
  password?: string;
  authHandler: string[];
} | null {
  const privateKey = creds.privateKey || undefined;
  const password = creds.password || undefined;
  if (!privateKey && !password) return null;

  return {
    ...(privateKey ? { privateKey } : {}),
    ...(password ? { password } : {}),
    authHandler: [
      'none',
      ...(privateKey ? ['publickey'] : []),
      ...(password ? ['password'] : []),
    ],
  };
}
