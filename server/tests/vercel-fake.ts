/**
 * A Vercel account made of plain objects.
 *
 * Same approach as the Railway and DigitalOcean fakes: `fetch` is replaced
 * rather than the api module, so every path and every field read in
 * vercel-api runs for real.
 *
 * It models the one thing about Vercel that cost the most to learn: the list
 * endpoint hands back ciphertext whatever you ask it, and only the per-id
 * endpoint returns a real value, and then only for a variable that is not
 * `sensitive`. A fake that returned values from the list would let a planner
 * pass its tests and read nothing in production.
 */

export interface FakeEnv {
  key: string;
  value: string;
  type?: 'plain' | 'encrypted' | 'secret' | 'sensitive' | 'system';
  target?: string[];
  gitBranch?: string;
  contentHint?: { type: string; storeId?: string };
}

export interface FakeProject {
  id?: string;
  name: string;
  framework?: string | null;
  buildCommand?: string | null;
  installCommand?: string | null;
  outputDirectory?: string | null;
  rootDirectory?: string | null;
  nodeVersion?: string;
  link?: Record<string, unknown> | null;
  crons?: { definitions: { path: string; schedule: string }[] };
  services?: { serviceName: string; serviceType: string }[];
  microfrontends?: { enabled: boolean };
  customEnvironments?: { slug: string }[];
  passwordProtection?: unknown;
  ssoProtection?: unknown;
  envs?: FakeEnv[];
  domains?: string[];
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export function withFakeVercel<T>(project: FakeProject, run: () => Promise<T>): Promise<T> {
  const realFetch = globalThis.fetch;
  const envs = (project.envs ?? []).map((e, i) => ({ ...e, id: `env_${i}` }));

  globalThis.fetch = (async (url: string) => {
    const path = String(url).replace('https://api.vercel.com', '');

    // One variable, by id. The only route that yields a real value, and only
    // when Vercel is willing: a sensitive one comes back with no value field.
    const perId = /^\/v1\/projects\/[^/]+\/env\/(env_\d+)/.exec(path);
    if (perId) {
      const e = envs.find((x) => x.id === perId[1]);
      if (!e) return json({ error: { message: 'not found' } }, 404);
      if (e.type === 'sensitive' || e.type === 'secret') {
        return json({ key: e.key, type: e.type, decrypted: false });
      }
      return json({ key: e.key, type: e.type ?? 'encrypted', decrypted: true, value: e.value });
    }

    if (/^\/v\d+\/projects\/[^/]+\/env/.test(path)) {
      // Ciphertext, whatever was asked for. This is what the real API does.
      return json({
        envs: envs.map((e) => ({
          id: e.id,
          key: e.key,
          type: e.type ?? 'encrypted',
          target: e.target ?? ['production'],
          gitBranch: e.gitBranch ?? null,
          contentHint: e.contentHint ?? null,
          value: e.type === 'sensitive' || e.type === 'secret' ? '' : 'Y2lwaGVydGV4dA==ZmFrZWVuY3J5cHRlZHZhbHVl',
        })),
        hiddenProductionEnvCount: 0,
      });
    }

    if (/^\/v\d+\/projects\/[^/]+\/domains/.test(path)) {
      return json({
        domains: [
          { name: `${project.name}.vercel.app` },
          ...(project.domains ?? []).map((name) => ({ name })),
        ],
      });
    }

    if (/^\/v\d+\/projects\/[^/]+/.test(path)) {
      const { envs: _e, domains: _d, ...rest } = project;
      return json({ id: project.id ?? 'prj_fake', ...rest });
    }

    if (/^\/v\d+\/projects/.test(path)) {
      return json({ projects: [{ id: project.id ?? 'prj_fake', name: project.name }], pagination: { count: 1, next: null } });
    }

    throw new Error(`fake vercel: no route for ${path}`);
  }) as unknown as typeof fetch;

  return run().finally(() => { globalThis.fetch = realFetch; });
}

/** A project that imports cleanly, so a case states only what it is about. */
export function project(extra: Partial<FakeProject> = {}): FakeProject {
  return {
    name: 'my-app',
    framework: 'nextjs',
    link: { type: 'github', org: 'acme', repo: 'site', productionBranch: 'main' },
    ...extra,
  };
}
