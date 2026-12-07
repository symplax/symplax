export type FailureInsightCategory =
  | 'port'
  | 'crash'
  | 'timeout'
  | 'http_error'
  | 'post_swap_crash'
  | 'lockfile_mismatch'
  | 'node_engine_mismatch'
  | 'frozen_lockfile'
  | 'missing_script'
  | 'build_oom'
  | 'db_url_scheme_mismatch'
  // Build-time failures where the app reached for something that only exists
  // once it is running. Each is a cause the generic prerender error hides.
  | 'build_db_localhost'
  | 'build_host_unresolved'
  | 'build_db_not_migrated'
  | 'build_connection_refused'
  | 'build_missing_secret'
  | 'build_missing_variable'
  | 'background_exited'
  | 'build_prerender'
  // A COPY naming something the build cannot see. Nearly always the root
  // directory being narrower than the Dockerfile expects, which is invisible
  // from the error itself.
  | 'build_copy_outside_context'
  // A dependency that compiles C++ during install, in an image with no
  // compiler. node-gyp blames Python, which is neither the real requirement
  // nor useful advice.
  | 'build_native_toolchain'
  // A build script invoking a tool that was never installed, almost always a
  // devDependency dropped by a production-only install.
  | 'build_tool_missing'
  // The release command runs in the final image, which often has no dev tools.
  | 'release_tool_missing'
  | 'release_script_missing'
  // The app's configured branch does not exist in the repository, so there is
  // nothing to build without silently falling back to the default branch.
  | 'branch_missing'
  | 'unknown';

export interface FailureInsight {
  category: FailureInsightCategory;
  title: string;
  description: string;
  suggestion: string;
  /**
   * True when this was guessed from the health check rather than read out of
   * the app's own output.
   *
   * An inferred insight can only ever describe the symptom. "App Not Listening
   * on Port" is true of every failed startup, so pairing it with advice about
   * binding to 0.0.0.0 states a cause we have not established - and a crash
   * from an undefined variable gets an answer about network interfaces while
   * the real error sits in the log underneath. The dashboard shows the panel
   * only for insights read from real output; inferred ones are still stored,
   * for the AI explainer and for support.
   */
  inferred?: boolean;
}

interface HealthCheckSnapshot {
  failReason?: string | null;
  checks?: {
    tcp: string;
    httpStatus: number | null;
    error?: string | null;
  }[];
}

