import { DASHBOARD_URL, resolveCredentials } from './config.js';

/**
 * The Symplax API, as the CLI uses it. Every failure becomes a CliError whose message
 * says what to do next, because "403" helps nobody at a terminal.
 */

export class CliError extends Error {
  constructor(message: string, readonly exitCode = 1, readonly code?: string) {
    super(message);
  }
}

const KEYS_URL = `${DASHBOARD_URL}/dashboard/settings?tab=api-keys`;

function explain(status: number, body: any): string {
  const code: string | undefined = body?.code;
  const server: string = body?.error || body?.message || '';
  switch (code) {
    case 'INVALID_API_KEY':
      return `This API key is invalid, revoked or expired. Create a new one at ${KEYS_URL} and run \`symplax login\`.`;
    case 'KEY_LOST_ACCESS':
      return `This key's owner is no longer in its team, so the key stopped working. Create a new key at ${KEYS_URL}.`;
    case 'MISSING_SCOPE':
      return `${server} Run \`symplax login\` again and allow it, or create a key that has it at ${KEYS_URL}.`;
    case 'NOT_AVAILABLE_TO_API_KEYS':
      return 'API keys cannot do this. Use the dashboard for it.';
    case 'WRONG_WORKSPACE':
      return 'This key belongs to a different workspace.';
    case 'EMAIL_NOT_VERIFIED':
      return 'Verify your email in the dashboard first.';
    case 'RATE_LIMITED':
      return 'Too many requests. Wait a minute and try again.';
    case 'PLAN_LIMIT_REACHED':
      // Some routes put the code itself in `error` and the words in `message`.
      return body?.message || (server !== code ? server : '') || 'Your plan does not allow this. Upgrade in the dashboard.';
  }
  if (status === 401) return `Not logged in, or the key no longer works. Run \`symplax login\`.`;
  if (status === 404) return server || 'Not found.';
  if (status >= 500) return `Symplax had a problem (${status}). Try again in a moment.`;
  return server || `Request failed (${status}).`;
}

export class Api {
  readonly apiUrl: string;
  private readonly key: string | null;

  /** Sent as X-Symplax-Client, so Symplax can tell CLI use from an AI assistant's. */
  private readonly client: 'cli' | 'mcp';

  constructor(opts: { apiUrl?: string; apiKey?: string | null; client?: 'cli' | 'mcp' } = {}) {
    const creds = resolveCredentials({ apiUrl: opts.apiUrl });
    this.apiUrl = creds.apiUrl;
    this.key = opts.apiKey !== undefined ? opts.apiKey : creds.apiKey;
    this.client = opts.client ?? 'cli';
  }

  /** Before there is a key: starting a browser login and polling for it. */
  publicPost<T>(path: string, body: unknown) { return this.request<T>('POST', path, body, true); }

  async request<T>(method: string, path: string, body?: unknown, anonymous = false): Promise<T> {
    if (!this.key && !anonymous) {
      throw new CliError('Not logged in. Run `symplax login`, or set SYMPLAX_API_KEY.', 1, 'NOT_LOGGED_IN');
    }
    let res: Response;
    try {
      res = await fetch(this.apiUrl + path, {
        method,
        headers: {
          ...(anonymous ? {} : { Authorization: `Bearer ${this.key}` }),
          'Content-Type': 'application/json',
          'User-Agent': 'symplax-cli',
          'X-Symplax-Client': this.client,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (err) {
      throw new CliError(`Could not reach Symplax at ${this.apiUrl}. Check your connection.`, 1, 'NETWORK');
    }
    const text = await res.text();
    let data: any = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { error: text.slice(0, 200) }; }
    if (!res.ok) throw new CliError(explain(res.status, data), 1, data?.code);
    return data as T;
  }

  get<T>(path: string) { return this.request<T>('GET', path); }
  post<T>(path: string, body?: unknown) { return this.request<T>('POST', path, body ?? {}); }
  patch<T>(path: string, body: unknown) { return this.request<T>('PATCH', path, body); }
}
