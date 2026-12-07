const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  const deployments = await prisma.deployment.findMany({
    where: { domain: 'api.ebunly.com' }
  });

  console.log(`Deployments mapping to api.ebunly.com: ${deployments.length}`);
  deployments.forEach(d => {
    console.log(`- ${d.name} (${d.id}) on Port ${d.port} | Status: ${d.status}`);
  });
}

main()
  .catch(e => console.error(e))
  .finally(async () => {
    await prisma.$disconnect();
  });
