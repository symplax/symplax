import { Api, CliError } from './api.js';
import { canPrompt, select } from './prompt.js';
import { jsonMode } from './output.js';

export interface App { id: string; name: string; status: string; domain?: string | null; subdomain?: string | null; branch?: string | null; server?: { id: string; name: string } | null }
export interface Server { id: string; name: string; status: string; ipAddress?: string }
export interface Database { id: string; name: string; engine: string; version?: string; status: string; server?: { id: string; name: string } | null }

export const appUrl = (a: Pick<App, 'domain' | 'subdomain'>) => {
  const host = a.domain || a.subdomain;
  return host ? `https://${host}` : null;
};

/**
 * Find one thing by id or by name, the way people type it: an exact id, an exact name
 * in any case, or the start of a name when only one matches. Anything else is an error
 * that lists what there is, so the next try works.
 */
export function pick<T extends { id: string; name: string }>(items: T[], query: string, kind: string): T {
  const q = query.trim().toLowerCase();
  const byId = items.find((i) => i.id === query);
  if (byId) return byId;
  const exact = items.filter((i) => i.name.toLowerCase() === q);
  if (exact.length === 1) return exact[0];
  const prefix = exact.length ? exact : items.filter((i) => i.name.toLowerCase().startsWith(q));
  if (prefix.length === 1) return prefix[0];
  const names = (prefix.length > 1 ? prefix : items).map((i) => i.name).slice(0, 10);
  if (prefix.length > 1) throw new CliError(`More than one ${kind} matches "${query}": ${names.join(', ')}. Use the full name or the id.`, 2);
  if (items.length === 0) throw new CliError(`You have no ${kind}s in this workspace.`, 1);
  throw new CliError(`No ${kind} called "${query}". Yours: ${names.join(', ')}${items.length > names.length ? ', ...' : ''}.`, 2);
}

/**
 * The app a command is about. Named, it is looked up; not named, a person at a terminal
 * picks from a list, and a script is told to name one rather than left waiting.
 */
export async function findApp(api: Api, query: string | undefined, verb: string): Promise<App> {
  if (!query && (jsonMode || !canPrompt())) {
    throw new CliError(`Name an app: symplax ${verb} <app>. Run \`symplax --help\` for usage.`, 2);
  }
  const { deployments } = await api.get<{ deployments: App[] }>('/deployments');
  if (query) return pick(deployments, query, 'app');
  if (deployments.length === 0) throw new CliError('You have no apps in this workspace yet.');
  return select(`Which app?`, deployments, (a) => a.name, (a) => [a.status, a.server?.name].filter(Boolean).join(' · '));
}

/**
 * The server something goes on: named, looked up; the only one, taken; otherwise the
 * person is asked to say which, by name, rather than guessed for.
 */
export async function chooseServer(api: Api, query: string | undefined, what: string): Promise<Server> {
  const { servers } = await api.get<{ servers: Server[] }>('/servers');
  if (query) return pick(servers, query, 'server');
  if (servers.length === 1) return servers[0];
  if (servers.length === 0) throw new CliError(`You have no servers in this workspace to put ${what} on.`);
  throw new CliError(`You have ${servers.length} servers. Say which with --server: ${servers.map((s) => s.name).join(', ')}.`, 2);
}
