import { Octokit } from '@octokit/rest';
import { prisma } from '../lib/prisma';
import { normalizeRootPath } from '../lib/root-path';
import { isRunnableNodePackage } from '../lib/deployable';
import { cacheGet, cacheSet } from '../lib/cache';
import { githubConfig } from '../lib/github-config';

/** A folder holding a compose file, with whatever language sits beside it. */
export interface ComposeFolder {
  path: string;
  /** Matches detectFramework's vocabulary, or null when nothing is recognisable. */
  language: string | null;
}

/**
 * The language a folder holds, from its file names alone.
 *
 * A deliberately cheaper cousin of detectFramework: no network, no package.json
 * parsing, so it cannot tell Next from plain Node. That is the right trade for
 * an icon on a chip, where the alternative is a request per folder before the
 * user has chosen anything. The real detection still runs once a folder is
 * picked, and it is the one that decides what gets stored.
 *
 * Same precedence as detectFramework, including index.html ranking above
 * Dockerfile, so a static site with a Dockerfile shows as static in both places.
 */
function languageFromFileNames(files: Set<string> | undefined): string | null {
  if (!files) return null;
  if (files.has('artisan') && files.has('composer.json')) return 'laravel';
  if (files.has('package.json')) return 'nodejs';
  if (files.has('requirements.txt') || files.has('pyproject.toml')) return 'python';
  if (files.has('go.mod')) return 'go';
  if (files.has('composer.json')) return 'laravel';
  if (files.has('Gemfile')) return 'ruby';
  if (files.has('Cargo.toml')) return 'rust';
  if (files.has('pom.xml') || files.has('build.gradle')) return 'java';
  if (files.has('index.html')) return 'html';
  if (files.has('Dockerfile')) return 'docker';
  return null;
}

export class GitHubService {
  // Read at the time of use: a self-hosted install can set these from the dashboard.
  private static get clientId() { return githubConfig().clientId; }
  private static get clientSecret() { return githubConfig().clientSecret; }

  /** Get GitHub OAuth URL */
  static getAuthUrl(state: string) {
    if (!this.clientId) throw new Error('GITHUB_CLIENT_ID is not configured');
    const params = new URLSearchParams({
      client_id: this.clientId,
      // Identity only, deliberately no `repo` scope - this is the classic
      // OAuth flow's whole reason for existing after the GitHub App
      // integration shipped: sign-in/profile linking, nothing more. Asking
      // for full account-wide repo access just to sign in was the exact
      // complaint that motivated building the App (installation-based,
      // user-picked repos) as the real repo-access mechanism - see
      // GitHubAppService. user:email is read-only access to the user's email
      // addresses, all we actually use (see getAuthenticated/
      // listEmailsForAuthenticatedUser in github.routes.ts). The bare `user`
      // scope would grant full read/write access to profile data and
      // followers, which nothing in this codebase needs.
      scope: 'user:email',
      state: state,
    });
    return `https://github.com/login/oauth/authorize?${params.toString()}`;
  }

  /** Exchange code for access token */
  static async exchangeCodeForToken(code: string): Promise<{ access_token: string }> {
    if (!this.clientId || !this.clientSecret) {
      throw new Error('GitHub OAuth credentials are not configured');
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000); // 10s timeout

    try {
      const response = await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          client_id: this.clientId,
          client_secret: this.clientSecret,
          code,
        }),
        signal: controller.signal,
      });

      const data = (await response.json()) as any;
      if (data.error) {
         throw new Error(data.error_description || data.error);
      }
      return data;
    } catch (err: any) {
      if (err.name === 'AbortError') {
        throw new Error('GitHub token exchange timed out after 10 seconds');
      }
      throw err;
    } finally {
      clearTimeout(timeout);
    }
  }

