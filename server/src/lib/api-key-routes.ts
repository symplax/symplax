import type { ApiKeyScope } from './api-keys';

/**
 * Every route an API key may call, and the scope it needs. Anything not listed here
 * is refused to a key, whatever its scopes.
 *
 * Default deny on purpose. A new route is closed to keys until someone adds it here,
 * so a key never gains a power by accident. A test fails if a listed route does not
 * exist, and checks that a sample of the routes that must never be reachable are not.
 *
 * Never listed, whatever is asked for: signing in and sessions, billing and the
 * wallet, teams and invites, SSH keys, server passwords, the admin API, API keys
 * themselves (a key cannot mint keys), and anything that deletes.
 *
 * Paths are as mounted, with Express-style :params.
 */
/** '*' is any valid key, whatever its scopes: only for saying who the key is. */
export const API_KEY_ROUTES: readonly { method: 'GET' | 'POST' | 'PATCH'; path: string; scope: ApiKeyScope | '*' }[] = [
  // Who am I: the CLI checks a key with this on login.
  { method: 'GET', path: '/api/me', scope: '*' },

  // Apps
  { method: 'GET', path: '/api/deployments', scope: 'apps:read' },
  { method: 'GET', path: '/api/deployments/:id', scope: 'apps:read' },
  { method: 'GET', path: '/api/deployments/:id/domain-status', scope: 'apps:read' },
  { method: 'GET', path: '/api/deployments/:id/linked-databases', scope: 'apps:read' },
  { method: 'GET', path: '/api/deployments/:id/branches', scope: 'apps:read' },
  // Names always; values only with secrets:read (the secret rule sees the key).
  { method: 'GET', path: '/api/deployments/:id/env-vars', scope: 'apps:read' },
  { method: 'GET', path: '/api/deployments/:id/cron-jobs', scope: 'apps:read' },
  // A cron job runs a command inside the app, which apps:write already allows through
  // the release command. Pausing stands in for deleting, which no key may do.
  { method: 'POST', path: '/api/deployments/:id/cron-jobs', scope: 'apps:write' },
  { method: 'PATCH', path: '/api/deployments/:id/cron-jobs/:jobId', scope: 'apps:write' },
  { method: 'POST', path: '/api/deployments/:id/cron-jobs/:jobId/toggle', scope: 'apps:write' },
  // One deploy's status and its log lines since the last look, for following it live.
  { method: 'GET', path: '/api/deployments/:id/executions/:executionId', scope: 'apps:read' },
  { method: 'POST', path: '/api/deployments/:id/redeploy', scope: 'apps:deploy' },
  { method: 'POST', path: '/api/deployments/:id/restart', scope: 'apps:deploy' },
  { method: 'POST', path: '/api/deployments/:id/retry', scope: 'apps:deploy' },
  { method: 'POST', path: '/api/deployments/:id/rollback', scope: 'apps:deploy' },
  { method: 'POST', path: '/api/deployments', scope: 'apps:write' },
  { method: 'PATCH', path: '/api/deployments/:id', scope: 'apps:write' },
  { method: 'GET', path: '/api/deployments/:id/logs', scope: 'logs:read' },
  // What a change would do, for an assistant to show before asking. Reads only.
  { method: 'POST', path: '/api/assistant/preview', scope: 'apps:read' },

  // Databases
  { method: 'GET', path: '/api/databases', scope: 'databases:read' },
  { method: 'GET', path: '/api/databases/:id', scope: 'databases:read' },
  { method: 'GET', path: '/api/databases/:id/linked-apps', scope: 'databases:read' },
  { method: 'GET', path: '/api/databases/:id/logs', scope: 'databases:read' },
  { method: 'GET', path: '/api/databases/:id/backups', scope: 'databases:read' },
  { method: 'POST', path: '/api/databases', scope: 'databases:write' },
  { method: 'POST', path: '/api/databases/:id/start', scope: 'databases:write' },
  { method: 'POST', path: '/api/databases/:id/stop', scope: 'databases:write' },
  { method: 'POST', path: '/api/databases/:id/backups', scope: 'databases:write' },
  { method: 'POST', path: '/api/databases/:id/link-app', scope: 'databases:write' },

  // Servers
  { method: 'GET', path: '/api/servers', scope: 'servers:read' },
  { method: 'GET', path: '/api/servers/metrics-batch', scope: 'servers:read' },
  { method: 'GET', path: '/api/servers/:id', scope: 'servers:read' },
  { method: 'GET', path: '/api/servers/:id/metrics', scope: 'servers:read' },
];

type ApiKeyRoute = (typeof API_KEY_ROUTES)[number];
const compile = (routes: readonly ApiKeyRoute[]) => routes.map((r) => ({
  ...r,
  re: new RegExp('^' + r.path.replace(/:[A-Za-z]+/g, '[^/]+') + '/?$'),
}));
const compiled = compile(API_KEY_ROUTES);

/**
 * The scope this request needs, or null when no key may make it.
 *
 * `path` is the full path without the query string (req.originalUrl, split at '?').
 * A literal route is preferred over a parameterised one, so /api/servers/metrics-batch
 * is never read as /api/servers/:id.
 */
export function scopeForRequest(method: string, path: string, routes?: readonly ApiKeyRoute[]): ApiKeyScope | '*' | null {
  const m = method.toUpperCase();
  let best: (typeof compiled)[number] | null = null;
  for (const r of routes ? compile(routes) : compiled) {
    if (r.method !== m || !r.re.test(path)) continue;
    if (!best || r.path.split(':').length < best.path.split(':').length) best = r;
  }
  return best?.scope ?? null;
}
