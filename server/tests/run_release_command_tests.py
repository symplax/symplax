"""
The release command, run for real.

The agent runs it before the new version starts, in a one-off container. The
whole point is an ordering, and an ordering is only proven by running it, so this
pulls run_release_command out of the agent as it would land on a server and runs
it against real Docker with a stand-in for the API.

    python3 tests/run_release_command_tests.py

Needs Docker and the alpine image. Skipped, loudly, when Docker is not there.
"""
import os, re, subprocess, sys, textwrap, uuid

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = open(os.path.join(HERE, '..', 'src', 'lib', 'agent-template.ts')).read()

passed, failures = 0, []
def check(name, cond, detail=''):
    global passed
    if cond:
        passed += 1; print('ok    ' + name)
    else:
        failures.append(name); print('FAIL  ' + name + ('\n        ' + detail if detail else ''))

if subprocess.run(['docker', 'info'], capture_output=True).returncode != 0:
    print('SKIP  docker is not available, so the release command was not exercised')
    sys.exit(0)

m = re.search(r"^def run_release_command\(.*?(?=^def zip_directory)", SRC, re.S | re.M)
if not m:
    print('FAIL  run_release_command is not in the agent'); sys.exit(1)

logs = []
def make(timeout=None):
    code = m.group(0)
    if timeout:
        assert 'timeout=300' in code
        code = code.replace('timeout=300', 'timeout=%d' % timeout)
    def api_post(path, payload):
        logs.append(payload.get('message', ''))
    ns = {'subprocess': subprocess, 'api_post': api_post}
    exec(code, ns)
    return ns['run_release_command']

def docker(*a):
    return subprocess.run(['docker'] + list(a), capture_output=True, text=True)

tag = uuid.uuid4().hex[:8]
vol = 'rc_test_vol_' + tag
net_made = docker('network', 'create', 'symplax_net').returncode == 0
peer = 'rc-peer-' + tag
docker('run', '-d', '--name', peer, '--network', 'symplax_net', 'alpine', 'sleep', '120')
docker('image', 'inspect', 'alpine')  # present, or pulled by the run above

try:
    run = make()

    # The case that started this. The app refuses to start until a migration has
    # run, so a release command that waits for the app to be up can never run.
    # Here the "app" is a command that fails unless the migration's marker exists.
    logs.clear()
    ok, detail = run('app1' + tag, 'alpine', 'touch /data/migrated && echo applied 3 migrations',
                     [], ['-v', vol + ':/data'], 256)
    check('the release command runs with no app running, and succeeds', ok, detail)
    app_boot = docker('run', '--rm', '-v', vol + ':/data', 'alpine', 'sh', '-c', 'test -f /data/migrated && echo booted')
    check('so the app that refuses to start without the migration can start afterwards', app_boot.stdout.strip() == 'booted')
    check('what it printed reaches the deploy log', any('applied 3 migrations' in l for l in logs), str(logs))
    check('and the log says it completed', any('Release command completed' in l for l in logs))

    # It sees what the app will see.
    logs.clear()
    ok, _ = run('app2' + tag, 'alpine', 'echo "db=$DATABASE_URL" && test -f /data/migrated && echo volume-shared',
                ['-e', 'DATABASE_URL=postgresql://legal_app@db/legal'], ['-v', vol + ':/data'], 256)
    check('it gets the same environment variables', any('db=postgresql://legal_app@db/legal' in l for l in logs), str(logs))
    check('and the same volumes', any('volume-shared' in l for l in logs), str(logs))

    # On the network every database is reached over.
    if net_made or docker('network', 'inspect', 'symplax_net').returncode == 0:
        logs.clear()
        ok, detail = run('app3' + tag, 'alpine', 'ping -c1 -W2 ' + peer + ' >/dev/null && echo reached-db', [], [], 256)
        check('it is on symplax_net, so it can reach a database by container name', ok and any('reached-db' in l for l in logs), detail + str(logs))

    # A failure is a failure, and says how.
    logs.clear()
    ok, detail = run('app4' + tag, 'alpine', 'echo migrating; exit 3', [], [], 256)
    check('a failing release command is reported as failed', ok is False)
    check('with its exit code', detail == 'exited with code 3', detail)
    check('and its output is still in the log, so the cause is visible', any('migrating' in l for l in logs))

    # Exit 0 is not proof.
    logs.clear()
    ok, _ = run('app5' + tag, 'alpine', 'echo No migration files found', [], [], 256)
    check('exit 0 with a complaint is still success, but the log says to read it', ok and any('reported problems' in l for l in logs), str(logs))
    logs.clear()
    ok, _ = run('app6' + tag, 'alpine', 'true', [], [], 256)
    check('exit 0 with no output says so', ok and any('printed nothing' in l for l in logs), str(logs))

    # The image's own entrypoint must not wrap the command.
    build = subprocess.run(['docker', 'build', '-q', '-t', 'rc-entry-' + tag, '-'],
                           input='FROM alpine\nENTRYPOINT ["echo","WRAPPED"]\n', capture_output=True, text=True)
    if build.returncode == 0:
        logs.clear()
        ok, _ = run('app7' + tag, 'rc-entry-' + tag, 'echo direct', [], [], 256)
        check('an image entrypoint does not wrap the command', ok and any(l == 'direct' for l in logs) and not any('WRAPPED' in l for l in logs), str(logs))

    # Nothing is left behind.
    left = docker('ps', '-a', '--filter', 'name=_release', '--format', '{{.Names}}').stdout.split()
    check('the one-off containers are removed afterwards', not [n for n in left if tag in n], str(left))

    # A command that never ends is stopped, and its container with it.
    quick = make(timeout=3)
    logs.clear()
    ok, detail = quick('app8' + tag, 'alpine', 'sleep 60', [], [], 256)
    check('a command that never finishes is stopped', ok is False and 'timed out' in detail, detail)
    left = docker('ps', '-a', '--filter', 'name=_release', '--format', '{{.Names}}').stdout.split()
    check('and its container is removed, not left running', not [n for n in left if tag in n], str(left))
finally:
    docker('rm', '-f', peer)
    docker('volume', 'rm', '-f', vol)
    docker('rmi', '-f', 'rc-entry-' + tag)
    if net_made:
        docker('network', 'rm', 'symplax_net')

print('\n%d passed, %d failed' % (passed, len(failures)))
sys.exit(1 if failures else 0)
