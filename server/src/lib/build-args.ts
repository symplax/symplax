/**
 * Which of an app's environment variables are also given to its Docker build.
 *
 * Until now they were given to none of it. Variables were only ever sent to the
 * agent and applied at `docker run`, which is correct for a server process that
 * reads them when it starts, and silently wrong for every frontend framework.
 * Next.js, Vite, CRA and the rest read their configuration during `npm run
 * build` and inline the values into the JavaScript they emit, so a variable
 * that only exists at runtime is simply absent from the bundle.
 *
 * The failure is worse than a missing value, because the build itself dies.
 * Code that does `fetch(process.env.NEXT_PUBLIC_API_URL + '/x')` while Next
 * prerenders a page throws on undefined, and the build ends on an error about
 * the 404 page that says nothing about a variable. A user hit exactly that,
 * reported it as "I have the apiurl set but it's not picking it", and was
 * right about the cause while having no way to prove it.
 *
 * ## Why only the public prefixes
 *
 * A build argument is not a secret. BuildKit records it in the image's
 * provenance, and the ENV the builder writes so the framework can see it is
 * visible to anyone who can `docker inspect` the image. Forwarding every
 * variable would therefore take DATABASE_URL and every API key the user has
 * stored and bake them into an artifact that outlives the container.
 *
 * So the rule is the frameworks' own: these prefixes exist precisely to mark a
 * value as one that will be compiled into client-side JavaScript and shipped
 * to every browser. They are already public by the framework's definition, and
 * publishing them cannot leak anything that the app was not going to hand to
 * its visitors anyway. Anything without one of these prefixes stays
 * runtime-only, which is what it is today.
 *
 * A build-time secret (a private registry token, a DATABASE_URL for
 * `prisma generate`) is a real need this does not cover. It wants BuildKit's
 * `--secret` mounts rather than build args, because those are not persisted in
 * the image, and that is a separate piece of work.
 */

/**
 * Name prefixes whose values the framework compiles into client-side code.
 *
 * Each of these is documented by its framework as browser-exposed. Adding a
 * prefix here means consenting to that value appearing in image metadata, so
 * this list only grows with prefixes that carry the same public guarantee.
 */
const PUBLIC_PREFIXES = [
  'NEXT_PUBLIC_',   // Next.js
  'VITE_',          // Vite
  'REACT_APP_',     // Create React App
  'NUXT_PUBLIC_',   // Nuxt 3
  'PUBLIC_',        // SvelteKit, Astro
  'GATSBY_',        // Gatsby
  'EXPO_PUBLIC_',   // Expo
  'VUE_APP_',       // Vue CLI
];

/**
 * A name we are willing to write into a Dockerfile.
 *
 * This is a safety boundary, not tidiness. The chosen names are interpolated
 * into generated `ARG` and `ENV` lines, so a name containing a newline would
 * let a variable add arbitrary instructions to someone's build. Docker's own
 * rule for an argument name is the same as a shell identifier, so anything
 * that is not one is not a name we are failing to support.
 */
const VALID_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Total budget for the serialized arguments.
 *
 * CodeBuild carries these as one environment variable on the StartBuild
 * request, which has a request size limit, and a build that fails to start is
 * far more confusing than one missing a variable. Public configuration is
 * short by nature (URLs, publishable keys, feature flags), so this is roughly
 * two orders of magnitude more than the real cases need.
 */
const MAX_TOTAL_BYTES = 16_000;

export interface BuildArgSelection {
  /** Variables to pass to the build, in sorted order. */
  args: Record<string, string>;
  /** Names skipped because the budget ran out, for the build log. */
  dropped: string[];
}

/**
 * Pick the build-time subset of an app's environment variables.
 *
 * Takes already-decrypted variables. Sorting is deliberate: the result feeds a
 * Dockerfile rewrite and a build-argument list, and a stable order means an
 * unchanged app produces an identical build rather than missing its layer
 * cache because a map iterated differently.
 *
 * Two ways in. A name prefix, which is a guess, and a good one for the
 * frameworks it was written for: NEXT_PUBLIC_, VITE_ and the rest are
 * browser-exposed by convention, so a build needs them and nothing is revealed
 * by baking them in. And `declared`, which is not a guess at all.
 *
 * The prefix rule alone was wrong in one direction that mattered. A build can
 * need a variable with any name, SENTRY_AUTH_TOKEN or API_BASE, and no prefix
 * says so. Railway and DigitalOcean both let someone state it, and an import
 * was reading that statement and then throwing it away. A declared name skips
 * the prefix test entirely, because somebody already answered the question the
 * prefix was guessing at.
 *
 * Declaring does not make a value safe to bake into an image; it makes it
 * necessary. Anything genuinely secret still belongs in selectBuildSecrets,
 * which mounts rather than persists.
 */
export function selectBuildArgs(
  envVars: Record<string, string>,
  declared: readonly string[] = [],
): BuildArgSelection {
  const stated = new Set(declared);
  const eligible = Object.keys(envVars)
    .filter((name) => VALID_NAME.test(name))
    .filter((name) => stated.has(name) || PUBLIC_PREFIXES.some((p) => name.startsWith(p)))
    .sort();

  const args: Record<string, string> = {};
  const dropped: string[] = [];
  let used = 0;

  for (const name of eligible) {
    const value = envVars[name] ?? '';
    const cost = name.length + value.length + 8; // + JSON quoting and separators
    if (used + cost > MAX_TOTAL_BYTES) {
      dropped.push(name);
      continue;
    }
    args[name] = value;
    used += cost;
  }

  return { args, dropped };
}

/** True when a name would be forwarded to the build. Used by the UI to label it. */
export function isBuildTimeVar(name: string): boolean {
  return VALID_NAME.test(name) && PUBLIC_PREFIXES.some((p) => name.startsWith(p));
}

