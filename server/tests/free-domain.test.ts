/**
 * The free address an app gets: <app>.symplax.app hosted, and on a self-hosted
 * install <app>.<ip-with-dashes>.sslip.io, which needs no DNS and no Cloudflare.
 *
 *     npx tsx tests/free-domain.test.ts
 */
import { freeZoneFor, isTemporaryDomain } from '../src/lib/free-domain';

let passed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail = '') {
  if (ok) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

const hosted = {} as NodeJS.ProcessEnv;
const self = { SYMPLAX_MODE: 'selfhosted' } as NodeJS.ProcessEnv;

check('hosted apps keep symplax.app', freeZoneFor('203.0.113.24', hosted) === 'symplax.app');
check('hosted honours APP_DOMAIN', freeZoneFor('203.0.113.24', { APP_DOMAIN: 'example.app' } as any) === 'example.app');
check('self-hosted uses the server\'s own sslip.io zone', freeZoneFor('203.0.113.24', self) === '203-0-113-24.sslip.io', String(freeZoneFor('203.0.113.24', self)));
check('an IPv6 or missing address gets no free name rather than a broken one',
  freeZoneFor('2001:db8::1', self) === null && freeZoneFor(null, self) === null && freeZoneFor('999.1.1.1', self) === null);
check('an sslip.io address reads as temporary', isTemporaryDomain('node-js.203-0-113-24.sslip.io'));
check('symplax.app and custom domains do not', !isTemporaryDomain('node-js.symplax.app') && !isTemporaryDomain('example.com') && !isTemporaryDomain(null));

console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
