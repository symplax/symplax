/**
 * Two local builds side by side keep their temp files to themselves.
 *
 * An Apps server builds for several accounts at once. The build script used fixed names in /tmp for its log spool
 * and for the file holding the build's secrets, so one account's build could read another's secrets and their log
 * lines crossed. Each build now has a folder of its own inside the agent's work folder.
 *
 * Runs the real preamble and the real callbacks section of the buildspec, twice at once, against a stand-in API
 * that records which build sent which log line. Needs no database.
 *
 *     npx tsx tests/local-build-tmp.test.ts
 */
import http from 'http';
import { spawn } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { parse } from 'yaml';
import { LOCAL_BUILD_PREAMBLE, localBuildScript, sharedSection } from '../src/lib/local-build';

let passed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail: unknown = '') {
  if (ok) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}\n        ${JSON.stringify(detail)?.slice(0, 300)}`); }
}

async function main() {
  const full = localBuildScript();
  check('no fixed /tmp/sx- name is left in the assembled build', !/\/tmp\/sx-/.test(full), full.match(/.{40}\/tmp\/sx-.{20}/)?.[0]);

  const spec = parse(readFileSync(join(__dirname, '..', 'builder', 'buildspec.codebuild.yml'), 'utf8'));
  const callbacks = sharedSection(spec.phases.build.commands[0], 'callbacks');

  // The stand-in API: which build token sent which line.
  const got: Record<string, string[]> = {};
  const api = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const token = String(req.headers['x-build-token'] || '');
      try { for (const m of JSON.parse(body).messages || []) (got[token] ||= []).push(m.message); } catch { /* not a log batch */ }
      res.writeHead(200); res.end('{}');
    });
  });
  await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
  const port = (api.address() as any).port;

  const root = mkdtempSync(join(tmpdir(), 'sx-tmp-test-'));
  const run = (name: string) => {
    const work = join(root, name);
    const src = join(work, 'src');
    mkdirSync(src, { recursive: true });
    const out = join(root, `${name}.out`);
    mkdirSync(out);
    const body = [
      `log "first from ${name}"`,
      'echo "$SX_TMP" > "$OUT/tmpdir"',
      `printf 'TOKEN=%s\\n' "secret-of-${name}" > "$SX_TMP/sx-build-env"`,
      'sleep 2',
      'cat "$SX_TMP/sx-build-env" > "$OUT/secret"',
      `log "second from ${name}"`,
      'exit 0',
    ];
    writeFileSync(join(work, 'build.sh'), [...LOCAL_BUILD_PREAMBLE, callbacks, ...body].join('\n'));
    return new Promise<{ code: number | null; work: string; out: string; text: string }>((resolve) => {
      const p = spawn('bash', [join(work, 'build.sh')], {
        cwd: src,
        env: { PATH: process.env.PATH, HOME: process.env.HOME, OUT: out, SYMPLAX_API_URL: `http://127.0.0.1:${port}`, BUILD_TOKEN: `token-${name}`, EXECUTION_ID: `exec-${name}`, DEPLOYMENT_ID: `dep-${name}`, ECR_IMAGE_URI: 'x' },
      });
      let text = '';
      p.stdout.on('data', (c) => (text += c)); p.stderr.on('data', (c) => (text += c));
      p.on('close', (code) => resolve({ code, work, out, text }));
    });
  };

  try {
    const [a, b] = await Promise.all([run('alpha'), run('beta')]);
    for (const [name, r, other] of [['alpha', a, 'beta'], ['beta', b, 'alpha']] as const) {
      check(`${name}: the build ran`, r.code === 0, r.text.slice(-300));
      const dir = readFileSync(join(r.out, 'tmpdir'), 'utf8').trim();
      check(`${name}: its temp folder is inside its own work folder`, dir.startsWith(realpathSync(r.work) + '/'), dir);
      check(`${name}: its secrets file still holds its own secret after the other build wrote one`, readFileSync(join(r.out, 'secret'), 'utf8').trim() === `TOKEN=secret-of-${name}`);
      check(`${name}: its temp folder is gone after it ended`, !existsSync(dir), dir);
      const lines = got[`token-${name}`] || [];
      check(`${name}: both its log lines reached the API`, lines.includes(`first from ${name}`) && lines.includes(`second from ${name}`), lines);
      check(`${name}: none of the other build's lines were sent as its own`, !lines.some((l) => l.includes(other)), lines);
    }
    check('the two builds had different temp folders', readFileSync(join(a.out, 'tmpdir'), 'utf8') !== readFileSync(join(b.out, 'tmpdir'), 'utf8'));

    // Its mode while it runs: root-only.
    const work = join(root, 'mode'); mkdirSync(join(work, 'src'), { recursive: true });
    writeFileSync(join(work, 'build.sh'), [...LOCAL_BUILD_PREAMBLE, 'python3 -c "import os,sys; print(oct(os.stat(os.environ[\'SX_TMP\']).st_mode & 0o777))"'].join('\n'));
    const mode = await new Promise<string>((resolve) => {
      const p = spawn('bash', [join(work, 'build.sh')], { cwd: join(work, 'src') });
      let t = ''; p.stdout.on('data', (c) => (t += c)); p.on('close', () => resolve(t.trim()));
    });
    check('the temp folder is readable by its owner only', mode === '0o700', mode);
  } finally {
    api.close();
    rmSync(root, { recursive: true, force: true });
    console.log(`\n${passed} passed, ${failures.length} failed`);
    process.exit(failures.length ? 1 : 0);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