/** A linked database, as far as the build-time host rewrite is concerned. */
export interface LinkedDatabaseEndpoint {
  /** The container name an app on the same server connects to. */
  containerName: string;
  /** The port inside the container. */
  internalPort: number;
  /** The server's public address, and the port published on it. */
  publicHost: string;
  publicPort: number;
  /** Whether that published port is actually open. */
  publicAccess: boolean;
}

export interface HostRewrite {
  from: string;
  to: string;
}

/**
 * Point a build's database URLs at an address the build can actually reach.
 *
 * Linking a database to an app on the same server injects the internal string,
 * container name over the private network, and that is right: the traffic
 * never leaves the box and nothing is exposed. It is only wrong in one place.
 * Builds run on separate machines, where a container name resolves to nothing,
 * so a framework that touches the database while prerendering dies on a name
 * that works perfectly at runtime.
 *
 * This rewrites those hosts for the build's environment only. Runtime keeps
 * the internal string, so nothing becomes slower or more exposed by building.
 *
 * ## It never opens anything
 *
 * A database is rewritten only when public access is **already on**. This
 * makes a choice the user has explicitly made actually work; it does not make
 * the choice, suggest it, or quietly fall back to it. The difference matters
 * here more than most places, because databases on this platform have been
 * publicly exposed by accident before, and a build failure is a far better
 * outcome than a port opened on a build's behalf.
 *
 * When public access is off the value is left alone and the build fails with
 * the hostname in the log, which `build_host_unresolved` then explains.
 */
/**
 * Symplax database container names mentioned anywhere in an environment.
 *
 * The companion to the link tables, and the reason this exists rather than
 * trusting them: an app can be wired to a database with no link row and no
 * linkedDatabaseId, because someone copied the connection string into
 * DATABASE_URL by hand. That is ordinary, it was the first real case seen,
 * and a link-only lookup silently did nothing for it.
 *
 * Matches the name alone, not a host position, since the same name appears in
 * a URL, a bare PGHOST, and a DSN written as `host=... port=...`.
 */
export function databaseNamesIn(secrets: Record<string, string>): string[] {
  const found = new Set<string>();
  for (const value of Object.values(secrets)) {
    for (const m of String(value).matchAll(/\b(symplax-db-[A-Za-z0-9_-]+)\b/g)) {
      found.add(m[1]);
    }
  }
  return [...found].sort();
}

export function rewriteBuildHosts(
  secrets: Record<string, string>,
  databases: LinkedDatabaseEndpoint[],
): { secrets: Record<string, string>; rewrites: HostRewrite[]; skipped: string[] } {
  const rewrites: HostRewrite[] = [];
  const skipped: string[] = [];

  const reachable = databases.filter((d) => {
    if (!d.containerName || !d.publicHost) return false;
    if (!d.publicAccess) {
      skipped.push(d.containerName);
      return false;
    }
    return true;
  });

  if (reachable.length === 0) return { secrets, rewrites, skipped };

  const out: Record<string, string> = { ...secrets };
  for (const db of reachable) {
    // Matched as `@host:port`, the shape a connection string uses, so a
    // container name appearing in some unrelated value is left alone.
    const withPort = `@${db.containerName}:${db.internalPort}`;
    const replacement = `@${db.publicHost}:${db.publicPort}`;
    let used = false;

    for (const [key, value] of Object.entries(out)) {
      if (value.includes(withPort)) {
        out[key] = value.split(withPort).join(replacement);
        used = true;
      } else if (value === db.containerName) {
        // A bare host variable, as PGHOST or DB_HOST would be. The port is a
        // separate variable in that style and is deliberately not touched:
        // guessing which other key holds it would be a worse failure than
        // leaving a build to report a refused connection.
        out[key] = db.publicHost;
        used = true;
      }
    }

    if (used) rewrites.push({ from: db.containerName, to: `${db.publicHost}:${db.publicPort}` });
  }

  return { secrets: out, rewrites, skipped };
}

/**
 * Budget for the secret env file. Larger than the build-arg budget because
 * this carries an app's whole environment rather than a handful of public
 * values, and because nothing here ends up in the image.
 */
const MAX_SECRET_BYTES = 64_000;

/**
 * Every variable, for a BuildKit secret mount.
 *
 * The companion to selectBuildArgs, and the answer to the question that one
 * deliberately refused. Build args are forwarded only for browser-exposed
 * prefixes because they persist in the finished image, where a DATABASE_URL or
 * a signing key has no business being. That left a real gap: a Next app using
 * Payload, Prisma or any CMS genuinely needs its secrets *during* `next build`,
 * because prerendering a page initialises them.
 *
 * A secret mount closes it without the tradeoff. BuildKit exposes the file
 * only for the lifetime of the RUN that mounts it: it is not a layer, not in
 * the image, and not in its provenance. So unlike a build arg there is no
 * reason to be selective, and the build gets the same environment the running
 * container gets.
 *
 * Public variables appear here as well as in the build args. That is harmless
 * duplication: the values agree, and the two mechanisms exist for different
 * reasons, one to be compiled into a bundle and the other to be readable while
 * the build runs.
 */
export function selectBuildSecrets(envVars: Record<string, string>): BuildArgSelection {
  const eligible = Object.keys(envVars).filter((name) => VALID_NAME.test(name)).sort();

  const args: Record<string, string> = {};
  const dropped: string[] = [];
  let used = 0;

  for (const name of eligible) {
    const value = envVars[name] ?? '';
    const cost = name.length + value.length + 8;
    if (used + cost > MAX_SECRET_BYTES) {
      dropped.push(name);
      continue;
    }
    args[name] = value;
    used += cost;
  }

  return { args, dropped };
}

export { PUBLIC_PREFIXES };
