/**
 * Makes one backup of this install now. The installer runs it before an update:
 *   docker compose exec -T api node dist/scripts/instance-backup.js
 * Exit 0 when a backup was made, 3 when backups are not turned on (nothing to do), 1 when one
 * was needed and could not be made.
 */
import { prisma } from '../lib/prisma';
import { instanceBackupEnabled, runInstanceBackup } from '../services/instance-backup.service';

async function main() {
  if (!(await instanceBackupEnabled())) { console.log('Backups are not turned on; skipping.'); return 3; }
  const r = await runInstanceBackup();
  console.log(`Backed up Symplax: ${r.name} (${Math.round(r.size / 1024)} KB, ${r.storage === 'saved' ? 'also in your storage' : 'on this server only'}).`);
  return 0;
}
main()
  .then(async (code) => { await prisma.$disconnect(); process.exit(code); })
  .catch(async (e) => { console.error(`Could not back up Symplax: ${e?.message || e}`); await prisma.$disconnect().catch(() => {}); process.exit(1); });
