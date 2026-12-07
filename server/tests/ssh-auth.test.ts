/**
 * How Symplax authenticates to a customer's server.
 *
 * This decision lived in five files and was written differently in most of
 * them, which produced two separate customer-visible failures in two days:
 * a server unreachable for a day because only the password was offered while
 * Symplax held a working key, and a recovery screen telling that same
 * customer their SSH configuration was refusing root when it was not.
 *
 * Both rules below are load-bearing, and the order is as important as the
 * contents, so both are asserted rather than assumed.
 *
 *     npx tsx tests/ssh-auth.test.ts
 */
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { sshAuthConfig } from '../src/lib/ssh-auth';

let passed = 0;
const failures: string[] = [];

function check(name: string, condition: boolean, detail = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

function main() {
  // ── Offer everything we hold ────────────────────────────────────────────
  {
    const a = sshAuthConfig({ privateKey: 'KEY', password: 'PW' })!;
    check('both credentials are offered when both exist',
      a.privateKey === 'KEY' && a.password === 'PW');
    check('the key is tried before the password',
      a.authHandler.indexOf('publickey') < a.authHandler.indexOf('password'),
      a.authHandler.join(','));
    check("'none' leads, as ssh2 does by default", a.authHandler[0] === 'none');
  }

  // ── One credential only ─────────────────────────────────────────────────
  {
    const k = sshAuthConfig({ privateKey: 'KEY' })!;
    check('key only: password is not advertised',
      k.password === undefined && !k.authHandler.includes('password'), k.authHandler.join(','));

    const p = sshAuthConfig({ password: 'PW' })!;
    check('password only: publickey is not advertised',
      p.privateKey === undefined && !p.authHandler.includes('publickey'), p.authHandler.join(','));
  }

  // ── Nothing to offer ────────────────────────────────────────────────────
  // Returning null lets the caller say so itself. ssh2's own message is "All
  // configured authentication methods failed", which claims methods were
  // tried when none were.
  {
    check('nothing stored returns null', sshAuthConfig({}) === null);
    check('nulls are not credentials', sshAuthConfig({ privateKey: null, password: null }) === null);
    check('empty strings are not credentials', sshAuthConfig({ privateKey: '', password: '' }) === null);
  }

  // ── No call site may go back to choosing one credential ─────────────────
  // This is the shape that caused both outages, in two different files, two
  // days apart. It is cheaper to forbid it than to find it again.
  {
    const files = [
      'src/routes/server.routes.ts',
      'src/cloud/services/vps-recovery.service.ts', // not in the public copy
    ];
    for (const rel of files.filter((f) => existsSync(join(__dirname, '..', f)))) {
      const src = readFileSync(join(__dirname, '..', rel), 'utf8');
      const exclusive = /if\s*\(\s*(?:params\.)?password\s*\)[\s\S]{0,120}?else\s+if\s*\(\s*(?:params\.)?privateKey\s*\)/.test(src);
      check(`${rel}: no password-or-key chain`, !exclusive,
        'a credential chain picks one and ignores the other');
      check(`${rel}: builds its auth through the shared helper`,
        src.includes('sshAuthConfig('));
    }
  }

  // ── A stale recovery failure must clear on BOTH agent paths ────────────
  // The clear went into /heartbeat first, which the agent only calls as a
  // keepalive during long operations. The endpoint it calls constantly is
  // the metrics one, so the red "Recovery didn't work" panel stayed on a
  // healthy server exactly as before. Editing one of two handlers that do
  // the same job is the whole failure, so both are asserted.
  {
    const src = readFileSync(join(__dirname, '../src/routes/agent.routes.ts'), 'utf8');
    const heartbeat = src.slice(src.indexOf("router.post('/heartbeat'"), src.indexOf("router.post('/servers/:id/metrics'"));
    const metrics = src.slice(src.indexOf("router.post('/servers/:id/metrics'"), src.indexOf("router.get('/db-access'"));

    for (const [name, block] of [['heartbeat', heartbeat], ['metrics', metrics]] as const) {
      check(`${name}: retires a stale failed recovery`,
        /recoveryStatus:\s*'failed'/.test(block) && /recoveryStatus:\s*null/.test(block),
        'an agent reporting in should clear a failure from hours ago');
      check(`${name}: only clears 'failed', never an active recovery`,
        !/recoveryStatus:\s*null/.test(block) || /recoveryStatus:\s*'failed'/.test(block),
        'clearing unconditionally would wipe a rescue in progress');
    }
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
}

main();
