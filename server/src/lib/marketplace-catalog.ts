/**
 * The one-click app catalog.
 *
 * Static config rather than database rows, same reasoning as vps-tiers.ts: an
 * entry is a deployment recipe that has to be reviewed and tested before it
 * ships, not user data. Adding an app is a code change on purpose.
 *
 * A marketplace install reuses the entire existing deploy path from the image
 * onwards - pull, shadow container, health check, swap, nginx, SSL, volumes,
 * rollback - via DeploymentService.triggerImageDeployment. The only thing it
 * skips is the builder, because the image already exists.
 */

import { INTERNAL_PORTS } from './db-engines';

export interface MarketplaceApp {
  key: string;
  name: string;
  tagline: string;
  category: 'automation' | 'monitoring' | 'cms' | 'analytics' | 'developer' | 'security';

  /**
   * Fully qualified, always. The agent derives the registry from the first path
   * segment of the image URI, so a bare `louislam/uptime-kuma` would parse
   * `louislam` as the registry. It happens to be harmless today (anything that
   * isn't an ECR host skips authentication) but it makes the logs lie.
   */
  image: string;

  /**
   * Pinned to a major version, never `latest`. Two reasons: an install today
   * and an install next month should produce the same thing, and "update
   * available" has to mean a deliberate catalog bump rather than whatever
   * upstream happened to push overnight.
   */
  tag: string;

  /**
   * The port the container actually listens on. Authoritative for marketplace
   * installs - there is no Dockerfile for the builder to read EXPOSE from, and
   * these images listen on a fixed port they do not read from the environment.
   * Never expose this as a PORT env var: see triggerImageDeployment.
   */
  port: number;

  /** Container paths to persist. The agent maps each to a named Docker volume. */
  volumes: string[];

  /** Static env, applied as-is. */
  env?: Record<string, string>;

  /**
   * Env whose value depends on the app's own final URL, which is not knowable
   * until a subdomain has been assigned. `{{domain}}` becomes the bare hostname
   * and `{{url}}` the full https origin.
   *
   * This is why the install route assigns the domain before it materialises env
   * rather than leaving it to prepareExecution: n8n builds webhook URLs from
   * N8N_HOST and WEBHOOK_URL, and getting them wrong produces webhooks that
   * point at the wrong host, which is not obvious until someone tries to use
   * one.
   */
  envFromDomain?: Record<string, string>;

  /**
   * Env keys to fill with a generated secret at install time. Used for
   * encryption keys an app expects to be stable for its whole life - losing one
   * can make existing data unreadable, so they are generated once and never
   * regenerated on redeploy.
   */
  generatedSecrets?: string[];

  /**
   * When set, a managed database is provisioned first and its credentials are
   * injected via dbEnvMapping. Null means the app is self-contained (SQLite or
   * a file store on a volume). The catalog starts with self-contained apps on
   * purpose, so the no-build path could be proven without DB provisioning in
   * the same change.
   */
  requiresDatabase?: 'mysql' | 'postgres' | null;

  /** Maps our credential fields onto the env var names this image expects. */
  dbEnvMapping?: Partial<Record<'host' | 'port' | 'name' | 'user' | 'password', string>>;

  /**
   * This app sends email, so the user's saved SMTP credentials are injected at
   * install via mailEnvMapping.
   *
   * Never blocks an install. An app with no mail configured still runs, it just
   * cannot send - Ghost serves the whole blog and only fails at member signups
   * and password resets - so gating a deploy on credentials the user may not
   * have yet would trade a partial app for no app.
   */
  requiresMail?: boolean;

  /**
   * Maps our SMTP fields onto the env var names this image expects. Same shape
   * and same reason as dbEnvMapping: every app wants the same seven facts under
   * a different set of names, and the user should type none of them.
   *
   * `transport` and `secure` take literal values rather than credential fields -
   * Ghost needs mail__transport=SMTP before it will read any of the rest.
   */
  mailEnvMapping?: Partial<
    Record<
      'transport' | 'from' | 'fromName' | 'host' | 'port' | 'secure' | 'user' | 'password',
      string
    >
  >;

