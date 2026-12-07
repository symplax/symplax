import { normalizeRootPath } from './root-path';
import {
  getProject,
  listEnv,
  listCustomDomains,
  type VercelProject,
  type VercelEnvVar,
} from './vercel-api';

/**
 * What a Vercel project would become in Symplax.
 *
 * The same contract as the other two planners: read-only, creates nothing, and
 * every project is either an app to build or a refusal with a reason.
 *
 * What makes this one different is that refusing is most of the work. Railway
 * and DigitalOcean both run your code as a long-lived container, which is what
 * Symplax is, so importing is mostly translation. Vercel does not. A project
 * there is static assets plus functions plus edge middleware, and whether it
 * can become one container depends entirely on what it was built with. So the
 * framework decides, and the honest answer for a good share of projects is no.
 *
 * The thing to keep in mind reading this: the dangerous outcome is not a
 * refusal, it is an import that builds, starts, passes its health check and
 * is quietly wrong. `vercel.json` rewrites are exactly that, and they are
 * invisible to the API, so they are read from the repository instead.
 */

/** Frameworks that run as a long-lived server, which is what Symplax runs. */
const SERVER_FRAMEWORKS = new Set([
  'nextjs', 'nuxtjs', 'nuxt', 'sveltekit', 'sveltekit-1', 'remix', 'react-router',
  'astro', 'nestjs', 'express', 'fastify', 'hono', 'nitro', 'h3', 'elysia',
  'bun', 'node', 'solidstart', 'solidstart-1', 'tanstack-start', 'redwoodjs',
  'blitzjs', 'hydrogen', 'django', 'fastapi', 'flask',
]);

/** Frameworks that build to files, which Symplax serves with nginx. */
const STATIC_FRAMEWORKS = new Set([
  'vite', 'create-react-app', 'vue', 'svelte', 'preact', 'angular', 'ember',
  'gatsby', 'docusaurus', 'docusaurus-2', 'eleventy', 'hugo', 'jekyll', 'hexo',
  'vitepress', 'vuepress', 'storybook', 'zola', 'parcel', 'gridsome',
  'middleman', 'umijs', 'stencil', 'polymer', 'dojo', 'scully', 'saber',
  'ionic-react', 'ionic-angular', 'brunch', 'sapper',
]);

/**
 * Frameworks whose Vercel projects are a folder of function handlers.
 *
 * Not a judgement about the language. A Django or FastAPI project has a real
 * server and is in the set above; these are the ones where Vercel's own
 * template is an `api/` directory of handlers with no entrypoint, so there is
 * no process for a container to run.
 */
const SERVERLESS_FRAMEWORKS = new Set(['go', 'rust', 'ruby', 'actix-web', 'axum', 'ash', 'eve', 'fasthtml']);

/** A variable Vercel injects, which belongs to Vercel and not to the app. */
const VERCEL_SYSTEM = /^(VERCEL|NX_DAEMON|TURBO_)/;

/** Vercel's own, which the app will not have here. */
const VERCEL_HOST = /\.vercel\.app$|\.vercel\.sh$/i;

export class VercelPlanError extends Error {}

export interface VercelAppPlan {
  projectId: string;
  projectName: string;
  importName: string;
  /** How Symplax will run it: a server process, or files served by nginx. */
  kind: 'server' | 'static';
  /**
   * What Vercel says it was built with, passed through rather than inferred.
   *
   * The other two importers have nothing like this, so the first version of
   * this plan dropped it and the review drew a Docker mark for a Next.js
   * project. Vercel knows; there is no reason to guess.
   */
  framework: string | null;
  repo: string;
  branch: string;
  rootDirectory: string | null;
  buildCommand: string | null;
  installCommand: string | null;
  /** Where a static build lands, which nginx needs and a server does not. */
  outputDirectory: string | null;
  nodeVersion: string | null;
  /** Names only. Values are read at import time, never put in a plan. */
  plainKeys: string[];
  /** Keys Vercel will not reveal to anyone, including their owner. */
  secretKeys: string[];
  blocker: string | null;
}

export interface VercelSkipped {
  projectName: string;
  reason: string;
}

export interface VercelPlan {
  projectId: string;
  projectName: string;
  app: VercelAppPlan | null;
  skipped: VercelSkipped[];
  notImported: string[];
}

/** A repo in the one shape Symplax can build from. */
function githubRepo(link: VercelProject['link']): { repo: string | null; other: string | null } {
  if (!link) return { repo: null, other: null };
  if (link.type === 'github' && link.org && link.repo) return { repo: `${link.org}/${link.repo}`, other: null };
  if (link.type === 'gitlab') return { repo: null, other: 'GitLab' };
  if (link.type === 'bitbucket') return { repo: null, other: 'Bitbucket' };
  return { repo: null, other: null };
}

