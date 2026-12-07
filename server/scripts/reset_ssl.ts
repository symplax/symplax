import { PrismaClient } from '@prisma/client';
const prisma = new PrismaClient();

async function resetSsl() {
  const appId = 'cmmc6i6fn02w48ulb480dpb3v';
  const updated = await prisma.deployment.update({
    where: { id: appId },
    data: {
      sslEnabled: false,
      sslIssuedAt: null,
      sslExpiresAt: null,
    },
  });
  console.log('SSL Reset Successful for:', updated.name);
  console.log('New State:', {
    sslEnabled: updated.sslEnabled,
    sslIssuedAt: updated.sslIssuedAt,
    sslExpiresAt: updated.sslExpiresAt,
  });
  process.exit(0);
}

resetSsl();
