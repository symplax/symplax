/** The status line psql prints after a write is not a row. Run: node --import tsx tests/psql-output.test.ts */
import assert from 'node:assert';
import { withoutStatusLine } from '../src/lib/psql-output';

const update = 'UPDATE "public"."customers" SET "name" = \'x\' WHERE "id" = \'1\' RETURNING ctid, *';
const cols = ['ctid', 'id', 'name'];
const real = { ctid: '(0,1)', id: '1', name: 'x' };
const tag = (text: string) => ({ ctid: text, id: null, name: null });

// What the agent sends for an update that changed a row, and for one that matched nothing.
assert.deepStrictEqual(withoutStatusLine(update, [real, tag('UPDATE 1')], cols), { rows: [real], columns: cols, status: 'UPDATE 1' });
assert.deepStrictEqual(withoutStatusLine(update, [tag('UPDATE 0')], cols), { rows: [], columns: cols, status: 'UPDATE 0' });

// Delete, insert, and a write with nothing returned.
assert.deepStrictEqual(withoutStatusLine('DELETE FROM t RETURNING 1 AS deleted', [{ deleted: '1' }, { deleted: 'DELETE 1' }], ['deleted']).rows, [{ deleted: '1' }]);
assert.deepStrictEqual(withoutStatusLine('-- add\nINSERT INTO t VALUES (1) RETURNING id', [{ id: '1' }, { id: 'INSERT 0 1' }], ['id']).rows, [{ id: '1' }]);
assert.deepStrictEqual(withoutStatusLine('update t set a = 1', [], ['UPDATE 3']), { rows: [], columns: [], status: 'UPDATE 3' });
assert.deepStrictEqual(withoutStatusLine('with d as (delete from t returning *) select * from d', [{ a: '1' }], ['a']).rows, [{ a: '1' }]);

// A SELECT keeps every row, even one that reads like a status line.
const log = [{ action: 'DELETE 5' }];
assert.deepStrictEqual(withoutStatusLine('SELECT action FROM audit', log, ['action']).rows, log);
assert.deepStrictEqual(withoutStatusLine("select 'x' where 'delete' <> ''", log, ['action']).rows, log);

console.log('all passed');
