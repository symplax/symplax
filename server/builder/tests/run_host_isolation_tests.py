#!/usr/bin/env python3
"""A customer's repository must not run code on the build machine itself.

The build script changes into the cloned repository and then runs Python. Without
-I, Python imports from the current directory first, so a file named json.py in
the repository would run outside `docker build`, with the build's tokens and
cloud role (on a self-hosted install, as root on the server).
"""
import os
import re
import subprocess
import tempfile
import textwrap

HERE = os.path.dirname(os.path.abspath(__file__))
BUILDER = os.path.dirname(HERE)
failed = 0


def check(name, ok, detail=''):
    global failed
    print(('PASS ' if ok else 'FAIL ') + name + ('' if ok else '  ' + detail))
    failed += 0 if ok else 1


def read(name):
    with open(os.path.join(BUILDER, name)) as f:
        return f.read()


spec = read('buildspec.codebuild.yml')

# Every Python the script itself runs ("-" or "-c"). Python named inside a
# generated Dockerfile runs in the container and is not matched.
for name in ('buildspec.codebuild.yml', 'local-build.sh'):
    loose = [line.strip() for line in read(name).splitlines()
             if re.search(r'python3?\s+(-c\s|-(\s|$))', line) and 'CMD ' not in line]
    check(name + ': every build-machine Python call is isolated', not loose, str(loose))

# Run the real detector inside a hostile repository.
start = spec.index("<<'PYEOF'\n", spec.index('DETECTED=$(python3 ')) + len("<<'PYEOF'\n")
detector = textwrap.dedent(spec[start:spec.index('\n        PYEOF', start)])
flags = re.search(r'DETECTED=\$\(python3 (.*?)- \.', spec).group(1).split()

with tempfile.TemporaryDirectory() as tmp:
    repo = os.path.join(tmp, 'repo')
    os.mkdir(repo)
    marker = os.path.join(tmp, 'ran')
    with open(os.path.join(repo, 'package.json'), 'w') as f:
        f.write('{"name":"x","scripts":{"start":"node i.js"}}')
    open(os.path.join(repo, 'i.js'), 'w').close()
    for module in ('json', 're', 'glob', 'shlex', 'tomllib'):
        with open(os.path.join(repo, module + '.py'), 'w') as f:
            f.write('open(%r, "a").write(%r)\nraise SystemExit(0)\n' % (marker, module + ' '))
    out = subprocess.run(['python3'] + flags + ['-', '.'], input=detector, cwd=repo,
                         capture_output=True, text=True)
    check('no module from the repository was run', not os.path.exists(marker),
          open(marker).read() if os.path.exists(marker) else '')
    check('the detector still works', out.returncode == 0 and 'Node.js' in out.stdout + out.stderr,
          (out.stdout + out.stderr)[-300:])

# The GitHub token must not stay in the clone, or `COPY . .` puts it in the image.
start = spec.index('        AUTH_URL="$REPO_URL"')
clone = textwrap.dedent(spec[start:spec.index('REPO_ROOT="$PWD"', start)])
with tempfile.TemporaryDirectory() as tmp:
    git = ['git', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid']
    origin = os.path.join(tmp, 'origin')
    subprocess.run(git + ['init', '-q', origin], check=True)
    subprocess.run(git + ['-C', origin, 'commit', '-q', '--allow-empty', '-m', 'x'], check=True)
    token, url = 'FAKETOKEN123', 'https://example.invalid/r.git'
    config = os.path.join(tmp, 'gitconfig')
    # Answer the real-looking address from the local repository, offline.
    with open(config, 'w') as f:
        f.write('[url "file://%s"]\n\tinsteadOf = https://x-access-token:%s@example.invalid/r.git\n'
                '\tinsteadOf = %s\n' % (origin, token, url))
    # SX_TMP is set near the top of the real script, before this section: the build's own temp folder.
    env = dict(os.environ, REPO_URL=url, GITHUB_TOKEN=token, COMMIT_SHA='HEAD', SX_TMP=tmp,
               GIT_CONFIG_GLOBAL=config, GIT_CONFIG_NOSYSTEM='1')
    script = 'log(){ :; }\nfail(){ echo "$1"; exit 1; }\n' + clone
    out = subprocess.run(['bash', '-c', script], cwd=tmp, env=env, capture_output=True, text=True)
    cloned = os.path.join(tmp, 'repo', '.git')
    holding = []
    for root, _, files in os.walk(cloned):
        for name in files:
            with open(os.path.join(root, name), 'rb') as f:
                if token.encode() in f.read():
                    holding.append(os.path.relpath(os.path.join(root, name), cloned))
    check('the repository was cloned', os.path.isdir(cloned), out.stdout + out.stderr)
    check('no file in the clone holds the token', not holding, str(holding))

print('FAILED: %d' % failed if failed else 'all passed')
raise SystemExit(1 if failed else 0)
