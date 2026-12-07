/**
 * The two build-time environment mechanisms, and the rewrite between them.
 *
 * These were the gap. The detector has a suite; these did not, and they are
 * the part that decides whether a secret leaks into an image or a database
 * port gets used from a build. Verified by hand against real Docker builds
 * when written, which is not something that survives the next change.
 *
 * No test framework on purpose: tsx is already a dependency and this needs to
 * run in CI without adding one.
 *
 *     npx tsx tests/build-env.test.ts
 */
import {
  selectBuildArgs,
  selectBuildSecrets,
  rewriteBuildHosts,
  databaseNamesIn,
  isBuildTimeVar,
} from '../src/lib/build-args';

let passed = 0;
const failures: string[] = [];

function check(name: string, condition: boolean, detail = '') {
  if (condition) {
    passed++;
    console.log(`ok    ${name}`);
  } else {
    failures.push(name);
    console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`);
  }
}

// ── Declared build-time variables, which are not a guess ───────────────────

{
  // The gap this closed: a provider states that a build needs a variable, and
  // the prefix rule drops it because of what it happens to be called.
  const env = { SENTRY_AUTH_TOKEN: 'sntrys_abc', NEXT_PUBLIC_API: 'https://api.test' };

  const guessed = selectBuildArgs(env);
  check(
    'declared: without a declaration the prefix rule drops an oddly named one',
    !('SENTRY_AUTH_TOKEN' in guessed.args) && 'NEXT_PUBLIC_API' in guessed.args,
    JSON.stringify(Object.keys(guessed.args)),
  );

  const stated = selectBuildArgs(env, ['SENTRY_AUTH_TOKEN']);
  check(
    'declared: a declared name reaches the build whatever it is called',
    'SENTRY_AUTH_TOKEN' in stated.args && stated.args.SENTRY_AUTH_TOKEN === 'sntrys_abc',
    JSON.stringify(Object.keys(stated.args)),
  );
  check(
    'declared: and does not displace the prefixed ones',
    'NEXT_PUBLIC_API' in stated.args,
  );
}

{
  check(
    'declared: declaring a name that is not set adds nothing',
    Object.keys(selectBuildArgs({ A: '1' }, ['MISSING']).args).length === 0,
  );
}

{
  check(
    'declared: an invalid shell name is still refused, declared or not',
    Object.keys(selectBuildArgs({ 'not-valid': 'x' }, ['not-valid']).args).length === 0,
  );
}

{
  // Declaring makes a variable necessary at build time, not safe to bake in.
  // The secret mount is unchanged by it.
  const sel = selectBuildSecrets({ STRIPE_SECRET: 'sk_live_x' });
  check(
    'declared: secrets still go to the mount, which declaring does not change',
    'STRIPE_SECRET' in sel.args,
  );
}

// ── Build args: what is allowed to persist in the image ────────────────────

const mixed = {
  NEXT_PUBLIC_SITE_URL: 'https://example.com',
  VITE_API: 'https://api.example.com',
  DATABASE_URL: 'postgresql://u:pw@host:5432/db',
  PAYLOAD_SECRET: 'signing-key',
  SMTP_PASS: 'mail-password',
};

{
  const { args } = selectBuildArgs(mixed);
  const keys = Object.keys(args).sort();
  check(
    'build args: only browser-exposed prefixes',
    JSON.stringify(keys) === JSON.stringify(['NEXT_PUBLIC_SITE_URL', 'VITE_API']),
    `got ${JSON.stringify(keys)}`,
  );
  // The whole reason build args are filtered: these end up in image metadata.
  check('build args: no secrets', !('PAYLOAD_SECRET' in args) && !('DATABASE_URL' in args));
}

{
  // Names are written into a Dockerfile, so one carrying a newline could add
  // its own instructions to someone's build.
  const { args } = selectBuildArgs({
    'NEXT_PUBLIC_OK': 'fine',
    'NEXT_PUBLIC_BAD\nRUN touch /pwned': 'x',
    'NEXT_PUBLIC-DASH': 'x',
    '1_NEXT_PUBLIC': 'x',
  });
  check(
    'build args: refuses names that are not identifiers',
    JSON.stringify(Object.keys(args)) === JSON.stringify(['NEXT_PUBLIC_OK']),
    `got ${JSON.stringify(Object.keys(args))}`,
  );
}

check('isBuildTimeVar: public prefix', isBuildTimeVar('NEXT_PUBLIC_X'));
check('isBuildTimeVar: secret is not', !isBuildTimeVar('DATABASE_URL'));
check('isBuildTimeVar: bad name is not', !isBuildTimeVar('NEXT_PUBLIC_A\nB'));

// ── Build secrets: everything, because none of it persists ─────────────────

{
  const { args } = selectBuildSecrets(mixed);
  check(
    'build secrets: carries every variable, including the secret ones',
    Object.keys(args).length === 5 && args.PAYLOAD_SECRET === 'signing-key',
    `got ${Object.keys(args).length} keys`,
  );
}

{
  const { args } = selectBuildSecrets({ GOOD: '1', 'BAD NAME': '2', 'X\nY': '3' });
  check(
    'build secrets: still refuses names that are not identifiers',
    JSON.stringify(Object.keys(args)) === JSON.stringify(['GOOD']),
    `got ${JSON.stringify(Object.keys(args))}`,
  );
}

// ── The host rewrite ───────────────────────────────────────────────────────

const endpoint = (over: Partial<any> = {}) => ({
  containerName: 'symplax-db-app-abc123',
  internalPort: 5432,
  publicHost: '203.0.113.9',
  publicPort: 5433,
  publicAccess: true,
  ...over,
});

const linked = {
  DATABASE_URL: 'postgresql://u:pw@symplax-db-app-abc123:5432/appdb',
  PGHOST: 'symplax-db-app-abc123',
  PAYLOAD_SECRET: 'keep',
  NOTE: 'the database symplax-db-app-abc123 lives on this server',
};

{
  const { secrets, rewrites } = rewriteBuildHosts(linked, [endpoint()]);
  check(
    'rewrite: connection string points at the public address',
    secrets.DATABASE_URL === 'postgresql://u:pw@203.0.113.9:5433/appdb',
    secrets.DATABASE_URL,
  );
  check('rewrite: a bare host variable too', secrets.PGHOST === '203.0.113.9');
  check('rewrite: unrelated secrets untouched', secrets.PAYLOAD_SECRET === 'keep');
  check(
    'rewrite: the name mentioned in prose is left alone',
    secrets.NOTE === linked.NOTE,
    secrets.NOTE,
  );
  check('rewrite: reports what it changed', rewrites.length === 1);
}

{
  // The one that matters. A build failing is a far better outcome than a
  // database port being used on a build's behalf, so this must never fire
  // for a database whose public access is off.
  const { secrets, rewrites, skipped } = rewriteBuildHosts(linked, [
    endpoint({ publicAccess: false }),
  ]);
  check(
    'rewrite: NEVER rewrites when public access is off',
    secrets.DATABASE_URL === linked.DATABASE_URL && rewrites.length === 0,
    secrets.DATABASE_URL,
  );
  check('rewrite: reports it as unreachable so the log can warn', skipped.length === 1);
}

{
  const { secrets, rewrites, skipped } = rewriteBuildHosts(linked, [
    endpoint({ publicAccess: false }),
    endpoint({ containerName: 'symplax-db-other-xyz', publicHost: '203.0.113.10' }),
  ]);
  check(
    'rewrite: mixed access rewrites only the reachable one',
    secrets.DATABASE_URL === linked.DATABASE_URL && rewrites.length === 0 && skipped.length === 1,
    `rewrites=${rewrites.length} skipped=${skipped.length}`,
  );
}

{
  const { secrets, rewrites } = rewriteBuildHosts(linked, []);
  check(
    'rewrite: no linked database changes nothing',
    JSON.stringify(secrets) === JSON.stringify(linked) && rewrites.length === 0,
  );
}

{
  const { secrets } = rewriteBuildHosts(linked, [endpoint({ publicHost: '' })]);
  check(
    'rewrite: a database with no server address is skipped rather than mangled',
    secrets.DATABASE_URL === linked.DATABASE_URL,
  );
}

// ── Finding the database without a link ───────────────────────────────────
// The regression. AAVENU had DATABASE_URL set by hand, so no link row and no
// linkedDatabaseId; a link-only lookup found nothing and the rewrite silently
// did not happen even with public access on.

{
  const names = databaseNamesIn({
    DATABASE_URL: 'postgresql://u:pw@symplax-db-aavenue-e12f35:5432/aavenue',
    PGHOST: 'symplax-db-other-999',
    DSN: 'host=symplax-db-third-abc port=5432 user=u',
    PAYLOAD_SECRET: 'nothing-here',
  });
  check(
    'name lookup: finds every container name, whatever shape it is written in',
    JSON.stringify(names) ===
      JSON.stringify(['symplax-db-aavenue-e12f35', 'symplax-db-other-999', 'symplax-db-third-abc']),
    JSON.stringify(names),
  );
}

{
  check(
    'name lookup: nothing to find in an ordinary environment',
    databaseNamesIn({ NODE_ENV: 'production', API: 'https://x.test' }).length === 0,
  );
}

{
  check(
    'name lookup: deduplicates a name used by several variables',
    databaseNamesIn({
      A: 'postgresql://u:p@symplax-db-x-1:5432/d',
      B: 'symplax-db-x-1',
    }).length === 1,
  );
}

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
