"""
www.example.com and example.com: the agent's redirect for the other name.

Writes the alias files from the agent as it lands on a server, then serves them
from a real nginx and checks the redirect, the certificate challenge and the
app itself. The nginx part is skipped, by name, when nginx:alpine and
curlimages/curl are not already on this machine.

    python3 tests/run_www_redirect_tests.py
"""
import os, re, subprocess, sys, tempfile, time
SERVER = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
src = subprocess.run(['npx','tsx','-e',"process.stdout.write(require('./src/lib/agent-template').agentScript)"],cwd=SERVER,capture_output=True,text=True).stdout
d = tempfile.mkdtemp(prefix='wwwtest-')
src = src.replace('/etc/nginx/sites-enabled/', d + '/')
ns = {'os': os}
for name in ['_proxy_lines','with_hidden_files_closed','make_nginx_conf','write_alias_redirects','nginx_server_names','alias_names','allow_long_names','write_app_nginx']:
    m = re.search(r'^def ' + name + r'\(.*?(?=^def |^# ──|^[A-Z_]+ *=)', src, re.S | re.M)
    assert m, name
    exec(m.group(0), ns)
ns['os'].system = lambda c: 0   # no nginx reload here
passed=[0]; fails=[]
def check(n,c,d=''):
    if c: passed[0]+=1; print('ok   ',n)
    else: fails.append(n); print('FAIL ',n, d)
conf = d + '/app_abc.conf'
ns['write_app_nginx'](conf, ['example.com','myapp.symplax.app'], 'app', 80, [{'from':'www.example.com','to':'example.com'}])
alias = d + '/app_abc_alias_www.example.com.conf'
check('the alias gets its own file', os.path.exists(alias))
check('alias_names reads it back', ns['alias_names']('abc') == ['www.example.com'])
# certbot-managed and same target: left alone
open(alias,'a').write('# managed by letsencrypt certbot\n'); before=open(alias).read()
ns['write_app_nginx'](conf, ['example.com'], 'app', 80, [{'from':'www.example.com','to':'example.com'}])
check('a certbot-managed alias with the same target is left alone', open(alias).read()==before)
# None leaves it
ns['write_app_nginx'](conf, ['example.com'], 'app', 80, None)
check('an older API (no redirects) leaves aliases as they are', os.path.exists(alias))
# bad names ignored
ns['write_alias_redirects']('abc', [{'from':'www.example.com','to':'example.com'},{'from':'evil.com;\n}','to':'x.com'}])
check('a name that is not a plain hostname is never written', len(os.listdir(d))==2, os.listdir(d))
# domain switched to www: alias is now the apex
ns['write_app_nginx'](conf, ['www.example.com'], 'app', 80, [{'from':'example.com','to':'www.example.com'}])
check('switching to www swaps the alias and drops the old one', sorted(os.listdir(d))==['app_abc.conf','app_abc_alias_example.com.conf'], os.listdir(d))
ns['write_app_nginx'](conf, ['www.example.com'], 'app', 80, [])
check('turning it off removes the alias file', os.listdir(d)==['app_abc.conf'])
check('the names nginx answers to are read from every site', ns['nginx_server_names']() >= {'www.example.com'} and 'example.com' not in ns['nginx_server_names'](), ns['nginx_server_names']())
# The certificate request: the redirect is written first, and a name no site answers to is refused.
ssl = re.search(r"elif atype == 'enable_ssl':(.*?)cmd = \['certbot'", src, re.S).group(1)
check('a certificate request writes the www redirect before certbot runs', 'write_alias_redirects(app_id' in ssl)
check('and refuses a name no site answers to, instead of letting certbot pick one', 'not in nginx_server_names()' in ssl and 'raise Exception' in ssl.split('not in nginx_server_names()')[1][:200])
# real nginx: final layout example.com main + www alias, with a certbot-style challenge location
ns['write_app_nginx'](conf, ['example.com'], 'app', 80, [{'from':'www.example.com','to':'example.com'}])
a=open(alias).read().replace('    location / {', '    location = /.well-known/acme-challenge/tok { return 200 "challenge-ok"; }\n    location / {')
open(alias,'w').write(a)
tag=str(os.getpid()); net='wwwnet'+tag
def sh(*a): return subprocess.run(a,capture_output=True,text=True)
have=set(sh('docker','images','--format','{{.Repository}}:{{.Tag}}').stdout.split())
if not {'nginx:alpine','curlimages/curl:8.10.1'} <= have:
    print('SKIP  nginx:alpine or curlimages/curl:8.10.1 is not here, so no real nginx served the redirect')
    print('\n%d passed, %d failed'%(passed[0],len(fails))); sys.exit(1 if fails else 0)
sh('docker','network','create',net)
try:
    sh('docker','run','-d','--name','app'+tag,'--network',net,'--network-alias','app','nginx:alpine')
    r=sh('docker','run','-d','--name','ngx'+tag,'--network',net,'-v',d+':/etc/nginx/conf.d:ro','nginx:alpine')
    time.sleep(2)
    t=sh('docker','exec','ngx'+tag,'nginx','-t')
    check('nginx accepts the config', t.returncode==0, t.stderr[-400:])
    def curl(host, path):
        return sh('docker','run','--rm','--network',net,'curlimages/curl:8.10.1','-s','-o','/dev/null','-w','%{http_code} %{redirect_url}','-H','Host: '+host,'http://ngx'+tag+path).stdout
    out=curl('www.example.com','/menu?x=1')
    check('www redirects permanently to the domain, keeping path and query', out=='301 http://example.com/menu?x=1', out)
    out=curl('www.example.com','/.well-known/acme-challenge/tok')
    check('the certificate challenge on www is answered, not redirected', out.startswith('200'), out)
    out=curl('example.com','/')
    check('the domain itself still serves the app', out.startswith('200'), out)
finally:
    sh('docker','rm','-f','app'+tag,'ngx'+tag); sh('docker','network','rm',net)
print('\n%d passed, %d failed'%(passed[0],len(fails))); sys.exit(1 if fails else 0)