  healthCheckPath: string;
  healthCheckStatus: number;

  /**
   * Container memory limit this app needs, in MB.
   *
   * The agent gives every container a quarter of the box by default, which is a
   * reasonable rule and wrong for some apps. Metabase is the case that proved
   * it: a JVM sitting near 1GB, which on a 3814MB server got a 953MB limit and
   * ran at 97% of it - one spike from being OOM-killed, with the dashboard
   * emailing a memory alert about an app that had only just started.
   *
   * The agent clamps a request to half the box, so this cannot be used to starve
   * everything else on a shared server.
   */
  containerMemoryMb?: number;

  /**
   * Smallest server this app can honestly run on, in MB of total RAM.
   *
   * The roadmap called this a "tier gate" and it is not theoretical: Metabase is
   * a JVM that sits at about 1GB even with the heap capped at 512m, and the test
   * server it would have gone on has 1971MB while already running Ghost, MySQL,
   * Uptime Kuma and Meilisearch. Installing it there would have killed something
   * else on the box, and the user would reasonably have blamed Symplax.
   *
   * Checked against Server.memoryMb, which the agent reports. Skipped when that
   * is null rather than guessing - refusing an install over a number we do not
   * have would be worse than letting someone try.
   */
  minMemoryMb?: number;

  /**
   * How long to wait for this app to report healthy on deploy. Omit for the
   * agent's 60s default; set it for anything that runs database migrations on
   * first boot, where 60s is not the app being broken, it is the app working.
   */
  bootTimeoutSeconds?: number;

  /**
   * Apps that mint their own API keys, and where to read them from.
   *
   * Meilisearch is the case: it derives a whole key hierarchy from the master
   * key we generate, and the keys a developer actually needs - a public search
   * key and a secret admin key - exist only inside the running instance. Without
   * this the install ends with a master key in the Variables tab and a curl
   * command to work out, which is not "here are your credentials".
   *
   * The response shape assumed is Meilisearch's, `{ results: [{ name, key,
   * actions }] }`, and this is deliberately not a general-purpose extractor.
   * One app needs it today; inventing a config language for a second,
   * hypothetical shape would be guessing at requirements. Generalise when
   * something real disagrees.
   */
  apiKeys?: {
    /** Path listing the app's keys, relative to its root. */
    path: string;
    /** Env var whose value authenticates the request, sent as a Bearer token. */
    authEnv: string;
  };

  /**
   * Where the app's own admin area lives, if it has one at a path rather than at
   * the root. Surfaced after install so the user is not left guessing: Ghost's
   * editor is at /ghost/, while Uptime Kuma sets its admin up at the root.
   */
  adminPath?: string;

  docsUrl?: string;
}

/**
 * Agent 2.1.18 is the first version that skips `docker login` for non-ECR
 * registries. Anything older tries to authenticate against Docker Hub as if it
 * were ECR and raises before the pull, so an install on an older agent fails
 * with a misleading auth error rather than anything actionable. The install
 * route refuses up front instead.
 */
export const MIN_AGENT_VERSION = '2.1.18';

/**
 * Floor for deploying an image the user named themselves.
 *
 * Higher than the marketplace's because that flow needs something the catalog
 * never did: a health check that stops after confirming the port is open.
 * 2.1.29 is the first agent where `expected_status=None` means TCP-only. An
 * older agent ignores the null and falls back to expecting 200 on /, which
 * would fail every image that answers anything else, so the route refuses up
 * front rather than letting a healthy container be declared dead.
 */
export const MIN_AGENT_VERSION_IMAGE_DEPLOY = '2.1.29';

