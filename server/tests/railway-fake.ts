/**
 * A Railway account made of plain objects.
 *
 * The planner is a pure reading of Railway's API, so it can be exercised
 * completely without a Railway account, a token or a network. That matters
 * more here than usual: the branches worth testing are the ones a person only
 * reaches by having an unusual project, and asking someone to go and build a
 * Railway project with a cron service, five databases and a private repo in
 * order to see the message about it is not a test anyone runs twice.
 *
 * This fakes `fetch` rather than the railway-api module, so every query, every
 * field path and every bit of response parsing in railway-api runs for real.
 * Faking the module would have skipped exactly the layer that produced this
 * repo's last two Railway bugs: a field read off the wrong name, and a nested
 * edge shape read one level too shallow.
 */

export interface FakeService {
  id: string;
  name: string;
  /** "owner/repo" for a source deploy. */
  repo?: string;
  /** A docker image instead of a repo. A database is an image Symplax knows. */
  image?: string;
  rootDirectory?: string | null;
  startCommand?: string | null;
  buildCommand?: string | null;
  healthcheckPath?: string | null;
  cronSchedule?: string | null;
  /** Variables for this service, exactly as Railway returns them unrendered. */
  variables?: Record<string, string>;
  /** A TCP proxy makes a database reachable, and is what unblocks it. */
  tcpProxy?: { domain: string; proxyPort: number; applicationPort: number };
  /** Make `serviceInstance` fail for this one service. */
  unreadable?: boolean;
  /** A volume mounted on this service in the chosen environment. */
  volume?: { name: string; mountPath: string };
  /** Custom domains on this service. Railway's own *.up.railway.app are not these. */
  customDomains?: string[];
  /**
   * The port behind this service's generated domain.
   *
   * The only place Railway states a port: ServiceSource carries image and repo
   * and nothing else, and ServiceInstance has no port field, both confirmed by
   * introspecting the live schema.
   */
  targetPort?: number;
}

export interface FakeProject {
  id: string;
  name: string;
  environments?: string[];
  services: FakeService[];
  /** Fail the whole extras query, to prove the planner degrades rather than throws. */
  extrasUnavailable?: boolean;
}

/** What Railway adds to every service without being asked. */
const RAILWAY_INJECTED = {
  RAILWAY_PUBLIC_DOMAIN: 'app-production.up.railway.app',
  RAILWAY_PRIVATE_DOMAIN: 'app.railway.internal',
  RAILWAY_ENVIRONMENT_NAME: 'production',
  RAILWAY_PROJECT_NAME: 'fake-project',
};

const envId = (project: FakeProject, name: string) => `${project.id}-env-${name}`;

/**
 * Install a fake Railway for the duration of one call.
 *
 * Returns a restore function. Queries are routed on their operation name,
 * which is how railway-api already distinguishes them.
 */
export function withFakeRailway<T>(project: FakeProject, run: () => Promise<T>): Promise<T> {
  const realFetch = globalThis.fetch;
  const environments = project.environments ?? ['production'];

  const serviceById = (id: string) => project.services.find((s) => s.id === id);

  globalThis.fetch = (async (_url: string, init: any) => {
    const { query, variables } = JSON.parse(init.body);
    const json = (data: unknown) =>
      new Response(JSON.stringify({ data }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });

    if (query.includes('query project(')) {
      return json({
        project: {
          id: project.id,
          name: project.name,
          services: { edges: project.services.map((s) => ({ node: { id: s.id, name: s.name } })) },
          environments: {
            edges: environments.map((name) => ({ node: { id: envId(project, name), name } })),
          },
        },
      });
    }

    if (query.includes('query serviceInstance(')) {
      const s = serviceById(variables.serviceId);
      if (!s || s.unreadable) {
        return new Response(
          JSON.stringify({ errors: [{ message: 'Not Authorized' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return json({
        serviceInstance: {
          source: s.image ? { image: s.image, repo: null } : { image: null, repo: s.repo ?? null },
          startCommand: s.startCommand ?? null,
          buildCommand: s.buildCommand ?? null,
          rootDirectory: s.rootDirectory ?? null,
          healthcheckPath: s.healthcheckPath ?? null,
          cronSchedule: s.cronSchedule ?? null,
        },
      });
    }

    if (query.includes('query tcpProxies(')) {
      const s = serviceById(variables.serviceId);
      return json({ tcpProxies: s?.tcpProxy ? [s.tcpProxy] : [] });
    }

    if (query.includes('query variables(')) {
      const s = serviceById(variables.serviceId);
      const declared = s?.variables ?? {};
      // Unrendered is what the person wrote, references and all. Rendered is
      // what Railway resolves it to, plus the variables Railway injects and
      // nobody declared. Keeping them different is the whole point: it is the
      // difference between the two that decides what gets imported.
      if (variables.unrendered) return json({ variables: declared });
      const rendered: Record<string, string> = { ...RAILWAY_INJECTED };
      for (const [k, v] of Object.entries(declared)) {
        rendered[k] = v.replace(
          /\$\{\{\s*([A-Za-z0-9_-]+)\s*\.\s*([A-Za-z0-9_]+)\s*\}\}/g,
          (_m, svc, name) => `railway-resolved-${svc}-${name}`,
        );
      }
      return json({ variables: rendered });
    }

    // The extras query is the anonymous one, recognisable by what it asks for.
    if (query.includes('volumes')) {
      if (project.extrasUnavailable) {
        return new Response(
          JSON.stringify({ errors: [{ message: 'Not Authorized' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      const chosen = envId(project, environments[0]);
      return json({
        project: {
          volumes: {
            edges: project.services
              .filter((s) => s.volume)
              .map((s) => ({
                node: {
                  name: s.volume!.name,
                  volumeInstances: {
                    edges: [{
                      node: {
                        serviceId: s.id,
                        environmentId: chosen,
                        mountPath: s.volume!.mountPath,
                      },
                    }],
                  },
                },
              })),
          },
          environments: {
            edges: environments.map((name) => ({
              node: {
                id: envId(project, name),
                serviceInstances: {
                  edges: project.services.map((s) => ({
                    node: {
                      serviceId: s.id,
                      domains: {
                        customDomains: (s.customDomains ?? []).map((domain) => ({ domain })),
                        serviceDomains: s.targetPort
                          ? [{ domain: `${s.name}.up.railway.app`, targetPort: s.targetPort }]
                          : [],
                      },
                    },
                  })),
                },
              },
            })),
          },
        },
      });
    }

    throw new Error(`fake railway: no route for query\n${query.slice(0, 120)}`);
  }) as typeof fetch;

  return run().finally(() => {
    globalThis.fetch = realFetch;
  });
}
