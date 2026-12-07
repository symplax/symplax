/**
 * What the DigitalOcean importer makes of an App Platform app.
 *
 * Written before any of it is wired into a route or a screen, so the branches
 * exist with tests rather than acquiring them afterwards, which is how the
 * Railway planner ended up with ten paths nobody had ever run.
 *
 * The case that matters most is the secret one. DigitalOcean returns
 * `EV[1:...]` ciphertext for any variable marked SECRET and keeps the key, so
 * an importer that copies a spec verbatim produces an app that builds, starts
 * and fails on its first authenticated call. That looks like a successful
 * migration, which makes it worse than a crash, and it is not a thing anyone
 * would keep a real DigitalOcean app around to check.
 *
 *     npx tsx tests/digitalocean-plan.test.ts
 */
import { planFromDigitalOcean, databaseImportName } from '../src/lib/digitalocean-plan';
import { withFakeDigitalOcean, appSpec, service, type FakeAccount } from './digitalocean-fake';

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

const plan = (account: FakeAccount, opts = {}) =>
  withFakeDigitalOcean(account, () => planFromDigitalOcean('fake-token', 'app-1', opts));

async function main() {
  // ── The clean case ──────────────────────────────────────────────────────
  {
    const p = await plan({
      app: appSpec({
        services: [service('web', {
          source_dir: '/apps/web',
          run_command: 'npm start',
          build_command: 'npm run build',
          health_check: { http_path: '/healthz' },
          envs: [{ key: 'NODE_ENV', value: 'production', type: 'GENERAL' }],
        })],
      }),
    });
    check('service: imports as an app', p.apps.length === 1 && p.apps[0].kind === 'service');
    check('service: the branch is read, not assumed', p.apps[0].branch === 'main');
    check(
      'service: source_dir is normalised, leading slash and all',
      p.apps[0].rootDirectory === 'apps/web',
      String(p.apps[0].rootDirectory),
    );
    check('service: the declared port is used, not a hardcoded one', p.apps[0].port === 8080);
    check('service: the health check path comes across', p.apps[0].healthCheckPath === '/healthz');
    check('service: a plain variable needs nothing from the person', p.apps[0].secretKeys.length === 0);
  }

  // ── Secrets, the reason this importer needs a step Railway did not ──────
  {
    const p = await plan({
      app: appSpec({
        services: [service('web', {
          envs: [
            { key: 'NODE_ENV', value: 'production', type: 'GENERAL' },
            { key: 'STRIPE_SECRET_KEY', value: 'EV[1:abc:def==]', type: 'SECRET' },
            { key: 'JWT_SECRET', value: 'EV[1:ghi:jkl==]', type: 'SECRET' },
          ],
        })],
      }),
    });
    check(
      'secrets: sealed values are named, not carried',
      p.apps[0].secretKeys.join(',') === 'STRIPE_SECRET_KEY,JWT_SECRET',
      JSON.stringify(p.apps[0].secretKeys),
    );
    check(
      'secrets: a sealed value is caught by its shape even if the type is missing',
      // DigitalOcean sets type on the way out, but a spec edited by hand may not.
      (await plan({
        app: appSpec({
          services: [service('web', { envs: [{ key: 'API_KEY', value: 'EV[1:x:y==]' }] })],
        }),
      })).apps[0].secretKeys.includes('API_KEY'),
    );
  }

  // ── Build-time scope, which decides where a variable is injected ────────
  {
    const p = await plan({
      app: appSpec({
        services: [service('web', {
          envs: [
            { key: 'NEXT_PUBLIC_API', value: 'https://api.example.com', scope: 'BUILD_TIME' },
            { key: 'BOTH', value: 'x', scope: 'RUN_AND_BUILD_TIME' },
            { key: 'RUNTIME_ONLY', value: 'y', scope: 'RUN_TIME' },
          ],
        })],
      }),
    });
    check(
      'scope: build-time variables are identified so they reach docker build',
      p.apps[0].buildTimeKeys.join(',') === 'NEXT_PUBLIC_API,BOTH',
      JSON.stringify(p.apps[0].buildTimeKeys),
    );
  }

  // ── Component types Symplax cannot run ──────────────────────────────────
  {
    const p = await plan({
      app: appSpec({
        services: [service('web')],
        functions: [{ name: 'api-fn', source_dir: '/fn' }],
        static_sites: [{ name: 'docs', github: { repo: 'acme/site' }, output_dir: 'dist' }],
        jobs: [
          { name: 'nightly', kind: 'SCHEDULED', schedule: { cron: '0 3 * * *' }, github: { repo: 'acme/site' } },
          { name: 'migrate', kind: 'PRE_DEPLOY', github: { repo: 'acme/site' } },
        ],
      }),
    });
    check('types: only the service becomes an app', p.apps.length === 1);
    check(
      'types: a function says there is nothing to containerise',
      p.skipped.some((s) => s.componentName === 'api-fn' && s.reason.includes('serverless')),
      JSON.stringify(p.skipped),
    );
    check(
      'types: a static site points at deploying it on its own',
      p.skipped.some((s) => s.componentName === 'docs' && s.reason.includes('static site')),
    );
    check(
      'types: a scheduled job names its cron so it can be recreated',
      p.skipped.some((s) => s.componentName === 'nightly' && s.reason.includes('0 3 * * *')),
    );
    check(
      'types: a deploy hook is skipped for a different reason than cron',
      p.skipped.some((s) => s.componentName === 'migrate' && s.reason.includes('deploy hook')),
    );
  }

  // ── The port, which a real import got wrong ─────────────────────────────
  {
    const p = await plan({
      app: appSpec({ services: [service('web', { http_port: 8080 })] }),
    });
    check(
      'port: the spec\'s port is carried, not a default',
      p.apps[0].port === 8080,
      String(p.apps[0].port),
    );
  }

  {
    const p = await plan({
      app: appSpec({ services: [{ name: 'web', github: { repo: 'acme/site' } }] }),
    });
    check(
      'port: App Platform\'s own default when the spec omits one',
      p.apps[0].port === 8080,
      String(p.apps[0].port),
    );
  }

  // ── Workers, which Symplax cannot run yet ───────────────────────────────
  {
    const p = await plan({
      app: appSpec({
        workers: [{ name: 'queue', github: { repo: 'acme/site', branch: 'main' } }],
      }),
    });
    // Not imported. Every path in Symplax defaults a missing port to 3000 and
    // then health-checks it, so a worker would run perfectly and be reported
    // failed forever. Refusing says that; importing it would not.
    check('worker: is not imported as an app', p.apps.length === 0, JSON.stringify(p.apps));
    check(
      'worker: is refused by name, with the reason',
      p.skipped.some((s) => s.componentName === 'queue' && s.reason.includes('serves no HTTP')),
      JSON.stringify(p.skipped),
    );
  }

  // ── Sources Symplax cannot build ────────────────────────────────────────
  {
    const p = await plan({
      app: appSpec({
        services: [
          { name: 'gl', gitlab: { repo: 'acme/site' }, http_port: 8080 },
          { name: 'img', image: { registry_type: 'DOCKER_HUB', repository: 'nginx' }, http_port: 80 },
        ],
      }),
    });
    check(
      'source: GitLab is skipped, saying Symplax builds from GitHub',
      p.skipped.some((s) => s.componentName === 'gl' && s.reason.includes('GitHub')),
      JSON.stringify(p.skipped),
    );
    check(
      'source: an image component points at deploying from an image instead',
      p.skipped.some((s) => s.componentName === 'img' && s.reason.includes('image')),
    );
  }

  {
    const p = await plan(
      { app: appSpec({ services: [service('web')] }) },
      { canAccessRepo: async () => false },
    );
    check(
      'repo access: an unreachable repo blocks the app and names it',
      !!p.apps[0].blocker && p.apps[0].blocker!.includes('acme/site'),
      p.apps[0].blocker ?? '',
    );
  }

  // ── Managed databases ───────────────────────────────────────────────────
  {
    const p = await plan({
      app: appSpec({
        services: [service('web', {
          envs: [{ key: 'DATABASE_URL', value: '${db.DATABASE_URL}', type: 'GENERAL' }],
        })],
        databases: [{ name: 'db', engine: 'PG', production: true, cluster_name: 'prod-pg' }],
      }),
      clusters: [{ id: 'c1', name: 'prod-pg', engine: 'pg', password: 'secret' }],
    });
    check('database: a managed cluster is planned', p.databases.length === 1);
    check('database: the engine is mapped from the enum', p.databases[0].engine === 'POSTGRES');
    check('database: it is not blocked when credentials read', !p.databases[0].blocker, p.databases[0].blocker ?? '');
    check(
      'database: the connection uri is captured so data can be moved',
      (p.databases[0].connectionUri ?? '').includes('prod-pg.db.ondigitalocean.com'),
      String(p.databases[0].connectionUri),
    );
    check(
      'database: the binding is read as a reference to it',
      p.apps[0].references.some((r) => r.key === 'DATABASE_URL' && r.component === 'db' && !r.dangling),
      JSON.stringify(p.apps[0].references),
    );
  }

  {
    const p = await plan({
      app: appSpec({
        databases: [{ name: 'db', engine: 'PG', production: true, cluster_name: 'prod-pg' }],
      }),
      clusters: [{ id: 'c1', name: 'prod-pg', engine: 'pg' }], // no password
    });
    check(
      'database: a missing credentials scope is named, not silently empty',
      (p.databases[0].blocker ?? '').includes('database:view_credentials'),
      p.databases[0].blocker ?? '',
    );
    check(
      // Verified live: a token made with DigitalOcean's "Read Only" preset
      // returns the cluster, an empty user and a null password. Someone who
      // picked Read Only has every reason to think they are done, so the
      // message has to say that specifically rather than name a scope.
      'database: and says Read Only is not enough, which is the surprising part',
      (p.databases[0].blocker ?? '').includes('Read Only'),
      p.databases[0].blocker ?? '',
    );
  }

  {
    const p = await plan({
      app: appSpec({
        databases: [{ name: 'db', engine: 'PG', production: true, cluster_name: 'prod-pg' }],
      }),
      clusters: [{
        id: 'c1', name: 'prod-pg', engine: 'pg', password: 'secret',
        firewallRules: [{ type: 'droplet', value: 'abc' }],
      }],
    });
    check(
      'database: trusted sources block the migration, with what to do',
      (p.databases[0].blocker ?? '').includes('trusted sources'),
      p.databases[0].blocker ?? '',
    );
  }

  {
    const p = await plan({
      app: appSpec({ databases: [{ name: 'db', engine: 'PG', production: false }] }),
    });
    check(
      'database: a dev database still gets created, it just carries no data',
      p.databases.length === 1 && p.databases[0].clusterId === null && !p.databases[0].blocker,
      JSON.stringify(p.databases[0]),
    );
    check(
      'database: a dev database is marked as data that cannot move',
      p.databases[0].dataMovable === false,
    );
    check(
      'database: and the plan says so, rather than leaving it to be discovered',
      p.notImported.some((n) => n.includes('The data in db')),
      JSON.stringify(p.notImported),
    );
  }

  {
    // Verified against a live DigitalOcean app: a dev database created through
    // the app spec appears nowhere in GET /v2/databases, so it has no cluster
    // and no credentials, while a managed one hands over a working uri.
    const p = await plan({
      app: appSpec({
        databases: [{ name: 'live', engine: 'PG', production: true, cluster_name: 'prod-pg' }],
      }),
      clusters: [{ id: 'c1', name: 'prod-pg', engine: 'pg', password: 'secret' }],
    });
    check(
      'database: a managed cluster is data that CAN move',
      p.databases[0].dataMovable === true,
    );
    check(
      'database: and it is not listed as data left behind',
      !p.notImported.some((n) => n.includes('The data in')),
      JSON.stringify(p.notImported),
    );
  }

  {
    const p = await plan({
      app: appSpec({ databases: [{ name: 'events', engine: 'KAFKA', production: true }] }),
    });
    check(
      'database: an engine Symplax does not provision is skipped by name',
      p.databases.length === 0 && p.skipped.some((s) => s.reason.includes('KAFKA')),
      JSON.stringify(p.skipped),
    );
  }

  // ── References to things not coming across ──────────────────────────────
  {
    const p = await plan({
      app: appSpec({
        services: [service('web', {
          envs: [
            { key: 'CACHE_URL', value: '${cache.REDIS_URL}', type: 'GENERAL' },
            { key: 'OWN_URL', value: '${_self.PUBLIC_URL}', type: 'GENERAL' },
          ],
        })],
      }),
    });
    check(
      'dangling: a reference to something not created is marked',
      p.apps[0].references.some((r) => r.component === 'cache' && r.dangling),
      JSON.stringify(p.apps[0].references),
    );
    check(
      'self reference: not treated as a cross-component reference',
      !p.apps[0].references.some((r) => r.key === 'OWN_URL'),
      JSON.stringify(p.apps[0].references),
    );
  }

  // ── What the app loses ──────────────────────────────────────────────────
  {
    const p = await plan({
      app: appSpec({
        services: [service('web')],
        domains: [
          { domain: 'my-app.ondigitalocean.app', type: 'DEFAULT' },
          { domain: 'app.example.com', type: 'PRIMARY' },
        ],
      }),
    });
    check(
      'domains: a custom domain is named and the free one is not',
      p.notImported.some((n) => n.includes('app.example.com'))
        && !p.notImported.some((n) => n.includes('ondigitalocean.app')),
      JSON.stringify(p.notImported),
    );
  }

  {
    const p = await plan({
      app: appSpec({
        services: [service('web'), service('api')],
        ingress: {
          rules: [
            { match: { path: { prefix: '/api' } }, component: { name: 'api' } },
            { match: { path: { prefix: '/' } }, component: { name: 'web' } },
          ],
        },
      }),
    });
    check(
      'ingress: one domain serving two components is called out',
      p.notImported.some((n) => n.includes('Path routing')),
      JSON.stringify(p.notImported),
    );
  }

  {
    const p = await plan({
      app: appSpec({ services: [service('web', { instance_count: 3 })] }),
    });
    check(
      'scale: more than one instance is named as a loss',
      p.notImported.some((n) => n.includes('Extra instances')),
      JSON.stringify(p.notImported),
    );
  }

  {
    const p = await plan({ app: appSpec({ services: [service('web')] }) });
    check(
      'nothing to lose: a plain app warns about nothing',
      p.notImported.length === 0,
      JSON.stringify(p.notImported),
    );
  }

  // ── The plan must not be a way to read someone's environment ────────────
  {
    const p = await plan({
      app: appSpec({
        services: [service('web', {
          envs: [
            { key: 'GREETING', value: 'hello', type: 'GENERAL' },
            { key: 'API_SECRET', value: 'EV[1:a:b==]', type: 'SECRET' },
          ],
        })],
      }),
    });
    const serialised = JSON.stringify(p);
    check(
      'privacy: a plain variable is named in the plan',
      p.apps[0].plainKeys.includes('GREETING'),
      JSON.stringify(p.apps[0].plainKeys),
    );
    check(
      'privacy: but its value is nowhere in the plan, which the browser receives',
      !serialised.includes('hello'),
    );
    check(
      'privacy: and neither is the ciphertext, which is useless and looks like a value',
      !serialised.includes('EV[1:'),
    );
  }

  // ── Naming ──────────────────────────────────────────────────────────────
  {
    check(
      'naming: a database is namespaced by app and slugged',
      databaseImportName('My App', 'db') === 'my-app-db',
      databaseImportName('My App', 'db'),
    );
  }

  // ── The version DigitalOcean runs decides the version Symplax creates ───
  {
    const run = (engine: string, version?: string) => plan({
      app: appSpec({
        services: [service('web', {})],
        databases: [{ name: 'db', engine, production: true, cluster_name: 'prod', ...(version ? { version } : {}) } as any],
      }),
      clusters: [{ id: 'c1', name: 'prod', engine: engine.toLowerCase(), password: 'secret' }],
    });
    const pg17 = (await run('PG', '17')).databases[0];
    check('version: postgres 17 is created as 17 with nothing to say', pg17.symplaxVersion === '17' && pg17.versionNote === null, JSON.stringify(pg17));
    const pg14 = (await run('PG', '14')).databases[0];
    check('version: postgres 14 goes up to 15 with a note', pg14.symplaxVersion === '15' && pg14.versionNote !== null);
    const my8 = (await run('MYSQL', '8')).databases[0];
    check('version: mysql 8 is created as 8.0', my8.symplaxVersion === '8.0', my8.symplaxVersion);
    const none = (await run('PG')).databases[0];
    check('version: a spec that states none gets the default, with a note', none.symplaxVersion === '15' && none.versionNote !== null);
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
