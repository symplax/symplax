/**
 * What a failed build is told it did wrong.
 *
 * Only the COPY-outside-the-context rule for now, because that one reads the
 * app's settings rather than just the log and so can be wrong in a way the
 * others cannot: it names a specific field in Settings and tells someone to
 * change it. Saying that when the root directory is innocent would send people
 * to break a working configuration.
 *
 * The log fixtures are real, pasted from builds of LegalDataManagement.
 *
 *     npx tsx tests/failure-insight.test.ts
 */
import { generateBuildFailureInsight, generateReleaseFailureInsight, missingBuildVariables } from '../src/lib/failure-insight';

let passed = 0;
const failures: string[] = [];

function check(name: string, condition: boolean, detail = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

/** The real failure, verbatim from the build log. */
const COPY_MISS = `
Using the Dockerfile at frontend/Dockerfile
Found your Dockerfile, building it as-is
Cooking up your image…
ERROR: failed to calculate checksum of ref jepr19wm6dwqei98dwhdl2sp0::f2fg4n78ozw1v30jqp6c0xlen: "/backend/shared": not found
ERROR: failed to calculate checksum of ref jepr19wm6dwqei98dwhdl2sp0::f2fg4n78ozw1v30jqp6c0xlen: "/frontend/package.json": not found
ERROR: failed to calculate checksum of ref jepr19wm6dwqei98dwhdl2sp0::f2fg4n78ozw1v30jqp6c0xlen: "/backend/shared/package.json": not found
ERROR: failed to calculate checksum of ref jepr19wm6dwqei98dwhdl2sp0::f2fg4n78ozw1v30jqp6c0xlen: "/frontend": not found
Dockerfile:10
10 | >>> COPY backend/shared backend/shared
ERROR: failed to build: failed to solve: failed to compute cache key: failed to calculate checksum of ref jepr19wm6dwqei98dwhdl2sp0::f2fg4n78ozw1v30jqp6c0xlen: "/backend/shared": not found
Docker build failed (exit 1)
`;

function main() {
  // ── With a root directory set, which is the case that is hard to diagnose ──
  {
    const i = generateBuildFailureInsight(COPY_MISS, { rootPath: 'frontend', dockerfilePath: 'frontend/Dockerfile' });
    check('copy miss: recognised at all', i?.category === 'build_copy_outside_context', String(i?.category));
    check('copy miss: the title blames the root directory, by name',
      !!i && i.title.includes('frontend'), i?.title ?? '');
    check('copy miss: names the paths that were not found',
      !!i && i.description.includes('backend/shared'), i?.description ?? '');
    check('copy miss: says what the root directory actually does',
      !!i && i.description.includes('all the build can see'), i?.description ?? '');
    check('copy miss: tells them which two fields to change',
      !!i && i.suggestion.includes('Root Directory') && i.suggestion.includes('Dockerfile Path'),
      i?.suggestion ?? '');
    // The whole point is that the same four paths repeat on every line.
    check('copy miss: does not repeat the same path four times',
      !!i && (i.description.match(/backend\/shared`/g) || []).length === 1, i?.description ?? '');
  }

  // ── Without one, the advice must change, because clearing an empty field
  //    is not advice and the files really are absent. ──
  {
    const i = generateBuildFailureInsight(COPY_MISS, { rootPath: null, dockerfilePath: null });
    check('no root: still recognised', i?.category === 'build_copy_outside_context', String(i?.category));
    check('no root: does not tell them to clear a field that is already empty',
      !!i && !i.suggestion.includes('clear Root Directory'), i?.suggestion ?? '');
    check('no root: mentions .dockerignore, which is the other way a committed file goes missing',
      !!i && i.suggestion.includes('.dockerignore'), i?.suggestion ?? '');
  }

  // ── Called with no settings at all, as the runtime path may ──
  {
    const i = generateBuildFailureInsight(COPY_MISS);
    check('no settings: does not throw, and still explains something',
      i?.category === 'build_copy_outside_context', String(i?.category));
  }

  // ── A dependency that compiles, in an image with no compiler ─────────────
  // node-gyp's own headline is "You need to install the latest version of
  // Python", on a Node app, where installing Python alone fixes nothing. Real
  // log from the LegalDataManagement backend.
  {
    const gyp = `npm error code 1
npm error path /app/node_modules/argon2
npm error command sh -c cross-env ZERO_AR_DATE=1 node-gyp-build
npm error gyp ERR! find Python You need to install the latest version of Python.
npm error gyp ERR! stack Error: Could not find any Python installation to use
npm error gyp ERR! not ok`;
    const i = generateBuildFailureInsight(gyp, { rootPath: 'backend' });
    check('native build: recognised', i?.category === 'build_native_toolchain', String(i?.category));
    check('native build: names the package that could not compile',
      !!i && i.title.includes('argon2'), i?.title ?? '');
    check('native build: says plainly that this is not a Python problem',
      !!i && i.description.includes('not a Python app'), i?.description ?? '');
    check('native build: does not blame the root directory',
      i?.category !== 'build_copy_outside_context', String(i?.category));
  }
  {
    // Scoped packages keep their scope, or the name is wrong and unsearchable.
    const scoped = `npm error path /app/node_modules/@acme/native-thing
npm error gyp ERR! stack Error: Could not find any Python installation to use
npm error gyp ERR! not ok`;
    const i = generateBuildFailureInsight(scoped);
    check('native build: a scoped package keeps its scope',
      !!i && i.title.includes('@acme/native-thing'), i?.title ?? '');
  }

  // ── A build tool that was never installed ───────────────────────────────
  // Real log. The app sets NODE_ENV=production, which every package manager
  // reads as "skip devDependencies", so tsdown vanished while still sitting
  // in package.json and the error named a missing program instead.
  {
    const missing = `> legal-data-backend@1.0.0 build
> tsdown
sh: 1: tsdown: not found
ERROR: process "/bin/sh -c npm run build" did not complete successfully: exit code: 127`;
    const i = generateBuildFailureInsight(missing, { rootPath: 'backend' });
    check('missing tool: recognised', i?.category === 'build_tool_missing', String(i?.category));
    check('missing tool: names the tool', !!i && i.title.includes('tsdown'), i?.title ?? '');
    check('missing tool: explains it is probably a devDependency',
      !!i && i.description.includes('devDependencies'), i?.description ?? '');
    check('missing tool: does not blame the root directory',
      i?.category !== 'build_copy_outside_context', String(i?.category));
  }
  {
    // 127 alone is not enough; a runtime "not found" is a different problem.
    const runtime = 'sh: 1: foo: not found';
    const i = generateBuildFailureInsight(runtime);
    check('missing tool: needs build context, not any not-found anywhere',
      i?.category !== 'build_tool_missing', String(i?.category));
  }

  // ── A bundler's TypeScript-config loader, which is really a Node version ─
  // Real log. The app declares engines >=24, Symplax built it on 20, and the
  // error named a package the project does not depend on.
  {
    const unrun = `> legal-data-backend@1.0.0 build
> tsdown
ERROR Error: Failed to import module "unrun". Please ensure it is installed.
    at async loadConfigFile (file:///app/node_modules/tsdown/dist/options.mjs:517:19)`;
    const i = generateBuildFailureInsight(unrun, { rootPath: 'backend' });
    check('ts config loader: blames the Node version, not the package',
      !!i && /newer Node/i.test(i.title), i?.title ?? '');
    check('ts config loader: explains why it only happens here',
      !!i && i.description.includes('Node 22'), i?.description ?? '');
    check('ts config loader: points at engines and .nvmrc',
      !!i && i.suggestion.includes('engines') && i.suggestion.includes('.nvmrc'),
      i?.suggestion ?? '');
    check('ts config loader: wins over the generic missing-tool rule',
      !!i && !i.title.includes('unrun was not installed'), i?.title ?? '');
  }

  // ── It must not fire on unrelated builds, or it will mislabel them ──
  {
    const lockfile = `npm ci can only install packages when your package.json and package-lock.json are in sync.
Missing: zod@3.22.4 from lock file`;
    const i = generateBuildFailureInsight(lockfile, { rootPath: 'frontend' });
    check('unrelated: a lockfile failure is not called a COPY problem',
      i?.category !== 'build_copy_outside_context', String(i?.category));
  }

  {
    const i = generateBuildFailureInsight('Successfully built 0a1b2c3d', { rootPath: 'frontend' });
    check('unrelated: a clean log yields no COPY insight',
      i?.category !== 'build_copy_outside_context', String(i?.category));
  }

  // ── release commands ──────────────────────────────────────────────────
  {
    // The log a customer got, word for word, from `npx drizzle-kit migrate` in an
    // image built with `npm ci --omit=dev`.
    const kingJoker = [
      'Running release command before the new version starts...',
      'npm error could not determine executable to run',
      'npm error A complete log of this run can be found in: /root/.npm/_logs/2026-10-29T09_05_02_326Z-debug-0.log',
      'Release command failed (exited with code 1). Deployment aborted: the new version was not started and no traffic was switched.',
    ].join('\n');
    const i = generateReleaseFailureInsight(kingJoker, 'npx drizzle-kit migrate');
    check('npx with a dev tool missing from the image: names the tool and the cause', i?.category === 'release_tool_missing' && /drizzle-kit/.test(i.title) && /devDependenc/.test(i.description) && /--omit=dev/.test(i.description), JSON.stringify(i));
    check('and the fix, warning that dropping the release command skips migrations', /dependencies/.test(i?.suggestion ?? '') && /skips your migrations/.test(i?.suggestion ?? ''));
    check('npx flags are skipped when naming the tool', /prisma/.test(generateReleaseFailureInsight(kingJoker, 'npx --yes prisma migrate deploy')?.title ?? ''));
    check('a chained command still finds the npx tool', /knex/.test(generateReleaseFailureInsight(kingJoker, 'cd dist && npx knex migrate:latest')?.title ?? ''));
    check('with no command known it still explains', generateReleaseFailureInsight(kingJoker, null)?.category === 'release_tool_missing');
    const sh = generateReleaseFailureInsight('sh: 1: prisma: not found\nRelease command failed (exited with code 127).', 'prisma migrate deploy');
    check('a bare tool the shell cannot find', sh?.category === 'release_tool_missing' && /prisma/.test(sh.title), JSON.stringify(sh));
    const pkg = generateReleaseFailureInsight("Error: Cannot find module 'typeorm'\nRequire stack:", 'node dist/migrate.js');
    check('a package missing at require time', pkg?.category === 'release_tool_missing' && /typeorm/.test(pkg.title));
    const file = generateReleaseFailureInsight("Error: Cannot find module '/app/scripts/migrate.js'", 'node scripts/migrate.js');
    check('a script that was never copied into the image is told apart from a missing package', file?.category === 'release_script_missing' && /\/app\/scripts\/migrate\.js/.test(file.description), JSON.stringify(file));
    check('a failure it does not recognise gets no guess', generateReleaseFailureInsight('error: relation "users" already exists', 'npm run migrate') === null);
    const all = [i, sh, pkg, file].map((x) => JSON.stringify(x)).join(' ');
    check('no em dashes in any of it', !all.includes('—'));
    const route = require('fs').readFileSync(require('path').join(__dirname, '../src/routes/agent.routes.ts'), 'utf8');
    check('a failed release command gets this insight on the deploy page', /release command\/i\.test\(message\)[\s\S]{0,500}generateReleaseFailureInsight\([\s\S]{0,120}deployment\?\.releaseCommand\)/.test(route));
  }

  // ── The app's own code refusing to build without a variable ─────────────
  // Real tail of a production build (watchers-heaven, 2026-11-11) that the
  // dashboard explained only as "Something went wrong during build".
  {
    const TMDB = `
 > [stage-0 8/8] RUN --mount=type=secret,id=env set -a; npm run build:
19.87 Error: TMDB_API_KEY environment variable is required
19.87     at Object.<anonymous> (.next/server/app/api/tmdb/[...path]/route.js:5:3)
19.96 > Build error occurred
19.97 Error: Failed to collect page data for /api/tmdb/[...path]
ERROR: failed to build: failed to solve: process "/bin/sh -c npm run build" did not complete successfully: exit code: 1
Docker build failed (exit 1)`;
    const i = generateBuildFailureInsight(TMDB, { rootPath: null, dockerfilePath: null, envVarNames: ['NEXT_PUBLIC_SITE_URL'] });
    check('missing variable: recognised', i?.category === 'build_missing_variable', JSON.stringify(i));
    check('missing variable: named in the title', !!i && i.title === 'The build needs TMDB_API_KEY, and it is not set', i?.title ?? '');
    check('missing variable: tells them where to add it', !!i && i.suggestion.includes("Add TMDB_API_KEY in this app's environment variables"), i?.suggestion ?? '');
    const set = generateBuildFailureInsight(TMDB, { envVarNames: ['TMDB_API_KEY'] });
    check('a variable that is already set is never reported as missing', set?.category !== 'build_missing_variable', JSON.stringify(set));
    check('called with no settings, it still explains', generateBuildFailureInsight(TMDB)?.category === 'build_missing_variable');

    const cases: [string, string[]][] = [
      ['Error: Missing environment variable: STRIPE_SECRET_KEY', ['STRIPE_SECRET_KEY']],
      ['Error: Environment variable "DATABASE_URL" is not set', ['DATABASE_URL']],
      ['throw new Error: Missing required env var OPENAI_API_KEY', ['OPENAI_API_KEY']],
      ["❌ Invalid environment variables: { DATABASE_URL: [ 'Required' ], NEXTAUTH_SECRET: [ 'Required' ] }", ['DATABASE_URL', 'NEXTAUTH_SECRET']],
      ["❌ Invalid environment variables:\n  AUTH_SECRET: [ 'Required' ],\n  RESEND_KEY: [ 'Invalid input' ]", ['AUTH_SECRET']],
      ['NODE_ENV environment variable is set to production', []],
      ['Error: the config file is required', []],
      ['Missing environment variables, see the docs', []],
    ];
    for (const [log, want] of cases) {
      const got = missingBuildVariables(log);
      check(`reads ${JSON.stringify(log.slice(0, 50))} as ${JSON.stringify(want)}`, JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got));
    }
    const two = generateBuildFailureInsight(cases[3][0]);
    check('two missing are named together', !!two && two.title === 'The build needs DATABASE_URL and NEXTAUTH_SECRET, and they are not set', two?.title ?? '');
    check('no em dashes', !JSON.stringify([i, two]).includes('—'));
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
}

main();
