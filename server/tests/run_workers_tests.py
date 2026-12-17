"""
Workers, for real: the agent's sync_workers on real Docker.

A stand-in app container is made the way a deploy makes one, then workers are
started from it, changed, broken and removed. Uses redis:7-alpine as the app's
image (it has sh); skipped, by name, when that image is not on this machine.

    python3 tests/run_workers_tests.py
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

check('the agent is 2.1.55 or later',
      tuple(map(int, re.search(r"VERSION   = '([0-9.]+)'", SRC).group(1).split('.'))) >= (2, 1, 55))
block = re.search(r"^# ── workers ─.*?(?=^def nginx_server_names)", SRC, re.S | re.M)
check('the worker helpers are in the agent', bool(block))
for action in ('workers_sync', 'workers_status', 'worker_restart'):
    check(f'the agent handles {action}', f"elif atype == '{action}':" in SRC)
deploy = SRC[SRC.index("elif atype == 'app_pull_deploy':"):SRC.index("elif atype == 'app_rollback':")]
rollback = SRC[SRC.index("elif atype == 'app_rollback':"):SRC.index("elif atype == 'app_update_domain':")]
check('a deploy moves the workers onto the new version', "report_workers(app_id, payload.get('workers'))" in deploy)
check('so does a rollback', "report_workers(app_id, payload.get('workers'))" in rollback)
remove = SRC[SRC.index("elif atype == 'app_remove':"):SRC.index("elif atype == 'app_backup':")]
check('removing an app removes its workers', 'remove_workers(app_id)' in remove)
if not block:
    done()

ns = {'subprocess': subprocess, 'json': json, 'time': time, 'os': os}
exec(block.group(0), ns)

if subprocess.run(['docker', 'info'], capture_output=True).returncode != 0:
    print('SKIP  docker is not available'); done()
if 'redis:7-alpine' not in subprocess.run(['docker', 'images', '--format', '{{.Repository}}:{{.Tag}}'], capture_output=True, text=True).stdout.split():
    print('SKIP  redis:7-alpine is not here, so no worker was started'); done()

app = 'wt' + uuid.uuid4().hex[:8]
main = 'symplax_app_' + app
vol = 'symplax-test-' + app
def sh(*a): return subprocess.run(list(a), capture_output=True, text=True)
def cid(name): return sh('docker', 'inspect', '-f', '{{.Id}}', name).stdout.strip()
def logs(name): return sh('docker', 'logs', name).stdout
sh('docker', 'network', 'create', 'symplax_net')
try:
    sh('docker', 'run', '-d', '--name', main, '--network', 'symplax_net', '--memory', '256m', '-e', 'APP_SECRET=s3cret value', '-v', vol + ':/data', 'redis:7-alpine')
    sh('docker', 'exec', main, 'sh', '-c', 'echo from-the-app > /data/shared.txt')
    loop = 'while true; do echo "tick $APP_SECRET $(cat /data/shared.txt)"; sleep 1; done'
    states = ns['sync_workers'](app, [{'id': 'w1', 'name': 'queue', 'command': loop}])
    wname = 'symplax_worker_' + app + '_w1'
    check('a worker starts and is reported running', states and states[0]['status'] == 'running', states)
    out = logs(wname)
    check('it has the app\'s variables and volumes', 'tick s3cret value from-the-app' in out, out[-300:])
    info = json.loads(sh('docker', 'inspect', wname).stdout)[0]
    check('it restarts on its own and runs on the app\'s network', info['HostConfig']['RestartPolicy']['Name'] == 'unless-stopped' and 'symplax_net' in info['NetworkSettings']['Networks'])
    check('with the app\'s memory limit and image', info['HostConfig']['Memory'] == 256 * 1024 * 1024 and info['Image'] == json.loads(sh('docker', 'inspect', main).stdout)[0]['Image'])

    first = cid(wname)
    ns['sync_workers'](app, [{'id': 'w1', 'name': 'queue', 'command': loop}, {'id': 'w2', 'name': 'other', 'command': 'sleep 3600'}])
    check('adding another worker leaves the first one running, not restarted', cid(wname) == first)
    check('and starts the new one', ns['worker_states'](app, [{'id': 'w2'}])[0]['status'] == 'running')

    ns['sync_workers'](app, [{'id': 'w1', 'name': 'queue', 'command': loop + ' # changed'}, {'id': 'w2', 'name': 'other', 'command': 'sleep 3600'}])
    check('changing its command replaces it', cid(wname) != first)

    bad = ns['sync_workers'](app, [{'id': 'w1', 'name': 'queue', 'command': 'echo "could not connect to redis" >&2; exit 3'}])
    check('a worker that exits is reported as crashing, with its last words', bad[0]['status'] == 'crashing' and 'could not connect' in bad[0].get('logTail', ''), bad)
    check('one that is no longer listed is removed', sh('docker', 'inspect', 'symplax_worker_' + app + '_w2').returncode != 0)

    # A new version of the app: the worker follows it.
    good = [{'id': 'w1', 'name': 'queue', 'command': 'sleep 3600'}]
    ns['sync_workers'](app, good)
    before = cid(wname)
    sh('docker', 'rm', '-f', main)
    sh('docker', 'run', '-d', '--name', main, '--network', 'symplax_net', '-e', 'APP_SECRET=v2', '-v', vol + ':/data', 'redis:7-alpine', 'redis-server', '--port', '6380')
    ns['sync_workers'](app, good)
    env = json.loads(sh('docker', 'inspect', wname).stdout)[0]['Config']['Env']
    check('after a deploy the worker is replaced with the new version\'s variables', cid(wname) != before and 'APP_SECRET=v2' in env, env)

    ns['sync_workers'](app, good + [{'id': 'x;rm -rf /', 'name': 'evil', 'command': 'sleep 1'}])
    check('a worker id that is not a plain id is never put in a container name', 'rm -rf' not in sh('docker', 'ps', '-a', '--format', '{{.Names}}').stdout)

    # Same image, new variables: what a redeploy after editing Variables looks like.
    before = cid(wname)
    sh('docker', 'rm', '-f', main)
    sh('docker', 'run', '-d', '--name', main, '--network', 'symplax_net', '-e', 'APP_SECRET=v3', '-v', vol + ':/data', 'redis:7-alpine', 'redis-server', '--port', '6380')
    ns['sync_workers'](app, good)
    check('a changed variable alone restarts the worker with it', cid(wname) != before and 'APP_SECRET=v3' in json.loads(sh('docker', 'inspect', wname).stdout)[0]['Config']['Env'])

    ns['remove_workers'](app)
    check('removing the app removes every worker', not [n for n in sh('docker', 'ps', '-a', '--format', '{{.Names}}').stdout.split() if n.startswith('symplax_worker_' + app)])

    sh('docker', 'rm', '-f', main)
    try:
        ns['sync_workers'](app, good)
        check('with no app running, it says to deploy first', False)
    except Exception as e:
        check('with no app running, it says to deploy first', 'Deploy it first' in str(e), e)
finally:
    for n in sh('docker', 'ps', '-a', '--format', '{{.Names}}').stdout.split():
        if app in n:
            sh('docker', 'rm', '-f', n)
    sh('docker', 'volume', 'rm', '-f', vol)
done()
