/**
 * The agent, as it would actually land on a server.
 *
 * The agent is a 5,000-line Python program stored inside a TypeScript
 * template literal, so every backtick, backslash and `${` in it is escaped
 * for a language it is not written in. Nothing checked that the result was
 * still valid Python. A typo there is not a failed build, it is a server that
 * takes the file, fails to start, and is then unreachable by the SSH that
 * would let anyone fix it.
 *
 * The self-update path makes that worse, because a broken agent can now be
 * delivered to every live server at once rather than one at a time. The agent
 * compiles the incoming script before swapping it, which is the last line of
 * defence; this is the first.
 *
 *     npx tsx tests/agent-template.test.ts
 */
import { execFileSync } from 'child_process';
import { writeFileSync, mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createHash } from 'crypto';
import { agentScript } from '../src/lib/agent-template';
import { currentAgentPayload } from '../src/lib/agent-self-update';

let passed = 0;
const failures: string[] = [];

function check(name: string, condition: boolean, detail = '') {
  if (condition) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

function main() {
  // ── The one that matters most ───────────────────────────────────────────
  {
    const dir = mkdtempSync(join(tmpdir(), 'agent-'));
    const file = join(dir, 'metrics_agent.py');
    writeFileSync(file, agentScript);
    let compiled = true;
    let err = '';
    try {
      execFileSync('python3', ['-m', 'py_compile', file], { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e: any) {
      compiled = false;
      err = (e.stderr?.toString() || e.message || '').slice(0, 400);
    }
    check('the rendered agent is valid Python', compiled, err);
  }

  // ── The login banner shows where this server's dashboard is ─────────────
  {
    const dir = mkdtempSync(join(tmpdir(), 'agent-motd-'));
    const file = join(dir, 'motd.py');
    // Only the function under test, run on its own.
    const m = /def motd_dashboard_url\(api_url\):[\s\S]*?\n    return 'https:\/\/symplax\.com\/dashboard'\n/.exec(agentScript);
    check('the banner has a function for its dashboard address', !!m);
    if (m) {
      writeFileSync(file, `import urllib.parse\n${m[0]}\nimport sys\nfor u in sys.argv[1:]:\n    print(motd_dashboard_url(u))\n`);
      const cases: [string, string][] = [
        ['https://api.symplax.com/api', 'https://symplax.com/dashboard'],
        ['https://symplax.162-35-48-249.sslip.io/api', 'https://symplax.162-35-48-249.sslip.io/dashboard'],
        ['https://deploy.acme.example:8443/api', 'https://deploy.acme.example:8443/dashboard'],
        ['', 'https://symplax.com/dashboard'],
        ['not a url', 'https://symplax.com/dashboard'],
      ];
      const out = execFileSync('python3', ['-I', file, ...cases.map(([u]) => u)]).toString().trim().split('\n');
      cases.forEach(([u, want], i) => check(`banner link for "${u || '(none)'}" is ${want}`, out[i] === want, `got ${out[i]}`));
    }
  }

  // ── Adopting a container must never offer Symplax itself ────────────────
  {
    const m = /if name\.startswith\(\(([^)]*)\)\)/.exec(agentScript.slice(agentScript.indexOf("atype == 'server_scan_containers'")));
    const skipped = (m?.[1] ?? '').split(',').map((x) => x.trim().replace(/^'|'$/g, '')).filter(Boolean);
    check('a container scan skips the apps and databases Symplax manages', ['symplax_app_', 'symplax_worker_', 'symplax-db-'].every((p) => skipped.includes(p)), skipped.join(','));
    check('and Symplax\'s own API, dashboard and database on a self-hosted server',
      ['symplax-api-1', 'symplax-web-1', 'symplax-postgres-1'].every((n) => skipped.some((p) => n.startsWith(p))), skipped.join(','));
  }

  // ── Self-update, which is the path with no SSH safety net ───────────────
  {
    check('the agent knows how to replace itself',
      agentScript.includes("atype == 'agent_self_update'"));

    check('it verifies the checksum before writing anything',
      /checksum mismatch/.test(agentScript));

    check('it compiles the incoming script before swapping it in',
      agentScript.includes('py_compile'));

    // The restart kills the process, so a result posted after it never
    // arrives and the action hangs for ever.
    const handler = agentScript.slice(agentScript.indexOf("atype == 'agent_self_update'"));
    const body = handler.slice(0, handler.indexOf("elif atype == 'query_database'"));
    check('it reports the result before restarting, not after',
      body.indexOf('action-result') < body.indexOf("'systemctl', 'restart'"),
      'a result posted after the restart never arrives');

    check('it keeps a copy of the agent it replaced',
      body.includes('.previous'));
  }

  // ── What the server sends, which the agent re-checks ────────────────────
  {
    const { script, sha256, version } = currentAgentPayload();
    check('payload digest matches the script it ships',
      sha256 === createHash('sha256').update(script, 'utf8').digest('hex'));
    check('payload carries a real version, not a placeholder',
      /^\d+\.\d+\.\d+$/.test(version), version);
    check('the version matches the one baked into the agent',
      agentScript.includes(`VERSION   = '${version}'`), version);
  }

  // ── The bootstrap problem, learned the hard way ─────────────────────────
  // The native handler only exists in the agent that introduced it, so every
  // older agent answers "Unknown action type" and nothing happens. The first
  // version of this shipped without that check: a 2.1.43 agent was sent an
  // agent_self_update, rejected it, and the dashboard reported the update as
  // on its way. That is the same "said success, did nothing" failure the rest
  // of this change set removes.
  {
    const { script, sha256 } = currentAgentPayload();
    // Rebuild the shell delivery the way the module does, to assert on it
    // without exporting an internal.
    const b64 = Buffer.from(script, 'utf8').toString('base64');
    check('the agent base64 round-trips exactly',
      Buffer.from(b64, 'base64').toString('utf8') === script);
    check('the digest is of the script itself, not the encoding',
      createHash('sha256').update(script, 'utf8').digest('hex') === sha256);
    // Every agent in the field has shell_exec; that is what makes it usable
    // as the bootstrap route.
    check('shell_exec exists to carry the update to older agents',
      agentScript.includes("atype == 'shell_exec'"));
  }

  // ── fail2ban must never lock Symplax out of a server it manages ─────────
  {
    check('the jail template sets ignoreip',
      agentScript.includes('ignoreip = {_ignore}'));
    check('ignoreip is derived from the API URL rather than hardcoded',
      agentScript.includes('_up(API_URL).hostname'));
    check('loopback stays ignored alongside the control plane',
      agentScript.includes("['127.0.0.1/8', '::1']"));
    check('a DNS failure cannot stop the jail being written',
      /_cp_ips = \[\]/.test(agentScript));
  }

  {
    // An `import x` anywhere inside a function makes x local to the WHOLE
    // function, so every other branch that uses the top-level x fails with
    // "referenced before assignment". handle_action is one function for every
    // action: two old `import hashlib` lines in it broke agent_self_update from
    // the day it was written (2.1.44) until 2.1.64.
    const dir = mkdtempSync(join(tmpdir(), 'sx-agent-shadow-'));
    writeFileSync(join(dir, 'agent.py'), agentScript);
    writeFileSync(join(dir, 'shadow.py'), [
      'import ast, sys, warnings',
      'warnings.simplefilter("ignore")',
      'tree = ast.parse(open(sys.argv[1]).read())',
      'glob = set()',
      'for n in tree.body:',
      '    if isinstance(n, (ast.Import, ast.ImportFrom)):',
      '        glob |= {a.asname or a.name.split(".")[0] for a in n.names}',
      'for fn in [n for n in ast.walk(tree) if isinstance(n, ast.FunctionDef)]:',
      '    local = set()',
      '    for n in ast.walk(fn):',
      '        if isinstance(n, (ast.Import, ast.ImportFrom)):',
      '            local |= {a.asname or a.name.split(".")[0] for a in n.names}',
      '    for name in sorted(local & glob):',
      '        print(fn.name + ": " + name)',
    ].join('\n'));
    const out = execFileSync('python3', ['-I', join(dir, 'shadow.py'), join(dir, 'agent.py')], { encoding: 'utf8' }).trim();
    check('no function re-imports a module the agent imports at the top, which would hide it from every other branch',
      out === '', out);
  }

  // ── CPU load: waiting on the disk is not the CPU working, and one half second is not a reading ──
  {
    const dir = mkdtempSync(join(tmpdir(), 'agent-cpu-'));
    const m = /_cpu_last = None[\s\S]*?(?=\ndef read_mem\(\):)/.exec(agentScript);
    check('the agent reads CPU load with its own functions', !!m);
    if (m) {
      // The functions under test, run against scripted /proc/stat lines and a fake clock.
      writeFileSync(join(dir, 'cpu.py'), [
        'import builtins, io, json',
        'class T:',
        '    now = 1000.0',
        '    @staticmethod',
        '    def time(): return T.now',
        '    @staticmethod',
        '    def sleep(s): T.now += s',
        'time = T',
        'INTERVAL = 30',
        'LINES = []',
        '_open = builtins.open',
        'def fake_open(path, *a, **k):',
        '    if path == "/proc/stat": return io.StringIO(LINES.pop(0) + "\\n")',
        '    return _open(path, *a, **k)',
        'builtins.open = fake_open',
        m[0],
        'def line(u, n, s, i, w, irq=0, sirq=0, st=0, g=0, gn=0):',
        '    return "cpu  " + " ".join(map(str, [u, n, s, i, w, irq, sirq, st, g, gn]))',
        'out = {}',
        '# First report: two readings half a second apart. 10 busy, 10 idle, 80 waiting on the disk.',
        'LINES[:] = [line(1000, 0, 500, 8000, 500), line(1010, 0, 500, 8010, 580)]',
        'out["disk_wait"] = read_cpu()',
        '# Thirty seconds later, one reading, against the one kept: 50 busy, 50 idle.',
        'T.now += 30',
        'LINES[:] = [line(1060, 0, 500, 8060, 580)]',
        'out["next_report"] = read_cpu()',
        'out["next_report_reads"] = 1 - len(LINES)',
        '# Nothing moved at all.',
        'T.now += 30',
        'LINES[:] = [line(1060, 0, 500, 8060, 580)]',
        'out["nothing_moved"] = read_cpu()',
        '# A long gap: the kept reading is too old to average over, so it samples again.',
        'T.now += 1000',
        'LINES[:] = [line(2000, 0, 500, 9000, 580), line(2000, 0, 500, 9100, 580)]',
        'out["after_gap"] = read_cpu()',
        'out["after_gap_reads"] = 2 - len(LINES)',
        '# Guest time is already inside user, so it must not be counted twice.',
        '_cpu_last = None',
        'LINES[:] = [line(0, 0, 0, 1000, 0, g=0), line(50, 0, 0, 1050, 0, g=50)]',
        'out["guest"] = read_cpu()',
        '# An old kernel reports only four fields.',
        '_cpu_last = None',
        'LINES[:] = ["cpu  100 0 50 850", "cpu  150 0 50 900"]',
        'out["four_fields"] = read_cpu()',
        'print(json.dumps(out))',
      ].join('\n'));
      let r: Record<string, number> = {};
      let err = '';
      try { r = JSON.parse(execFileSync('python3', ['-I', join(dir, 'cpu.py')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()); }
      catch (e: any) { err = (e.stderr?.toString() || e.message || '').slice(0, 400); }
      check('the CPU functions run', Object.keys(r).length > 0, err);
      check('a box waiting on the disk reads 10% busy, not 90%', r.disk_wait === 10, `got ${r.disk_wait}`);
      check('the next report averages from the one before it', r.next_report === 50, `got ${r.next_report}`);
      check('and takes one reading, not two', r.next_report_reads === 1, `got ${r.next_report_reads}`);
      check('a box where nothing moved reads 0%', r.nothing_moved === 0, `got ${r.nothing_moved}`);
      check('after a long gap it samples again rather than averaging over the gap', r.after_gap === 0 && r.after_gap_reads === 2,
        `got ${r.after_gap}, ${r.after_gap_reads} reads`);
      check('guest time is not counted twice', r.guest === 50, `got ${r.guest}`);
      check('an old kernel with four fields still reads', r.four_fields === 50, `got ${r.four_fields}`);
    }
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exit(1);
}

main();
