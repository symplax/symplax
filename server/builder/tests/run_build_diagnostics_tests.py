"""
What the build script records about itself: how long each setup step took, and
why a clone failed. The log is shown to customers, so no credential may reach it.

The two blocks are cut out of the buildspec and run in Linux, as on a builder.

    python3 builder/tests/run_build_diagnostics_tests.py

Needs Docker.
"""
import os, re, subprocess, sys, textwrap

HERE = os.path.dirname(os.path.abspath(__file__))
SPEC = open(os.path.join(HERE, '..', 'buildspec.codebuild.yml')).read()

def block(name):
    m = re.search(r'^ *# >>> ' + name + r'\n(.*?)^ *# <<< ' + name + r'\n', SPEC, re.S | re.M)
    if not m:
        sys.exit('FAIL  the buildspec has no %s block' % name)
    return textwrap.dedent(m.group(1))

if subprocess.run(['docker', 'info'], capture_output=True).returncode:
    print('SKIP  docker is not available, so the build script was not exercised')
    sys.exit(0)

TOKEN, HUB, USER, ACCOUNT = 'ghs_SECRETtoken123', 'dckr_pat_SECRET&x/y', 'hubuser', '123456789012'
STUBS = 'log() { printf "%s|%s\\n" "${2:-info}" "$1"; }\nfail() { echo "FAIL|$1"; exit 1; }\n'

def bash(script):
    r = subprocess.run(['docker', 'run', '--rm', '-i', 'debian:stable-slim', 'bash'],
                       input=STUBS + script, capture_output=True, text=True, timeout=180)
    return r.stdout + r.stderr

passed, failures = 0, []
def check(name, cond, detail=''):
    global passed
    if cond:
        passed += 1; print('ok    ' + name)
    else:
        failures.append(name); print('FAIL  ' + name + ('\n' + detail if detail else ''))

out = bash(f'''
DOCKERHUB_TOKEN='{HUB}'; DOCKERHUB_USERNAME='{USER}'
{block('sx-timed')}
noisy() {{ sleep 0.3; echo "user $DOCKERHUB_USERNAME token $DOCKERHUB_TOKEN"; echo "denied: arn:aws:iam::{ACCOUNT}:role/x on {ACCOUNT}.dkr.ecr.us-east-1.amazonaws.com/app"; return 3; }}
timed "registry login" noisy; echo "rc=$?"
timed "builder creation" echo sx
''')
check('a step reports its time and that it failed', re.search(r'Setup: registry login took 0\.[3-9]s \(failed, exit 3\)', out) is not None, out)
check('and hands back what the command returned', 'rc=3' in out, out)
check('a successful step is kept in the machine log', re.search(r'(?m)^  sx\nSetup: builder creation took [0-9.]+s \(ok\)$', out) is not None, out)
check('and none of it is shown to the customer', not re.search(r'info\|.*(sx|builder creation)', out), out)
check('no token, user name, account number or resource name is logged',
      not any(s in out for s in (HUB, USER, ACCOUNT, 'arn:aws')), out)

out = bash(f'''
GITHUB_TOKEN='{TOKEN}'; AUTH_URL="https://x-access-token:$GITHUB_TOKEN@github.com/o/r"
git() {{ echo "Cloning into 'repo'..."; echo "remote: Repository not found."; echo "fatal: repository '$AUTH_URL/' not found (token $GITHUB_TOKEN)"; return 128; }}
{block('sx-clone')}
''')
check("git's own reason is logged as an error", 'error|git: remote: Repository not found.' in out and 'error|git: fatal: repository' in out, out)
check('the token is not in it, in the address or by itself', TOKEN not in out and 'x-access-token' not in out, out)
check('and the build still fails with the usual message', 'FAIL|Could not download your code' in out, out)

print('\n%d passed, %d failed' % (passed, len(failures)))
sys.exit(1 if failures else 0)
