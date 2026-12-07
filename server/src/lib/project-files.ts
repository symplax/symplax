import path from 'path';

/**
 * What a developer may reach through the Projects file explorer.
 *
 * The explorer reads files off a customer's server, as root, through the agent. An
 * owner or admin may point a project anywhere the agent allows, as before. A developer
 * may not: a project at /root, /opt/symplax-agent or /home let them read root's SSH key,
 * the agent's secret and every user's shell history, which made every other rule about
 * who may read a secret advisory. A developer is confined to an app's own folder.
 *
 * The rules are data, and the agent enforces the same data against real paths (symlinks
 * resolved), so there is one list to read and no Python copy of it to drift.
 */
export const DEVELOPER_FILE_RULES = {
  /**
   * Where an app's folder may live, and how many folders below the base it must be.
   * /var/www/shop is an app folder and /var/www is the whole web root; /home/ana/shop
   * is an app folder and /home/ana is a home directory with her keys in it.
   */
  bases: [
    { path: '/var/www', depth: 1 },
    { path: '/srv', depth: 1 },
    { path: '/opt', depth: 1 },
    { path: '/home', depth: 2 },
  ],
  /** Never reachable, whatever else matches. The agent's own files, and the system. */
  forbidden: ['/root', '/etc', '/opt/symplax', '/opt/symplax-agent'],
} as const;

/** The first agent that enforces the confinement. An older one ignores it, so it cannot be trusted with a developer. */
export const MIN_AGENT_FOR_DEVELOPER_FILES = '2.1.48';

export type RootCheck = { ok: true; root: string } | { ok: false; reason: string };

const under = (p: string, base: string) => p === base || p.startsWith(base + '/');

/**
 * Whether a developer may have a project rooted here.
 *
 * Judged on the text of the path. The agent repeats the check on the real path at the
 * moment of every read, since a folder can be a symlink to somewhere else.
 */
export function checkDeveloperRoot(rootPath: unknown): RootCheck {
  if (typeof rootPath !== 'string' || rootPath.length === 0 || rootPath.length > 4096) {
    return { ok: false, reason: 'The folder must be an absolute path.' };
  }
  if (!rootPath.startsWith('/') || rootPath.includes('\0') || rootPath.includes('\\')) {
    return { ok: false, reason: 'The folder must be an absolute path.' };
  }
  const trimmed = rootPath.length > 1 ? rootPath.replace(/\/+$/, '') : rootPath;
  if (path.posix.normalize(trimmed) !== trimmed) {
    return { ok: false, reason: 'The folder path must not contain "..", "." or doubled slashes.' };
  }
  const segments = trimmed.split('/').filter(Boolean);
  if (segments.some((s) => s.startsWith('.'))) {
    return { ok: false, reason: 'A folder inside a hidden directory is not an app folder.' };
  }
  for (const f of DEVELOPER_FILE_RULES.forbidden) {
    if (under(trimmed, f)) return { ok: false, reason: 'That folder belongs to the system or to Symplax.' };
  }
  for (const b of DEVELOPER_FILE_RULES.bases) {
    if (under(trimmed, b.path)) {
      const below = trimmed.slice(b.path.length).split('/').filter(Boolean).length;
      if (below >= b.depth) return { ok: true, root: trimmed };
      return { ok: false, reason: `Pick the app's own folder inside ${b.path}, not ${b.path} itself or a home directory.` };
    }
  }
  return { ok: false, reason: 'Developers can open app folders under /var/www, /srv, /opt or /home/<user>.' };
}

/** What the agent is given alongside a developer's request, so it can confine the read to this folder. */
export function developerConfinement(root: string) {
  return {
    root,
    bases: DEVELOPER_FILE_RULES.bases.map((b) => ({ path: b.path, depth: b.depth })),
    forbidden: [...DEVELOPER_FILE_RULES.forbidden],
  };
}
