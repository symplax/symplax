/**
 * Editing and deleting a row on the Postgres Data tab, through the real query route.
 *
 * psql prints "UPDATE 0" after the rows, and the agent, reading the output as CSV, took that line for a row. A write
 * that matched nothing then looked like one that had worked, with "UPDATE 0" as the row's first value.
 *
 *     DATABASE_URL=postgres://.../symplax_scratch npx tsx tests/data-tab-write.test.ts
 */
import { harness, check } from './route_harness';

async function main() {
  const { db, user, box, call, answer, done } = await harness({ '/api/databases': '../src/routes/database.routes' });
  const { encrypt } = await import('../src/services/encryption.service');
  const pg = await db.database.create({ data: { name: 'pg', engine: 'POSTGRES', version: '16', status: 'running', serverId: box.id, userId: user.id, containerName: 'c-pg', port: 5801, databaseName: 'app', username: encrypt('u'), password: encrypt('p') } });
  const run = (query: string) => call('POST', `/api/databases/${pg.id}/query`, { query, force: true });
  const update = 'UPDATE "public"."customers" SET "name" = \'x\' WHERE "id" = \'1\' RETURNING ctid, *';
  const columns = ['ctid', 'id', 'name'];

  // Exactly what the agent sends back for each.
  answer(() => ({ columns, rows: [{ ctid: 'UPDATE 0', id: null, name: null }] }));
  const missed = await run(update);
  check('an update that matched nothing returns no rows', missed.status === 200 && missed.body.rows?.length === 0, missed.body);

  const row = { ctid: '(0,2)', id: '1', name: 'x' };
  answer(() => ({ columns, rows: [row, { ctid: 'UPDATE 1', id: null, name: null }] }));
  const hit = await run(update);
  check('one that changed a row returns that row and nothing else', hit.body.rows?.length === 1 && hit.body.rows[0].ctid === '(0,2)', hit.body);

  answer(() => ({ columns: ['action'], rows: [{ action: 'DELETE 5' }] }));
  const read = await run('SELECT action FROM audit');
  check('a SELECT keeps a row that only reads like a status line', read.body.rows?.length === 1, read.body);

  await done();
}
main();
