/**
 * How this browser last signed in, for the "Last used" badge on the login page.
 * Per browser on purpose: it is a hint, never sent anywhere.
 */
export type AuthMethod = 'github' | 'email';

const KEY = 'symplax:last-auth';

export function rememberAuthMethod(method: AuthMethod) {
  try { localStorage.setItem(KEY, method); } catch { /* private mode */ }
}

export function lastAuthMethod(): AuthMethod | null {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'github' || v === 'email' ? v : null;
  } catch {
    return null;
  }
}
