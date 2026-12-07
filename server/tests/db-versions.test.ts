/**
 * Choosing a database version.
 *
 * The version becomes part of a Docker image tag on a customer's server, and the
 * create route used to pass whatever the request said straight through. So most
 * of this is about what must be refused. Two of the properties exist because a
 * UI and a server each kept their own list of something once before, and the two
 * drifted: Ember and Blaze were offered for two weeks and could not be bought.
 *
 *     npx tsx tests/db-versions.test.ts
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { ENGINE_CONFIG, ENGINE_VERSIONS, MIN_AGENT_FOR_VERSION, minAgentFor, resolveEngineVersion, nearestEngineVersion } from '../src/lib/db-engines';

let passed = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}
const read = (rel: string) => readFileSync(join(__dirname, rel), 'utf8');

// ── What is offered, and what a request resolves to ───────────────────────
check('postgres offers 18, 17, 16 and 15', JSON.stringify(ENGINE_VERSIONS.POSTGRES) === JSON.stringify(['18', '17', '16', '15']));
for (const v of ['18', '17', '16', '15']) check(`postgres ${v} is accepted`, resolveEngineVersion('POSTGRES', v) === v);
check('no version asked for means the default, so nothing existing changes',
  resolveEngineVersion('POSTGRES') === ENGINE_CONFIG.POSTGRES.defaultVersion && resolveEngineVersion('POSTGRES', '') === '15');
check('a number is accepted the way a string is', resolveEngineVersion('POSTGRES', 17) === '17');

// ── What must be refused ──────────────────────────────────────────────────
check('latest is refused, since it would change under the customer', resolveEngineVersion('POSTGRES', 'latest') === null);
check('a version nobody offers is refused', resolveEngineVersion('POSTGRES', '9') === null);
check('an image tag with a digest cannot be smuggled in', resolveEngineVersion('POSTGRES', '15@sha256:abc') === null);
check('a different image cannot be smuggled in', resolveEngineVersion('POSTGRES', '15-alpine --privileged') === null);
check('a path-like value is refused', resolveEngineVersion('POSTGRES', '../17') === null);
check('an unknown engine resolves to nothing', resolveEngineVersion('ORACLE', '1') === null);
check('another engine cannot borrow postgres versions', resolveEngineVersion('REDIS', '17') === null);

// ── Postgres 18 is only safe because the agent sets PGDATA ────────────────
// The agent mounts the data volume at /var/lib/postgresql/data for every
// version. The 18 image moved its data directory, so on 18 the data would sit
// outside the mounted volume and vanish when the container is recreated, which
// backup and restore do. Checked on real Docker: without PGDATA the second
// container did not come back with the data, with it the row survived.
const agent = read('../src/lib/agent-template.ts');
check('postgres 18 is offered', resolveEngineVersion('POSTGRES', '18') === '18');
check('the agent points PGDATA back at the mounted path for 18 and up',
  /int\(str\(version\)\.split\('\.'\)\[0\]\) >= 18/.test(agent) && agent.includes("'PGDATA=/var/lib/postgresql/data'"));
check('and both places that start Postgres use it, not just one',
  (agent.match(/\] \+ pg_data_env \+ \[/g) ?? []).length === 2, String((agent.match(/\] \+ pg_data_env \+ \[/g) ?? []).length));
check('postgres 19 is not offered', resolveEngineVersion('POSTGRES', '19') === null);

// ── MySQL 9 is only safe because the agent stopped passing the old option ─
// 9 removed mysql_native_password, so --mysql-native-password=ON is an unknown
// option there and mysqld refuses to start. The flag belongs to 8.4 alone.
check('mysql 9 is offered', resolveEngineVersion('MYSQL', '9') === '9');
check('the agent passes the native-password option to 8.4 only',
  /if _major == 8 and _minor >= 4:\s*\n\s*mysql_args = \['--mysql-native-password=ON'\]/.test(agent) && !/_major > 8/.test(agent));
check('both mysql 8.0 and 8.4 are accepted', resolveEngineVersion('MYSQL', '8.0') === '8.0' && resolveEngineVersion('MYSQL', '8.4') === '8.4');
check('the old bare "8" is no longer a version, it was ambiguous between 8.0 and 8.4', resolveEngineVersion('MYSQL', '8') === null);
check('redis, valkey, mariadb and mongodb offer more than one version',
  ['REDIS', 'VALKEY', 'MARIADB', 'MONGODB'].every((e) => ENGINE_VERSIONS[e].length > 1));

// ── Every engine is covered and its default is on offer ───────────────────
for (const engine of Object.keys(ENGINE_CONFIG)) {
  const list = ENGINE_VERSIONS[engine];
  check(`${engine} has a version list that includes its default`,
    Array.isArray(list) && list.includes((ENGINE_CONFIG as any)[engine].defaultVersion));
}

// ── The UI and the server must offer the same thing ───────────────────────
// There were two create forms, each with its own copy of the engine list, so a
// change made to one never reached the other. They share one list and one field.
{
  const shared = read('../../src/lib/db-engine-versions.ts');
  const block = /export const ENGINE_VERSIONS[^=]*=\s*\{([\s\S]*?)\};/.exec(shared)?.[1] ?? '';
  const parsed: Record<string, string[]> = {};
  for (const m of block.matchAll(/([A-Z]+):\s*\[([^\]]*)\]/g)) {
    parsed[m[1]] = [...m[2].matchAll(/'([^']+)'/g)].map((x) => x[1]);
  }
  for (const engine of Object.keys(ENGINE_VERSIONS)) {
    check(`the shared UI list matches the server for ${engine}`,
      JSON.stringify(parsed[engine]) === JSON.stringify(ENGINE_VERSIONS[engine]),
      `ui: ${JSON.stringify(parsed[engine])} server: ${JSON.stringify(ENGINE_VERSIONS[engine])}`);
  }
  const forms: [string, string][] = [
    ['the Databases page', '../../app/dashboard/databases/page.tsx'],
    ["a server's Databases tab", '../../src/components/server/ServerDatabasesTab.tsx'],
  ];
  for (const [label, rel] of forms) {
    const ui = read(rel);
    check(`${label} shows the shared version field`, ui.includes('<DbVersionField'));
    check(`${label} sends the chosen version`, ui.includes('selectedVersion || selectedEngine.version'));
    check(`${label} keeps no private copy of the list`, !/const ENGINE_VERSIONS/.test(ui));
    check(`${label} starts each engine on its default version`, ui.includes("setSelectedVersion(eng?.version || '')"));
  }
  // Each form lists engines with a default version of its own. If that drifts
  // from the server's default, a customer who never opens the picker gets a
  // version the forms do not show.
  for (const [label, rel] of forms) {
    const ui = read(rel);
    for (const engine of Object.keys(ENGINE_CONFIG)) {
      const m = new RegExp(`id:\\s*'${engine}'[\\s\\S]*?version:\\s*'([^']+)'`).exec(ui);
      if (!m) continue; // RabbitMQ is hidden from both forms
      check(`${label} defaults ${engine} to the server's default`,
        m[1] === (ENGINE_CONFIG as any)[engine].defaultVersion, `form: ${m[1]} server: ${(ENGINE_CONFIG as any)[engine].defaultVersion}`);
    }
  }
  const field = read('../../src/components/databases/DbVersionField.tsx');
  check('the field is always rendered and only disabled when there is no choice',
    !/return null/.test(field) && field.includes('disabled={!hasVersionChoice(engineId)}'));
}

// ── Matching a database that already exists somewhere else ────────────────
// Importers used to drop the source's version, so a Postgres 17 database came
// across as the default 15. The rule is the nearest offered version at or above
// the source: a dump from a newer server does not restore into an older one.
{
  const pick = (e: string, v: string | null) => nearestEngineVersion(e, v, 'Railway')!;
  check('same major: postgres 17 stays 17, with nothing to say', pick('POSTGRES', '17').version === '17' && pick('POSTGRES', '17').note === null);
  check('a minor version lands on its major: 17.2 is 17', pick('POSTGRES', '17.2').version === '17' && pick('POSTGRES', '17.2').note === null);
  check('below the oldest offered goes up, never down: 14 is 15', pick('POSTGRES', '14').version === '15' && pick('POSTGRES', '14').note !== null);
  check('postgres 18 is now matched exactly', pick('POSTGRES', '18').version === '18' && pick('POSTGRES', '18').note === null);
  check('above the newest offered uses the newest and warns the data may not move',
    pick('POSTGRES', '19').version === '18' && /newer than the 18/.test(pick('POSTGRES', '19').note ?? '') && /may fail/.test(pick('POSTGRES', '19').note ?? ''));
  check('an unknown version starts on the default and says so', pick('POSTGRES', null).version === '15' && pick('POSTGRES', null).note !== null);
  check('latest is an unknown version, not a number', pick('POSTGRES', 'latest').version === '15');
  check('mysql 8.0.35 lands on 8.0, not 8.4', pick('MYSQL', '8.0.35').version === '8.0' && pick('MYSQL', '8.0.35').note === null);
  check('mysql 8.4.1 lands on 8.4', pick('MYSQL', '8.4.1').version === '8.4');
  check('a bare mysql 8 is 8.0, which is what 8 meant for years', pick('MYSQL', '8').version === '8.0');
  check('mysql 9.1 lands on 9', pick('MYSQL', '9.1').version === '9' && pick('MYSQL', '9.1').note === null);
  check('mysql 10 is above what is offered, so it warns', pick('MYSQL', '10').version === '9' && pick('MYSQL', '10').note !== null);
  check('redis 6 goes up to 7 with a note', pick('REDIS', '6.2').version === '7' && pick('REDIS', '6.2').note !== null);
  check('valkey 7.2.4 is 7', pick('VALKEY', '7.2.4').version === '7' && pick('VALKEY', '7.2.4').note === null);
  check('an engine with one version says nothing when there was nothing to choose', pick('CLICKHOUSE', null).note === null);
  check('an unknown engine gives nothing to provision', nearestEngineVersion('ORACLE', '1') === null);
  check('the note names the source it is talking about', /^DigitalOcean/.test(nearestEngineVersion('POSTGRES', '14', 'DigitalOcean')!.note ?? ''));
  const everyResult = Object.keys(ENGINE_VERSIONS).flatMap((e) =>
    ['1', '5', '6', '7', '8', '9', '10', '11', '12', '14', '17', '18', '24', '25', '99', 'latest', ''].map((v) => ({ e, v: pick(e, v).version })));
  check('whatever the source says, the result is always a version the server accepts',
    everyResult.every((r) => resolveEngineVersion(r.e, r.v) === r.v),
    JSON.stringify(everyResult.find((r) => resolveEngineVersion(r.e, r.v) !== r.v)));
}

// ── The importers hand the chosen version to provisioning ─────────────────
// Without this the picked version is computed, shown on the review screen, and
// then dropped, which is exactly how it behaved before.
for (const [label, rel] of [
  ['the Railway importer', '../src/services/railway-import.service.ts'],
  ['the DigitalOcean importer', '../src/services/digitalocean-import.service.ts'],
] as const) {
  const svc = read(rel);
  check(`${label} provisions the version its review screen showed`, /version: db\.symplaxVersion,/.test(svc));
}
for (const [label, rel] of [
  ['the Railway review', '../../src/components/integrations/RailwayImportSheet.tsx'],
  ['the DigitalOcean review', '../../src/components/integrations/DigitalOceanImportSheet.tsx'],
] as const) {
  const ui = read(rel);
  check(`${label} shows the version, and the note about it as a chip beside the row`, ui.includes('{d.symplaxVersion}') && ui.includes('<VersionNoteChip note={d.versionNote}'));
}

// ── A version that needs a newer agent is never queued for an older one ───
// Without this, an old agent starts Postgres 18 with its data outside the volume.
{
  const current = /VERSION\s*=\s*'([\d.]+)'/.exec(agent)?.[1] ?? '';
  const gt = (a: string, b: string) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0); } return false; };
  check('postgres 18 and mysql 9 each name the agent they need', minAgentFor('POSTGRES', '18') === '2.1.46' && minAgentFor('MYSQL', '9') === '2.1.46');
  check('older versions need nothing special', minAgentFor('POSTGRES', '17') === null && minAgentFor('MYSQL', '8.4') === null);
  check('every gated version is one that is actually offered',
    Object.entries(MIN_AGENT_FOR_VERSION).every(([e, m]) => Object.keys(m).every((v) => ENGINE_VERSIONS[e].includes(v))));
  check('the agent in this tree is new enough for everything it is asked to run',
    Object.values(MIN_AGENT_FOR_VERSION).every((m) => Object.values(m).every((need) => !gt(need, current))), `agent ${current}`);
  const route = read('../src/routes/database.routes.ts');
  const svc2 = read('../src/services/database-provision.service.ts');
  check('the create route refuses an agent that is too old, before it queues anything',
    route.includes('minAgentFor(engine, resolvedVersion)') && route.indexOf('minAgentFor(engine, resolvedVersion)') < route.indexOf('provisionManagedDatabase('));
  check('and so does the shared service the importers use', svc2.includes('minAgentFor(engine, resolvedVersion)'));
}

// ── Smaller agent fixes that shipped with it ──────────────────────────────
check('the postgres health check names a database that always exists', agent.includes("'pg_isready', '-U', username, '-d', 'postgres'"));
check('discovery treats a server without docker as having no containers, not as a failed scan',
  agent.includes("if shutil.which('docker'):") && agent.indexOf("if shutil.which('docker'):") < agent.indexOf("'docker', 'ps', '-a', '--format'"));

// ── The checks are actually wired in ──────────────────────────────────────
{
  const route = read('../src/routes/database.routes.ts');
  const svc = read('../src/services/database-provision.service.ts');
  const guard = route.indexOf('resolveEngineVersion(engine, version)');
  check('the route validates the version', guard > -1);
  check('and before it looks up the server or provisions anything',
    guard > -1 && guard < route.indexOf('provisionManagedDatabase('));
  check('the route passes the validated version, not the raw one',
    /version: resolvedVersion,\s*\}\);/.test(route));
  check('the shared service checks it again, since the marketplace and importers skip the route',
    svc.includes('resolveEngineVersion(engine, params.version)'));
}

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
