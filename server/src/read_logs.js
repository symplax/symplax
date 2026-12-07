const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  const deployments = await prisma.deployment.findMany({
    orderBy: { createdAt: 'desc' },
    take: 1,
    include: {
      server: true,
    },
  });

  const d = deployments[0];
  console.log(`Latest Deployment: ${d.name} (${d.id}) on ${d.server.ip}`);
  console.log(`Domain: ${d.domain} | Port: ${d.port}`);

  const logs = await prisma.deploymentLog.findMany({
    where: { deploymentId: d.id },
    orderBy: { timestamp: 'desc' },
    take: 20,
  });

  console.log('\n--- LATEST LOGS ---');
  logs.reverse().forEach((l) => {
    console.log(`[${l.level}] ${l.message}`);
  });
}

main()
  .catch((e) => console.error(e))
  .finally(async () => {
    await prisma.$disconnect();
  });