export function generateFailureInsight(health: HealthCheckSnapshot): FailureInsight {
  const reason = health.failReason ?? '';
  const checks = health.checks ?? [];
  const last = checks[checks.length - 1];

  // A background app (a bot, a worker) that did not keep running. Read from the
  // container's own state, not guessed, so these are not marked inferred.
  if (reason === 'BACKGROUND_EXITED') {
    return {
      category: 'background_exited',
      title: 'The app finished and exited',
      description:
        'It started, ran, and exited without an error. A background app has to keep running, like a bot or a queue worker, so Symplax kept the previous version.',
      suggestion:
        'If this is a job that runs and finishes, add it as a cron job on one of your apps instead. If it should keep running, check that its start command does not return, for example that it does not run in the background and exit.',
    };
  }
  if (reason === 'BACKGROUND_CRASHED') {
    return {
      category: 'crash',
      title: 'The app stopped soon after starting',
      description:
        'It exited with an error within seconds of starting, so Symplax kept the previous version, if there was one.',
      suggestion:
        'Its last lines are below. A missing variable, such as a bot token, is the most common cause: add it in the app\'s variables and redeploy.',
    };
  }

  // Container exited on its own (caught by the running-state check in the health loop)
  if (reason === 'CONTAINER_CRASHED') {
    return {
      category: 'crash',
      title: 'Container Crashed During Startup',
      description: 'The container exited on its own before passing health checks.',
      suggestion:
        'Inspect the runtime logs below. Common causes: missing environment variable, unhandled exception at boot, or a port already in use.',
      inferred: true,
    };
  }

  // Post-swap crash (our new spot-check raises this)
  if (reason.includes('Post-swap') || reason.includes('crashed after swap')) {
    return {
      category: 'post_swap_crash',
      title: 'Container Crashed After Going Live',
      description:
        'The new container passed pre-swap health checks but crashed within seconds of becoming live. Your previous version was automatically restored.',
      suggestion:
        'The app may be healthy under low traffic but fails under real load. Check the runtime logs for any errors that appear after the first few requests.',
      inferred: true,
    };
  }

  // TCP never connected , app not listening
  if (!last || last.tcp === 'fail' || reason === 'TCP_CONNECTION_FAILED') {
    return {
      category: 'port',
      title: 'App Not Listening on Port',
      description:
        'The container is running but nothing answered on the port Symplax probed.',
      suggestion:
        "Compare the port in Settings with the one your app logs on startup: a mismatch is by far the most common cause, and the app's own first log line usually names it. Otherwise make sure it binds to 0.0.0.0 rather than 127.0.0.1.",
      inferred: true,
    };
  }

  // HTTP timeout , TCP ok but no response
  if (reason === 'HTTP_TIMEOUT') {
    return {
      category: 'timeout',
      title: 'App Not Responding in Time',
      description:
        'TCP connected successfully but the app did not return an HTTP response within the timeout window.',
      suggestion:
        'Your app may be stuck in initialization. Look for slow database connections, blocking startup tasks, or infinite loops in the runtime logs.',
      inferred: true,
    };
  }

  // 5xx , app running but erroring
  if (last?.httpStatus && last.httpStatus >= 500) {
    return {
      category: 'crash',
      title: `App Returning Server Errors (HTTP ${last.httpStatus})`,
      description:
        'The app is reachable and running, but every health check returns a server error.',
      suggestion:
        'Check the runtime logs for uncaught exceptions, failed DB migrations, or missing environment variables that your app needs at startup.',
      inferred: true,
    };
  }

  // Unexpected 3xx / 4xx mismatch
  if (last?.httpStatus) {
    return {
      category: 'http_error',
      title: `Unexpected HTTP Status: ${last.httpStatus}`,
      description: `Your app responded with ${last.httpStatus}, which does not match the expected status code.`,
      suggestion:
        "Update the expected status in your deployment's health check settings, or fix your app's health endpoint to return the correct code.",
      inferred: true,
    };
  }

  return {
    category: 'unknown',
    title: 'Health Check Failed',
    description: 'No successful response was received during the health check window.',
    suggestion:
      'Ensure your app starts correctly, listens on the configured port, and that the health check path is correct.',
    inferred: true,
  };
}

/**
 * Pattern-matches common, well-understood RUNTIME crash signatures from the
 * container's stdout/stderr so the failure UI can show a specific, correct
 * explanation immediately - without needing the user to click "Ask Buddy"
 * and without depending on an LLM to reason through the traceback correctly.
 * Checked before the generic health-check-based insight below; returns null
 * when nothing known matches.
 */
export function generateRuntimeFailureInsight(runtimeLogText: string): FailureInsight | null {
  // SQLAlchemy's create_async_engine() picks a driver purely from the URL
  // scheme. A bare `postgresql://` (which is exactly what Symplax's own
  // generated DB connection strings use, since plenty of other
  // frameworks/drivers expect that bare scheme) makes SQLAlchemy default to
  // the sync psycopg2 dialect and try to import it - even when the app has
  // asyncpg installed and never imports psycopg2 itself. Distinct from a
  // simple "forgot to add psycopg2" case: only fires when the traceback
  // shows the error coming from SQLAlchemy's own psycopg2 dialect loader.
  if (
    runtimeLogText.includes("ModuleNotFoundError: No module named 'psycopg2'") &&
    runtimeLogText.includes('dialects/postgresql/psycopg2.py')
  ) {
    return {
      category: 'db_url_scheme_mismatch',
      title: 'Database URL Missing Async Driver Scheme',
      description:
        "SQLAlchemy's create_async_engine() defaulted to the sync psycopg2 driver because the DATABASE_URL scheme is a bare postgresql:// — it never actually reached your app code.",
      suggestion:
        'Change the scheme to postgresql+asyncpg:// (same URL otherwise) wherever this DATABASE_URL is set, so SQLAlchemy uses the asyncpg driver you already have installed. Do not add psycopg2 — that would mask the issue rather than fix it.',
    };
  }

  return null;
}