/** List user repositories */
  static async getUserRepos(accessToken: string) {
    const octokit = new Octokit({ auth: accessToken });
    const { data, headers } = await octokit.rest.repos.listForAuthenticatedUser({
      sort: 'updated',
      per_page: 50,
    });

    // This endpoint returns 200 OK even when the token only has user:email
    // scope - it just silently omits private repos, so a thrown-error check
    // alone never catches a token connected via the old under-scoped /login
    // flow. GitHub echoes the token's actual granted scopes in this header;
    // check it directly rather than relying on the response shape.
    const grantedScopes = (headers['x-oauth-scopes'] || '').split(',').map((s) => s.trim());
    if (!grantedScopes.includes('repo')) {
      const err: any = new Error('GitHub token is missing repo scope — private repos are not visible');
      err.code = 'GITHUB_SCOPE_REQUIRED';
      throw err;
    }

    return data;
  }

  /** List repo branches */
  static async getRepoBranches(accessToken: string, owner: string, repo: string) {
    const octokit = new Octokit({ auth: accessToken });
    const { data } = await octokit.rest.repos.listBranches({
      owner,
      repo,
      per_page: 100,
    });
    return data;
  }

  /** Get latest commit info */
  static async getBranchLastCommit(
    accessToken: string | undefined,
    owner: string,
    repo: string,
    branch: string
  ): Promise<{ sha: string; message: string }> {
    const octokit = new Octokit(accessToken ? { auth: accessToken } : undefined);
    const { data } = await octokit.rest.repos.getBranch({
      owner,
      repo,
      branch,
    });
    const rawMessage = (data.commit as any).commit?.message || '';
    // Keep only commit subject
    const message = rawMessage.split('\n')[0].trim();
    return { sha: data.commit.sha, message };
  }

  /**
   * The repo's default branch name. Throws if the repo cannot be reached or read
   * (no access, bad token, network), which the caller uses to tell "this branch is
   * genuinely missing from a repo we can see" from "we could not check".
   */
  static async getRepoDefaultBranch(
    accessToken: string | undefined,
    owner: string,
    repo: string
  ): Promise<string> {
    const octokit = new Octokit(accessToken ? { auth: accessToken } : undefined);
    const { data } = await octokit.rest.repos.get({ owner, repo });
    return data.default_branch;
  }

  /** List repo contents */
  static async getRepoContents(
    accessToken: string,
    owner: string,
    repo: string,
    path: string = ''
  ) {
    const octokit = new Octokit({ auth: accessToken });
    const { data } = await octokit.rest.repos.getContent({
      owner,
      repo,
      path,
    });
    return data;
  }

  /**
   * Detect backend folders.
   *
   * `branchName` is the branch being deployed. Without it the repository's
   * default branch is scanned, which is wrong the moment someone picks another
   * branch: a folder that only exists there was never offered, and one that was
   * deleted there still was.
   */
  static async detectBackendFolders(accessToken: string, owner: string, repo: string, branchName?: string) {
    const octokit = new Octokit({ auth: accessToken });

    const backendIndicators = [
      'package.json',
      'requirements.txt',
      'pyproject.toml',
      'setup.py',
      'manage.py',
      'go.mod',
      'composer.json',
      'artisan',
      'Gemfile',
      'nixpacks.toml',
      'index.html',
      'Cargo.toml',
      'pom.xml',
      'build.gradle',
      'build.gradle.kts',
      'Dockerfile',
    ];

    // Skip noise / vendored dirs that also contain manifests but aren't apps.
    const NOISE = new Set(['node_modules', 'vendor', 'dist', 'build', '.next', 'target', '__pycache__', '.venv', 'coverage', '.git']);

    // Classify a folder from the files directly inside it (no extra API calls).
    const classify = (names: string[]): { language: string | null; hasDockerfile: boolean } => {
      const has = (n: string) => names.includes(n);
      const hasDockerfile = has('Dockerfile');
      let language: string | null = null;
      // Laravel first: almost every Laravel app has a package.json too, for Vite,
      // and was shown as Node. Same order as languageFromFileNames.
      if (has('artisan') && has('composer.json')) language = 'Laravel';
      else if (has('package.json')) language = 'Node';
      else if (has('requirements.txt') || has('pyproject.toml') || has('manage.py') || has('setup.py')) language = 'Python';
      else if (has('go.mod')) language = 'Go';
      else if (has('Gemfile')) language = 'Ruby';
      else if (has('composer.json') || has('artisan')) language = 'PHP';
      else if (has('Cargo.toml')) language = 'Rust';
      else if (has('pom.xml') || has('build.gradle') || has('build.gradle.kts')) language = 'Java';
      else if (has('index.html')) language = 'Static';
      else if (hasDockerfile) language = 'Docker';
      return { language, hasDockerfile };
    };

    try {
      // One recursive tree call finds EVERY deployable folder at any depth,
      // instead of a shallow, capped-at-10 per-directory scan.
      const branch = branchName || (await octokit.rest.repos.get({ owner, repo })).data.default_branch;
      const { data: branchInfo } = await octokit.rest.repos.getBranch({ owner, repo, branch });
      const treeSha = branchInfo.commit.commit.tree.sha;
      const { data: treeResp } = await octokit.rest.git.getTree({
        owner, repo, tree_sha: treeSha, recursive: 'true',
      });

      // Map each directory -> the file names directly inside it.
      const filesByDir = new Map<string, string[]>();
      for (const entry of treeResp.tree) {
        if (entry.type !== 'blob' || !entry.path) continue;
        const parts = entry.path.split('/');
        const file = parts.pop() as string;
        if (parts.some((seg) => NOISE.has(seg))) continue; // skip vendored paths
        const dir = parts.join('/');
        if (!filesByDir.has(dir)) filesByDir.set(dir, []);
        filesByDir.get(dir)!.push(file);
      }

      // All blob paths - lets us check for nested markers (e.g. prisma/schema.prisma).
      const allPaths = new Set<string>();
      for (const entry of treeResp.tree) {
        if (entry.type === 'blob' && entry.path) allPaths.add(entry.path);
      }
      const hasNested = (dir: string, rel: string) =>
        allPaths.has(dir === '' ? rel : `${dir}/${rel}`);

      // Default listen port per language (matches what the auto-builder generates).
      const defaultPort = (lang: string | null): number => {
        switch (lang) {
          case 'Python': return 8000;
          case 'Go': case 'Java': case 'Rust': case 'Static': return 8080;
          case 'PHP': return 80;
          default: return 3000; // Node, Ruby, unknown
        }
      };

      // Migration/release command suggested for DB-backed frameworks (first-deploy safe).
      const releaseCmd = (dir: string, names: string[]): string | null => {
        if (names.includes('artisan')) return 'php artisan migrate --force';
        if (names.includes('manage.py')) return 'python manage.py migrate --noinput';
        if (hasNested(dir, 'prisma/schema.prisma') || names.includes('schema.prisma')) return 'npx prisma migrate deploy';
        if (names.includes('Gemfile') && (hasNested(dir, 'bin/rails') || hasNested(dir, 'config/application.rb'))) return 'bundle exec rails db:migrate';
        return null;
      };

      const detected: {
        path: string; type: string; language: string | null;
        hasDockerfile: boolean; port: number; suggestedReleaseCommand: string | null;
        /** Set only for Node folders whose package.json was read; see below. */
        runnable?: boolean;
      }[] = [];
      for (const [dir, names] of filesByDir) {
        if (!names.some((n) => backendIndicators.includes(n))) continue;
        const c = classify(names);
        detected.push({
          path: dir === '' ? '.' : dir,
          type: dir === '' ? 'root' : 'subdirectory',
          ...c,
          port: defaultPort(c.language),
          suggestedReleaseCommand: releaseCmd(dir, names),
        });
      }

      // For Dockerfile folders, read the real EXPOSE port (parallel, capped).
      await Promise.all(
        detected.filter((d) => d.hasDockerfile).slice(0, 20).map(async (d) => {
          try {
            const dfPath = d.path === '.' ? 'Dockerfile' : `${d.path}/Dockerfile`;
            const { data } = await octokit.rest.repos.getContent({ owner, repo, path: dfPath, ref: branch });
            if (!Array.isArray(data) && (data as any).content) {
              const content = Buffer.from((data as any).content, 'base64').toString('utf8');
              const m = content.match(/^\s*EXPOSE\s+(\d+)/im);
              if (m) d.port = parseInt(m[1], 10);
            }
          } catch { /* keep the framework default */ }
        })
      );

      // For Node folders, read package.json to surface the specific framework
      // (Next.js/Nuxt/NestJS) so the icon isn't a generic Node hexagon.
      await Promise.all(
        detected.filter((d) => d.language === 'Node').slice(0, 20).map(async (d) => {
          try {
            const pjPath = d.path === '.' ? 'package.json' : `${d.path}/package.json`;
            const { data } = await octokit.rest.repos.getContent({ owner, repo, path: pjPath, ref: branch });
            if (!Array.isArray(data) && (data as any).content) {
              const pkg = JSON.parse(Buffer.from((data as any).content, 'base64').toString('utf8'));
              const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
              if (deps['next']) d.language = 'Next.js';
              else if (deps['nuxt']) d.language = 'Nuxt';
              else if (deps['@nestjs/core']) d.language = 'NestJS';
              else if (deps['react']) d.language = 'React';

              // The same read decides whether this is an app at all. A shared
              // library in a monorepo has a package.json and nothing to run,
              // and offering it as a choice can only end in a crashed
              // container. See deployable.ts.
              d.runnable = isRunnableNodePackage({
                pkg,
                files: filesByDir.get(d.path === '.' ? '' : d.path) ?? [],
                hasDockerfile: d.hasDockerfile,
              });
            }
          } catch { /* stay generic Node, and keep it in the list */ }
        })
      );

      // Drop the folders that turned out to be libraries. Done after the reads
      // rather than inside them so a folder whose package.json could not be
      // fetched stays on the list.
      for (let i = detected.length - 1; i >= 0; i--) {
        if (detected[i].runnable === false) detected.splice(i, 1);
      }

      // Root first, then alphabetical.
      detected.sort((a, b) =>
        a.path === '.' ? -1 : b.path === '.' ? 1 : a.path.localeCompare(b.path)
      );
      return detected;
    } catch (e) {
      // Fallback: shallow root-only scan if the tree API is unavailable/truncated.
      try {
        const { data: rootContents } = await octokit.rest.repos.getContent({ owner, repo, path: '', ...(branchName ? { ref: branchName } : {}) });
        if (!Array.isArray(rootContents)) return [];
        const names = rootContents.map((i) => i.name);
        return names.some((n) => backendIndicators.includes(n))
          ? [{ path: '.', type: 'root', ...classify(names), port: 3000, suggestedReleaseCommand: null }]
          : [];
      } catch {
        return [];
      }
    }
  }

  /**
   * Raw text of one file in a repo, or null when it is not there.
   *
   * detectFramework probes a dozen filenames but only ever looks at whether
   * they exist, or parses package.json itself. Compose import needs the file
   * body, so this returns it rather than a verdict.
   */
  static async getFileText(
    accessToken: string | undefined,
    owner: string,
    repo: string,
    path: string
  ): Promise<string | null> {
    // Without a token, go to raw.githubusercontent rather than the REST API.
    //
    // Both can read a public repo, but the API allows 60 unauthenticated
    // requests an hour *per IP*, shared by everyone behind it, and reading one
    // small file is not worth a slice of that. raw is a CDN and does not touch
    // that budget at all - confirmed by watching the quota stay put across a
    // successful fetch.
    //
    // It only serves public repos, which is exactly the case this covers: an
    // anonymous caller could not read a private one through the API either.
    // HEAD resolves to the default branch, so no extra lookup is needed.
    if (!accessToken) {
      const res = await fetch(
        `https://raw.githubusercontent.com/${owner}/${repo}/HEAD/${path}`,
        { signal: AbortSignal.timeout(15_000) }
      );
      if (res.status === 404) return null;
      if (!res.ok) {
        const err: any = new Error(`GitHub returned ${res.status} for ${path}`);
        err.status = res.status;
        throw err;
      }
      return res.text();
    }

    const octokit = new Octokit({ auth: accessToken });
    try {
      const { data } = await octokit.rest.repos.getContent({ owner, repo, path });
      if (!('content' in data) || typeof data.content !== 'string') return null;
      return Buffer.from(data.content, 'base64').toString('utf-8');
    } catch (err: any) {
      // Only a 404 means "no such file", and only that returns null. Every
      // other failure is rethrown so the caller can say what actually
      // happened.
      //
      // Swallowing them all was wrong in a way that showed immediately: an
      // unauthenticated request that hit GitHub's rate limit came back 403,
      // was reported as null, and the user was told their repository contains
      // no compose file. That is a confident, checkable, false statement about
      // their code, which is worse than an error.
      if (err?.status === 404) return null;
      throw err;
    }
  }

  /**
   * Every compose file in a repo, as the folders holding them.
   *
   * Authenticated callers only, and the caller enforces that. This needs the
   * REST tree endpoint, which raw.githubusercontent cannot substitute for: it
   * serves files, not listings. So unlike reading a single file, there is no
   * way to do this without spending API quota, and anonymously that quota is
   * 60 an hour shared across everyone behind one IP. An installation token
   * gets 5,000, where one call to save someone typing a folder name is a
   * trade worth making.
   *
   * Returns folders rather than file paths, because a folder is what the root
   * directory field takes.
   */
  /**
   * Every folder in a repository that holds a compose file.
   *
   * Costs exactly one request no matter how large the repository is: the Git
   * Trees API returns the whole tree recursively in a single response. That is
   * what makes it affordable without a token, where the budget is 60 an hour
   * per IP. It was gated behind a token on the assumption that listing was
   * expensive; it is one call, and detectFramework no longer spends twelve of
   * them per deploy, so the budget it was being protected from no longer
   * exists.
   *
   * Only reached when the folder the user actually named has no compose file,
   * so the common case still costs nothing.
   */
  static async findComposeFolders(
    accessToken: string | undefined,
    owner: string,
    repo: string
  ): Promise<ComposeFolder[]> {
    // Cached per repository, because the caller is a live preview that re-runs
    // on every edit to the URL or the root path. Without this, typing a folder
    // name a character at a time spent a request per debounce settle against a
    // 60-an-hour budget, and the list silently disappeared partway through
    // choosing from it. The tree does not change between keystrokes.
    const cacheKey = `compose-folders:v2:${owner}/${repo}`;
    const cached = await cacheGet<ComposeFolder[]>(cacheKey);
    if (cached) return cached;

    const octokit = new Octokit({ auth: accessToken });
    const names = new Set(['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml']);
    try {
      // HEAD resolves to the default branch, saving a branch lookup.
      const { data } = await octokit.rest.git.getTree({
        owner, repo, tree_sha: 'HEAD', recursive: 'true',
      });
      // Every file in the repository, by folder. The tree is already here, so
      // working out what language each folder holds costs nothing: the
      // alternative was a detectFramework call per folder, which for a
      // monorepo is a dozen round trips before the user has picked anything.
      const filesByFolder = new Map<string, Set<string>>();
      const folders: string[] = [];
      for (const entry of data.tree) {
        if (entry.type !== 'blob' || !entry.path) continue;
        const parts = entry.path.split('/');
        // A compose file under node_modules or vendor belongs to a dependency,
        // not to this project.
        if (parts.some((s) => s === 'node_modules' || s === 'vendor' || s === '.git')) continue;
        const fileName = parts[parts.length - 1]!;
        const dir = parts.slice(0, -1).join('/');
        if (!filesByFolder.has(dir)) filesByFolder.set(dir, new Set());
        filesByFolder.get(dir)!.add(fileName);
        if (names.has(fileName)) folders.push(dir);
      }
      // Shallowest first: a file at the top of a repo is far likelier to be
      // the one meant than one four folders down.
      const sorted: ComposeFolder[] = [...new Set(folders)]
        .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))
        .map((path) => ({ path, language: languageFromFileNames(filesByFolder.get(path)) }));
      // Ten minutes: long enough to cover choosing a folder and correcting the
      // choice, short enough that a compose file added to the repo shows up
      // without anyone having to know this cache exists.
      await cacheSet(cacheKey, sorted, 600);
      return sorted;
    } catch (err: any) {
      // Not being able to list the repo is no reason to fail the preview; the
      // caller already has a direct answer for the path it was asked about.
      // But it must not look like "this repository has no compose files"
      // either, which is what returning an empty array silently said. A rate
      // limit made the folder list vanish mid-flow with nothing explaining it.
      throw Object.assign(new Error(err?.message || 'Could not list that repository'), {
        status: err?.status ?? 0,
        code: 'COMPOSE_SCAN_FAILED',
      });
    }
  }

  /**
   * Work out what language or framework a repository folder holds.
   *
   * Rewritten from twelve sequential single-file API calls to one round of
   * lookups, because the old shape quietly broke itself. Unauthenticated
   * GitHub allows 60 REST requests an hour *per IP*, shared by everyone behind
   * it, and spending twelve of them per deploy exhausted the budget after a
   * handful of apps. The thirteenth deploy got 403 on every probe, every probe
   * swallowed its own error, and the result was indistinguishable from a repo
   * with no recognisable language: the app simply never got a framework or an
   * icon, with nothing anywhere explaining why.
   *
   * Two paths, each cheap for its own case:
   *
   * - **No token**: read through raw.githubusercontent, which is a CDN and does
   *   not touch the REST budget at all. Costs nothing, so the limit that caused
   *   this stops applying. Public repos only, which is the same set an
   *   unauthenticated caller could read through the API anyway.
   * - **With a token**: list the folder once and answer every question from
   *   that, instead of asking about each file in turn.
   *
   * Either way the probes now run together rather than one after another, so
   * detection is one round trip's worth of latency instead of twelve.
   */
  static async detectFramework(
    accessToken: string | undefined,
    owner: string,
    repo: string,
    rootPath?: string | null
  ): Promise<string | null> {
    // Normalised here as well as at the write boundaries, because rows created
    // before normalisation existed still hold values like './server'. GitHub
    // 404s that path, which would look like a repo with nothing in it.
    const base = rootPath ? normalizeRootPath(rootPath) : '';
    const p = (file: string) => (base ? `${base}/${file}` : file);

    // Manifests that identify a language, in the order they are trusted.
    const MANIFESTS = [
      'package.json', 'requirements.txt', 'pyproject.toml', 'go.mod',
      'composer.json', 'Gemfile', 'Cargo.toml', 'pom.xml', 'build.gradle',
      'index.html', 'Dockerfile', 'artisan',
    ] as const;

    // Why a lookup failed, so "no framework" is never a silent guess. A 404 is
    // the ordinary answer for nine of these files and is not a failure.
    let probeFailure: { status: number; message: string } | null = null;
    const note = (err: any) => {
      const status = err?.status ?? 0;
      if (status === 404 || probeFailure) return;
      probeFailure = { status, message: err?.message || String(err) };
    };

    const present = new Set<string>();
    /** Whole-folder file list. Only needed for the bare-script fallback. */
    let listing: string[] | null = null;
    /** So a failed listing is not attempted twice in one call. */
    let listingAttempted = false;
    let packageJson: string | null = null;

    if (accessToken) {
      // One call answers everything, including the bare-script fallback below.
      try {
        const octokit = new Octokit({ auth: accessToken });
        listingAttempted = true;
        const { data } = await octokit.rest.repos.getContent({ owner, repo, path: base || '' });
        if (Array.isArray(data)) {
          listing = data.filter((e) => e.type === 'file').map((e) => e.name);
          for (const name of listing) if ((MANIFESTS as readonly string[]).includes(name)) present.add(name);
        }
      } catch (err) {
        note(err);
      }
      if (present.has('package.json')) {
        try {
          packageJson = await GitHubService.getFileText(accessToken, owner, repo, p('package.json'));
        } catch (err) {
          note(err);
        }
      }
    } else {
      // raw cannot list a folder, so ask for each manifest directly. These are
      // free and independent, so they go out together.
      const results = await Promise.allSettled(
        MANIFESTS.map((file) => GitHubService.getFileText(undefined, owner, repo, p(file)))
      );
      results.forEach((r, i) => {
        if (r.status === 'rejected') return note(r.reason);
        if (r.value === null) return;
        present.add(MANIFESTS[i]!);
        if (MANIFESTS[i] === 'package.json') packageJson = r.value;
      });
    }

    // ── Decide, from what is there ──────────────────────────────────────────

    // Laravel before Node: nearly every Laravel app has a package.json for Vite,
    // and a React or Vue starter kit read as 'react' or 'nodejs'. The builder
    // checks the same two files first.
    if (present.has('artisan') && present.has('composer.json')) return 'laravel';

    if (packageJson) {
      try {
        const pkg = JSON.parse(packageJson);
        const deps: Record<string, string> = { ...pkg.dependencies, ...pkg.devDependencies };
        const scripts: string = Object.values(pkg.scripts || {}).join(' ');

        if (deps['next'] || scripts.includes('next build') || scripts.includes('next start')) return 'nextjs';
        if (deps['react'] || scripts.includes('react-scripts')) return 'react';
        if (deps['laravel-mix'] || deps['laravel-vite-plugin']) return 'laravel';
        if (deps['express'] || deps['fastify'] || deps['koa'] || deps['hapi'] || deps['@nestjs/core'] || deps['@nestjs/common']) return 'nodejs';
        return 'nodejs';
      } catch {
        // Malformed package.json is still a Node project.
        return 'nodejs';
      }
    }
    // package.json present but unreadable still identifies the language.
    if (present.has('package.json')) return 'nodejs';

    if (present.has('requirements.txt') || present.has('pyproject.toml')) return 'python';
    if (present.has('go.mod')) return 'go';
    if (present.has('composer.json')) return 'laravel';
    if (present.has('Gemfile')) return 'ruby';
    if (present.has('Cargo.toml')) return 'rust';
    if (present.has('pom.xml') || present.has('build.gradle')) return 'java';
    // Before Dockerfile, so a static site that ships a Dockerfile is still
    // 'html' (matching the deploy-sheet scan), not 'docker'.
    if (present.has('index.html')) return 'html';

    // Bare script (no manifest of any kind) - a single-file script with zero
    // dependencies is still valid, runnable code. Mirrors the builder's own
    // bare-script fallback so the icon matches what actually got deployed.
    if (!listing && !listingAttempted) {
      // The unauthenticated path has no listing yet, and this is the only
      // thing that needs one. Reached only when nothing else matched, so the
      // single REST call it costs is rare rather than per-deploy.
      try {
        const octokit = new Octokit({ auth: accessToken });
        const { data } = await octokit.rest.repos.getContent({ owner, repo, path: base || '' });
        if (Array.isArray(data)) listing = data.filter((e) => e.type === 'file').map((e) => e.name);
      } catch (err) {
        note(err);
      }
    }
    if (listing) {
      const names = listing;
      const findEntry = (conventional: string[], exts: string[]) => {
        const known = conventional.find((n) => names.includes(n));
        if (known) return known;
        const candidates = names.filter((n) => exts.some((ext) => n.endsWith(ext)));
        return candidates.length === 1 ? candidates[0] : null;
      };
      if (findEntry(['index.js', 'server.js', 'app.js', 'main.js', 'index.mjs'], ['.js', '.mjs'])) return 'nodejs';
      if (findEntry(['main.py', 'app.py', 'server.py'], ['.py'])) return 'python';
    }

    // Dockerfile is the LAST resort - only when no language was recognized, so
    // language apps that ship a Dockerfile still get their framework secrets
    // auto-injected instead of being mislabeled 'docker'.
    if (present.has('Dockerfile')) return 'docker';

    if (probeFailure) {
      console.warn(
        `[Framework] Could not detect for ${owner}/${repo}${base ? `/${base}` : ''}: ` +
          `GitHub returned ${(probeFailure as any).status} (${(probeFailure as any).message}). ` +
          `This is reported as "no framework", so the app gets no language badge.`
      );
    }
    return null;
  }

  static async setupWebhook(accessToken: string, owner: string, repo: string, webhookUrl: string, secret: string) {
    const octokit = new Octokit({ auth: accessToken });

    // Remove any stale hook pointing at the same URL first
    const { data: hooks } = await octokit.rest.repos.listWebhooks({ owner, repo });
    const existing = hooks.find((h: any) => h.config.url === webhookUrl);
    if (existing) {
      await octokit.rest.repos.deleteWebhook({ owner, repo, hook_id: existing.id });
    }

    const { data: hook } = await octokit.rest.repos.createWebhook({
      owner,
      repo,
      config: {
        url: webhookUrl,
        content_type: 'json',
        insecure_ssl: '0',
        secret,
      },
      events: ['push', 'pull_request'],
      active: true,
    });

    return hook;
  }

  /**
   * Change the secret on a hook that already exists, leaving its URL, events and
   * delivery history alone. Rotating by deleting and recreating would lose the
   * hook's id, which the deployment row stores, and would briefly leave the
   * repository with no hook at all.
   */
  static async setWebhookSecret(accessToken: string, owner: string, repo: string, hookId: number, secret: string) {
    const octokit = new Octokit({ auth: accessToken });
    await octokit.request('PATCH /repos/{owner}/{repo}/hooks/{hook_id}/config', {
      owner, repo, hook_id: hookId, secret,
    });
  }

  static async deleteWebhook(accessToken: string, owner: string, repo: string, hookId: number) {
    const octokit = new Octokit({ auth: accessToken });
    await octokit.rest.repos.deleteWebhook({ owner, repo, hook_id: hookId });
  }
}
