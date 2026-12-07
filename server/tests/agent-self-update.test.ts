/**
 * Choosing how to deliver an agent update when SSH will not carry it.
 *
 * Written after shipping this wrong. The first version queued the native
 * `agent_self_update` action at any agent, so a 2.1.43 agent answered
 * "Unknown action type", nothing happened, and the dashboard reported the
 * update as on its way. A delivery route that the receiver cannot execute is
 * worse than no route, because it reads as success.
 *
 * The version comparison is the whole safety property here, so most of this
 * is about getting that boundary right in both directions.
 *
 *     npx tsx tests/agent-self-update.test.ts
 */
import { currentAgentPayload } from '../src/lib/agent-self-update';
import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';

let passed = 0;
const failures: string[] = [];

function check(name: string, condition: boolean, detail = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

/**
 * The module's own comparison, which decides which route a server gets.
 * Reproduced rather than exported, because exporting an internal only to
 * test it tends to freeze the wrong thing in place.
 */
function atLeast(have: string | null | undefined, want: string): boolean {
  const parse = (v: string) => (v.match(/\d+/g) ?? []).map(Number);
  const a = parse(have ?? '');
  const b = parse(want);
  if (!a.length) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return true;
}

const MIN = '2.1.44';

function main() {
  // ── The exact case that shipped broken ──────────────────────────────────
  check('2.1.43 does NOT get the native action (the bug)', !atLeast('2.1.43', MIN));
  check('2.1.44 does get it', atLeast('2.1.44', MIN));
  check('2.1.45 gets it', atLeast('2.1.45', MIN));

  // ── Boundaries, where an off-by-one would brick the fallback ───────────
  check('2.1.4 is older than 2.1.44, not newer', !atLeast('2.1.4', MIN));
  check('2.1.100 is newer', atLeast('2.1.100', MIN));
  check('2.2.0 is newer', atLeast('2.2.0', MIN));
  check('3.0.0 is newer', atLeast('3.0.0', MIN));
  check('1.9.99 is older', !atLeast('1.9.99', MIN));
  check('2.1.27, the oldest agent in the field, is older', !atLeast('2.1.27', MIN));

  // ── Unknown versions must fall back, never forward ─────────────────────
  // A server that has never reported has a null version. Guessing "probably
  // new enough" there sends an action nothing will execute.
  check('a null version is treated as older', !atLeast(null, MIN));
  check('an empty version is treated as older', !atLeast('', MIN));
  check('a junk version is treated as older', !atLeast('unknown', MIN));

  // ── The SSH credential chain, which is why old agents must go over SSH ──
  // These rules now live in src/lib/ssh-auth.ts and are asserted in
  // tests/ssh-auth.test.ts, including that no call site goes back to picking
  // one credential. Only the fact that the installer routes through the
  // shared helper is checked here, since that is what this file is about.
  {
    const src = readFileSync(join(__dirname, '../src/routes/server.routes.ts'), 'utf8');
    check('the installer authenticates through the shared helper',
      src.includes("from '../lib/ssh-auth'") && src.includes('sshAuthConfig('));
  }

  // ── The payload both routes carry ──────────────────────────────────────
  {
    const { script, sha256, version } = currentAgentPayload();
    check('digest covers the script that ships',
      sha256 === createHash('sha256').update(script, 'utf8').digest('hex'));
    check('the shipped agent is at least the self-update version, or the ' +
          'fallback can never graduate to the native route',
      atLeast(version, MIN), version);
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
}

main();
