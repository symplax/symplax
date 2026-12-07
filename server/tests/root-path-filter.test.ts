/**
 * The root directory box doubles as a filter for the deployable apps beneath it.
 *
 * A repo with thirty-odd apps made those chips a wall to scroll. The rules worth
 * holding: a picked chip must not hide the others, and the "./" the placeholder
 * invites typing must not filter everything away.
 *
 *     npx tsx tests/root-path-filter.test.ts
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { filterDeployablePaths, pathLabel, pathValue } from '../../src/lib/filter-deployable-paths';

let passed = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

const paths = [
  '.', 'compose-app-only', 'compose-app-postgres', 'compose-app-postgres-redis', 'docker-go-multistage',
  'docker-node-volume-port', 'node-release-test', 'railway-monorepo/web', 'railway-monorepo/worker',
  'release-command-order', 'static-html',
].map((path) => ({ path }));
const names = (typed: string) => filterDeployablePaths(paths, typed).map((p) => p.path);

check('nothing typed shows every app', names('').length === paths.length);
check('the placeholder "./" does not filter anything out', names('./').length === paths.length && names('.').length === paths.length);
check('a leading slash is ignored', JSON.stringify(names('/railway-monorepo')) === JSON.stringify(['railway-monorepo/web', 'railway-monorepo/worker']));
check('typing narrows to what contains it', JSON.stringify(names('release')) === JSON.stringify(['node-release-test', 'release-command-order']));
check('matching ignores case', JSON.stringify(names('DOCKER')) === JSON.stringify(['docker-go-multistage', 'docker-node-volume-port']));
check('matching is on any part of the path, not only the start', names('monorepo/w').length === 2);
check('a trailing slash still finds the folder', names('railway-monorepo/').length === 2);
check('surrounding spaces are ignored', JSON.stringify(names('  static ')) === JSON.stringify(['static-html']));
check('no match gives an empty list, so a custom path can still be typed', names('zzz').length === 0);
check('the repository root is found by its label', JSON.stringify(names('root')) === JSON.stringify(['.']) && pathLabel({ path: '.' }) === 'Repository Root');

// The one that would make this feel broken.
check('once a suggestion is picked, the others are still there to switch to',
  names('compose-app-postgres').length === paths.length);
check('a picked repository root does not hide anything either', names('').length === paths.length && pathValue({ path: '.' }) === '');
check('but a path that is only a prefix of two suggestions still filters',
  JSON.stringify(names('compose-app-post')) === JSON.stringify(['compose-app-postgres', 'compose-app-postgres-redis']));

// Wired into the form.
const ui = readFileSync(join(__dirname, '../../src/components/dashboard/GitHubRepoSelector.tsx'), 'utf8');
check('the selector filters with the shared helper', ui.includes('filterDeployablePaths(suggestedPaths, rootPath)'));
check('and draws the filtered list, not the full one', ui.includes('visiblePaths.slice(0, 12)') && !/showAllPaths \? suggestedPaths/.test(ui));
check('the "+ more" count follows the filtered list', ui.includes('visiblePaths.length - 12'));
check('Enter takes the first match', /e\.key === 'Enter' && isFiltering && visiblePaths\.length > 0/.test(ui) && ui.includes('setRootPath(pathValue(visiblePaths[0]))'));
check('the heading says how many match, and what happens with none',
  ui.includes('match, pick one') && ui.includes('The path will be used as typed'));

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