/**
 * Why a release command failed, read from its own output.
 *
 * The release command runs inside the app's final image, the one that serves
 * traffic. Most Dockerfiles install production dependencies only in that last
 * stage, so a migration tool kept in devDependencies (drizzle-kit, prisma,
 * knex, typeorm) is listed in package.json and absent from the image. npx then
 * prints "could not determine executable to run", which says nothing about
 * why. A customer met exactly that, deleted and recreated the app, then removed
 * the release command to get a green deploy, skipping their migrations.
 */
export function generateReleaseFailureInsight(logText: string, releaseCommand?: string | null): FailureInsight | null {
  const cmd = (releaseCommand || '').trim();
  // The tool npx was asked for: the first word after npx that is not a flag.
  const npxTool = cmd.match(/(?:^|[;&|]\s*)npx\s+(?:-{1,2}[A-Za-z-]+\s+)*([A-Za-z0-9@._/-]+)/)?.[1];
  const shellMissing = logText.match(/sh: (?:\d+: )?([A-Za-z0-9@._/-]+): not found/)?.[1];
  const moduleMissing = logText.match(/Cannot find module '([^']+)'/)?.[1];

  const tool =
    (/could not determine executable to run/.test(logText) && (npxTool || 'the tool npx was asked for')) ||
    shellMissing ||
    (moduleMissing && !moduleMissing.startsWith('/') && !moduleMissing.startsWith('.') ? moduleMissing : null);

  if (tool) {
    return {
      category: 'release_tool_missing',
      title: `The release command needs ${tool}, and your app's image does not have it`,
      description:
        `The release command runs inside your app's final image, the same one that serves traffic. ` +
        `\`${tool}\` is not installed there. It is almost always a devDependency: a Dockerfile whose last ` +
        `stage runs \`npm ci --omit=dev\` (or \`npm prune --production\`) leaves every dev tool out, and ` +
        `npx cannot fetch it from inside the container.`,
      suggestion:
        `Move \`${tool}\` from devDependencies to dependencies in package.json and redeploy, or point the ` +
        `release command at code already in the image, such as a small \`node dist/migrate.js\` that uses ` +
        `your ORM's runtime migrator. Removing the release command makes the deploy pass but skips your migrations.`,
    };
  }

  if (moduleMissing) {
    return {
      category: 'release_script_missing',
      title: `The release command's script is not in your app's image`,
      description:
        `Node could not find \`${moduleMissing}\` inside the final image. A file your Dockerfile does not ` +
        `copy into its last stage is not there, even though it is in your repository.`,
      suggestion:
        `Check the path against the COPY lines in the last stage of your Dockerfile, and copy the file in or ` +
        `point the release command at where the build puts it (often under \`dist/\`).`,
    };
  }

  return null;
}

/**
 * Pattern-matches common, well-understood build failures from the raw build
 * log text so the failure UI can show an immediate, actionable explanation
 * instead of a wall of npm/docker output. Returns null when nothing known
 * matches - callers should fall back to the generic error message in that case.
 */
/**
 * Variables the log says the build needed and did not have, in the order first
 * named. Upper-case names only: that is what a variable looks like, and it
 * keeps "the config file is required" from reading as a variable called "config".
 */
