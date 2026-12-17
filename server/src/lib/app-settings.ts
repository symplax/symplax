/** What an owner may type into an app's settings. */

/**
 * A branch name the builder can be given. It reaches `git clone` on the build machine, so it is held to letters, digits and
 * . _ - / and to what git itself allows of them. Returns the name trimmed, or null when it cannot be used.
 */
export function cleanBranch(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const branch = value.trim();
  if (!branch || branch.length > 255) return null;
  if (!/^[A-Za-z0-9._\-/]+$/.test(branch)) return null;
  if (/^[-/]|[/.]$|\.lock$|\.\.|\/\/|\/\./.test(branch)) return null;
  return branch;
}