export const MARKETPLACE_APPS: MarketplaceApp[] = [
  {
    key: 'uptime-kuma',
    name: 'Uptime Kuma',
    tagline: 'Self-hosted uptime monitoring with status pages and alerts.',
    category: 'monitoring',
    image: 'docker.io/louislam/uptime-kuma',
    tag: '1',
    // Uptime Kuma hardcodes 3001 and ignores PORT.
    port: 3001,
    // Everything lives here, including its SQLite database - so this single
    // volume is the whole backup surface.
    volumes: ['/app/data'],
    requiresDatabase: null,
    // 302, not 200: a fresh install redirects / to its setup page, and once set
    // up it redirects to /dashboard. Verified on a real install, which logged
    // "last status: 302". Marketplace deploys are checked strictly now, so a
    // declared 200 here would fail an app that is working perfectly.
    //
    // Uptime Kuma also creates its own admin account on first visit, so there
    // is nothing to generate here; apps that take credentials via env (Ghost,
    // WordPress) use generatedSecrets instead.
    healthCheckPath: '/',
    healthCheckStatus: 302,
    docsUrl: 'https://github.com/louislam/uptime-kuma',
  },
  {
    key: 'n8n',
    name: 'n8n',
    tagline: 'Workflow automation with hundreds of integrations, self-hosted.',
    category: 'automation',
    image: 'docker.io/n8nio/n8n',
    tag: '1',
    // n8n reads N8N_PORT, not PORT, and 5678 is its default. Set explicitly so
    // the container and the catalog cannot disagree.
    port: 5678,
    // Holds the SQLite database, credentials and workflow data. n8n can use
    // Postgres instead, but SQLite on a volume keeps the first automation entry
    // to a single container.
    volumes: ['/home/node/.n8n'],
    env: {
      N8N_PORT: '5678',
      // Behind nginx and Cloudflare, so n8n must build its own links as https.
      // Without this it advertises http:// URLs and OAuth callbacks to
      // third-party services fail.
      N8N_PROTOCOL: 'https',
      // n8n asks for these in its own startup output. Setting them keeps a
      // fresh install off the deprecation path rather than leaving a warning
      // block in every deploy log.
      DB_SQLITE_POOL_SIZE: '5',
      N8N_RUNNERS_ENABLED: 'true',
      // Stops Code nodes reading the container's environment. n8n warns the
      // default flips to true in a future version, and on a managed install it
      // should be true regardless: the container's env holds
      // N8N_ENCRYPTION_KEY, which decrypts every credential the user has saved.
      N8N_BLOCK_ENV_ACCESS_IN_NODE: 'true',
      // n8n sits behind our nginx, which sets X-Forwarded-For. Without this its
      // Express instance does not trust the proxy, so express-rate-limit cannot
      // identify callers and logs ERR_ERL_UNEXPECTED_X_FORWARDED_FOR on every
      // request - meaning its login rate limiting was keyed on nginx rather
      // than on the actual client. One hop: nginx.
      N8N_PROXY_HOPS: '1',
      // Makes n8n chmod its own settings file to 0600 instead of warning that
      // 0644 is too wide. That file holds N8N_ENCRYPTION_KEY, so on a shared
      // host it should not be world-readable.
      N8N_ENFORCE_SETTINGS_FILE_PERMISSIONS: 'true',
      // The last deprecation n8n asks for on boot. Bare repositories in the Git
      // node are being removed for security reasons and we do not use them.
      N8N_GIT_NODE_DISABLE_BARE_REPOS: 'true',
    },
    envFromDomain: {
      N8N_HOST: '{{domain}}',
      WEBHOOK_URL: '{{url}}',
      N8N_EDITOR_BASE_URL: '{{url}}',
    },
    // Encrypts stored third-party credentials. Generated once and never
    // rotated: changing it makes every saved credential undecryptable, so a
    // redeploy must reuse the existing value.
    generatedSecrets: ['N8N_ENCRYPTION_KEY'],
    requiresDatabase: null,
    // /healthz, not '/'. Verified the hard way: n8n logged "n8n ready on ::,
    // port 5678" and still answered 404 on '/' when probed by container IP,
    // which is a known n8n behaviour behind a proxy. /healthz is the endpoint
    // n8n's own docker-compose examples probe.
    //
    // Note this also opts out of the agent's smart health resolution, which
    // only relaxes to "any 200-399" when the path is '/' and the expected
    // status is 200. That is the point: a strict 200 on a real readiness
    // endpoint is a better signal than a tolerant check on a path that lies.
    healthCheckPath: '/healthz',
    healthCheckStatus: 200,
    // ~48 migrations on a fresh volume. Measured at over four minutes on a
    // loaded server, and it was being rolled back at 6 seconds.
    bootTimeoutSeconds: 420,
    docsUrl: 'https://docs.n8n.io/hosting/',
  },
  {
    key: 'ghost',
    name: 'Ghost',
    tagline: 'Publishing platform for blogs, newsletters and paid memberships.',
    category: 'cms',
    image: 'docker.io/library/ghost',
    tag: '5',
    port: 2368,
    // Themes, images and uploads. Ghost keeps its content here; the posts
    // themselves live in MySQL, so a full restore needs both this volume and a
    // database backup.
    volumes: ['/var/lib/ghost/content'],
    env: {
      NODE_ENV: 'production',
      // Ghost reads config from double-underscore env keys, so this maps onto
      // its `database.client` setting.
      database__client: 'mysql',
    },
    // Lowercase `url` is correct: it maps to Ghost's own `url` config key, and
    // getting it wrong makes Ghost emit links and canonical URLs for the wrong
    // host.
    envFromDomain: { url: '{{url}}' },
    requiresDatabase: 'mysql',
    dbEnvMapping: {
      host: 'database__connection__host',
      port: 'database__connection__port',
      name: 'database__connection__database',
      user: 'database__connection__user',
      password: 'database__connection__password',
    },
    // Ghost sends member signup confirmations, password resets and
    // newsletters, and does none of it without SMTP. Its own log says so on
    // every boot: "Missing mail.from config, falling back to a generated email
    // address". Seven keys, which is exactly why nobody should be typing them.
    requiresMail: true,
    mailEnvMapping: {
      transport: 'mail__transport',
      from: 'mail__from',
      host: 'mail__options__host',
      port: 'mail__options__port',
      secure: 'mail__options__secure',
      user: 'mail__options__auth__user',
      password: 'mail__options__auth__pass',
    },
    healthCheckPath: '/',
    // 301, not 200, and measured rather than assumed.
    //
    // `url` above is Ghost's canonical address, and Ghost redirects anything
    // that does not match it. The health check probes the container directly by
    // IP over plain HTTP, which never matches, so a fully booted and perfectly
    // healthy Ghost answers `/` with a 301 to https://<domain>/ - every time,
    // by design.
    //
    // Declaring 200 therefore failed every Ghost deploy once checks became
    // strict. It went unnoticed before that because the loose check accepted
    // anything in the 200-399 range, so the redirect passed by accident.
    //
    // The 301 is a genuine readiness signal, not a workaround: Ghost 503s until
    // its URL service is up, and the redirect is the URL service answering.
    // Same shape as Uptime Kuma's 302, and the same lesson - an app configured
    // with a canonical URL will redirect when probed by container IP.
    healthCheckStatus: 301,
    // Ghost serves its own 503 maintenance page while it migrates on first
    // boot - measured at about two minutes. With strict checking that 503 no
    // longer counts as healthy, so it needs the room to finish.
    bootTimeoutSeconds: 300,
    adminPath: '/ghost/',
    docsUrl: 'https://ghost.org/docs/install/docker/',
  },
  {
    key: 'meilisearch',
    name: 'Meilisearch',
    tagline: 'Fast, typo-tolerant search for your own apps.',
    category: 'developer',
    image: 'docker.io/getmeili/meilisearch',
    tag: 'v1',
    port: 7700,
    // Indexes and the key store both live here. Losing it means re-indexing
    // everything AND every API key a customer embedded in their apps becoming
    // invalid, since the derived keys are stored rather than recomputed.
    volumes: ['/meili_data'],
    env: {
      // Without this, Meilisearch runs with authentication disabled behind a
      // development banner - it would serve an unauthenticated admin API on a
      // public domain.
      MEILI_ENV: 'production',
      // Off by default here, on by default in the image. Someone choosing
      // self-hosted search over Algolia is partly choosing not to send their
      // usage anywhere, so leaving "Anonymous telemetry: Enabled" in the boot
      // log quietly contradicts the reason they picked it.
      MEILI_NO_ANALYTICS: 'true',
    },
    // Meilisearch derives its whole key hierarchy from this one value, the same
    // shape Algolia uses: a search key that is safe in frontend code and an
    // admin key for indexing. Confirmed against a real container - a fresh
    // instance creates Default Search, Default Admin, Default Read-Only Admin
    // and Default Chat keys from it.
    //
    // Which makes the never-regenerate rule in marketplace-sync.service.ts
    // load-bearing here. Rotating this does not merely lock the customer out of
    // their own instance, it invalidates every key already deployed in their
    // applications.
    generatedSecrets: ['MEILI_MASTER_KEY'],
    // A purpose-built endpoint answering 200 {"status":"available"} with no
    // auth - measured against a real container rather than assumed, which is
    // the habit Ghost's 301 taught. Deliberately not '/': that serves the
    // bundled search-preview UI, and a health check aimed at a UI is checking
    // the wrong thing even when the status happens to match.
    apiKeys: { path: '/keys', authEnv: 'MEILI_MASTER_KEY' },
    healthCheckPath: '/health',
    healthCheckStatus: 200,
    // No bootTimeoutSeconds: it starts in about a second and idles near 12MB,
    // both measured. Nothing migrates on first run, so the agent's default
    // budget is already generous.
    docsUrl: 'https://www.meilisearch.com/docs',
  },
  {
    key: 'metabase',
    name: 'Metabase',
    tagline: 'Dashboards and SQL over your own databases.',
    category: 'analytics',
    image: 'docker.io/metabase/metabase',
    // A floating patch tag inside one minor, not `latest`. `latest` walks across
    // minors on its own, and a pinned patch never gets a fix. This is the same
    // trade as ghost:5 - we move the minor deliberately and marketplaceVersion
    // records which one an install is on.
    tag: 'v0.63.x',
    port: 3000,
    // Nothing on disk worth keeping. All of Metabase's state - questions,
    // dashboards, users, permissions - lives in the Postgres below, so the
    // Backups tab correctly hides itself and the database is the thing to back
    // up. The image also has /plugins, but that only caches JDBC drivers it can
    // re-download.
    volumes: [],
    requiresDatabase: 'postgres',
    dbEnvMapping: {
      host: 'MB_DB_HOST',
      port: 'MB_DB_PORT',
      name: 'MB_DB_DBNAME',
      user: 'MB_DB_USER',
      password: 'MB_DB_PASS',
    },
    env: {
      MB_DB_TYPE: 'postgres',
      // Capped on purpose. An uncapped JVM sizes its heap from host RAM, so on a
      // shared box it will happily grow until it starves the customer's other
      // containers. 512m was measured booting cleanly in 55s against a real
      // Postgres, at about 1GB total for the container.
      JAVA_OPTS: '-Xmx512m',
    },
    // Measured at ~1GB resident with the heap cap above, so 1.5GB gives real
    // headroom rather than the 953MB a quarter-of-box default handed it on a
    // 3814MB server - which it promptly filled to 97%.
    containerMemoryMb: 1536,
    // Total server RAM, and it has to be more than double the container limit:
    // giving Metabase 1.5GB of a 2GB box would leave nothing for the OS, its
    // Postgres, or anything else the customer is running. The first version of
    // this said 2048 and let a server through that could not actually host it,
    // because it compared against total RAM while the thing that matters is the
    // per-container slice.
    minMemoryMb: 3072,
    // Purpose-built and unauthenticated: 200 {"status":"ok"}, confirmed against
    // a running container. `/` also returns 200 here rather than redirecting,
    // but /api/health is the endpoint that means "ready" rather than "a page
    // rendered".
    healthCheckPath: '/api/health',
    healthCheckStatus: 200,
    // 51s on H2 and 55s against Postgres, both measured on a box already under
    // load. 300 leaves room for a slower server and the schema migration a
    // first boot runs - it created 176 tables.
    bootTimeoutSeconds: 300,
    docsUrl: 'https://www.metabase.com/docs/latest/',
  },
  {
    key: 'vaultwarden',
    name: 'Vaultwarden',
    tagline: 'Your own password manager, compatible with Bitwarden apps.',
    category: 'security',
    image: 'docker.io/vaultwarden/server',
    // `latest`, and unusually so. This project publishes only exact patches
    // (1.37.2) and `latest` - there is no floating minor like ghost:5 to sit on.
    // For a password vault, never receiving a security fix is the worse of the
    // two risks, and update detection now tells the customer when a new build
    // exists so they can take it deliberately, with a backup first.
    tag: 'latest',
    port: 80,
    // Not optional, and the container enforces it: without a mounted volume
    // Vaultwarden refuses to boot at all, printing "It looks like you did not
    // configure a persistent volume! This will result in permanent data loss".
    // Confirmed by probing it - the container exited 1. Holds db.sqlite3 and
    // rsa_key.pem, which signs every session token.
    volumes: ['/data'],
    env: {
      // The default is `true`, and it is not theoretical: probing a stock
      // container, a stranger POSTing to /identity/accounts/register got HTTP
      // 200 and an account. On a guessable public subdomain that is an open
      // registration form on a password server. With this set the same request
      // returns 400.
      //
      // The owner creates their own account through /admin using the token
      // below, or flips this to `true` in the Variables tab just long enough to
      // register and then back.
      SIGNUPS_ALLOWED: 'false',
    },
    // Needed for invitations, WebAuthn and the links Vaultwarden emits. Wrong or
    // missing, those quietly point at the wrong host.
    envFromDomain: { DOMAIN: '{{url}}' },
    // Gates /admin, which is how the owner creates the first account when
    // signups are closed. Vaultwarden prefers an Argon2 hash and logs a NOTICE
    // about plain text; a generated 24-byte random value stored encrypted is a
    // reasonable trade, and hashing it would mean the customer could never read
    // it back out of the Variables tab.
    generatedSecrets: ['ADMIN_TOKEN'],
    // Purpose-built: 200 with a timestamp body, no auth. Measured healthy in
    // one second, at under 7MB of memory - the smallest thing in this catalog by
    // a wide margin.
    healthCheckPath: '/alive',
    healthCheckStatus: 200,
    adminPath: '/admin',
    // Deliberately no requiresMail yet. Vaultwarden wants SMTP_SECURITY to be
    // 'starttls' | 'force_tls' | 'off', and resolveMailEnv currently writes the
    // secure field as 'true'/'false'. Wiring it up properly means letting a
    // mapping declare literal values per option, which is a change to the mail
    // layer rather than a line in this entry. Without it, invitations and
    // password hints do not send; everything else works.
    docsUrl: 'https://github.com/dani-garcia/vaultwarden/wiki',
  },
];

