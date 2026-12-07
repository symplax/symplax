/**
 * Opens a Symplax backup file for the installer, on a server that has nothing yet:
 *   SYMPLAX_RECOVERY_KEY=... node dist/scripts/instance-restore.js <backup file> <folder>
 * Writes env, host_key and database.sql.gz into the folder and prints what the backup says about
 * itself as JSON. Needs no database: the new server does not have one yet.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { join } from 'path';
import { unpackBackup, BackupError } from '../lib/instance-backup-format';

const [file, out] = process.argv.slice(2);
if (!file || !out) { console.error('usage: instance-restore <backup file> <folder>'); process.exit(2); }
try {
  const { manifest, parts } = unpackBackup(readFileSync(file), process.env.SYMPLAX_RECOVERY_KEY || '');
  mkdirSync(out, { recursive: true, mode: 0o700 });
  writeFileSync(join(out, 'env'), parts.env, { mode: 0o600 });
  writeFileSync(join(out, 'host_key'), parts.hostKey, { mode: 0o600 });
  writeFileSync(join(out, 'database.sql.gz'), parts.database, { mode: 0o600 });
  console.log(JSON.stringify(manifest));
} catch (e: any) {
  console.error(e instanceof BackupError ? e.message : `Could not read the backup: ${e?.message || e}`);
  process.exit(1);
}
