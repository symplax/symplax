/**
 * Where to send someone after they sign in, when they were sent to sign in from
 * somewhere specific (a CLI login, a team invite).
 *
 * Only a path on this site is accepted, never a full URL or a protocol-relative one,
 * so `?redirect=` cannot be used to bounce someone to another site after login. Kept in
 * sessionStorage as well as the URL so it survives the GitHub sign-in round trip.
 */
const KEY = 'symplax:returnTo';

export function safeReturnPath(value: string | null | undefined): string | null {
  if (!value) return null;
  if (!value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return null;
  if (/[\r\n]/.test(value)) return null;
  return value;
}

/** Call on the login page: remembers ?redirect= if it is safe. */
export function rememberReturnTo(): void {
  try {
    const path = safeReturnPath(new URLSearchParams(window.location.search).get('redirect'));
    if (path) sessionStorage.setItem(KEY, path);
  } catch { /* storage blocked: the URL param still works for password login */ }
}

/** Where to go now, once: the remembered path, or null for the usual destination. */
export function takeReturnTo(): string | null {
  try {
    const fromUrl = safeReturnPath(new URLSearchParams(window.location.search).get('redirect'));
    const stored = safeReturnPath(sessionStorage.getItem(KEY));
    sessionStorage.removeItem(KEY);
    return fromUrl ?? stored;
  } catch {
    return null;
  }
}
