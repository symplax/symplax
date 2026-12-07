#!/usr/bin/env python3
"""
A self-hosted build, for real: the script a customer's server runs, assembled
exactly as the API assembles it (server/src/lib/local-build.ts), run in a Linux
container against a real Docker, building a real app.

A fake API stands in for Symplax and records what the build reports to
/api/builds/log and /api/builds/complete, the same endpoints CodeBuild uses.
Checks that a Node app with no Dockerfile is detected, built from Docker Hub's
node image rather than Symplax's registry, tagged locally and never pushed; that
the completion carries the port; and that a server too small to build on is
refused with a message, before anything starts.

Needs Docker, and Node with the server's dependencies installed (for tsx).

    python3 run_local_build_tests.py
"""
import http.server
import json
import os
import platform
import shutil
import subprocess
import sys
import tempfile
import threading

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.abspath(os.path.join(HERE, '..', '..'))
HELPER = 'symplax-localbuild-test:1'

passed = 0
failures = []


def check(name, condition, detail=''):
    global passed
    if condition:
        passed += 1
        print(f'ok    {name}')
    else:
        failures.append(name)
        print(f'FAIL  {name}' + (f'\n        {detail}' if detail else ''))


class FakeApi(http.server.BaseHTTPRequestHandler):
    logs = []
    completions = []

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get('Content-Length') or 0)) or b'{}')
        if self.path == '/api/builds/log':
            FakeApi.logs.extend(m.get('message', '') for m in body.get('messages', []))
        elif self.path == '/api/builds/complete':
            FakeApi.completions.append(body)
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b'{"ok":true}')

    def log_message(self, *a):
        pass


def assemble():
    out = subprocess.run(
        ['npx', 'tsx', '-e', "process.stdout.write(require('./src/lib/local-build').localBuildScript())"],
        cwd=SERVER, capture_output=True, text=True, timeout=120,
    )
    if out.returncode != 0:
        sys.exit('could not assemble the script:\n' + out.stderr)
    return out.stdout


def helper_image():
    d = tempfile.mkdtemp()
    with open(os.path.join(d, 'Dockerfile'), 'w') as f:
        f.write('FROM docker:27-cli\nRUN apk add --no-cache bash git python3 curl coreutils util-linux procps\n')
    subprocess.run(['docker', 'build', '-q', '-t', HELPER, d], check=True, capture_output=True)
    shutil.rmtree(d)


def make_repo():
    d = tempfile.mkdtemp(prefix='sx-lb-repo-')
    with open(os.path.join(d, 'package.json'), 'w') as f:
        json.dump({'name': 'hello-local', 'version': '1.0.0', 'scripts': {'start': 'node index.js'}}, f)
    with open(os.path.join(d, 'index.js'), 'w') as f:
        f.write("require('http').createServer((q, s) => s.end('hello')).listen(process.env.PORT || 3000);\n")
    for cmd in (['git', 'init', '-q', '-b', 'main'], ['git', 'add', '.'],
                ['git', '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init']):
        subprocess.run(cmd, cwd=d, check=True)
    sha = subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=d, capture_output=True, text=True).stdout.strip()
    return d, sha


def run_build(script, repo, sha, tag, port, extra_env=None):
    FakeApi.logs, FakeApi.completions = [], []
    linux = platform.system() == 'Linux'
    api = f'http://{"127.0.0.1" if linux else "host.docker.internal"}:{port}'
    env = {
        'REPO_URL': 'file:///src', 'COMMIT_SHA': sha, 'ECR_IMAGE_URI': tag,
        'DEPLOYMENT_ID': 'dep1', 'EXECUTION_ID': 'exe1', 'SYMPLAX_API_URL': api,
        'BUILD_TOKEN': 'tok', 'ROOT_PATH': '', **(extra_env or {}),
    }
    work = tempfile.mkdtemp(prefix='sx-lb-work-')
    with open(os.path.join(work, 'build.sh'), 'w') as f:
        f.write(script)
    cmd = ['docker', 'run', '--rm', '-v', '/var/run/docker.sock:/var/run/docker.sock',
           '-v', f'{repo}:/src:ro', '-v', f'{work}:/work', '-w', '/work']
    if linux:
        cmd += ['--network', 'host']
    for k, v in env.items():
        cmd += ['-e', f'{k}={v}']
    # git refuses a repository owned by someone else unless told it is safe.
    cmd += [HELPER, 'bash', '-c', 'git config --global --add safe.directory "*"; mkdir b && cd b && bash ../build.sh']
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=900)
    shutil.rmtree(work, ignore_errors=True)
    return r


def main():
    helper_image()
    script = assemble()
    check('the script is assembled from the buildspec\'s shared sections and the local tail',
          'build_log_filter()' in script and 'Grabbing your latest code' in script and 'Cooking your Docker image on your server' in script)
    check('it holds nothing AWS: no ECR login, no push, no aws CLI',
          'aws ecr' not in script and '--push' not in script and 'get-login-password' not in script)

    srv = http.server.ThreadingHTTPServer(('0.0.0.0', 0), FakeApi)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    port = srv.server_address[1]
    repo, sha = make_repo()
    tag = f'symplax-local/app-dep1:{sha[:12]}'
    subprocess.run(['docker', 'rmi', '-f', tag], capture_output=True)

    r = run_build(script, repo, sha, tag, port)
    logs = '\n'.join(FakeApi.logs)
    done = FakeApi.completions[-1] if FakeApi.completions else {}
    check('a Node app with no Dockerfile builds on the server', r.returncode == 0 and done.get('success') is True,
          f'rc={r.returncode} completion={done}\n{r.stdout[-1500:]}\n{r.stderr[-1500:]}')
    check('detected as Node', 'Detected' in logs and 'Node' in logs, logs[-800:])
    check('the build log is sent as it goes', 'Cooking your Docker image on your server' in logs and 'Image ready' in logs)
    check('reported complete with the local tag, as CodeBuild reports its image', done.get('imageUri') == tag)
    inspect = subprocess.run(['docker', 'image', 'inspect', tag, '--format', '{{json .RepoTags}}'], capture_output=True, text=True)
    check('the image is on the server under its local name', inspect.returncode == 0 and tag in inspect.stdout, inspect.stderr)
    # The builder pulls bases inside its own container, so they are not in Docker's
    # list; the official node image is recognised by the version it declares.
    env = subprocess.run(['docker', 'image', 'inspect', tag, '--format', '{{json .Config.Env}}'], capture_output=True, text=True).stdout
    check('built from Docker Hub\'s node 20 image, not Symplax\'s registry', 'NODE_VERSION=20.' in env and '.dkr.ecr.' not in logs, env)

    r2 = run_build(script, repo, sha, tag + '-small', port, {'SX_MIN_MEM_MB': '99999999'})
    done2 = FakeApi.completions[-1] if FakeApi.completions else {}
    check('a server too small to build on is refused', r2.returncode != 0 and done2.get('success') is False)
    check('saying how much memory it needs', 'needs at least 2 GB' in (done2.get('errorMessage') or ''), done2.get('errorMessage', ''))
    check('before anything is built', 'Cooking your Docker image' not in '\n'.join(FakeApi.logs))

    subprocess.run(['docker', 'rmi', '-f', tag], capture_output=True)
    shutil.rmtree(repo, ignore_errors=True)
    srv.shutdown()
    print(f'\n{passed} passed, {len(failures)} failed')
    sys.exit(1 if failures else 0)


if __name__ == '__main__':
    main()
