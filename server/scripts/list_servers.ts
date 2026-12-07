import { PrismaClient } from '@prisma/client';
const prisma = new PrismaClient();

async function listServers() {
  const servers = await prisma.server.findMany({
    select: { id: true, name: true, ipAddress: true },
  });
  console.log('Servers:', JSON.stringify(servers, null, 2));
  process.exit(0);
}

listServers();
