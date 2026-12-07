import 'dotenv/config';
import { prisma } from '../lib/prisma';

/**
 * Mark every existing GitHub connection as its account's login identity.
 *
 * githubId used to be unique, so a given GitHub account belonged to exactly
 * one Symplax account and sign-in always resolved there. Now that several
 * accounts may connect the same GitHub, sign-in resolves on githubIsLogin
 * instead - and every connection that predates that column has to be marked,
 * or signing in with GitHub stops finding anyone at all.
 *
 * Dry run by default.
 */
async function main() {
  const live = process.argv.includes('--write');
  const rows = await prisma.user.findMany({
    where: { githubId: { not: null }, githubIsLogin: false },
    select: { id: true, email: true, githubUsername: true },
  });

  console.log(`Connections to mark as login identity: ${rows.length}`);
  for (const r of rows.slice(0, 10)) console.log(`  ${r.email} (${r.githubUsername})`);
  if (rows.length > 10) console.log(`  ... and ${rows.length - 10} more`);

  if (!live) {
    console.log('\nDry run. Add --write to apply.');
    await prisma.$disconnect();
    return;
  }

  const { count } = await prisma.user.updateMany({
    where: { githubId: { not: null }, githubIsLogin: false },
    data: { githubIsLogin: true },
  });
  console.log(`\nMarked ${count}.`);
  await prisma.$disconnect();
}

main().catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
