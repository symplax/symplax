/**
 * A self-hosted install's own GitHub App, made from a manifest.
 *
 * Checks what Symplax asks GitHub for (and nothing more), where GitHub sends the
 * admin back, and that the environment, which is how hosted is set up, always
 * wins over anything saved from the dashboard.
 *
 *     npx tsx tests/github-setup.test.ts
 */
// The routes import the auth middleware, which refuses to load without a secret.
// CI has none, so set one before loading them (an import is hoisted, so a dynamic one).
process.env.JWT_SECRET ||= 'scratch-jwt-secret-for-github-setup-tests';

let passed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail = '') {
  if (ok) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

async function main() {
  const { githubManifest } = await import('../src/routes/instance-github.routes');
  const m = githubManifest('https://api.example.test', 'https://deploy.example.test');
  check('named after the install, within GitHub\'s 34 characters', m.name === 'Symplax deploy.example.test' && m.name.length <= 34);
  check('a long host name is cut to fit', githubManifest('https://a', 'https://a-very-long-subdomain.of.some-company.example').name.length === 34);
  check('GitHub sends the admin back to finish the setup', m.redirect_url === 'https://api.example.test/api/instance/github/created');
  check('sign-in and app installs come back to the routes that already handle them',
    m.callback_urls[0] === 'https://api.example.test/api/github/callback' && m.setup_url === 'https://api.example.test/api/github/app/callback');
  check('private to its owner', m.public === false);
  // Exactly hosted's own app, read from GitHub. GitHub refused a manifest that
  // also asked for email_addresses ("resource is not included in the list").
  check('asks only for reading code and push webhooks, as hosted\'s app does',
    JSON.stringify(m.default_permissions) === JSON.stringify({ contents: 'read', metadata: 'read', repository_hooks: 'write' }));

  const cfg = await import('../src/lib/github-config');
  delete process.env.GITHUB_APP_ID;
  check('nothing set means not set up', !cfg.githubConfigured() && cfg.githubSource() === null);
  Object.assign(process.env, {
    GITHUB_APP_ID: '1', GITHUB_APP_PRIVATE_KEY: '-----BEGIN-----\\nabc\\n-----END-----', GITHUB_APP_SLUG: 'sx',
    GITHUB_CLIENT_ID: 'cid', GITHUB_CLIENT_SECRET: 'cs',
  });
  check('the environment sets it up, as on hosted', cfg.githubConfigured() && cfg.githubSource() === 'env');
  check('a key from the environment gets its line breaks back', cfg.githubConfig().privateKey === '-----BEGIN-----\nabc\n-----END-----');

  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}
main();
