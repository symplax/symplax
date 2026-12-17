"""
Cleaning up a server leaves its apps and databases alone.

Cleanup ran `docker container prune`, which removes every stopped container. A
stopped database is a stopped container: its data stayed in the volume, but
Start then had nothing to start, and said "Database started" anyway. Cleanup
now removes only stopped containers that are neither Symplax's nor named by the
API, and start_database says when it did not start.

This runs the agent's own selection against real stopped containers on real
Docker (made from an image already here, never pulled, and removed after), and
reads the actions as they land on a server. Nothing else on this machine is
pruned. Skipped, loudly, when there is no Docker.

    python3 tests/run_safe_prune_tests.py
"""
import os, re, subprocess, sys, uuid

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.join(HERE, '..')
rendered = subprocess.run(['npx', 'tsx', '-e', "process.stdout.write(require('./src/lib/agent-template').agentScript)"],
                          cwd=SERVER, capture_output=True, text=True)
if rendered.returncode != 0 or not rendered.stdout.startswith('#!'):
    print('FAIL  could not render the agent: ' + rendered.stderr[-300:]); sys.exit(1)
SRC = rendered.stdout

passed, failures = 0, []
def check(name, cond, detail=''):
    global passed
    if cond:
        passed += 1; print('ok    ' + name)
    else:
        failures.append(name); print('FAIL  ' + name + ('\n        ' + detail if detail else ''))

def branch(atype):
    m = re.search(r"^        elif atype == '%s':\n(.*?)(?=^        elif atype == )" % atype, SRC, re.S | re.M)
    return m.group(1) if m else ''

prune = branch('prune_docker')
check('cleanup no longer prunes every stopped container', bool(prune) and 'container prune' not in prune and 'stopped_containers_to_remove(payload.get(\'keep\'))' in prune)
check('and still clears build cache and unused images', "'builder', 'prune'" in prune and "prune_images('-a'" in prune)
# Deleting one app while another installs: Docker's cleanup deleted the running pull's layers.
import threading, time, types
m = re.search(r'^IMAGES_LOCK = .*?(?=^def check_health)', SRC, re.S | re.M)
ran = []
def slow_prune(cmd, **_):
    ran.append(cmd); time.sleep(0.4); return types.SimpleNamespace(stdout='', returncode=0)
g = {'threading': threading, 'subprocess': types.SimpleNamespace(run=slow_prune)}
exec(m.group(0), g)
with g['image_arriving']():
    with g['image_arriving'](): pass
    g['prune_images_quietly']()
    check('no cleanup while an image is being downloaded, even after another finished', ran == [])
g['prune_images_quietly']()
check('cleanup runs again once nothing is arriving', len(ran) == 1)
t = threading.Thread(target=g['prune_images_quietly']); t.start(); time.sleep(0.1); t0 = time.time()
with g['image_arriving'](): waited = time.time() - t0
t.join()
check('a download waits for a cleanup already running', waited > 0.2, waited)
try:
    with g['image_arriving'](): raise ValueError()
except ValueError: pass
g['prune_images_quietly']()
check('a failed download does not block cleanup for good', len(ran) == 3, len(ran))
check('every pull is protected', len(re.findall(r"'docker', 'pull'", SRC)) == 3 == len(re.findall(r"with image_arriving\(\):\n +(?:stream_command\(|pull_res = |)(?:subprocess\.run\()?\['docker', 'pull'", SRC)))
check('and no cleanup goes around it', SRC.count("'image', 'prune'") == 1 and 'docker image prune' not in SRC.replace('docker image prune -a only', '').replace('docker image prune, or None', ''))
check('the action that pruned volumes, and with them a stopped database\'s data, is gone', "atype == 'system_prune'" not in SRC and 'volume prune' not in SRC)
start = branch('start_database')
check('starting a database reports failure when docker could not start it', 'returncode == 0' in start and "'failed'" in start)
check('the agent is 2.1.50 or later',
      tuple(map(int, re.search(r"VERSION   = '([0-9.]+)'", SRC).group(1).split('.'))) >= (2, 1, 50))

m = re.search(r"^def stopped_containers_to_remove\(keep\):\n.*?(?=^def )", SRC, re.S | re.M)
check('the selection is one function the action calls', bool(m))
if not m:
    print('\n%d passed, %d failed' % (passed, len(failures))); sys.exit(1)
ns = {'subprocess': subprocess}
exec(m.group(0), ns)
pick = ns['stopped_containers_to_remove']
check('with no list from the API, nothing is removed', pick(None) == [])

if subprocess.run(['docker', 'info'], capture_output=True).returncode != 0:
    print('SKIP  docker is not available, so the selection was not exercised')
    print('\n%d passed, %d failed' % (passed, len(failures))); sys.exit(1 if failures else 0)

images = subprocess.run(['docker', 'images', '--format', '{{.Repository}}:{{.Tag}}'], capture_output=True, text=True).stdout.split()
image = next((i for i in images if '<none>' not in i), None)
if not image:
    print('SKIP  no local image to make test containers from')
    print('\n%d passed, %d failed' % (passed, len(failures))); sys.exit(1 if failures else 0)

tag = uuid.uuid4().hex[:8]
names = {k: f'{k}-{tag}' for k in ('symplax-db-shop', 'symplax_app_x', 'app_y', 'adopted', 'leftover')}
names['symplax-db-shop'] = f'symplax-db-shop-{tag}'
try:
    for n in names.values():
        subprocess.run(['docker', 'create', '--name', n, image], capture_output=True, check=True)
    mine = lambda out: sorted(n for n in out if n.endswith(tag))
    chosen = mine(pick([names['adopted']]))
    check('a stopped database, a stopped app and an adopted container are kept; only the leftover goes', chosen == [names['leftover']], str(chosen))
    check('and Symplax\'s own names are kept even when the API forgot them', mine(pick([])) == sorted([names['adopted'], names['leftover']]), str(mine(pick([]))))
finally:
    subprocess.run(['docker', 'rm', '-f'] + list(names.values()), capture_output=True)

print('\n%d passed, %d failed' % (passed, len(failures)))
sys.exit(1 if failures else 0)
