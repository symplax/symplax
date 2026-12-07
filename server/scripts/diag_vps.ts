import { PrismaClient } from '@prisma/client';
const prisma = new PrismaClient();

async function triggerDiagnostics() {
  const serverId = 'cmmb5v5110005ldmrkz5qchrb';
  const action = await prisma.serverAction.create({
    data: {
      serverId,
      type: 'shell_exec',
      payload: {
        command: 'ps aux | grep certbot; sudo nginx -t; ls -la /etc/nginx/sites-enabled/',
      },
      status: 'pending',
    },
  });
  console.log('Action created:', action.id);

  // Wait for result (poll the DB)
  let attempts = 0;
  while (attempts < 10) {
    await new Promise((r) => setTimeout(r, 2000));
    const updated = await prisma.serverAction.findUnique({
      where: { id: action.id },
    });
    if (updated?.status === 'completed') {
      console.log('Action Result:', JSON.stringify(updated.result, null, 2));
      break;
    }
    attempts++;
  }
  process.exit(0);
}

triggerDiagnostics();
