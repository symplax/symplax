import 'dotenv/config';
import { prisma } from '../lib/prisma';
import { meetsMinimumVersion } from '../lib/marketplace-catalog';

/**
 * Switch SSL on for managed Postgres databases made before agent 2.1.56, which
 * does it for every new one. In place on the server (ALTER SYSTEM and a reload):
 * no restart, nothing recreated, and apps that do not use SSL are unaffected.
 *
 * Only running databases on online servers whose agent is 2.1.56 or later. Others
 * are listed with the reason and can be done on a later run; running it twice is
 * harmless.
 *
 * Dry run by default.
 *
 *   docker compose exec symplax-api node dist/scripts/enable_postgres_ssl.js
 *   docker compose exec symplax-api node dist/scripts/enable_postgres_ssl.js --write
 */
const MIN_AGENT = '2.1.56';

async function main() {
  const apply = process.argv.includes('--write');
  const dbs = await prisma.database.findMany({
    where: { engine: 'POSTGRES' },
    select: { id: true, name: true, status: true, containerName: true, serverId: true, server: { select: { name: true, status: true, agentVersion: true } } },
    orderBy: { createdAt: 'asc' },
  });

  console.log(apply ? 'WRITING' : 'DRY RUN (nothing queued). Pass --write to queue.');
  let queued = 0;
  for (const db of dbs) {
    const reason =
      db.status !== 'running' ? `database is ${db.status}`
      : db.server.status !== 'online' ? `server is ${db.server.status}`
      : !meetsMinimumVersion(db.server.agentVersion, MIN_AGENT) ? `agent ${db.server.agentVersion ?? 'unknown'} is older than ${MIN_AGENT}`
      : null;
    if (reason) {
      console.log(`skip   ${db.name} on ${db.server.name}: ${reason}`);
      continue;
    }
    if (apply) {
      await prisma.serverAction.create({
        data: { serverId: db.serverId, type: 'enable_postgres_ssl', payload: { databaseId: db.id, containerName: db.containerName }, status: 'pending' },
      });
    }
    queued++;
    console.log(`${apply ? 'queued' : 'would '} ${db.name} on ${db.server.name}`);
  }
  console.log(`\n${queued} of ${dbs.length} Postgres database(s) ${apply ? 'queued' : 'would be queued'}.`);
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
