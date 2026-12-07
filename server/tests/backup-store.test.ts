/**
 * Where backups are kept: Symplax's S3 hosted; on a self-hosted install, any
 * S3-compatible store the operator names, or the server's own disk.
 *
 * Also runs the agent's own code for disk backups, taken from the agent as it
 * ships, against a temporary folder: the key a backup is written under becomes
 * a path written as root, so a key that climbs out of the folder must be refused.
 *
 *     npx tsx tests/backup-store.test.ts
 */
import { execFileSync } from 'child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

process.env.SYMPLAX_MODE = 'selfhosted';
delete process.env.BACKUP_S3_BUCKET;

let passed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail = '') {
  if (ok) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

async function main() {
  const store = await import('../src/lib/backup-store');

  check('hosted keeps Symplax\'s S3', store.backupStoreKind({} as any) === 'aws');
  check('self-hosted with a bucket uses the operator\'s store', store.backupStoreKind({ SYMPLAX_MODE: 'selfhosted', BACKUP_S3_BUCKET: 'b' } as any) === 's3');
  check('self-hosted with nothing set uses the server\'s disk', store.backupStoreKind({ SYMPLAX_MODE: 'selfhosted' } as any) === 'local');

  const bucket = 'local:srv1';
  check('a disk backup records its server', store.isLocalBucket(bucket) && store.localBackupServer(bucket) === 'srv1');
  check('the agent is told where on disk, not given a link',
    (await store.backupUploadUrl(bucket, 'database-backups/db1/1.sql.gz')) === 'local:database-backups/db1/1.sql.gz'
    && (await store.backupRestoreUrl(bucket, 'database-backups/db1/1.sql.gz')) === 'local:database-backups/db1/1.sql.gz');

  let refused = false;
  try { store.assertRestorableOn(bucket, 'srv2'); } catch { refused = true; }
  let allowed = true;
  try { store.assertRestorableOn(bucket, 'srv1'); store.assertRestorableOn('my-bucket', 'srv2'); } catch { allowed = false; }
  check('a disk backup restores only on its own server', refused && allowed);

  // The operator's S3-compatible store: signed links against their endpoint.
  process.env.BACKUP_S3_BUCKET = 'sx-backups';
  process.env.BACKUP_S3_ENDPOINT = 'https://minio.example.test';
  process.env.BACKUP_S3_ACCESS_KEY_ID = 'AKIDEXAMPLE';
  process.env.BACKUP_S3_SECRET_ACCESS_KEY = 'secret';
  const put = await store.backupUploadUrl('sx-backups', 'backups/a/1.tar.gz');
  check('an S3-compatible store gets a signed link on its own endpoint, path-style',
    put.startsWith('https://minio.example.test/sx-backups/backups/a/1.tar.gz?') && put.includes('X-Amz-Signature='), put.slice(0, 90));
  check('and the link carries no secret key', !put.includes('secret'));

  // The agent's disk code, as shipped.
  const agent: string = (await import('../src/lib/agent-template')).agentScript;
  const start = agent.indexOf("LOCAL_BACKUP_DIR = '/var/lib/symplax/backups'");
  const end = agent.indexOf('def get_storage_id');
  const dir = mkdtempSync(join(tmpdir(), 'sx-bk-'));
  const code = 'import os, shutil, urllib.request\n'
    + agent.slice(start, end).replace("'/var/lib/symplax/backups'", JSON.stringify(join(dir, 'store')))
    + `
src = ${JSON.stringify(join(dir, 'in.gz'))}
open(src, 'wb').write(b'dump')
upload_file('local:database-backups/db1/1.sql.gz', src)
fetch_backup('local:database-backups/db1/1.sql.gz', ${JSON.stringify(join(dir, 'out.gz'))})
print('roundtrip', open(${JSON.stringify(join(dir, 'out.gz'))}, 'rb').read() == b'dump')
print('mode', oct(os.stat(os.path.join(LOCAL_BACKUP_DIR, 'database-backups/db1/1.sql.gz')).st_mode & 0o777))
for bad in ['local:../etc/passwd', 'local:a/../../x', 'local:/etc/shadow', 'local:', 'local:a b']:
    try:
        upload_file(bad, src); print('accepted', bad)
    except Exception:
        pass
try:
    fetch_backup('local:database-backups/db1/gone.sql.gz', ${JSON.stringify(join(dir, 'x'))}); print('missing ok')
except Exception as e:
    print('missing', e)
`;
  writeFileSync(join(dir, 't.py'), code);
  const out = execFileSync('python3', ['-I', join(dir, 't.py')], { encoding: 'utf8' });
  rmSync(dir, { recursive: true, force: true });
  check('the agent writes a backup to its disk and reads it back', out.includes('roundtrip True'), out);
  check('readable by root only', out.includes('mode 0o600'), out);
  check('a key that climbs out of the backup folder is refused', !out.includes('accepted'), out);
  check('a backup no longer on the disk says so', out.includes('missing That backup is no longer on this server'), out);

  console.log(`\n${passed} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}
main();
