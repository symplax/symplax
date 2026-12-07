/**
 * "Connect this server": offered only on a self-hosted install the installer
 * set up (it leaves the host's address and an SSH key for the API).
 *
 *     npx tsx tests/instance-host.test.ts
 */
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

process.env.JWT_SECRET ||= 'scratch-jwt-secret-for-instance-host-tests';
process.env.ENCRYPTION_KEY ||= '0'.repeat(64);

let passed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail = '') {
  if (ok) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

async function main() {
  const { installHost } = await import('../src/routes/instance-host.routes');
  const key = join(mkdtempSync(join(tmpdir(), 'sx-host-')), 'host_key');
  writeFileSync(key, 'not a real key');
  const base = { SYMPLAX_MODE: 'selfhosted', SYMPLAX_HOST_IP: '203.0.113.7', SYMPLAX_HOST_KEY_FILE: key, SYMPLAX_HOST_NAME: 'box1' };

  const h = installHost(base as any);
  check('an installer-made install offers its own server', h.available && h.ip === '203.0.113.7' && h.name === 'box1');
  check('never on hosted', !installHost({ ...base, SYMPLAX_MODE: '' } as any).available);
  check('not without the address', !installHost({ ...base, SYMPLAX_HOST_IP: '' } as any).available);
  check('not without the key', !installHost({ ...base, SYMPLAX_HOST_KEY_FILE: key + '.missing' } as any).available);
  check('a nameless host is "This server"', installHost({ ...base, SYMPLAX_HOST_NAME: '' } as any).name === 'This server');
  check('SSH is on 22 unless the installer found another port', h.port === 22 && installHost({ ...base, SYMPLAX_HOST_SSH_PORT: '2222' } as any).port === 2222);
  check('a garbage port falls back to 22', installHost({ ...base, SYMPLAX_HOST_SSH_PORT: 'abc' } as any).port === 22);

  // Sign-up connects it for the first admin, and the button uses the same function.
  const fs = await import('fs');
  const auth = fs.readFileSync(require('path').join(__dirname, '../src/routes/auth.routes.ts'), 'utf8');
  check('the first admin\'s sign-up connects the install\'s own server', /becameFirstAdmin[\s\S]*connectInstallHost/.test(auth));
  check('and no one else\'s does', !/connectInstallHost\(user\.id, req\.ip\)[\s\S]{0,200}signup\.firstAccount/.test(auth) && auth.includes('if (becameFirstAdmin)'));

  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}
main();
