/**
 * GitHub tokens are encrypted at rest (issue #12), and everything that reads them
 * still gets a usable token, including tokens saved before encryption.
 *
 * Needs a THROWAWAY database; refuses unless its name contains "scratch".
 *
 *     DATABASE_URL=postgres://.../symplax_scratch npx tsx tests/github-token-encryption.test.ts
 */
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';

const dbName = (process.env.DATABASE_URL || '').split('?')[0].split('/').pop() || '';
if (!dbName.includes('scratch')) {
  console.error(`refusing to run: the database "${dbName}" is not a scratch database, and this test deletes every row it touches`);
  process.exit(1);
}
process.env.ENCRYPTION_KEY ||= 'b'.repeat(64);

let passed = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

async function main() {
  const { prisma } = await import('../src/lib/prisma');
  const db = prisma as any;
  const { encrypt, decrypt } = await import('../src/services/encryption.service');
  const { GitHubAppService } = await import('../src/services/github-app.service');

  for (const t of ['gitHubRepoInstallation', 'gitHubInstallation', 'session', 'user']) await db[t].deleteMany({}).catch(() => {});
  const old = await db.user.create({ data: { email: 'old@scratch.test', password: 'x', name: 'old', githubAccessToken: 'gho_plainOldToken' } });
  const fresh = await db.user.create({ data: { email: 'new@scratch.test', password: 'x', name: 'new', githubAccessToken: encrypt('gho_newToken') } });
  const inst = await db.gitHubInstallation.create({ data: { userId: fresh.id, installationId: '42', token: 'ghs_plainInstallToken', tokenExpiresAt: new Date(Date.now() + 3600_000) } });

  // ── reading ──────────────────────────────────────────────────────────
  const a = await GitHubAppService.getTokenForRepo(old.id, 'o', 'r', old.githubAccessToken);
  check('a token saved before encryption still works', a?.token === 'gho_plainOldToken');
  const signedIn = await db.user.create({ data: { email: 'mid@scratch.test', password: 'x', name: 'mid', githubAccessToken: encrypt('gho_sealedToken') } });
  const b = await GitHubAppService.getTokenForRepo(signedIn.id, 'o', 'r', signedIn.githubAccessToken);
  check('an encrypted sign-in token is decrypted before use', b?.token === 'gho_sealedToken', JSON.stringify(b));
  const instToken = await GitHubAppService.getInstallationToken(inst);
  check('a cached installation token saved before encryption still works', instToken === 'ghs_plainInstallToken');
  await db.gitHubInstallation.update({ where: { id: inst.id }, data: { token: encrypt('ghs_sealed') } });
  check('an encrypted installation token is decrypted before use', (await GitHubAppService.getInstallationToken(await db.gitHubInstallation.findUnique({ where: { id: inst.id } }))) === 'ghs_sealed');

  // ── the one-off migration ────────────────────────────────────────────
  await db.gitHubInstallation.update({ where: { id: inst.id }, data: { token: 'ghs_plainInstallToken' } });
  const script = path.join(__dirname, '../src/scripts/encrypt_github_tokens.ts');
  const run = (...args: string[]) => execFileSync('npx', ['tsx', script, ...args], { env: process.env, encoding: 'utf8' });
  const dry = run();
  check('a dry run counts and changes nothing', /1 sign-in token\(s\) and 1 installation token\(s\)/.test(dry) && (await db.user.findUnique({ where: { id: old.id } })).githubAccessToken === 'gho_plainOldToken', dry);
  check('and never prints a token', !/gho_|ghs_/.test(dry));
  const wrote = run('--write');
  const oldRow = await db.user.findUnique({ where: { id: old.id } });
  const instRow = await db.gitHubInstallation.findUnique({ where: { id: inst.id } });
  check('--write encrypts both kinds, and they decrypt to the originals',
    oldRow.githubAccessToken.startsWith('enc:') && decrypt(oldRow.githubAccessToken) === 'gho_plainOldToken'
    && instRow.token.startsWith('enc:') && decrypt(instRow.token) === 'ghs_plainInstallToken', wrote);
  check('an already-encrypted token is left as it was', (await db.user.findUnique({ where: { id: fresh.id } })).githubAccessToken === fresh.githubAccessToken);
  check('running it again finds nothing to do', /0 sign-in token\(s\) and 0 installation token\(s\)/.test(run('--write')));

  // ── no new plain writes ──────────────────────────────────────────────
  const src = (f: string) => fs.readFileSync(path.join(__dirname, '../src', f), 'utf8');
  const writes = [...src('routes/github.routes.ts').matchAll(/githubAccessToken:\s*([^,\n]+)/g)].map((m) => m[1].trim()).filter((v) => v !== 'true' && v !== 'null');
  check('every sign-in token the GitHub routes save goes through encrypt()', writes.length > 0 && writes.every((v) => v.startsWith('encrypt(')), writes.join(' | '));
  check('the installation token is saved through encrypt()', /data: \{ token: encrypt\(token\)/.test(src('services/github-app.service.ts')));

  console.log(`\n${passed} passed, ${failures.length} failed`);
  await prisma.$disconnect();
  process.exit(failures.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
