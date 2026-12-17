"""
Runs the agent's own backup and restore actions, as they land on a server, against real database containers on real
Docker. Only the API and the file store are stand-ins.
"""
import importlib.util, os, shutil, subprocess, sys, tempfile, time

HERE = os.path.dirname(os.path.abspath(__file__))


def load_agent():
    env = dict(os.environ)
    src = subprocess.run(['npx', 'tsx', '-e', "process.stdout.write(require('./src/lib/agent-template').agentScript)"],
                         cwd=os.path.join(HERE, '..'), capture_output=True, text=True, check=True, env=env).stdout
    work = tempfile.mkdtemp(prefix='sx-agent-')
    with open(os.path.join(work, 'agent.py'), 'w') as f:
        f.write(src)
    # The agent runs on Linux, where zcat reads gzip. A Mac's zcat does not.
    with open(os.path.join(work, 'zcat'), 'w') as f:
        f.write('#!/bin/sh\nexec gzip -dc "$@"\n')
    os.chmod(os.path.join(work, 'zcat'), 0o755)
    os.environ['PATH'] = work + os.pathsep + os.environ['PATH']
    os.environ.update({'SYMPLAX_API_URL': 'http://127.0.0.1:9', 'SYMPLAX_SERVER_ID': 'srv1', 'SYMPLAX_AGENT_SECRET': 's'})
    spec = importlib.util.spec_from_file_location('sx_agent', os.path.join(work, 'agent.py'))
    agent = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(agent)
    return agent, work


class Bench:
    def __init__(self):
        self.agent, self.work = load_agent()
        self.posted = []
        self.store = {}
        self.n = 0
        self.agent.api_post = lambda path, body: self.posted.append((path, body)) or {'success': True}
        self.agent.upload_file = lambda url, path: shutil.copyfile(path, self.file(url))
        self.agent.fetch_backup = lambda url, path, *a, **k: shutil.copyfile(self.store[url], path)

    def file(self, key):
        self.store[key] = os.path.join(self.work, key.replace('/', '_'))
        return self.store[key]

    def act(self, kind, engine, container, database, username, password, key):
        """Runs one action and gives back (status, message) as the API would hear them."""
        self.n += 1
        url_field = 'uploadUrl' if kind == 'database_backup' else 'downloadUrl'
        self.posted.clear()
        self.agent.handle_action({'id': 'a%d' % self.n, 'type': kind, 'payload': {
            'databaseId': 'd1', 'backupId': 'b%d' % self.n, url_field: key, 'engine': engine, 'containerName': container,
            'databaseName': database, 'username': username, 'password': password}})
        results = [b for p, b in self.posted if p == '/agent/action-result']
        if not results:
            return 'silent', ''
        return results[-1]['status'], results[-1]['result'].get('message', '')


def docker_available():
    return subprocess.run(['docker', 'info'], capture_output=True).returncode == 0


def run(*args, **kw):
    return subprocess.run(list(args), capture_output=True, text=True, **kw)


def wait_until(ready, what, seconds=120):
    end = time.monotonic() + seconds  # not the wall clock, which jumps when a laptop sleeps
    while time.monotonic() < end:
        if ready():
            return
        time.sleep(1)
    raise SystemExit('gave up waiting for ' + what)
