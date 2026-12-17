"""
Background apps, for real: the agent's deploy_background on real Docker.

Three tiny images made from alpine stand in for a bot that keeps running, one
that crashes on start, and a job that finishes and exits. Each is deployed over
the others, and the test checks what is left running each time. Skipped, by
name, when Docker or alpine:latest is not on this machine.

    python3 tests/run_background_apps_tests.py
"""
import json, os, re, subprocess, sys, time, uuid

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.join(HERE, '..')
rendered = subprocess.run(['npx', 'tsx', '-e', "process.stdout.write(require('./src/lib/agent-template').agentScript)"], cwd=SERVER, capture_output=True, text=True)
SRC = rendered.stdout

passed, failures = 0, []
def check(name, cond, detail=''):
    global passed
    if cond:
        passed += 1; print('ok    ' + name)
    else:
        failures.append(name); print('FAIL  ' + name + ('\n        ' + str(detail)[:600] if detail else ''))
def done():
    print('\n%d passed, %d failed' % (passed, len(failures))); sys.exit(1 if failures else 0)

# ── the agent is wired to use it ─────────────────────────────────────────────
check('the agent is 2.1.57 or later',
      tuple(map(int, re.search(r"VERSION   = '([0-9.]+)'", SRC).group(1).split('.'))) >= (2, 1, 57))
deploy = SRC[SRC.index("elif atype == 'app_pull_deploy':"):SRC.index("elif atype == 'app_rollback':")]
rollback = SRC[SRC.index("elif atype == 'app_rollback':"):SRC.index("elif atype == 'app_update_domain':")]
check('a background deploy asks for no port', "if not app_port and not payload.get('background'):" in deploy)
bg_at = deploy.find("if payload.get('background'):")
check('a background deploy takes its own path before the web one starts a shadow container',
      0 < bg_at < deploy.index("'message': 'Booting shadow container...'") and 'deploy_background(' in deploy[bg_at:bg_at + 800])
check('and after the release command, which still runs first', deploy.index('run_release_command(') < bg_at)
check('it never writes nginx', 'write_app_nginx' not in deploy[bg_at:deploy.index("'message': 'Booting shadow container...'")])
check('a rollback does the same', "if payload.get('background'):" in rollback and 'deploy_background(' in rollback
      and rollback.index('deploy_background(') < rollback.index('Booting rollback shadow container'))

block = re.search(r"^# ── workers ─.*?(?=^def nginx_server_names)", SRC, re.S | re.M)
check('the background helpers are in the agent', bool(block) and 'def deploy_background' in block.group(0))
if not block:
    done()

posted = []
ns = {'prune_images_quietly': lambda: None, 'subprocess': subprocess, 'json': json, 'time': time, 'os': os, 'SERVER_ID': 'srv',
      'api_post': lambda path, body: posted.append((path, body))}
exec(block.group(0), ns)

# ── reporting, with the API stubbed ──────────────────────────────────────────
posted.clear()
try:
    ns['finish_background']('a1', 'act1', {}, False, 'BACKGROUND_EXITED', [{'msg': 'done', 'src': 'stdout'}])
    raised = False
except Exception as e:
    raised = 'exited' in str(e)
event = next((b for p, b in posted if p == '/agent/deployment-event'), {})
check('a failure is reported as FAILED with its reason, so the dashboard can explain it',
      raised and event.get('state') == 'FAILED' and event.get('healthCheck', {}).get('failReason') == 'BACKGROUND_EXITED'
      and event.get('runtimeLogs') == [{'msg': 'done', 'src': 'stdout'}], posted)
check('and no success is reported', not any(p == '/agent/action-result' for p, _ in posted))
posted.clear()
ns['finish_background']('a1', 'act1', {}, True, None, [], 'deploy', {'imageDigest': 'sha256:x', 'volumes': []})
result = next((b for p, b in posted if p == '/agent/action-result'), {})
check('a success completes the action with no port, and keeps the digest a rollback needs',
      result.get('status') == 'completed' and result['result'].get('appPort') is None and result['result'].get('imageDigest') == 'sha256:x', result)

# ── real Docker ──────────────────────────────────────────────────────────────
if subprocess.run(['docker', 'info'], capture_output=True).returncode != 0:
    print('SKIP  docker is not available'); done()
if 'alpine:latest' not in subprocess.run(['docker', 'images', '--format', '{{.Repository}}:{{.Tag}}'], capture_output=True, text=True).stdout.split():
    print('SKIP  alpine:latest is not here, so nothing was started'); done()

