import 'dotenv/config';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { prisma } from '../lib/prisma';

/**
 * Give an account a new password from the server, for a self-hosted install
 * that has no mail to send a reset link with. Also signs the account out
 * everywhere, so the old password and any stolen session stop working.
 *
 *   docker compose exec symplax-api node dist/scripts/reset_password.js you@example.com
 *
 * Prints the new password once. Change it from Settings after logging in.
 * Add --admin to also make the account an admin of this install.
 */
async function main() {
  const email = process.argv[2]?.trim();
  const makeAdmin = process.argv.includes('--admin');
  if (!email || email.startsWith('--')) {
    console.error('Usage: node dist/scripts/reset_password.js <email> [--admin]');
    process.exit(1);
  }
  const user = await prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } }, select: { id: true, email: true } });
  if (!user) {
    console.error(`No account with the email ${email}.`);
    process.exit(1);
  }

  // Readable and strong: 4 groups of 5 from an alphabet without 0/O or 1/l.
  const alphabet = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const groups = Array.from({ length: 4 }, () => Array.from({ length: 5 }, () => alphabet[crypto.randomInt(alphabet.length)]).join(''));
  const password = groups.join('-');

  await prisma.$transaction([
    prisma.user.update({
      where: { id: user.id },
      data: { password: await bcrypt.hash(password, 10), passwordChangedAt: new Date(), ...(makeAdmin ? { isAdmin: true } : {}) } as any,
    }),
    (prisma as any).session.deleteMany({ where: { userId: user.id } }),
  ]);

  console.log(`New password for ${user.email}: ${password}`);
  console.log('Every session for this account was signed out.' + (makeAdmin ? ' It is now an admin of this install.' : ''));
  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