/** Production variables only, the way the other planners pick one environment. */
function productionEnv(envs: VercelEnvVar[]): VercelEnvVar[] {
  return envs.filter((e) => {
    if (VERCEL_SYSTEM.test(e.key) || e.type === 'system') return false;
    // A preview variable is per-branch and belongs to a branch we are not
    // importing, so carrying it would mean carrying the wrong value.
    if (e.gitBranch) return false;
    const target = Array.isArray(e.target) ? e.target : [e.target].filter(Boolean);
    return target.length === 0 || target.includes('production');
  });
}

/**
 * Read a Vercel project and say what importing it would create.
 *
 * `readRepoFile` is injected for the same reason `canAccessRepo` is: this
 * stays a pure reading of a Vercel account, testable without a GitHub
 * installation behind it. Omitted means the configuration could not be read,
 * which is reported rather than assumed to be absent.
 */
export async function planFromVercel(
  token: string,
  idOrName: string,
  opts: {
    canAccessRepo?: (repo: string) => Promise<boolean>;
    readRepoFile?: (repo: string, path: string) => Promise<string | null>;
  } = {},
): Promise<VercelPlan> {
  const project = await getProject(token, idOrName);

  const skipped: VercelSkipped[] = [];
  const notImported: string[] = [];
  const refuse = (reason: string): VercelPlan => {
    skipped.push({ projectName: project.name, reason });
    return { projectId: project.id, projectName: project.name, app: null, skipped, notImported };
  };

  // ── Can this be built at all ─────────────────────────────────────────────
  const { repo, other } = githubRepo(project.link);

  // `sourceless` is deliberately ignored.
  //
  // It was read as "deployed from the CLI, so there is no repository to
  // build", and used as a refusal. Against a real account it is true of 52 of
  // 54 projects, including ones that deployed from GitHub that week, so
  // whatever it means it is not that. Refusing on it turned away 96% of the
  // projects someone owns, which is how it was caught.
  //
  // What it does indicate is unknown, and a field nobody has worked out is
  // not a safe thing to make decisions with.
  if (!repo) {
    return refuse(
      other
        ? `Builds from ${other}, and Symplax builds from GitHub.`
        : 'Has no Git repository connected, so there is nothing to build.',
    );
  }

  if ((project.services?.length ?? 0) > 1 || project.microfrontends?.enabled) {
    return refuse(
      'Runs several services behind one domain. Symplax runs one app per container, so import '
        + 'each service as its own app.',
    );
  }

  const framework = (project.framework ?? '').toLowerCase();
  if (SERVERLESS_FRAMEWORKS.has(framework)) {
    return refuse(
      'Is built as serverless functions. There is no container, port or start command to move, '
        + 'so it has to be rewritten as an app to run here.',
    );
  }

  const kind: 'server' | 'static' = SERVER_FRAMEWORKS.has(framework)
    ? 'server'
    : STATIC_FRAMEWORKS.has(framework)
      ? 'static'
      : 'server';
  if (!framework) {
    // No framework at all usually means an api/ folder of handlers, but it can
    // equally be a plain Node app. Said rather than guessed silently.
    notImported.push(
      'Vercel does not say what framework this project uses, so Symplax will work it out from '
        + 'the repository. If it is a folder of serverless functions rather than an app, the '
        + 'build will not find anything to run.',
    );
  }

  // Everything that can be asked for at once is. These do not depend on each
  // other, and asking in sequence left the review blank for several seconds:
  // a GitHub token, an access check, the variables, the domains and two
  // speculative file reads, one after another.
  const [access, rawEnvs, domains, vercelJson, vercelTs] = await Promise.all([
    opts.canAccessRepo ? opts.canAccessRepo(repo) : Promise.resolve(true),
    listEnv(token, idOrName).catch(() => []),
    listCustomDomains(token, idOrName),
    opts.readRepoFile ? opts.readRepoFile(repo, 'vercel.json').catch(() => null) : Promise.resolve(null),
    opts.readRepoFile ? opts.readRepoFile(repo, 'vercel.ts').catch(() => null) : Promise.resolve(null),
  ]);

  // ── Variables: names and kinds here, values only at import ───────────────
  const envs = productionEnv(rawEnvs);
  const plainKeys: string[] = [];
  const secretKeys: string[] = [];
  for (const e of envs) {
    // `sensitive` is the dashboard's Secret, write-only for everyone. Tested
    // against a live project: the per-id endpoint returns no value field at
    // all for one, while `encrypted` comes back as plaintext.
    if (e.type === 'sensitive' || e.type === 'secret') secretKeys.push(e.key);
    else plainKeys.push(e.key);
  }

  const storage = envs
    .map((e) => e.contentHint?.type)
    .filter((t): t is string => typeof t === 'string');
  if (storage.length > 0) {
    notImported.push(
      'Storage stays where it is. This project reads a database or store provided through '
        + 'Vercel\'s marketplace, which lives with that provider rather than at Vercel, so the '
        + 'imported app keeps using it. Move the data onto your server separately if you want to.',
    );
  }

  // ── The silent one: routing the API cannot see ───────────────────────────
  {
    const json = vercelJson;
    const ts = json ? null : vercelTs;
    if (json) {
      try {
        const cfg = JSON.parse(json);
        const routes = [
          ...(cfg.rewrites ?? []).map((r: any) => r?.source),
          ...(cfg.redirects ?? []).map((r: any) => r?.source),
        ].filter(Boolean);
        if (routes.length > 0) {
          notImported.push(
            `Routing from vercel.json: ${routes.slice(0, 6).join(', ')}`
              + `${routes.length > 6 ? ` and ${routes.length - 6} more` : ''}. Only Vercel reads that `
              + 'file, so those rewrites and redirects stop happening here. This is the one thing '
              + 'that breaks without the build failing, so check anything relying on them.',
          );
        }
      } catch {
        notImported.push('There is a vercel.json in this repository that could not be read, so any routing in it is unaccounted for.');
      }
    } else if (ts !== null) {
      // A vercel.ts is executed at build time, so there is nothing to parse.
      notImported.push(
        'This project configures Vercel with a vercel.ts, which runs at build time and cannot be '
          + 'read ahead of time. Any rewrites or redirects in it will stop happening here.',
      );
    }
  }

  // ── Everything else that stays behind ────────────────────────────────────
  const crons = project.crons?.definitions ?? [];
  if (crons.length > 0) {
    notImported.push(
      `Cron jobs: ${crons.map((c) => `${c.path} (${c.schedule})`).join(', ')}. Vercel calls these `
        + 'on a schedule and nothing here will, so recreate them on the app\'s Cron tab.',
    );
  }

  if (domains.length > 0) {
    notImported.push(
      `Custom domains: ${domains.join(', ')}. Point DNS at the new server, then add the domain.`,
    );
  }

  const ssoScope = (project.ssoProtection as any)?.deploymentType as string | undefined;
  const SSO_DEFAULTS = ['all_except_custom_domains', 'prod_deployment_urls_and_all_previews'];
  if (project.passwordProtection || (ssoScope && !SSO_DEFAULTS.includes(ssoScope))) {
    notImported.push(
      'Deployment protection. Symplax has no equivalent, so the imported app is reachable by '
        + 'anyone with its URL.',
    );
  }

  const custom = (project.customEnvironments ?? []).map((c) => c.slug).filter(Boolean);
  if (custom.length > 0) {
    notImported.push(`Other environments: ${custom.join(', ')}. Only production is being imported.`);
  }

  const app: VercelAppPlan = {
    projectId: project.id,
    projectName: project.name,
    importName: project.name,
    kind,
    framework: project.framework ?? null,
    repo,
    // Vercel states the branch, unlike Railway, so it is never assumed.
    branch: project.link?.productionBranch || 'main',
    rootDirectory: project.rootDirectory ? normalizeRootPath(project.rootDirectory) || null : null,
    buildCommand: project.buildCommand ?? null,
    installCommand: project.installCommand ?? null,
    outputDirectory: kind === 'static' ? project.outputDirectory ?? null : null,
    nodeVersion: project.nodeVersion ?? null,
    plainKeys,
    secretKeys,
    blocker: access
      ? null
      : `Symplax cannot read ${repo}. Give it access: in Apps, New app, click "Adjust GitHub App permissions" under the repository list and include this repository, then refresh.`,
  };

  return { projectId: project.id, projectName: project.name, app, skipped, notImported };
}

/** The values an import carries, read at the one moment they are needed. */
export async function importableVariables(
  token: string,
  idOrName: string,
  readEnvValue: (token: string, id: string, envId: string) => Promise<string | null>,
): Promise<{ variables: Record<string, string>; unreadable: string[] }> {
  const variables: Record<string, string> = {};
  const unreadable: string[] = [];
  for (const e of productionEnv(await listEnv(token, idOrName))) {
    if (e.type === 'sensitive' || e.type === 'secret') { unreadable.push(e.key); continue; }
    const value = await readEnvValue(token, idOrName, e.id);
    if (value === null) { unreadable.push(e.key); continue; }
    // A value naming Vercel's own infrastructure would point the imported app
    // back at what it is leaving.
    if (VERCEL_HOST.test(value)) { unreadable.push(e.key); continue; }
    variables[e.key] = value;
  }
  return { variables, unreadable };
}
