/**
 * The scopes and lifetimes an API key can have, in people's words. Shared by
 * Settings > API Keys and the CLI's browser login page, so the two always agree with
 * each other and with server/src/lib/api-keys.ts.
 */
export const API_KEY_SCOPE_OPTIONS: { id: string; label: string; hint: string; danger?: boolean }[] = [
  { id: 'apps:read', label: 'Read apps', hint: 'See apps, deploy history and build logs' },
  { id: 'apps:deploy', label: 'Deploy apps', hint: 'Redeploy, restart, retry and roll back' },
  { id: 'apps:write', label: 'Change apps', hint: 'Create apps and change their settings and environment variables' },
  { id: 'logs:read', label: 'Read logs', hint: 'Runtime logs of your apps' },
  { id: 'databases:read', label: 'Read databases', hint: 'See databases and their status, without passwords' },
  { id: 'databases:write', label: 'Manage databases', hint: 'Create, start, stop and back up databases' },
  { id: 'servers:read', label: 'Read servers', hint: 'See servers and their metrics' },
  { id: 'secrets:read', label: 'Read secrets', hint: 'Environment variable values and database passwords. Only give this to something you fully trust.', danger: true },
];

export const API_KEY_LIFETIME_OPTIONS: { value: string; label: string }[] = [
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '365', label: '1 year' },
  { value: 'never', label: 'No expiry' },
];

export const scopeLabel = (id: string) => API_KEY_SCOPE_OPTIONS.find((s) => s.id === id)?.label ?? id;
