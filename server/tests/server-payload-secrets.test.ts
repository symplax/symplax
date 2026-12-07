/**
 * Nothing Symplax holds for itself goes to a customer's server.
 *
 * Every deploy used to put Symplax's own AWS access keys in the action sent to
 * the agent, as a fallback for an ECR login. Whoever has root on that server
 * can read what the agent is sent, so the keys were on every customer's box.
 * The API logs in to ECR itself and sends only a short-lived token. This reads
 * the code that builds agent payloads and fails if the keys come back.
 *
 *     npx tsx tests/server-payload-secrets.test.ts
 */
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';

let passed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail = '') {
  if (ok) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

const SRC = join(__dirname, '..', 'src');
const files = ['routes', 'services', 'lib']
  .flatMap((d) => readdirSync(join(SRC, d)).filter((f) => f.endsWith('.ts')).map((f) => join(SRC, d, f)));

// Places that read the keys to talk to AWS themselves are fine; sending them is not.
const offenders = files.filter((f) => {
  const s = readFileSync(f, 'utf8');
  return /awsCredentials\s*:/.test(s) && /AWS_SECRET_ACCESS_KEY/.test(s);
});
check('no agent payload carries Symplax\'s AWS keys', offenders.length === 0, offenders.join(', '));

const buildRoutes = readFileSync(join(SRC, 'routes', 'build.routes.ts'), 'utf8');
check('a deploy still logs in to ECR for the server, with a token', /getECRAuthToken\(\)/.test(buildRoutes) && /ecrPassword,/.test(buildRoutes));

const agentRoutes = readFileSync(join(SRC, 'routes', 'agent.routes.ts'), 'utf8');
check('a self-hosted build drops its GitHub token and secrets once the agent answers',
  /type === 'app_local_build'[\s\S]{0,200}payload: \{ appId, executionId \}/.test(agentRoutes));

console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
