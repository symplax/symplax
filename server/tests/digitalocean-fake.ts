/**
 * A DigitalOcean account made of plain objects.
 *
 * Same approach as railway-fake.ts, and the same reason: it fakes `fetch`
 * rather than the digitalocean-api module, so every path, every response shape
 * and every bit of parsing in that module runs for real. Faking the module
 * would skip exactly the layer where field names are read wrong.
 *
 * It is also the only way to exercise the secret-value branch at all. Nobody
 * is going to keep a DigitalOcean app around with a sealed `EV[1:...]`
 * variable in order to check that the importer refuses to carry it.
 */

export interface FakeCluster {
  id: string;
  name: string;
  engine: string;
  /** Omit to simulate a token without database:view_credentials. */
  password?: string;
  /** Trusted sources. Any entry blocks a migration until the server is added. */
  firewallRules?: { type: string; value: string }[];
  /** Fail the per-cluster read, as a token missing database:read would. */
  unreadable?: boolean;
}

export interface FakeAccount {
  app: any;
  clusters?: FakeCluster[];
  /** Fail GET /v2/databases entirely. */
  clustersUnavailable?: boolean;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

export function withFakeDigitalOcean<T>(account: FakeAccount, run: () => Promise<T>): Promise<T> {
  const realFetch = globalThis.fetch;
  const clusters = account.clusters ?? [];

  globalThis.fetch = (async (url: string) => {
    const path = String(url).replace('https://api.digitalocean.com/v2', '');

    if (path.startsWith('/apps?')) {
      return json({ apps: [account.app], meta: { total: 1 } });
    }
    if (path.startsWith('/apps/')) {
      return json({ app: account.app });
    }
    if (path === '/databases') {
      if (account.clustersUnavailable) return json({ message: 'forbidden' }, 403);
      return json({
        databases: clusters.map((c) => ({ id: c.id, name: c.name, engine: c.engine })),
      });
    }

    const firewall = /^\/databases\/([^/]+)\/firewall$/.exec(path);
    if (firewall) {
      const c = clusters.find((x) => x.id === firewall[1]);
      return json({ rules: c?.firewallRules ?? [] });
    }

    const one = /^\/databases\/([^/]+)$/.exec(path);
    if (one) {
      const c = clusters.find((x) => x.id === one[1]);
      if (!c || c.unreadable) return json({ message: 'not found' }, 404);
      return json({
        database: {
          id: c.id,
          name: c.name,
          engine: c.engine,
          connection: {
            // A token without database:view_credentials still gets a host, which
            // is what makes that failure confusing enough to be worth testing.
            uri: c.password
              ? `postgresql://doadmin:${c.password}@${c.name}.db.ondigitalocean.com:25060/defaultdb`
              : undefined,
            host: `${c.name}.db.ondigitalocean.com`,
            port: 25060,
            user: c.password ? 'doadmin' : undefined,
            password: c.password,
          },
        },
      });
    }

    throw new Error(`fake digitalocean: no route for ${path}`);
  }) as unknown as typeof fetch;

  return run().finally(() => {
    globalThis.fetch = realFetch;
  });
}

/** An app spec with sensible defaults, so each case states only what it is about. */
export function appSpec(spec: Record<string, unknown>) {
  return {
    id: 'app-1',
    region: { slug: 'fra' },
    spec: { name: 'my-app', ...spec },
  };
}

/** A component that builds from GitHub, which is the clean case. */
export function service(name: string, extra: Record<string, unknown> = {}) {
  return {
    name,
    github: { repo: 'acme/site', branch: 'main' },
    http_port: 8080,
    ...extra,
  };
}