/** Our engine keys for the values requiresDatabase can take. */
export const DB_ENGINE_FOR: Record<'mysql' | 'postgres', string> = {
  mysql: 'MYSQL',
  postgres: 'POSTGRES',
};

/**
 * Map a provisioned database's credentials onto the env var names this image
 * expects. Only the keys the entry actually declares are set, so an image that
 * takes a single connection URL instead of separate parts is a matter of adding
 * a mapping rather than special-casing here.
 *
 * The port comes from INTERNAL_PORTS, not the database's published port: the app
 * and the database share symplax_net and talk container-to-container, where the
 * internal port applies.
 */
export function resolveDbEnv(
  app: MarketplaceApp,
  creds: { host: string; databaseName: string; username: string; password: string }
): Record<string, string> {
  const engine = DB_ENGINE_FOR[app.requiresDatabase as 'mysql' | 'postgres'];
  const map = app.dbEnvMapping ?? {};
  const out: Record<string, string> = {};
  if (map.host) out[map.host] = creds.host;
  if (map.port) out[map.port] = String(INTERNAL_PORTS[engine] ?? '');
  if (map.name) out[map.name] = creds.databaseName;
  if (map.user) out[map.user] = creds.username;
  if (map.password) out[map.password] = creds.password;
  return out;
}

