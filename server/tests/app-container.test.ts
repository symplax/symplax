/**
 * Which container a restart asks the server for.
 *
 * Imported containers keep their own names, so asking for symplax_app_<id> always failed
 * for them. The imported name is written from a browser request, so it is checked too.
 *
 *     npx tsx tests/app-container.test.ts
 */
import { restartContainerName } from '../src/lib/app-container';

let passed = 0;
const failures: string[] = [];
function check(name: string, got: string | null, want: string | null) {
  if (got === want) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}\n        wanted ${want}, got ${got}`); }
}

const imported = (adoptionData: unknown) => restartContainerName({ id: 'abc', originType: 'external', adoptionData });

check('an app Symplax built', restartContainerName({ id: 'abc', originType: 'native' }), 'symplax_app_abc');
check('an app with no origin recorded', restartContainerName({ id: 'abc' }), 'symplax_app_abc');
check('a converted app, which still carries the old name',
  restartContainerName({ id: 'abc', originType: 'converted', adoptionData: { name: 'old-web' } }), 'symplax_app_abc');

check('an imported container goes by its own name', imported({ id: 'f00dfeed1234', name: 'my-web.1' }), 'my-web.1');
check('and by its id when it has no name', imported({ id: 'f00dfeed1234' }), 'f00dfeed1234');
check('and by its id when the name is empty', imported({ id: 'f00dfeed1234', name: '' }), 'f00dfeed1234');
check('nothing recorded', imported(null), null);

check('a name that would be read as an option', imported({ name: '--help' }), null);
check('a name with a command in it', imported({ name: 'web; rm -rf /' }), null);
check('a name with a space', imported({ name: 'my web' }), null);
check('a name that is not text', imported({ name: ['web'] }), null);
check('another app of Symplax\'s', imported({ name: 'symplax_app_someoneelse' }), null);
check('a worker of Symplax\'s', imported({ name: 'symplax_worker_x_1' }), null);
check('a database of Symplax\'s', imported({ name: 'symplax-db-main' }), null);

console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
