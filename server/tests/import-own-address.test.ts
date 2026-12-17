/**
 * A database cannot be imported into itself. The copy drops each table before loading it, so pasting a database's own
 * address, the one shown on its page, would copy the database onto the thing being emptied.
 *
 *     DATABASE_URL=postgres://.../symplax_scratch npx tsx tests/import-own-address.test.ts
 */
import { harness, check } from './route_harness';

async function main() {
  const { db, user, box, call, asked, done } = await harness({ '/api/databases': '../src/routes/database.routes' });
  const { encrypt } = await import('../src/services/encryption.service');
  const password = 'Own p@ss/word';
  const pg = await db.database.create({ data: { name: 'pg', engine: 'POSTGRES', version: '16', status: 'running', serverId: box.id, userId: user.id, containerName: 'c-pg', port: 5801, databaseName: 'app', username: encrypt('u'), password: encrypt(password) } });
  const own = (host: string) => `postgresql://u:${encodeURIComponent(password)}@${host}:5801/app`;
  const copies = () => asked.filter((a) => String(a.type).startsWith('db_migrate_')).length;

  for (const route of ['import/check', 'import']) {
    for (const host of ['10.8.0.1', 'c-pg']) {
      const res = await call('POST', `/api/databases/${pg.id}/${route}`, { url: own(host) });
      check(`${route}: its own address (${host}) is refused`, res.status === 400 && /own address/.test(res.body?.error || ''), [res.status, res.body]);
    }
  }
  check('and nothing was asked of the server', copies() === 0, copies());

  const other = await call('POST', `/api/databases/${pg.id}/import`, { url: 'postgresql://u:another@old.example.com:5432/app' });
  check('another database is still imported', other.status === 200 && !!other.body.actionId, [other.status, other.body]);

  await done();
}
main();
