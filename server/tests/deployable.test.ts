/**
 * Which folders in a repository are worth offering as apps.
 *
 * The three fixtures at the top are the real packages from
 * LegalDataManagement, the monorepo that produced this: the scan offered
 * `backend/shared` beside the two real apps, and picking it could only ever
 * have produced a container that ran `node index.js` against a file that does
 * not exist.
 *
 * Most of this suite is about NOT dropping things. A surplus choice wastes a
 * deploy; a missing one tells someone Symplax cannot deploy their app.
 *
 *     npx tsx tests/deployable.test.ts
 */
import { isRunnableNodePackage } from '../src/lib/deployable';

let passed = 0;
const failures: string[] = [];

function check(name: string, condition: boolean, detail = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

// ── Real packages, copied from the repo that prompted this ─────────────────
const SHARED = {           // backend/shared: a library, exports raw .ts
  pkg: { name: '@oa/shared', exports: { './domain': './src/domain/index.ts' }, dependencies: { zod: '^3' } },
  files: ['README.md', 'package.json', 'tsconfig.json'],
  hasDockerfile: false,
};
const BACKEND = {          // backend: tsdown build, node start
  pkg: { name: 'legal-data-backend', type: 'module', scripts: { start: 'node dist/main.mjs', build: 'tsdown' } },
  files: ['package.json', 'package-lock.json', 'tsconfig.json', 'drizzle.config.ts'],
  hasDockerfile: false,
};
const FRONTEND = {         // frontend: has its own Dockerfile
  pkg: { name: 'legal-data-frontend', scripts: { build: 'next build', start: 'next start' } },
  files: ['package.json', 'Dockerfile', 'next.config.ts'],
  hasDockerfile: true,
};

function main() {
  // ── The case this exists for ─────────────────────────────────────────────
  check('shared library: not offered as an app', !isRunnableNodePackage(SHARED as any));
  check('backend: still offered', isRunnableNodePackage(BACKEND as any));
  check('frontend: still offered', isRunnableNodePackage(FRONTEND as any));

  // ── Everything below is a guard against dropping a real app ──────────────
  check('a Dockerfile alone is enough, whatever the manifest says',
    isRunnableNodePackage({ pkg: {}, files: [], hasDockerfile: true }));

  check('a start script is enough',
    isRunnableNodePackage({ pkg: { scripts: { start: 'node .' } }, files: [], hasDockerfile: false }));

  check('a build script is enough, because a static site has nothing to start',
    isRunnableNodePackage({ pkg: { scripts: { build: 'vite build' } }, files: [], hasDockerfile: false }));

  check('a bare index.js with no scripts at all is enough',
    isRunnableNodePackage({ pkg: {}, files: ['package.json', 'index.js'], hasDockerfile: false }));

  check('server.js counts too',
    isRunnableNodePackage({ pkg: {}, files: ['server.js'], hasDockerfile: false }));

  check('main pointing at a built file counts, even though it is not there yet',
    isRunnableNodePackage({ pkg: { main: 'dist/server.js' }, files: ['package.json'], hasDockerfile: false }));

  check('a CLI with only bin counts',
    isRunnableNodePackage({ pkg: { bin: { thing: './cli.js' } }, files: [], hasDockerfile: false }));

  // An unreadable manifest must never remove a choice: the scan is a
  // convenience and a failed request is not evidence of anything.
  check('an unreadable package.json keeps the folder',
    isRunnableNodePackage({ pkg: null, files: [], hasDockerfile: false }));

  // ── And the libraries, which are what we are here to drop ────────────────
  check('a types-only package is not an app',
    !isRunnableNodePackage({ pkg: { name: '@acme/types' }, files: ['package.json', 'index.d.ts'], hasDockerfile: false }));

  check('a package with only lint and test scripts is not an app',
    !isRunnableNodePackage({
      pkg: { scripts: { lint: 'eslint .', test: 'vitest run', format: 'prettier -w .' } },
      files: ['package.json'], hasDockerfile: false,
    }));

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
}

main();
