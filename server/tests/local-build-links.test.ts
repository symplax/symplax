/**
 * A local build refuses a repository with a link that leads out of it.
 *
 * A local build runs as root on the server, and an Apps server builds for many accounts. A repository holding
 * `app -> /opt/symplax-agent`, with the root directory set to `app`, made the build cd into the agent's folder,
 * copy a Dockerfile into it as root and send it (agent secret included) as the build context.
 *
 * Runs the real preamble, callbacks and prepare sections against real git repositories and a stand-in API.
 * Docker is a stand-in: the script must stop, or be ready to build, before it is needed. Needs no database.
 *
 *     npx tsx tests/local-build-links.test.ts
 */
import http from 'http';
import { execFileSync, spawn } from 'child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { parse } from 'yaml';
import { LOCAL_BUILD_PREAMBLE, sharedSection } from '../src/lib/local-build';

let passed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail: unknown = '') {
  if (ok) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}\n        ${JSON.stringify(detail)?.slice(0, 400)}`); }
}

async function main() {
  const spec = parse(readFileSync(join(__dirname, '..', 'builder', 'buildspec.codebuild.yml'), 'utf8'));
  const commands = spec.phases.build.commands[0];
  // On CodeBuild the shared sections run without the local preamble's mark.
  const scriptFor = (local: boolean) => [...LOCAL_BUILD_PREAMBLE, ...(local ? [] : ['unset SX_LOCAL_BUILD']), sharedSection(commands, 'callbacks'),
    sharedSection(commands, 'prepare'), 'log "READY TO BUILD"', 'exit 0'].join('\n');

  const done: Record<string, any> = {};
  const logs: Record<string, string[]> = {};
  const api = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const token = String(req.headers['x-build-token'] || '');
      try {
        const parsed = JSON.parse(body);
        if (req.url?.includes('/complete')) done[token] = parsed;
        for (const m of parsed.messages || []) (logs[token] ||= []).push(m.message);
        if (parsed.message) (logs[token] ||= []).push(parsed.message);
      } catch { /* not JSON */ }
      res.writeHead(200); res.end('{}');
    });
  });
  await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
  const port = (api.address() as any).port;

  const root = mkdtempSync(join(tmpdir(), 'sx-links-test-'));
  const outside = join(root, 'host-secrets');
  mkdirSync(outside);
  writeFileSync(join(outside, 'agent.env'), 'SYMPLAX_AGENT_SECRET=do-not-leak\n');
  const stub = join(root, 'bin');
  mkdirSync(stub);
  writeFileSync(join(stub, 'docker'), '#!/bin/sh\necho "docker should not have run" >&2\nexit 1\n');
  chmodSync(join(stub, 'docker'), 0o755);

  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'ignore', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
  const repo = (name: string, make: (dir: string) => void) => {
    const dir = join(root, `${name}-repo`);
    mkdirSync(dir);
    git(dir, 'init', '-q', '-b', 'main');
    make(dir);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'x');
    return dir;
  };
  const build = (name: string, dir: string, env: Record<string, string> = {}, local = true) => {
    const work = join(root, `${name}-work`);
    mkdirSync(join(work, 'src'), { recursive: true });
    writeFileSync(join(work, 'build.sh'), scriptFor(local));
    return new Promise<{ code: number | null; text: string }>((resolve) => {
      const p = spawn('bash', [join(work, 'build.sh')], {
        cwd: join(work, 'src'),
        env: { PATH: `${stub}:${process.env.PATH}`, HOME: process.env.HOME, SYMPLAX_API_URL: `http://127.0.0.1:${port}`, BUILD_TOKEN: name,
          EXECUTION_ID: `exec-${name}`, DEPLOYMENT_ID: `dep-${name}`, ECR_IMAGE_URI: 'symplax-local/app-x:abc', REPO_URL: `file://${dir}`, COMMIT_SHA: '', ...env },
      });
      let text = '';
      p.stdout.on('data', (c) => (text += c)); p.stderr.on('data', (c) => (text += c));
      p.on('close', (code) => resolve({ code, text }));
    });
  };
  const DOCKERFILE = 'FROM alpine:3.20\nCOPY . /app\nCMD ["true"]\n';

  try {
    // The attack: the root directory is a link to a folder outside, and the Dockerfile is copied into it.
    const evil = repo('evil', (d) => { symlinkSync(outside, join(d, 'app')); writeFileSync(join(d, 'Dockerfile'), DOCKERFILE); });
    const a = await build('evil', evil, { ROOT_PATH: 'app', DOCKERFILE_PATH: 'Dockerfile' });
    check('a root directory that links outside the repository is refused', a.code === 1 && done.evil?.success === false && /link that points outside it: app/.test(done.evil?.errorMessage || ''), { text: a.text.slice(-400), done: done.evil });
    check('  and nothing was copied into the folder outside', !existsSync(join(outside, 'Dockerfile')));
    check('  and it never got as far as building', !a.text.includes('READY TO BUILD'));

    // A file link anywhere in the repository, even one the build never names.
    const sneaky = repo('sneaky', (d) => { mkdirSync(join(d, 'src')); symlinkSync(join(outside, 'agent.env'), join(d, 'src', 'config.json')); writeFileSync(join(d, 'Dockerfile'), DOCKERFILE); });
    const b = await build('sneaky', sneaky);
    check('a file that links outside the repository is refused, by its path', b.code === 1 && /outside it: src\/config\.json/.test(done.sneaky?.errorMessage || ''), done.sneaky);

    // A relative link that climbs out.
    const climb = repo('climb', (d) => { symlinkSync('../../../../../../../../etc', join(d, 'etc')); writeFileSync(join(d, 'Dockerfile'), DOCKERFILE); });
    const c = await build('climb', climb);
    check('a relative link that climbs out is refused', c.code === 1 && /outside it: etc/.test(done.climb?.errorMessage || ''), done.climb);

    // Links inside the repository are fine, as before.
    const fine = repo('fine', (d) => {
      mkdirSync(join(d, 'web'));
      writeFileSync(join(d, 'web', 'Dockerfile'), DOCKERFILE);
      symlinkSync('web', join(d, 'frontend'));
      symlinkSync('web/Dockerfile', join(d, 'Dockerfile.link'));
    });
    const f = await build('fine', fine, { ROOT_PATH: 'frontend', DOCKERFILE_PATH: 'web/Dockerfile' });
    check('links that stay inside the repository still build', f.code === 0 && f.text.includes('READY TO BUILD') && !done.fine, f.text.slice(-400));

    // CodeBuild (no SX_LOCAL_BUILD) is left exactly as it was.
    const cb = await build('codebuild', evil, { ROOT_PATH: 'app', DOCKERFILE_PATH: 'Dockerfile' }, false);
    check('the check is for builds on a server only (CodeBuild is unchanged)', !/outside it/.test(done.codebuild?.errorMessage || '') && cb.text.includes('READY TO BUILD'), cb.text.slice(-300));
    rmSync(join(outside, 'Dockerfile'), { force: true });
  } finally {
    api.close();
    rmSync(root, { recursive: true, force: true });
    console.log(`\n${passed} passed, ${failures.length} failed`);
    process.exit(failures.length ? 1 : 0);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