run = uuid.uuid4().hex[:8]
def sh(*a): return subprocess.run(list(a), capture_output=True, text=True)
def image(tag, cmd):
    name = 'sxbg-' + tag + ':' + run
    r = subprocess.run(['docker', 'build', '-q', '-t', name, '-'], input='FROM alpine:latest\nCMD ["sh", "-c", ' + json.dumps(cmd) + ']\n', capture_output=True, text=True)
    if r.returncode != 0:
        print('could not build', tag, r.stderr); sys.exit(1)
    return name
BOT_V1 = image('v1', 'echo "v1 up as $BOT_NAME"; while true; do echo tick >> /data/ticks; sleep 1; done')
BOT_V2 = image('v2', 'echo "v2 up"; while true; do sleep 1; done')
CRASH = image('crash', 'echo "Error: DISCORD_TOKEN is not set" >&2; exit 3')
JOB = image('job', 'echo "sent 12 emails"; exit 0')

app = 'bg' + run
main = 'symplax_app_' + app
vol = 'symplax-test-' + app
logs = []
def deploy_bg(img, steady=4):
    return ns['deploy_background'](app, img, ['-e', 'BOT_NAME=buddy bot'], ['-v', vol + ':/data'], 128, steady, logs.append)
def running_image():
    info = ns['_inspect_json'](main) or {}
    return (info.get('Config') or {}).get('Image') if (info.get('State') or {}).get('Running') else None
def leftovers():
    return [n for n in sh('docker', 'ps', '-a', '--format', '{{.Names}}').stdout.split() if n.startswith(main) and n != main]

sh('docker', 'network', 'create', 'symplax_net')
try:
    ok, why, runtime = deploy_bg(BOT_V1)
    check('a first deploy of an app that keeps running succeeds', ok and why is None, (why, runtime))
    check('it is running under the app\'s usual name, marked as a background app',
          running_image() == BOT_V1 and (ns['_inspect_json'](main)['Config']['Labels'] or {}).get('symplax.background') == '1')
    check('with its variables and volume', any('v1 up as buddy bot' in l['msg'] for l in runtime) and sh('docker', 'exec', main, 'test', '-s', '/data/ticks').returncode == 0, runtime)
    check('and nothing listens or is published', not (ns['_inspect_json'](main)['NetworkSettings'].get('Ports') or {}))

    first = ns['_inspect_json'](main)['Id']
    ok, why, _ = deploy_bg(BOT_V2)
    check('a new version replaces it', ok and running_image() == BOT_V2 and ns['_inspect_json'](main)['Id'] != first)
    check('the old version is gone, not left beside it', leftovers() == [], leftovers())
    check('the volume carried over', sh('docker', 'exec', main, 'test', '-s', '/data/ticks').returncode == 0)
    check('the old version is stopped before the new one starts, and the log says so in order',
          logs[-3:] == ['Stopping the running version...', 'Starting the new version...', 'Making sure it keeps running (4s)...'], logs)

    v2 = ns['_inspect_json'](main)['Id']
    logs.clear()
    ok, why, runtime = deploy_bg(CRASH)
    check('a version that crashes on start fails, as a crash', not ok and why == 'BACKGROUND_CRASHED', why)
    check('with its own last words for the dashboard', any('DISCORD_TOKEN is not set' in l['msg'] for l in runtime), runtime)
    check('and the previous version is running again, the same container', running_image() == BOT_V2 and ns['_inspect_json'](main)['Id'] == v2)
    check('the user is told it is back', logs[-1] == 'The previous version is running again.', logs)
    check('nothing is left behind', leftovers() == [], leftovers())

    ok, why, runtime = deploy_bg(JOB)
    check('a job that finishes and exits fails as exited, not crashed', not ok and why == 'BACKGROUND_EXITED' and any('sent 12 emails' in l['msg'] for l in runtime), (why, runtime))
    check('and the previous version is running again', running_image() == BOT_V2)

    sh('docker', 'rm', '-f', main)
    logs.clear()
    ok, why, _ = deploy_bg(CRASH)
    check('a first deploy that crashes leaves no container at all', not ok and ns['_inspect_json'](main) is None and leftovers() == [])
    check('and does not claim to have restored anything', 'The previous version is running again.' not in logs, logs)

    ok, why, _ = deploy_bg(BOT_V1, steady=1)
    sh('docker', 'stop', main)
    ok, why, _ = deploy_bg(BOT_V2)
    check('an app that was stopped is replaced and runs', ok and running_image() == BOT_V2)
finally:
    for n in sh('docker', 'ps', '-a', '--format', '{{.Names}}').stdout.split():
        if n.startswith(main):
            sh('docker', 'rm', '-f', n)
    sh('docker', 'volume', 'rm', vol)
    for img in (BOT_V1, BOT_V2, CRASH, JOB):
        sh('docker', 'rmi', img)
done()
