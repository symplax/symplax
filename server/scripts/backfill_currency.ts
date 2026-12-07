import { PrismaClient } from '@prisma/client';
import { detectCurrency } from '../src/lib/geo';

const prisma = new PrismaClient();

// One-time backfill: users created before the geoip-lite currency detection
// existed (or created via GitHub OAuth before that path also detected it)
// are stuck on the USD default. Re-derive currency from each user's earliest
// session IP (closest thing we have to their signup location).
async function backfillCurrency() {
  const users = await prisma.user.findMany({
    where: { currency: 'USD' },
    select: { id: true, email: true },
  });

  console.log(`Checking ${users.length} USD-tagged users...`);

  let updated = 0;
  for (const user of users) {
    const earliestSession = await prisma.session.findFirst({
      where: { userId: user.id, ip: { not: null } },
      orderBy: { createdAt: 'asc' },
      select: { ip: true },
    });

    if (!earliestSession?.ip) continue;

    const detected = await detectCurrency(earliestSession.ip);
    if (detected !== 'USD') {
      await (prisma.user as any).update({
        where: { id: user.id },
        data: { currency: detected },
      });
      console.log(`  ${user.email}: USD -> ${detected} (ip: ${earliestSession.ip})`);
      updated++;
    }
  }

  console.log(`Done. Updated ${updated}/${users.length} users.`);
  process.exit(0);
}

backfillCurrency();
