/**
 * What the Railway importer makes of a project.
 *
 * One shape was ever tested by hand: an app, a Postgres, and a name clash.
 * Everything else here is a branch that had never run, and each is a message
 * someone reads at the moment they are deciding whether to trust this with a
 * production project. A wrong one costs more than a crash.
 *
 * Runs against a fake Railway, so there is no token, no network and no
 * spending. See railway-fake.ts for why it fakes `fetch` rather than the
 * railway-api module.
 *
 * No test framework on purpose: tsx is already a dependency and this needs to
 * run in CI without adding one.
 *
 *     npx tsx tests/railway-plan.test.ts
 */
import { planFromRailway, databaseImportName } from '../src/lib/railway-plan';
import { getImportableVariables } from '../src/lib/railway-api';
import { withFakeRailway, type FakeProject } from './railway-fake';

let passed = 0;
const failures: string[] = [];

function check(name: string, condition: boolean, detail = '') {
  if (condition) {
    passed++;
    console.log(`ok    ${name}`);
  } else {
    failures.push(name);
    console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`);
  }
}

const plan = (project: FakeProject, opts = {}) =>
  withFakeRailway(project, () => planFromRailway('fake-token', project.id, opts));

/** A service shaped like a Railway Postgres, reachable, so it is not blocked. */
const postgres = (id: string, name = 'Postgres') => ({
  id,
  name,
  image: 'postgres:16',
  tcpProxy: { domain: 'roundhouse.proxy.rlwy.net', proxyPort: 43210, applicationPort: 5432 },
});

const base = (services: FakeProject['services']): FakeProject => ({
  id: 'proj-1',
  name: 'blissful-warmth',
  services,
});

async function main() {
  // ── The shape that was tested by hand, now permanently ──────────────────
  {
    const p = await plan(base([
      { id: 's1', name: 'web', repo: 'acme/site', variables: { DATABASE_URL: '${{Postgres.DATABASE_URL}}' } },
      postgres('s2'),
    ]));
    check('simple: one app and one database', p.apps.length === 1 && p.databases.length === 1);
    check('simple: the database is recognised as Postgres', p.databases[0].engine === 'POSTGRES');
    check('simple: nothing is blocked', !p.apps[0].blocker && !p.databases[0].blocker);
    check(
      'simple: the reference to the database is kept, pointing at the service',
      p.apps[0].references.length === 1 &&
        p.apps[0].references[0].key === 'DATABASE_URL' &&
        p.apps[0].references[0].service === 'Postgres',
      JSON.stringify(p.apps[0].references),
    );
    check(
      'simple: the database is namespaced by project',
      p.databases[0].importName === 'blissful-warmth-postgres',
      p.databases[0].importName,
    );
  }

  // ── Services that cannot be imported, each for its own reason ───────────
  {
    const p = await plan(base([
      { id: 's1', name: 'web', repo: 'acme/site' },
      { id: 's2', name: 'nightly', repo: 'acme/site', cronSchedule: '0 3 * * *' },
    ]));
    check('cron: the service is skipped rather than imported', p.apps.length === 1);
    check(
      'cron: the reason names the schedule, so it can be recreated',
      p.skipped.some((s) => s.serviceName === 'nightly' && s.reason.includes('0 3 * * *')),
      JSON.stringify(p.skipped),
    );
  }

  {
    const p = await plan(base([
      { id: 's1', name: 'proxy', image: 'nginx:alpine' },
    ]));
    check(
      'image: a non-database image is skipped, and says to deploy it separately',
      p.skipped.length === 1 && p.skipped[0].reason.includes('Deploy it separately'),
      JSON.stringify(p.skipped),
    );
  }

  {
    const p = await plan(base([{ id: 's1', name: 'empty' }]));
    check(
      'neither: a service with no repo and no image is skipped',
      p.skipped.length === 1 && p.skipped[0].reason.includes('nothing to build or provision'),
      JSON.stringify(p.skipped),
    );
  }

  {
    const p = await plan(base([
      { id: 's1', name: 'web', repo: 'acme/site' },
      { id: 's2', name: 'broken', repo: 'acme/other', unreadable: true },
    ]));
    check(
      'unreadable: one unreadable service does not lose the others',
      p.apps.length === 1 && p.apps[0].serviceName === 'web',
    );
    check(
      'unreadable: it is named rather than disappearing silently',
      p.skipped.some((s) => s.serviceName === 'broken'),
      JSON.stringify(p.skipped),
    );
  }

  // ── The cap on how much one click may create ────────────────────────────
  {
    const p = await plan(base([
      postgres('d1', 'pg1'), postgres('d2', 'pg2'), postgres('d3', 'pg3'),
      postgres('d4', 'pg4'), postgres('d5', 'pg5'),
    ]));
    check('cap: at most four databases are planned', p.databases.length === 4, String(p.databases.length));
    check(
      'cap: the fifth is skipped with the limit explained',
      p.skipped.length === 1 && p.skipped[0].reason.includes('limit of 4'),
      JSON.stringify(p.skipped),
    );
  }

  // ── The version Railway runs decides the version Symplax creates ────────
  {
    const proxy = { domain: 'x.proxy.rlwy.net', proxyPort: 1, applicationPort: 5432 };
    const db = (id: string, image: string) => ({ id, name: `db-${id}`, image, tcpProxy: proxy });
    const p = await plan(base([
      db('a', 'postgres:17-alpine'),
      db('b', 'ghcr.io/railwayapp-templates/postgres-ssl:16'),
      db('c', 'postgres:19'),
      db('d', 'postgres:latest'),
    ]));
    // A fifth database would hit the per-import cap, so redis is planned on its own.
    const r = await plan(base([db('e', 'redis:6.2')]));
    const by = (n: string) => p.databases.find((d) => d.serviceName === n)!;
    check('version: a plain tag is read', by('db-a').version === '17' && by('db-a').symplaxVersion === '17' && by('db-a').versionNote === null);
    check('version: Railway\'s own template image is read the same way', by('db-b').symplaxVersion === '16', by('db-b').symplaxVersion);
    check('version: newer than offered uses the newest and warns', by('db-c').symplaxVersion === '18' && (by('db-c').versionNote ?? '').includes('may fail'), JSON.stringify(by('db-c')));
    check('version: latest is not a version, so the default with a note', by('db-d').version === null && by('db-d').symplaxVersion === '15' && by('db-d').versionNote !== null);
    check('version: redis 6 goes up to 7', r.databases[0].symplaxVersion === '7' && r.databases[0].versionNote !== null);
  }

  // ── Blockers: things the person has to resolve before importing ─────────
  {
    const p = await plan(base([
      { id: 's1', name: 'Postgres', image: 'postgres:16' }, // no tcpProxy
    ]));
    check(
      'no proxy: a database with no public endpoint is blocked, not skipped',
      p.databases.length === 1 && !!p.databases[0].blocker,
      JSON.stringify(p.databases[0]?.blocker),
    );
    check(
      'no proxy: the blocker names the control Railway actually shows',
      (p.databases[0].blocker ?? '').includes('Add Public Access'),
      p.databases[0].blocker ?? '',
    );
  }

  {
    const p = await plan(
      base([{ id: 's1', name: 'web', repo: 'acme/private' }]),
      { canAccessRepo: async () => false },
    );
    check(
      'repo access: an unreachable repo blocks the app and names it',
      !!p.apps[0].blocker && p.apps[0].blocker!.includes('acme/private'),
      p.apps[0].blocker ?? '',
    );
  }

  // ── References to things that are not coming across ─────────────────────
  {
    const p = await plan(base([
      {
        id: 's1', name: 'web', repo: 'acme/site',
        variables: {
          DATABASE_URL: '${{Postgres.DATABASE_URL}}',
          CACHE_URL: '${{Redis.REDIS_URL}}',
        },
      },
      postgres('s2'),
    ]));
    const dangling = p.apps[0].references.filter((r) => r.dangling);
    check(
      'dangling: a reference to a service that is not imported is marked',
      dangling.length === 1 && dangling[0].service === 'Redis',
      JSON.stringify(p.apps[0].references),
    );
    check(
      'dangling: a reference to one that is imported is not',
      p.apps[0].references.some((r) => r.service === 'Postgres' && !r.dangling),
    );
  }

  // ── The port, which was assumed to be 3000 for every app ────────────────
  {
    const p = await plan(base([
      { id: 's1', name: 'web', repo: 'acme/site', targetPort: 8080 },
    ]));
    check(
      'port: Railway\'s own port is read from the generated domain',
      p.apps[0].port === 8080,
      String(p.apps[0].port),
    );
  }

  {
    const p = await plan(base([{ id: 's1', name: 'worker', repo: 'acme/site' }]));
    check(
      'port: a service with no public domain states none, rather than claiming 3000',
      p.apps[0].port === null,
      String(p.apps[0].port),
    );
  }

  // ── Paths ───────────────────────────────────────────────────────────────
  {
    const p = await plan(base([
      { id: 's1', name: 'web', repo: 'acme/site', rootDirectory: '/apps/api' },
    ]));
    check(
      'root directory: Railway\'s leading slash is normalised away',
      p.apps[0].rootDirectory === 'apps/api',
      String(p.apps[0].rootDirectory),
    );
  }

  {
    const p = await plan(base([
      { id: 's1', name: 'web', repo: 'acme/site', rootDirectory: '/' },
    ]));
    check(
      'root directory: a bare slash becomes null, not an empty cd',
      p.apps[0].rootDirectory === null,
      String(p.apps[0].rootDirectory),
    );
  }

  // ── What the project loses, which must describe this project ────────────
  {
    const p = await plan(base([
      { id: 's1', name: 'web', repo: 'acme/site', volume: { name: 'uploads', mountPath: '/data' } },
    ]));
    check(
      'volumes: a volume on an app is named, with where it is mounted',
      p.notImported.some((n) => n.includes('uploads') && n.includes('/data')),
      JSON.stringify(p.notImported),
    );
  }

  {
    const p = await plan(base([
      { ...postgres('d1'), volume: { name: 'postgres-volume', mountPath: '/var/lib/postgresql/data' } },
    ]));
    check(
      'volumes: a database volume is not mentioned, it is the data warning',
      !p.notImported.some((n) => n.includes('postgres-volume')),
      JSON.stringify(p.notImported),
    );
  }

  {
    const p = await plan(base([
      { id: 's1', name: 'web', repo: 'acme/site', customDomains: ['app.example.com'] },
    ]));
    check(
      'domains: a custom domain is named',
      p.notImported.some((n) => n.includes('app.example.com')),
      JSON.stringify(p.notImported),
    );
  }

  {
    const p = await plan(base([{ id: 's1', name: 'web', repo: 'acme/site' }]));
    check(
      'nothing to lose: a plain project says nothing rather than reciting disclaimers',
      p.notImported.length === 0,
      JSON.stringify(p.notImported),
    );
  }

  {
    const p = await plan({
      ...base([{ id: 's1', name: 'web', repo: 'acme/site' }]),
      extrasUnavailable: true,
    });
    check(
      'extras: Railway refusing the extras query shortens the list, it does not fail the plan',
      p.apps.length === 1 && p.notImported.length === 0,
    );
  }

  {
    const p = await plan({
      ...base([{ id: 's1', name: 'web', repo: 'acme/site' }]),
      environments: ['production', 'staging'],
    });
    check(
      'environments: only one is imported, and the others are said out loud',
      p.environmentName === 'production' &&
        p.notImported.some((n) => n.includes('Other environments')),
      JSON.stringify(p.notImported),
    );
  }

  // ── Variables, which is where someone else's secrets could leak ─────────
  {
    const project = base([
      {
        id: 's1', name: 'web', repo: 'acme/site',
        variables: {
          API_KEY: 'sk-real-value',
          DATABASE_URL: '${{Postgres.DATABASE_URL}}',
        },
      },
      postgres('s2'),
    ]);
    const got = await withFakeRailway(project, () =>
      getImportableVariables('fake-token', project.id, 'proj-1-env-production', 's1'));

    check(
      'variables: a plain variable is imported with its real value',
      got.variables.API_KEY === 'sk-real-value',
      JSON.stringify(got.variables),
    );
    check(
      'variables: a reference is reported, never imported as a value',
      got.variables.DATABASE_URL === undefined &&
        got.references.some((r) => r.key === 'DATABASE_URL' && r.service === 'Postgres'),
      JSON.stringify(got),
    );
    check(
      'variables: nothing Railway injected comes across',
      !Object.keys(got.variables).some((k) => k.startsWith('RAILWAY_')),
      JSON.stringify(Object.keys(got.variables)),
    );
  }

  // ── Naming ──────────────────────────────────────────────────────────────
  {
    check(
      'naming: a database name is slugged, so it is usable as a container name',
      databaseImportName('My Project', 'Postgres DB') === 'my-project-postgres-db',
      databaseImportName('My Project', 'Postgres DB'),
    );
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
