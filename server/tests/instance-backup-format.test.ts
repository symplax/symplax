/**
 * The self-hosted backup file: what goes in comes out, only the right key opens it, and a damaged
 * or foreign file is refused in words a person can act on.   npx tsx tests/instance-backup-format.test.ts
 */
import { randomBytes } from 'crypto';
import { newRecoveryKey, parseRecoveryKey, packBackup, unpackBackup, BackupError } from '../src/lib/instance-backup-format';

let passed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail = '') {
  if (ok) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}
const refuses = (fn: () => unknown, words: RegExp) => { try { fn(); return false; } catch (e: any) { return e instanceof BackupError && words.test(e.message); } };

const key = newRecoveryKey();
check('a recovery key is 13 groups of 4 letters and numbers', /^([A-Z2-7]{4}-){12}[A-Z2-7]{4}$/.test(key), key);
check('two keys are never the same', key !== newRecoveryKey());
check('it survives being retyped: lower case, spaces, no dashes, 0 for O',
  [key.toLowerCase(), key.replace(/-/g, ' '), key.replace(/-/g, ''), key.replace(/O/g, '0')].every((k) => parseRecoveryKey(k)?.equals(parseRecoveryKey(key)!)));
check('and a key with a letter changed is not accepted as the same', !parseRecoveryKey(key.replace(/^./, key[0] === 'A' ? 'B' : 'A'))?.equals(parseRecoveryKey(key)!));
check('too short, too long or odd characters are not keys', parseRecoveryKey('ABCD-EFGH') === null && parseRecoveryKey(key + 'AAAA') === null && parseRecoveryKey(key.replace(/^./, '!')) === null);

const manifest = { version: '0.1.6', createdAt: '2026-12-01T03:30:00Z', frontendUrl: 'https://symplax.1-2-3-4.sslip.io', hostIp: '1.2.3.4' };
const parts = { env: Buffer.from('ENCRYPTION_KEY=abc\nJWT_SECRET=def\n'), hostKey: Buffer.from('-----BEGIN OPENSSH PRIVATE KEY-----\nxyz\n'), database: randomBytes(300_000) };
const file = packBackup(manifest, parts, key);
const back = unpackBackup(file, key);
check('everything comes back exactly', back.parts.env.equals(parts.env) && back.parts.hostKey.equals(parts.hostKey) && back.parts.database.equals(parts.database) && JSON.stringify(back.manifest) === JSON.stringify(manifest));
check('an empty part is fine (no host key)', unpackBackup(packBackup(manifest, { ...parts, hostKey: Buffer.alloc(0) }, key), key).parts.hostKey.length === 0);
check('the file does not contain the secrets in the clear', !file.includes('ENCRYPTION_KEY') && !file.includes('OPENSSH'));
check('two backups of the same thing are different files', !packBackup(manifest, parts, key).equals(file));
check('another key does not open it, and says so', refuses(() => unpackBackup(file, newRecoveryKey()), /does not open/));
check('a badly typed key says what a key looks like', refuses(() => unpackBackup(file, 'hello'), /13 groups/));
const damaged = Buffer.from(file); damaged[damaged.length - 5] ^= 1;
check('a damaged file is refused, not half read', refuses(() => unpackBackup(damaged, key), /damaged/));
check('a file that is not a backup is refused', refuses(() => unpackBackup(Buffer.from('just some text, nothing like a backup file at all'.repeat(3)), key), /not a Symplax backup/));
check('a truncated file is refused', refuses(() => unpackBackup(file.subarray(0, 40), key), /not a Symplax backup/) && refuses(() => unpackBackup(file.subarray(0, 200), key), /damaged/));

console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