/**
 * Turn a user's saved SMTP credentials into this app's env vars.
 *
 * Deliberately a near-copy of resolveDbEnv above: an entry declares the names it
 * wants, the platform supplies the values, and the customer types nothing. The
 * only structural difference is `transport` and `secure`, which carry literal
 * values rather than credential fields.
 *
 * Returns {} when the entry declares no mapping, so an app that does not send
 * mail is unaffected and no caller needs to check first.
 */
export function resolveMailEnv(
  app: MarketplaceApp,
  creds: {
    host: string;
    port: number;
    secure: boolean;
    username: string;
    password: string;
    fromEmail: string;
    fromName?: string | null;
  }
): Record<string, string> {
  const map = app.mailEnvMapping ?? {};
  const out: Record<string, string> = {};
  if (map.transport) out[map.transport] = 'SMTP';
  if (map.from) out[map.from] = creds.fromEmail;
  // Only when there is one, otherwise the app would advertise an empty display
  // name rather than falling back to its own default.
  if (map.fromName && creds.fromName) out[map.fromName] = creds.fromName;
  if (map.host) out[map.host] = creds.host;
  if (map.port) out[map.port] = String(creds.port);
  if (map.secure) out[map.secure] = creds.secure ? 'true' : 'false';
  if (map.user) out[map.user] = creds.username;
  if (map.password) out[map.password] = creds.password;
  return out;
}

