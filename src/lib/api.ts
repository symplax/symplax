
const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api';

export interface ApiError {
  error: string;
  details?: unknown;
}

export interface ApiResponse<T> {
  data?: T;
  error?: string;
}


export class ApiErrorWithDetails extends Error {
  constructor(
    public message: string,
    public details?: unknown
  ) {
    super(message);
    this.name = 'ApiErrorWithDetails';
  }
}

const getToken = (): string | null => {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem('token');
};

/**
 * Announce that the stored token changed.
 *
 * The socket connection authenticates with this token at handshake time, so it
 * has to be rebuilt on login and torn down on logout. It cannot read auth
 * state (SocketProvider sits above AuthProvider in the tree) and the native
 * `storage` event only fires in *other* tabs, so the tab that made the change
 * would never hear about its own login.
 */
export const TOKEN_CHANGED_EVENT = 'symplax:token-changed';

function announceTokenChange(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(TOKEN_CHANGED_EVENT));
  }
}

const setToken = (token: string): void => {
  if (typeof window !== 'undefined') {
    localStorage.setItem('token', token);
    announceTokenChange();
  }
};


const clearToken = (): void => {
  if (typeof window !== 'undefined') {
    localStorage.removeItem('token');
    announceTokenChange();
  }
};

export async function apiCall<T>(endpoint: string, options?: RequestInit): Promise<T> {
  const token = getToken();
  const headers: HeadersInit = {
    'Content-Type': 'application/json',
    ...(token && { Authorization: `Bearer ${token}` }),
    ...options?.headers,
  };

  const response = await fetch(`${API_URL}${endpoint}`, {
    ...options,
    headers,
    cache: 'no-store',
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({
      error: 'An error occurred',
    }));
    // Use message or error
    const message = errorData.message || errorData.error || 'API request failed';
    const errorWithDetails = new ApiErrorWithDetails(message, errorData.details);
    (errorWithDetails as any).error = errorData.error;
    (errorWithDetails as any).code = errorData.code;
    (errorWithDetails as any).status = response.status;
    (errorWithDetails as any).responseData = errorData;
    throw errorWithDetails;
  }

  return response.json();
}

/**
 * A link the API returned, made absolute. A backup kept on a server's own disk
 * downloads through the API itself, and comes back as a path on it.
 */
export function apiHref(url: string): string {
  return url.startsWith('/api/') ? API_URL.replace(/\/api\/?$/, '') + url : url;
}

export { API_URL, getToken, setToken, clearToken };
