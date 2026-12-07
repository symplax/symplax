/**
 * Narrowing the "deployable apps found" list by what is typed in the root
 * directory box.
 *
 * The box already holds the path that will be used, and the chips beneath it are
 * shortcuts to fill it. A repo with dozens of apps made those chips a wall, so the
 * same box now filters them. Two rules keep that from getting in the way:
 *
 *  - Once the box holds exactly one suggestion's path, nothing is filtered. A
 *    chip that has been picked would otherwise hide every other chip, and the
 *    only way to switch would be to clear the box first.
 *  - A leading "./" or "/" is ignored, so the placeholder's own habit of typing
 *    "./" does not filter everything out.
 */
export interface DeployablePath {
  path: string;
  [key: string]: unknown;
}

/** What a chip says, and so what is searched. The repository root has no folder name. */
export const pathLabel = (p: DeployablePath): string =>
  p.path === '.' ? 'Repository Root' : p.path;

/** The value the box holds when this suggestion is picked. */
export const pathValue = (p: DeployablePath): string => (p.path === '.' ? '' : p.path);

export function filterDeployablePaths<T extends DeployablePath>(paths: T[], typed: string): T[] {
  if (paths.some((p) => pathValue(p) === typed)) return paths;
  const needle = typed.trim().replace(/^\.?\/*/, '').toLowerCase();
  if (!needle) return paths;
  return paths.filter((p) => pathLabel(p).toLowerCase().includes(needle));
}
