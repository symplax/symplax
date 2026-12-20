/**
 * The script a self-hosted install runs on the customer's server to build an app.
 *
 * Hosted builds run buildspec.codebuild.yml on AWS CodeBuild. A self-hosted
 * install has no AWS, so the same build runs on the server the app is deployed
 * to: the agent is handed this script and runs it as it is.
 *
 * It is not a copy. It is the buildspec's two shared sections, taken from the
 * live file between their `>>> sx-shared` markers (the callbacks to the API, and
 * clone-and-prepare: framework detection, the generated Dockerfile, build
 * arguments and secrets), followed by builder/local-build.sh, which builds on the
 * server instead of pushing to a registry. So both kinds of install build an app
 * the same way, and a fix to detection reaches both.
 *
 * The script reports to the same /builds/log and /builds/complete endpoints as
 * CodeBuild, so everything after a build (ports, volumes, history, the deploy
 * itself) is shared too. The image it makes is tagged locally and never leaves
 * the server; see localImageTag.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { parse } from 'yaml';

const BUILDER_DIR = join(__dirname, '..', '..', 'builder');

/** A section of the buildspec's script, between `# >>> sx-shared: <name>` and `# <<< sx-shared: <name>`. */
export function sharedSection(script: string, name: string): string {
  const lines = script.split('\n');
  const start = lines.findIndex((l) => l.trim().startsWith(`# >>> sx-shared: ${name}`));
  const end = lines.findIndex((l, i) => i > start && l.trim().startsWith(`# <<< sx-shared: ${name}`));
  if (start < 0 || end < 0) throw new Error(`The buildspec has lost its "${name}" section markers`);
  return lines.slice(start + 1, end).join('\n');
}

/**
 * The first lines of every local build. This build's own temp folder, so builds running side by side (an Apps server
 * builds for several accounts at once) never share a file: the build's secrets and log spool live here. Inside the
 * agent's work folder (root-only, removed by the agent even if the build is killed) when there is one, and removed
 * on exit as well (the buildspec's EXIT trap).
 */
export const LOCAL_BUILD_PREAMBLE = [
  'set -uo pipefail',
  'SX_TMP=$(mktemp -d "${PWD%/*}/sx-tmp.XXXXXX" 2>/dev/null || mktemp -d) || { echo "Could not make a temp folder" >&2; exit 1; }',
  'chmod 700 "$SX_TMP"',
  'export SX_TMP',
  'TMPDIR="$SX_TMP"; export TMPDIR',
  // Lets the shared steps tell a build on a server (no link out of the repository) from one on CodeBuild.
  'SX_LOCAL_BUILD=1; export SX_LOCAL_BUILD',
];

let cached: string | null = null;

export function localBuildScript(builderDir = BUILDER_DIR): string {
  if (cached && builderDir === BUILDER_DIR) return cached;
  const spec = parse(readFileSync(join(builderDir, 'buildspec.codebuild.yml'), 'utf8'));
  const script: string = spec?.phases?.build?.commands?.[0];
  if (typeof script !== 'string') throw new Error('The buildspec has no build commands');
  const tail = readFileSync(join(builderDir, 'local-build.sh'), 'utf8').replace(/^#!.*\n/, '');
  const assembled = [
    ...LOCAL_BUILD_PREAMBLE,
    sharedSection(script, 'callbacks'),
    sharedSection(script, 'prepare'),
    tail,
  ].join('\n');
  if (builderDir === BUILDER_DIR) cached = assembled;
  return assembled;
}

/** The recipe for Laravel's base image, built on the server the first time it is needed. */
export function laravelBaseDockerfileB64(builderDir = BUILDER_DIR): string {
  return readFileSync(join(builderDir, 'base-images', 'php-laravel.Dockerfile')).toString('base64');
}

/**
 * The name a self-hosted build gives its image. Local to the server: the agent
 * never pulls a name starting with this, and a rollback finds the old version
 * by it, still on the server.
 */
export const LOCAL_IMAGE_PREFIX = 'symplax-local/';

export function localImageTag(deploymentId: string, commitSha: string | null | undefined, executionId: string): string {
  const version = (commitSha || '').slice(0, 12) || executionId.slice(-12);
  return `${LOCAL_IMAGE_PREFIX}app-${deploymentId.toLowerCase()}:${version.toLowerCase()}`;
}

export function isLocalImage(imageUri: string | null | undefined): boolean {
  return !!imageUri && imageUri.startsWith(LOCAL_IMAGE_PREFIX);
}