/**
 * Every env var name this entry's mail mapping owns.
 *
 * Used two ways: to mark them read-only in the Variables tab, and to know which
 * keys reconciliation is allowed to overwrite. Unlike the rest of an app's env,
 * these are Symplax-managed rather than user-authored - if a customer rotates
 * their SMTP password, every app has to pick up the new one, and the usual
 * "never overwrite an existing value" rule would leave them all sending through
 * dead credentials with no error anywhere.
 */
export function mailEnvKeys(app: MarketplaceApp): string[] {
  return Object.values(app.mailEnvMapping ?? {}).filter((v): v is string => Boolean(v));
}

/**
 * Resolve an entry's envFromDomain against a real domain.
 */
export function resolveDomainEnv(app: MarketplaceApp, domain: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, template] of Object.entries(app.envFromDomain ?? {})) {
    out[key] = template
      .replace(/\{\{domain\}\}/g, domain)
      .replace(/\{\{url\}\}/g, `https://${domain}`);
  }
  return out;
}

export function getMarketplaceApp(key: string): MarketplaceApp | undefined {
  return MARKETPLACE_APPS.find((a) => a.key === key);
}

/** Full image reference as handed to the agent, e.g. `docker.io/x/y:1`. */
export function imageRef(app: MarketplaceApp): string {
  return `${app.image}:${app.tag}`;
}

/**
 * Numeric dotted-version compare, enough for agent versions like `2.1.18`.
 * Returns true when `version` is at least `minimum`. A missing or unparseable
 * version is treated as too old - a server that has never reported one has not
 * checked in for a long time, and guessing in its favour just moves the failure
 * to a confusing place.
 */
export function meetsMinimumVersion(version: string | null | undefined, minimum: string): boolean {
  if (!version) return false;
  const parse = (v: string) => v.trim().split('.').map((n) => Number.parseInt(n, 10));
  const a = parse(version);
  const b = parse(minimum);
  if (a.some(Number.isNaN)) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return true;
}
