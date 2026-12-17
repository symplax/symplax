/**
 * The live log stream builds a command for a shell on somebody's server.
 *
 * The container name used to go into it unchecked, so anyone who could see a server,
 * a view-only team member included, could end the command and add one of their own.
 *
 *     npx tsx tests/log-stream-command.test.ts
 */
import { logStreamCommand } from '../src/lib/log-stream-command';

let passed = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

for (const name of ['symplax_app_cm1abc', 'symplax_worker_cm1abc_ab12', 'my-postgres.1', 'n8n']) {
  check(`streams ${name}`, logStreamCommand(name, 200) === `docker logs -f --tail 200 --timestamps ${name} 2>&1`);
}

const hostile: unknown[] = [
  'x; id', 'x && id', 'x | id', 'x || id', '$(id)', '`id`', 'x\nid', 'x\n', 'x id', 'x>/etc/motd',
  '--help', '-f', "x'", 'x"', '../x', 'x/y', '', undefined, null, 5, ['symplax_app_1'], { toString: () => 'n8n' },
];
for (const name of hostile) {
  check(`refuses ${JSON.stringify(name) ?? String(name)}`, logStreamCommand(name, 200) === null);
}

const tailOf = (tail: unknown) => /--tail (\S+)/.exec(logStreamCommand('n8n', tail)!)![1];
check('0 means new lines only', tailOf(0) === '0');
check('a small number is raised to 10', tailOf(1) === '10');
check('a large number is cut to 5000', tailOf(1e9) === '5000');
check('something that is not a number gives 200', tailOf('5; id') === '200');
check('a fraction is whole', tailOf(12.7) === '12');

console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
