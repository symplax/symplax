/**
 * The variables an app's container starts with: PORT is always handed to an app
 * built from a repository, even when a save of only the changed variables
 * dropped it. See src/lib/runtime-env.ts.
 *
 *     npx tsx tests/runtime-env.test.ts
 */
process.env.ENCRYPTION_KEY ||= '0'.repeat(64);

let passed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail = '') {
  if (ok) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

async function main() {
  const { runtimeEnvVars } = await import('../src/lib/runtime-env');
  const repo = 'https://github.com/heroku/node-js-getting-started';

  let env = runtimeEnvVars({ gitUrl: repo, port: 3000, envVars: { SX_E2E_MARK: 'x' } });
  check('a repo app that lost PORT gets its port back', env.PORT === '3000' && env.SX_E2E_MARK === 'x', JSON.stringify(env));

  env = runtimeEnvVars({ gitUrl: repo, port: 8000, envVars: { PORT: '9000' } });
  check('a PORT set on purpose is kept', env.PORT === '9000');

  env = runtimeEnvVars({ gitUrl: repo, port: null, envVars: {} });
  check('no port saved: 3000, the same fallback the health check uses', env.PORT === '3000');

  env = runtimeEnvVars({ gitUrl: repo, port: 3000, background: true, envVars: {} });
  check('a background app is not handed a PORT', !('PORT' in env));

  env = runtimeEnvVars({ gitUrl: null, marketplaceApp: 'uptime-kuma', port: 3001, envVars: {} });
  check('a marketplace app is left as its catalog set it', !('PORT' in env));

  env = runtimeEnvVars({ gitUrl: 'external', port: 80, envVars: {} });
  check('an adopted container is left alone', !('PORT' in env));

  env = runtimeEnvVars({ gitUrl: null, port: 8080, envVars: {} });
  check('a ready-made image is left alone', !('PORT' in env));

  const stored = { A: '1' };
  runtimeEnvVars({ gitUrl: repo, port: 3000, envVars: stored });
  check('the saved variables are not changed', !('PORT' in stored));

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
}
main();
