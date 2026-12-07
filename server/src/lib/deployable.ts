/**
 * Whether a folder with a package.json is something you could actually run.
 *
 * The repository scan offers every folder containing a manifest as a
 * "deployable app". In a monorepo that includes the shared library the real
 * apps import, which is not an app: it has no scripts, no entry point, and
 * exists only to be compiled into something else. Picking it produced a
 * container that started `node index.js` against a file that was never there.
 *
 * The rule mirrors what the builder actually does, which is the only thing
 * that makes it honest. For a Node folder with no Dockerfile the builder runs
 * `npm run start` when a start script exists, and otherwise `node <entry>`
 * for the first of package.json's `main`, index.js, server.js, app.js,
 * index.mjs, server.mjs, serve.mjs or src/index.js that is present. With none
 * of those it falls back to `node index.js` and the container exits
 * immediately.
 *
 * Deliberately generous. A folder is dropped only when there is nothing to
 * start and nothing to build, because a missing option is worse than a
 * surplus one: a stray choice wastes a deploy, a missing choice makes someone
 * believe Symplax cannot deploy their app at all.
 */

/** Entry files the builder will start, in its own order of preference. */
const ENTRY_FILES = [
  'index.js', 'server.js', 'app.js',
  'index.mjs', 'server.mjs', 'serve.mjs',
];

export function isRunnableNodePackage(input: {
  /** The parsed package.json, or null when it could not be read. */
  pkg: { scripts?: Record<string, string>; main?: string; bin?: unknown } | null;
  /** File names directly inside the folder. */
  files: string[];
  hasDockerfile: boolean;
}): boolean {
  // A Dockerfile is the author telling us how to run it. Nothing else matters.
  if (input.hasDockerfile) return true;

  // Unreadable package.json: keep it. The scan is a convenience, and refusing
  // to offer a folder because of a failed request would be a worse error than
  // offering one too many.
  if (!input.pkg) return true;

  const scripts = input.pkg.scripts ?? {};
  // `build` counts even without `start`: a static site is built and then
  // served by the image, with no long-running script of its own.
  if (scripts.start || scripts.build || scripts.dev || scripts.serve) return true;

  if (input.pkg.main || input.pkg.bin) return true;

  return input.files.some((f) => ENTRY_FILES.includes(f));
}
