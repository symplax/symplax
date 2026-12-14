"""
One app must never stop nginx for the others: no address, or a long name.

Docker 29 prints "invalid IP" for a container that is stopped, restarting or
crash-looping, where older versions printed nothing. The agent wrote the first
word into that app's nginx config, and nginx then refused every site on the
server. Runs the agent's own code, as it lands on a server, against a stand-in
for docker and a folder standing in for nginx's.

    python3 tests/run_nginx_address_tests.py
"""
import os, re, subprocess, sys, tempfile, types
SERVER = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
src = subprocess.run(['npx','tsx','-e',"process.stdout.write(require('./src/lib/agent-template').agentScript)"],cwd=SERVER,capture_output=True,text=True).stdout
d = tempfile.mkdtemp(prefix='nginxaddr-')
src = src.replace('/etc/nginx/sites-enabled/', d + '/')
ng = tempfile.mkdtemp(prefix='nginxroot-'); os.mkdir(ng + '/conf.d')
src = src.replace("'/etc/nginx/nginx.conf'", repr(ng + '/nginx.conf')).replace('/etc/nginx/conf.d', ng + '/conf.d')
says, running, reloads = {}, [], []
def run(cmd, **_):
    if cmd[:2] == ['docker', 'ps']: out = '\n'.join(running)
    elif cmd[:2] == ['docker', 'inspect']:
        out = says[cmd[-1]]
        if isinstance(out, Exception): raise out
    else: raise AssertionError('unexpected command: ' + str(cmd))
    return types.SimpleNamespace(stdout=out, stderr='', returncode=0)
ns = {'os': types.SimpleNamespace(path=os.path, system=lambda c: reloads.append(c) or 0), 'subprocess': types.SimpleNamespace(run=run), 'open': open}
for name in ['container_address', '_proxy_lines', 'with_hidden_files_closed', 'make_nginx_conf', 'allow_long_names', 'write_app_nginx', 'reconcile_nginx_ips']:
    m = re.search(r'^def ' + name + r'\(.*?(?=^def |^# ──|^[A-Z_]+ *=)', src, re.S | re.M)
    assert m, name
    exec(m.group(0), ns)
passed=[0]; fails=[]
def check(n,c,detail=''):
    if c: passed[0]+=1; print('ok   ',n)
    else: fails.append(n); print('FAIL ',n, detail)
addr = ns['container_address']
for said, want, name in [
    ('172.18.0.5 \n', '172.18.0.5', 'an address is returned'),
    ('invalid IP \n', '', 'Docker 29 with no address: nothing'),
    (' \n', '', 'older Docker with no address: nothing'),
    ('', '', 'no such container: nothing'),
    ('invalid IP 172.18.0.9 \n', '172.18.0.9', 'two networks, one without an address: the real one'),
    ('172.17.0.2 172.18.0.2 \n', '172.17.0.2', 'two addresses are never run together'),
    (subprocess.TimeoutExpired('docker', 10), '', 'docker not answering: nothing'),
]:
    says['c'] = said
    check(name, addr('c') == want, repr(addr('c')))

up = lambda f: re.findall(r'proxy_pass http://([^:]+):(\d+);', open(d + '/' + f).read())
def site(f, ip, port=3000, extra=''): open(d + '/' + f, 'w').write(ns['make_nginx_conf']([f + '.example.com'], ip, port) + extra)
recon = ns['reconcile_nginx_ips']

# The bug itself: restarting at the moment the repair job looks.
site('app_aaa.conf', '172.18.0.5'); running[:] = ['symplax_app_aaa']; says['symplax_app_aaa'] = 'invalid IP \n'
check('an app restarting right now is left alone', recon() == 0 and up('app_aaa.conf')[0][0] == '172.18.0.5', up('app_aaa.conf'))
check('and nginx is not reloaded for it', not reloads)
says['symplax_app_aaa'] = '172.18.0.7 \n'
check('once it is back, its new address is written', recon() == 1 and up('app_aaa.conf')[0] == ('172.18.0.7', '3000'), up('app_aaa.conf'))
check('and nginx is reloaded', len(reloads) == 1)

# A server already broken by an older agent.
site('app_aaa.conf', 'invalid'); site('app_bbb.conf', 'invalid', 8080, '# letsencrypt\n'); site('app_ccc.conf', '172.18.0.9')
recon()
check('a broken app that is up gets its address back', up('app_aaa.conf')[0] == ('172.18.0.7', '3000'), up('app_aaa.conf'))
check('a broken app that is down no longer stops nginx for the others, and keeps its port', up('app_bbb.conf')[0] == ('127.0.0.1', '8080'), up('app_bbb.conf'))
check('a healthy site is untouched', up('app_ccc.conf')[0][0] == '172.18.0.9')
check('a second pass finds nothing to do', recon() == 0)

# A redeploy over a broken config that certbot manages used to find nothing to replace.
site('app_bbb.conf', 'invalid', 8080, '# letsencrypt\n')
ns['write_app_nginx'](d + '/app_bbb.conf', [], '172.18.0.11', 9090)
check('a deploy repairs a broken certbot-managed config', up('app_bbb.conf')[0] == ('172.18.0.11', '9090'), up('app_bbb.conf'))
check('every address in the agent comes from container_address', src.count('.IPAddress}}') == 1, src.count('.IPAddress}}'))

# A long address, on a real nginx.
names = ng + '/conf.d/symplax-names.conf'
if os.path.exists(names): os.remove(names)
open(ng + '/nginx.conf', 'w').write('events {}\nhttp {\n  # server_names_hash_bucket_size 64;\n  include /t/conf.d/*.conf;\n  include /t/sites/*.conf;\n}\n')
os.mkdir(ng + '/sites')
# Longer than any machine's default fits (it depends on the CPU: about 46 on most servers, about 110 on some).
long = 'a' * 60 + '.' + 'b' * 60 + '.162-35-48-249.sslip.io'
open(ng + '/sites/a.conf', 'w').write(ns['make_nginx_conf']([long], '127.0.0.1', 3000))
# nginx only builds the table once a second site shares the port.
open(ng + '/sites/other.conf', 'w').write(ns['make_nginx_conf'](['other.example.com'], '127.0.0.1', 3000))
real = lambda: subprocess.run(['docker', 'run', '--rm', '-v', ng + ':/t', 'nginx:alpine', 'nginx', '-t', '-c', '/t/nginx.conf'], capture_output=True, text=True)
before = real()
check('nginx alone refuses a long address (the bug)', 'server_names_hash' in before.stderr, before.stderr[-200:])
ns['allow_long_names']()
after = real()
check('with the agent\'s setting it accepts it', after.returncode == 0, after.stderr[-200:])
open(ng + '/sites/b.conf', 'w').write(ns['make_nginx_conf'](['x' * 60 + '.' + 'y' * 60 + '.' + 'z' * 60 + '.example.com'], '127.0.0.1', 3000))
check('and a very long one', real().returncode == 0)
os.remove(names); open(ng + '/nginx.conf', 'w').write('http {\n  server_names_hash_bucket_size 128;\n}\n')
ns['allow_long_names']()
check('a server that already sets it is left alone', not os.path.exists(names))
print(f'\n{passed[0]} passed, {len(fails)} failed'); sys.exit(1 if fails else 0)
