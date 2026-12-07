import 'dotenv/config';
import { prisma } from '../lib/prisma';
import { encrypt, decrypt } from '../services/encryption.service';

/**
 * Encrypt the GitHub tokens saved before they were encrypted on write (issue #12):
 * users' sign-in tokens and GitHub App installation tokens.
 *
 * Dry run by default. Safe to run again: a value already encrypted is skipped.
 *
 *   docker compose exec symplax-api node dist/scripts/encrypt_github_tokens.js
 *   docker compose exec symplax-api node dist/scripts/encrypt_github_tokens.js --write
 *
 * Prints counts only, never a token. Each value is decrypted again after encrypting
 * and compared before anything is written, so a bad key cannot lose a token.
 */
const write = process.argv.includes('--write');
const isPlain = (v: string | null): v is string => !!v && !v.startsWith('enc:');

function sealed(plain: string): string {
  const out = encrypt(plain);
  if (decrypt(out) !== plain) throw new Error('encryption round trip failed: check ENCRYPTION_KEY');
  return out;
}

async function main() {
  const users = (await prisma.user.findMany({ where: { githubAccessToken: { not: null } }, select: { id: true, githubAccessToken: true } }))
    .filter((u) => isPlain(u.githubAccessToken));
  const installations = (await prisma.gitHubInstallation.findMany({ where: { token: { not: null } }, select: { id: true, token: true } }))
    .filter((i) => isPlain(i.token));

  console.log(`${users.length} sign-in token(s) and ${installations.length} installation token(s) to encrypt`);
  if (!write) {
    console.log('Dry run: nothing changed. Run again with --write.');
    return;
  }

  for (const u of users) {
    await prisma.user.updateMany({ where: { id: u.id, githubAccessToken: u.githubAccessToken }, data: { githubAccessToken: sealed(u.githubAccessToken!) } });
  }
  for (const i of installations) {
    await prisma.gitHubInstallation.updateMany({ where: { id: i.id, token: i.token }, data: { token: sealed(i.token!) } });
  }

  const left = (await prisma.user.count({ where: { githubAccessToken: { not: null, startsWith: 'gh' } } }))
    + (await prisma.gitHubInstallation.count({ where: { token: { not: null, startsWith: 'gh' } } }));
  console.log(`Encrypted. ${left} plain token(s) left.`);
}

main()
  .catch((e) => { console.error(e.message); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