export function missingBuildVariables(logText: string): string[] {
  const NAME = '([A-Z][A-Z0-9_]{2,})';
  const MISSING = '(?:is |are )?(?:required|missing|not set|not defined|undefined|empty)';
  const patterns = [
    // TMDB_API_KEY environment variable is required
    new RegExp(`\\b${NAME}\\b["'\`]? (?:environment|env) var(?:iable)?s? ${MISSING}`, 'g'),
    // Environment variable DATABASE_URL is not set
    new RegExp(`(?:environment|env) var(?:iable)? ["'\`]?${NAME}\\b["'\`]? ${MISSING}`, 'gi'),
    // Missing environment variable: STRIPE_KEY / Missing required env var OPENAI_API_KEY
    new RegExp(`(?:missing|required)(?: required)? (?:environment|env) var(?:iable)?s?:? ["'\`]?${NAME}\\b`, 'gi'),
  ];
  const found: { at: number; name: string }[] = [];
  for (const pattern of patterns) {
    for (const match of logText.matchAll(pattern)) found.push({ at: match.index ?? 0, name: match[1] });
  }
  // t3-env and zod: "Invalid environment variables: { DATABASE_URL: [ 'Required' ] }",
  // on one line or several.
  const invalid = logText.search(/Invalid environment variables/i);
  if (invalid >= 0) {
    const block = logText.slice(invalid, invalid + 2000);
    for (const match of block.matchAll(/["']?([A-Z][A-Z0-9_]{2,})["']?\s*:\s*\[\s*["']Required["']/g)) {
      found.push({ at: invalid + (match.index ?? 0), name: match[1] });
    }
  }
  // The case-insensitive patterns can catch a lower-case word; only real names count.
  const names = found.sort((a, b) => a.at - b.at).map((f) => f.name).filter((name) => /^[A-Z][A-Z0-9_]+$/.test(name));
  return [...new Set(names)];
}

export function generateBuildFailureInsight(
  logText: string,
  build?: { rootPath?: string | null; dockerfilePath?: string | null; envVarNames?: string[] },
): FailureInsight | null {
  // A bundler reaching for its TypeScript-config loader.
  //
  // tsdown, tsup and friends load a .ts config file directly. On Node 22 and
  // above that works because Node strips types itself; on Node 20 they fall
  // back to a helper like `unrun`, which is an optional peer dependency and
  // so is not installed. The error names a package the app does not depend
  // on and says to install it, while the real problem is the runtime. Worse,
  // it builds fine on the developer's machine, which is usually on a current
  // Node.
  const tsConfigLoader = logText.match(
    /Failed to import module "(unrun|jiti|bundle-require|importx|tsx)"/i
  );
  if (tsConfigLoader) {
    return {
      category: 'build_tool_missing',
      title: `This build needs a newer Node than it was given`,
      description:
        `Your bundler tried to load a TypeScript config file and reached for ` +
        `\`${tsConfigLoader[1]}\` to do it. It only does that on Node 20 and below: Node 22 and above ` +
        `read TypeScript directly. So the missing package is a symptom, and the cause is the Node ` +
        `version this was built with.`,
      suggestion:
        `Declare the Node version your app needs and Symplax will build with it, either ` +
        `\`"engines": { "node": ">=22" }\` in package.json or a .nvmrc file. That is almost certainly ` +
        `what your own machine is already running, which is why the build works there. Installing ` +
        `\`${tsConfigLoader[1]}\` as a dev dependency also works, but pins you to the older runtime.`,
    };
  }

  // A build script calling something that is not installed.
  //
  // Exit 127 with "sh: 1: tsdown: not found" reads as a missing program, and
  // the natural reaction is to go looking for a global install. The package
  // is almost always right there in package.json; what is missing is the
  // install of it, usually because devDependencies were skipped.
  const notFound = logText.match(/sh: \d+: ([A-Za-z0-9@._/-]+): not found/)
    || logText.match(/command not found: ([A-Za-z0-9@._/-]+)/);
  if (notFound && /npm run build|yarn build|pnpm build|exit code: 127/i.test(logText)) {
    const tool = notFound[1];
    return {
      category: 'build_tool_missing',
      title: `The build needs ${tool}, and it was not installed`,
      description:
        `\`npm run build\` tried to run \`${tool}\` and the shell could not find it. This is usually a ` +
        `package that lives in devDependencies: if the build installs only production dependencies, ` +
        `every build tool disappears while still being listed in package.json, which is why the error ` +
        `looks like a missing program rather than a missing install.`,
      suggestion:
        `Check that \`${tool}\` is in your package.json. If it is under devDependencies, Symplax now ` +
        `installs those whenever your app has a build script, so redeploying should pick it up. If it ` +
        `is not listed at all, add it, since a tool that only exists on your machine will never be ` +
        `there during a build.`,
    };
  }

  // A dependency that compiles C++ while it installs.
  //
  // node-gyp prints forty lines ending in "You need to install the latest
  // version of Python", which is the single most misleading error a Node build
  // produces: the app is not a Python app, Python is only node-gyp's build
  // runner, and installing Python alone still fails because what is actually
  // missing is a C compiler. Someone reading that error has no path to the
  // real answer.
  //
  // Matched on the node-gyp failure rather than the Python line, so it still
  // fires when the toolchain is present but the compile fails for its own
  // reasons, which is a different problem with the same shape.
  const gypFail = /gyp ERR!|Could not find any Python installation to use|node-gyp-build/i.test(logText);
  if (gypFail && /npm error|gyp ERR! (stack|configure error|not ok)/i.test(logText)) {
    // "npm error path /app/node_modules/argon2" names the culprit precisely.
    const culprit = logText.match(/npm error path \/app\/node_modules\/((?:@[^/\s]+\/)?[^/\s]+)/);
    const name = culprit ? culprit[1] : null;
    return {
      category: 'build_native_toolchain',
      title: name
        ? `${name} has to be compiled, and the build image had no compiler`
        : 'A dependency has to be compiled, and the build image had no compiler',
      description:
        `${name ? `\`${name}\`` : 'One of your dependencies'} builds native code while it installs, ` +
        `which needs a C toolchain. The error mentions Python only because node-gyp uses Python to ` +
        `run that build. Your app is not a Python app and installing Python by itself would not fix it.`,
      suggestion:
        `Symplax now installs the toolchain automatically when it sees a dependency like this, so ` +
        `redeploying should get past it. If it happens again, add a Dockerfile to your repository ` +
        `that installs \`python3 make g++\` before the install step, and it will be used as-is.`,
    };
  }

  // A COPY naming a path the build cannot see.
  //
  // BuildKit reports this as a checksum failure, which says nothing about the
  // cause. The cause is almost always that the root directory is narrower
  // than the Dockerfile assumes: a Dockerfile under frontend/ that copies
  // backend/shared needs the whole repository as its context, and a root
  // directory of frontend/ means the build can only see frontend/. Every path
  // in the Dockerfile then resolves one level too deep and nothing is found.
  //
  // Worth naming precisely, because the obvious reading of the error is "my
  // file is missing" and the file is right there in the repository.
  const copyMisses = [
    ...new Set(
      [...logText.matchAll(/failed to calculate checksum of ref [^\n]*?"\/([^"\n]+)": not found/g)]
        .map((m) => m[1]),
    ),
  ];
  if (copyMisses.length) {
    const shown = copyMisses.slice(0, 3).map((p) => `\`${p}\``);
    const named = shown.length > 1
      ? `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`
      : shown[0];
    const more = copyMisses.length > 3 ? `, and ${copyMisses.length - 3} more` : '';
    const root = (build?.rootPath || '').trim();
    return {
      category: 'build_copy_outside_context',
      title: root
        ? `Your Dockerfile copies files from outside ${root}`
        : 'Your Dockerfile copies files that are not in the repository',
      description: root
        ? `The Dockerfile asks for ${named}${more}. Root Directory is set to \`${root}\`, so that ` +
          `folder is all the build can see, and those paths were looked for inside it rather than ` +
          `at the top of your repository.`
        : `The Dockerfile asks for ${named}${more}, and none of them are at the top of your ` +
          `repository where the build looked.`,
      suggestion: root
        ? `If those paths are counted from the top of your repository, clear Root Directory in ` +
          `Settings and put the Dockerfile's own location in Dockerfile Path instead ` +
          `(for example \`${(build?.dockerfilePath || `${root}/Dockerfile`)}\`). That keeps the ` +
          `whole repository visible to the build while still using the right Dockerfile. ` +
          `Otherwise, change the COPY lines to be relative to \`${root}\`.`
        : `Check the COPY lines against what is actually committed. Paths are counted from the ` +
          `build's root directory, and anything listed in .dockerignore is invisible to the build ` +
          `even when it exists.`,
    };
  }

  // A build reaching for a database on localhost.
  //
  // The single most confusing failure a migration produces, because the
  // variable is set and looks right. Inside the build, 127.0.0.1 is the build
  // container, so a connection string pointing at a laptop's Postgres refuses
  // instantly. Frameworks that prerender (Next with Payload, Prisma,
  // Drizzle) hit it during `next build` rather than at runtime, which is why
  // it surfaces as a build failure rather than a crash.
  const localDb = logText.match(
    /ECONNREFUSED\s+(?:127\.0\.0\.1|::1|localhost)[:\s]+(\d+)/i
  );
  if (localDb) {
    return {
      category: 'build_db_localhost',
      title: 'The build tried to reach a database on localhost',
      description:
        `Something connected to 127.0.0.1:${localDb[1]} while your app was being built, and nothing is listening there. ` +
        'Inside a build, localhost is the build machine itself, not your computer and not your server, so a local database address can never resolve.',
      // Deliberately does not say "provision one in Symplax and use its
      // connection string". That string is a container name on the server's
      // private network, which a build cannot resolve either, so the advice
      // would just move someone to the next failure. It did exactly that once.
      suggestion:
        'Best: mark the pages that query the database as dynamic (`export const dynamic = "force-dynamic"`) so they render per request and the build never needs a database at all. ' +
        'If the build genuinely needs one, it has to be reachable from the public internet: a Symplax database works only with public access turned on, using its public host and port rather than the internal name.',
    };
  }

  // The database answered, and had nothing in it.
  //
  // What follows a successful first connection from a build: the database is
  // freshly provisioned, nobody has run migrations against it, and the first
  // query dies on a missing table. Distinct from a connection failure and
  // needs a completely different answer, so it is matched separately.
  const noRelation = logText.match(/relation "([^"]+)" does not exist/);
  if (noRelation) {
    return {
      category: 'build_db_not_migrated',
      title: 'The database is reachable but empty',
      description:
        `The build connected to your database and then could not find the table "${noRelation[1]}". ` +
        'A newly provisioned database has no tables until something creates them, and nothing has run your migrations against this one yet.',
      suggestion:
        'Run your migrations against it before building, from your machine or a release command. For Payload that is `payload migrate`; for Prisma, `prisma migrate deploy`. ' +
        'Alternatively, stop the build needing the database at all by marking the pages that query it as dynamic (`export const dynamic = "force-dynamic"`), which also lets you close the database to the internet again.',
    };
  }

  // A build trying to resolve a name that only exists on the server.
  //
  // The trap waiting for anyone who provisions a Symplax database and uses the
  // connection string as given. That hostname is a container on the server's
  // private Docker network; builds run on separate machines and cannot resolve
  // it, and the published port is closed unless public access is switched on.
  // So the obvious next step after the localhost mistake fails in a new way.
  const unresolved = logText.match(/ENOTFOUND\s+([\w.-]+)/i);
  if (unresolved) {
    const ours = /^symplax-db-/.test(unresolved[1]);
    return {
      category: 'build_host_unresolved',
      title: `The build could not find ${unresolved[1]}`,
      description: ours
        ? `${unresolved[1]} is the database's container name on your server's private network. Builds run on separate machines, so that name does not resolve there, and the database's published port stays closed unless you turn on public access.`
        : `${unresolved[1]} could not be resolved while your app was being built. Builds have no access to your server's private network, so an internal hostname will not work there.`,
      suggestion: ours
        ? 'Best: mark the pages that query the database as dynamic (`export const dynamic = "force-dynamic"`) so they render per request and the build never needs it. Otherwise turn on public access for the database and use its public host and port, which does expose it to the internet.'
        : 'Use a hostname reachable from anywhere, or avoid the call at build time by rendering the pages that need it per request.',
    };
  }

  // Any other refused connection during a build. Same shape of mistake, a
  // host that exists somewhere the builder is not.
  const refusedHost = logText.match(/ECONNREFUSED\s+([\w.-]+)[:\s]+(\d+)/i);
  if (refusedHost) {
    return {
      category: 'build_connection_refused',
      title: `The build could not reach ${refusedHost[1]}`,
      description:
        `A connection to ${refusedHost[1]}:${refusedHost[2]} was refused while your app was being built. ` +
        'Builds run on separate machines with no access to your server\'s private network, so an internal hostname or a container name will not resolve there.',
      suggestion:
        'Use an address reachable from anywhere, or avoid the call at build time by rendering the pages that need it per request.',
    };
  }

  // The app's own code refusing to build without a variable, the commonest
  // build failure that is entirely the app's to fix. Without this it showed as
  // "Something went wrong during build" with the reason 20 lines up the log.
  // Only said when the variable really is not among the app's variables: one
  // that is set but empty, or set under another name, is a different problem,
  // and telling someone to add a variable they can see is set is worse than
  // saying nothing.
  const missingVars = missingBuildVariables(logText).filter((name) => !build?.envVarNames?.includes(name));
  if (missingVars.length) {
    const list = missingVars.slice(0, 5);
    const named = list.length === 1 ? list[0] : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
    return {
      category: 'build_missing_variable',
      title: `The build needs ${named}, and ${list.length === 1 ? 'it is' : 'they are'} not set`,
      description:
        `Your app's code stopped the build because ${named} ${list.length === 1 ? 'was' : 'were'} not set. Something in the app reads ${list.length === 1 ? 'it' : 'them'} while it is being built, not only once it is running.`,
      suggestion:
        `Add ${named} in this app's environment variables and redeploy. Symplax passes every variable to the build, so ${list.length === 1 ? 'it does' : 'they do'} not need a public prefix.`,
    };
  }

  // Payload refusing to start for want of its signing key. Named separately
  // from the generic prerender error because the fix is specific and the
  // message is otherwise mystifying.
  if (/missing secret key|PAYLOAD_SECRET/i.test(logText) && /payloadInitError|Payload/i.test(logText)) {
    return {
      category: 'build_missing_secret',
      title: 'Payload needs its secret key during the build',
      description:
        'Payload refused to initialise because PAYLOAD_SECRET was not set while the app was being built. It is needed at build time, not just at runtime, because prerendering a page starts the CMS.',
      suggestion:
        'Set PAYLOAD_SECRET in this app\'s variables and redeploy. Symplax passes every variable to the build as a mounted secret, so it does not need a public prefix.',
    };
  }

  // The generic Next prerender failure, last so the specific causes above win.
  // On its own it names the page and nothing about why, which is exactly the
  // log that sends someone to support.
  const prerender = logText.match(/Error occurred prerendering page "([^"]+)"/);
  if (prerender) {
    return {
      category: 'build_prerender',
      title: `Next.js could not prerender ${prerender[1]}`,
      description:
        `The build rendered ${prerender[1]} ahead of time and the page threw. Anything that page touches has to work during the build, not only once the app is running.`,
      suggestion:
        'Look just above this line in the log for the actual error. If the page needs a database, an API or a secret that only exists at runtime, mark it dynamic with `export const dynamic = "force-dynamic"` so it renders per request instead.',
    };
  }

  // npm ci refuses to install when package-lock.json is out of sync with
  // package.json - extremely common in npm workspaces monorepos where a
  // nested workspace's own lockfile isn't updated by a root-level `npm install`.
  if (logText.includes('npm error code EUSAGE') && logText.includes('can only install packages when your package.json and package-lock.json')) {
    const missing = Array.from(logText.matchAll(/Missing: ([^\s]+) from lock file/g)).map((m) => m[1]);
    const packageList = missing.length ? missing.slice(0, 8).join(', ') : 'one or more dependencies';
    return {
      category: 'lockfile_mismatch',
      title: 'package-lock.json is out of sync',
      description: `npm ci refused to install because package-lock.json doesn't match package.json — missing: ${packageList}.`,
      suggestion:
        'Run `npm install` in the exact directory that contains this Dockerfile (not the repo root, if this is an npm workspaces monorepo — root installs do not update a nested workspace\'s own lockfile), then commit the updated package-lock.json and redeploy.',
    };
  }

  // The app pins a Node version that is not the one we build with. yarn
  // enforces package.json's engines field and refuses outright, so the build
  // dies before a single dependency is installed. Common on older projects:
  // the field was written years ago and never revisited.
  const engine = logText.match(
    /The engine "node" is incompatible with this module\.\s*Expected version "([^"]+)"\.\s*Got "([^"]+)"/
  );
  if (engine) {
    const [, wanted, got] = engine;
    return {
      category: 'node_engine_mismatch',
      title: `This app asks for Node ${wanted}`,
      description: `package.json declares engines.node as "${wanted}", and Symplax builds with Node ${got}. Yarn checks that field and stops before installing anything.`,
      suggestion:
        `Either widen the engines field in package.json (for example "node": ">=${wanted.replace(/[^0-9].*$/, '')}") and redeploy, or add your own Dockerfile to the repo pinning the exact Node version you want. A Dockerfile always wins over auto-detection.`,
    };
  }

  // --frozen-lockfile is the yarn equivalent of the npm case above.
  if (
    logText.includes('--frozen-lockfile') &&
    /lockfile needs to be updated|Your lockfile needs to be updated/i.test(logText)
  ) {
    return {
      category: 'frozen_lockfile',
      title: 'yarn.lock is out of date',
      description:
        'yarn refused to install because yarn.lock does not match package.json.',
      suggestion:
        'Run `yarn install` locally in the folder this app builds from, commit the updated yarn.lock, and redeploy.',
    };
  }

  // A build or start script named in the generated Dockerfile that the repo
  // does not actually define.
  const missingScript = logText.match(/npm error Missing script: "([^"]+)"/);
  if (missingScript) {
    return {
      category: 'missing_script',
      title: `No "${missingScript[1]}" script in package.json`,
      description: `The build ran npm run ${missingScript[1]}, but package.json has no script by that name.`,
      suggestion: `Add a "${missingScript[1]}" entry to the scripts block in package.json, or set a custom build command for this app in Settings.`,
    };
  }

  // The builder ran out of memory. Reads as a random crash otherwise, usually
  // "Killed" with no explanation at all.
  if (
    /JavaScript heap out of memory|FATAL ERROR: .*Allocation failed/i.test(logText) ||
    (logText.includes('signal: killed') && /webpack|vite|tsc|next build/i.test(logText))
  ) {
    return {
      category: 'build_oom',
      title: 'The build ran out of memory',
      description:
        'The bundler was killed partway through for using more memory than the build machine allows.',
      suggestion:
        'Raise the limit for the build step, commonly with NODE_OPTIONS=--max-old-space-size=4096 as a build environment variable, or reduce what the build does in one pass.',
    };
  }
  return null;
}
