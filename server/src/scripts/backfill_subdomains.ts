import 'dotenv/config';
import { prisma } from '../lib/prisma';

/**
 * Move each app's free subdomain into its own column.
 *
 * Before `subdomain` existed there was one `domain` field, so an app's
 * *.symplax.app address and its custom domain competed for the same slot and
 * setting a custom one erased the other. Rows whose domain is still a
 * symplax.app address are simply copied across.
 *
 * Rows that already hold a custom domain are left alone on purpose: their
 * original subdomain is genuinely gone, and inventing one here would create a
 * DNS record nobody asked for. assignDomainIfMissing issues them a fresh one
 * on their next deploy, which is also the moment nginx learns to serve it.
 *
 * Dry run by default.
 */
async function main() {
  const live = process.argv.includes('--write');
  const zone = process.env.APP_DOMAIN || 'symplax.app';

  const rows = await prisma.deployment.findMany({
    where: { subdomain: null, domain: { not: null } },
    select: { id: true, name: true, domain: true },
  });

  const copyable = rows.filter((r) => r.domain!.endsWith(`.${zone}`));
  const custom = rows.filter((r) => !r.domain!.endsWith(`.${zone}`));

  console.log(`Rows without a subdomain : ${rows.length}`);
  console.log(`  copy from domain       : ${copyable.length}`);
  console.log(`  custom, left for deploy: ${custom.length}`);
  for (const r of custom) console.log(`    ${r.name} -> ${r.domain}`);

  if (!live) {
    console.log('\nDry run. Add --write to apply.');
    await prisma.$disconnect();
    return;
  }

  let done = 0;
  for (const r of copyable) {
    await prisma.deployment.update({ where: { id: r.id }, data: { subdomain: r.domain } });
    done++;
  }
  console.log(`\nBackfilled ${done}.`);
  await prisma.$disconnect();
}

main().catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
