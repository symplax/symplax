"""
Apps must never hand out .git or .env, whatever their folder holds.

Builds left the clone token in .git/config, and an app that serves its whole
folder gave it to anyone. Checks the agent's web config on its own, then serves
it from a real nginx. The nginx part is skipped, by name, when nginx:alpine is
not already on this machine.

    python3 tests/run_hidden_files_tests.py
"""
import os, re, subprocess, tempfile, time
SERVER = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
src = subprocess.run(['npx','tsx','-e',"process.stdout.write(require('./src/lib/agent-template').agentScript)"],cwd=SERVER,capture_output=True,text=True).stdout
d = tempfile.mkdtemp(prefix='hidden-')
src = src.replace('/etc/nginx/sites-enabled/', d + '/')
ns = {'os': os}
for name in ['_proxy_lines','with_hidden_files_closed','close_hidden_files','make_nginx_conf']:
    m = re.search(r'^def ' + name + r'\(.*?(?=^def |^# ──|^[A-Z_]+ *=)', src, re.S | re.M)
    assert m, name
    exec(m.group(0), ns)

passed=[0]; fails=[]
def check(n,c,d=''):
    if c: passed[0]+=1; print('ok   ',n)
    else: fails.append(n); print('FAIL ',n, d)

class FakeOs:
    """nginx -t answers what the test says."""
    def __init__(self): self.test_result, self.calls = 0, []
    def system(self, c):
        self.calls.append(c); return self.test_result if c == 'nginx -t' else 0
    def __getattr__(self, n): return getattr(os, n)
fake = FakeOs(); ns['os'] = fake

closed = ns['with_hidden_files_closed']
new = ns['make_nginx_conf'](['example.com'], '10.0.0.2', 80)
check('a new config carries the rule', new.count('(git|svn|hg|env)') == 1, new)
check('asking twice adds nothing', closed(new) == new)

old = 'server {\n    server_name a.com;\n    location / {\n        proxy_pass http://10.0.0.2:80;\n    }\n    listen 443 ssl; # managed by Certbot\n}\n'
check('a config certbot edited gets it', '(git|svn|hg|env)' in closed(old))
check('and keeps certbot\'s lines', '# managed by Certbot' in closed(old))
redirect = 'server {\n    listen 80;\n    location / {\n        return 301 https://b.com$request_uri;\n    }\n}\n'
check('a redirect with no app behind it is left alone', closed(redirect) == redirect)

open(d + '/app_abc.conf','w').write(old)
open(d + '/symplax_app_def.conf','w').write(old)
open(d + '/mine.conf','w').write(old)
check('existing app configs are updated', ns['close_hidden_files']() == 2)
check('a site the owner wrote is not touched', open(d + '/mine.conf').read() == old)
fake.calls.clear()
check('the next pass changes and reloads nothing', ns['close_hidden_files']() == 0 and not fake.calls, fake.calls)

open(d + '/app_abc.conf','w').write(old); fake.test_result = 256; fake.calls.clear()
check('when nginx refuses, nothing is changed', ns['close_hidden_files']() == 0 and open(d + '/app_abc.conf').read() == old)
check('and nginx is not reloaded', 'nginx -s reload' not in fake.calls, fake.calls)

# ── a real nginx ─────────────────────────────────────────────────────────────
if subprocess.run(['docker','image','inspect','nginx:alpine'],capture_output=True).returncode != 0:
    print('skip  real nginx: nginx:alpine is not on this machine')
else:
    ns['os'] = os
    conf = ns['make_nginx_conf'](['app.test'], '127.0.0.1', 8081)
    stand_in = 'server { listen 8081; location / { return 200 reached; } }\n'
    open(d + '/real.conf','w').write(conf + stand_in)
    name = 'hidden-files-test-%d' % os.getpid()
    subprocess.run(['docker','run','-d','--rm','--name',name,'-v',d + '/real.conf:/etc/nginx/conf.d/default.conf:ro','nginx:alpine'],capture_output=True)
    try:
        time.sleep(2)
        def get(path):
            r = subprocess.run(['docker','exec',name,'curl','-s','-o','/dev/null','-w','%{http_code}','--path-as-is','-H','Host: app.test','http://127.0.0.1' + path],capture_output=True,text=True)
            return r.stdout
        for p in ['/.git/config','/.git','/.env','/.env.production','/a/b/.git/HEAD','/%2egit/config','/.svn/entries']:
            check('refused: ' + p, get(p) == '404', get(p))
        for p in ['/','/.well-known/acme-challenge/x','/env','/.github-page','/docs/git/config']:
            check('still reaches the app: ' + p, get(p) == '200', get(p))
    finally:
        subprocess.run(['docker','rm','-f',name],capture_output=True)

print('FAILED: %d' % len(fails) if fails else '%d passed' % passed[0])
raise SystemExit(1 if fails else 0)
