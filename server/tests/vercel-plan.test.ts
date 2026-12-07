/**
 * What the Vercel importer makes of a project.
 *
 * Refusing is most of this importer's job, so most of this suite is about
 * refusing for the right reason. Railway and DigitalOcean both run your code
 * as a long-lived container; Vercel does not, so whether a project can become
 * one depends on what it was built with, and the honest answer for a good
 * share of them is no.
 *
 * Two cases exist because live testing contradicted the research:
 * `sourceless` must not be a refusal, and a default SSO protection must not
 * be a warning. Both would have fired on nearly every real project.
 *
 *     npx tsx tests/vercel-plan.test.ts
 */
import { planFromVercel, importableVariables } from '../src/lib/vercel-plan';
import { readEnvValue } from '../src/lib/vercel-api';
import { withFakeVercel, project, type FakeProject } from './vercel-fake';

let passed = 0;
const failures: string[] = [];

function check(name: string, condition: boolean, detail = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

const plan = (p: FakeProject, opts = {}) =>
  withFakeVercel(p, () => planFromVercel('fake-token', p.name, opts));

async function main() {
  // ── The clean cases, one of each kind ───────────────────────────────────
  {
    const p = await plan(project({
      framework: 'nextjs',
      buildCommand: 'npm run build',
      rootDirectory: '/apps/web',
      nodeVersion: '22.x',
    }));
    check('server: a Next.js project imports as a server app', p.app?.kind === 'server');
    check('server: the branch is read, not assumed', p.app?.branch === 'main');
    check(
      'server: rootDirectory is normalised, leading slash and all',
      p.app?.rootDirectory === 'apps/web',
      String(p.app?.rootDirectory),
    );
    check('server: a server app has no output directory', p.app?.outputDirectory === null);
    check(
      // Dropped in the first version, so the review drew a Docker mark for a
      // Next.js project. Vercel states it; there is no reason to guess.
      'server: the framework is carried, so the review can draw the right mark',
      p.app?.framework === 'nextjs',
      String(p.app?.framework),
    );
  }

  {
    const p = await plan(project({ framework: 'vite', outputDirectory: 'dist' }));
    check('static: a Vite project imports as a static app', p.app?.kind === 'static');
    check(
      'static: and keeps its output directory, which nginx needs',
      p.app?.outputDirectory === 'dist',
      String(p.app?.outputDirectory),
    );
  }

  {
    const p = await plan(project({
      framework: 'nextjs',
      link: { type: 'github', org: 'acme', repo: 'site', productionBranch: 'develop' },
    }));
    check('branch: a non-default production branch is carried', p.app?.branch === 'develop');
  }

  // ── sourceless, which live data proved is not a refusal ─────────────────
  {
    const p = await plan(project({
      link: { type: 'github', org: 'acme', repo: 'site', productionBranch: 'main', sourceless: true },
    }));
    // True of 52 of 54 projects on a real account, including ones that
    // deployed from GitHub that week. Refusing on it turned away almost
    // everything someone owns.
    check(
      'sourceless: is ignored, because it is true of nearly every real project',
      p.app !== null && p.skipped.length === 0,
      JSON.stringify(p.skipped),
    );
  }

  // ── Refusals, each for its own reason ───────────────────────────────────
  {
    const p = await plan(project({ link: null }));
    check(
      'refuse: no Git repository at all',
      p.app === null && p.skipped[0].reason.includes('no Git repository'),
      JSON.stringify(p.skipped),
    );
  }

  {
    const p = await plan(project({ link: { type: 'gitlab', projectName: 'site' } }));
    check(
      'refuse: GitLab, saying Symplax builds from GitHub',
      p.app === null && p.skipped[0].reason.includes('GitHub'),
      JSON.stringify(p.skipped),
    );
  }

  {
    const p = await plan(project({ framework: 'go' }));
    check(
      'refuse: a serverless-only framework says there is nothing to containerise',
      p.app === null && p.skipped[0].reason.includes('serverless functions'),
      JSON.stringify(p.skipped),
    );
  }

  {
    const p = await plan(project({
      services: [{ serviceName: 'web', serviceType: 'web' }, { serviceName: 'api', serviceType: 'web' }],
    }));
    check(
      'refuse: several services behind one domain',
      p.app === null && p.skipped[0].reason.includes('one app per container'),
      JSON.stringify(p.skipped),
    );
  }

  {
    const p = await plan(project(), { canAccessRepo: async () => false });
    check(
      'repo access: an unreachable repo blocks the app and names it',
      !!p.app?.blocker && p.app!.blocker!.includes('acme/site'),
      p.app?.blocker ?? '',
    );
  }

  // ── Variables: the part that decided whether to build this at all ───────
  {
    const p = await plan(project({
      envs: [
        { key: 'API_URL', value: 'https://api.test', type: 'encrypted' },
        { key: 'STRIPE_KEY', value: 'sk_live_x', type: 'sensitive' },
        { key: 'VERCEL_ENV', value: 'production', type: 'system' },
        { key: 'PREVIEW_ONLY', value: 'x', type: 'encrypted', target: ['preview'], gitBranch: 'feat' },
      ],
    }));
    check(
      'env: a Config variable is named as coming across',
      p.app?.plainKeys.includes('API_URL'),
      JSON.stringify(p.app?.plainKeys),
    );
    check(
      'env: a Secret is named as needing to be supplied',
      p.app?.secretKeys.includes('STRIPE_KEY'),
      JSON.stringify(p.app?.secretKeys),
    );
    check(
      'env: Vercel\'s own injected variables are not imported',
      !p.app?.plainKeys.includes('VERCEL_ENV'),
      JSON.stringify(p.app?.plainKeys),
    );
    check(
      'env: a preview-branch variable belongs to a branch we are not importing',
      !p.app?.plainKeys.includes('PREVIEW_ONLY'),
      JSON.stringify(p.app?.plainKeys),
    );
    check(
      'env: no value reaches the plan, which the browser receives',
      !JSON.stringify(p).includes('https://api.test'),
    );
  }

  {
    const p = project({
      envs: [
        { key: 'API_URL', value: 'https://api.test', type: 'encrypted' },
        { key: 'STRIPE_KEY', value: 'sk_live_x', type: 'sensitive' },
        { key: 'OLD_HOST', value: 'https://my-app.vercel.app', type: 'encrypted' },
      ],
    });
    const got = await withFakeVercel(p, () => importableVariables('t', p.name, readEnvValue));
    check(
      'values: a Config value is read at import time, from the per-id endpoint',
      got.variables.API_URL === 'https://api.test',
      JSON.stringify(got.variables),
    );
    check(
      'values: a Secret is reported unreadable rather than carried',
      got.unreadable.includes('STRIPE_KEY') && !('STRIPE_KEY' in got.variables),
      JSON.stringify(got),
    );
    check(
      'values: a value naming Vercel\'s own infrastructure is not carried over',
      got.unreadable.includes('OLD_HOST') && !('OLD_HOST' in got.variables),
      JSON.stringify(got),
    );
  }

  // ── What stays behind, only when it is actually there ───────────────────
  {
    const p = await plan(project({
      crons: { definitions: [{ path: '/api/cron', schedule: '0 3 * * *' }] },
      domains: ['example.com'],
      customEnvironments: [{ slug: 'staging' }],
      envs: [{ key: 'POSTGRES_URL', value: 'postgres://x', type: 'encrypted', contentHint: { type: 'postgres-url' } }],
    }));
    const notes = p.notImported.join(' | ');
    check('notes: cron is named with its schedule', notes.includes('0 3 * * *'), notes);
    check('notes: a custom domain is named', notes.includes('example.com'), notes);
    check('notes: another environment is named', notes.includes('staging'), notes);
    check('notes: marketplace storage is said to stay put', notes.includes('Storage stays where it is'), notes);
  }

  {
    const p = await plan(project());
    check(
      'notes: a plain project warns about nothing',
      p.notImported.length === 0,
      JSON.stringify(p.notImported),
    );
  }

  {
    // Vercel sets this on every project, and both defaults cover only the
    // *.vercel.app URLs rather than the custom domain, so the real site was
    // already public. Warning on it would fire on everything.
    for (const deploymentType of ['all_except_custom_domains', 'prod_deployment_urls_and_all_previews']) {
      const p = await plan(project({ ssoProtection: { deploymentType } }));
      check(
        `protection: the ${deploymentType} default is not worth a warning`,
        p.notImported.length === 0,
        JSON.stringify(p.notImported),
      );
    }
    const p = await plan(project({ passwordProtection: { deploymentType: 'all' } }));
    check(
      'protection: a real one is named',
      p.notImported.some((n) => n.includes('Deployment protection')),
      JSON.stringify(p.notImported),
    );
  }

  // ── The silent one ──────────────────────────────────────────────────────
  {
    const p = await plan(project(), {
      readRepoFile: async (_r: string, path: string) =>
        path === 'vercel.json'
          ? JSON.stringify({ rewrites: [{ source: '/api/:path*', destination: 'https://api.example.com/:path*' }] })
          : null,
    });
    check(
      'vercel.json: a rewrite is named, because nothing off Vercel reads that file',
      p.notImported.some((n) => n.includes('/api/:path*')),
      JSON.stringify(p.notImported),
    );
  }

  {
    const p = await plan(project(), {
      readRepoFile: async (_r: string, path: string) => (path === 'vercel.ts' ? 'export default {}' : null),
    });
    check(
      'vercel.ts: runs at build time, so it is reported as unreadable rather than absent',
      p.notImported.some((n) => n.includes('vercel.ts')),
      JSON.stringify(p.notImported),
    );
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
}

main().catch((err) => { console.error(err); process.exit(1); });
