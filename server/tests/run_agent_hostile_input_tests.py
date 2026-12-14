"""
Nothing in a request becomes a command.

Runs the agent's own action handler, as it lands on a server, in a throwaway
container with a real shell. docker, iptables, certbot and the rest are stand-ins
that do nothing. Every value an action can carry is replaced, one at a time, with
text that would create a file if a shell ever ran it. No file may appear.

    python3 tests/run_agent_hostile_input_tests.py
"""
import os, subprocess, sys, tempfile

SERVER = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
src = subprocess.run(['npx', 'tsx', '-e', "process.stdout.write(require('./src/lib/agent-template').agentScript)"],
                     cwd=SERVER, capture_output=True, text=True, check=True).stdout
if len(sys.argv) > 1:  # an agent.py to test instead, to show the test catches what it should
    src = open(sys.argv[1]).read()

INSIDE = r'''
import glob, json, os, subprocess, sys, time, types
sys.path.insert(0, '/work')
os.environ.update({'SYMPLAX_API_URL': 'http://127.0.0.1:9', 'SERVER_ID': 'srv1', 'SYMPLAX_AGENT_SECRET': 's', 'SYMPLAX_SERVER_ID': 'srv1'})

# Stand-ins that accept anything. docker answers the few questions the agent asks.
os.makedirs('/fake', exist_ok=True)
def tool(name, body='exit 0'):
    with open('/fake/' + name, 'w') as f:
        f.write('#!/bin/sh\n' + body + '\n')
    os.chmod('/fake/' + name, 0o755)
INSPECT = '[{"Mounts":[{"Type":"volume","Name":"v","Source":"/var/lib/docker/volumes/v/_data","Destination":"__DEST__"}],"State":{"Running":true},"Config":{}}]'
tool('docker', """case "$1" in
  inspect) if [ -f /fake/inspect.json ]; then case "$*" in *--format*|*" -f "*) echo 172.18.0.2 ;; *) cat /fake/inspect.json ;; esac; else echo 172.18.0.2; fi ;;
  port) echo 0.0.0.0:27017 ;;
esac
exit 0""")
for name in ['iptables', 'ufw', 'firewall-cmd', 'certbot', 'nginx', 'systemctl', 'apt-get', 'mongodump', 'mongorestore', 'zcat', 'aws', 'cron', 'service', 'fallocate', 'mkswap', 'swapon', 'dd', 'curl', 'sysctl']:
    tool(name)
os.environ['PATH'] = '/fake:' + os.environ['PATH']

import agent
posted = []
agent.api_post = lambda path, body: posted.append((path, body)) or {'success': True}
agent.api_get = lambda path: {'success': True}
agent.upload_file = lambda *a, **k: None
def fetched(url, path, *a, **k):
    open(path, 'w').close()
agent.fetch_backup = fetched
agent.check_health = lambda *a, **k: (True, {'httpStatus': 200, 'responseTimeMs': 1, 'result': 'ok', 'error': None})
time.sleep = lambda s: None
os.makedirs('/etc/nginx/sites-enabled', exist_ok=True)
os.makedirs('/etc/nginx/sites-available', exist_ok=True)
os.makedirs('/etc/cron.d', exist_ok=True)
os.makedirs('/var/lib/docker/volumes/v/_data', exist_ok=True)

N = [0]
def hostile():
    N[0] += 1
    mark = '/tmp/ran%d' % N[0]
    t = 'touch ' + mark
    return mark, [
        'x$(' + t + ')', 'x`' + t + '`', 'x;' + t + ';', 'x && ' + t, 'x|' + t, 'x\n' + t + '\n',
        "x';" + t + ";'", 'x";' + t + ';"', "x'$(" + t + ")'", 'x$(' + t + ')\n',
    ]

BASE = {
    'logs': {'type': 'docker', 'container': 'symplax_app_a1', 'tail': 10},
    'app_remove': {'appId': 'a1', 'containerName': 'symplax_app_a1', 'domain': 'a.example.com'},
    'app_restart': {'appId': 'a1', 'containerName': 'symplax_app_a1'},
    'app_update_domain': {'appId': 'a1', 'domain': 'a.example.com', 'domains': ['a.example.com'], 'appPort': 3000,
                          'redirects': [{'from': 'www.a.example.com', 'to': 'a.example.com'}]},
    'enable_ssl': {'appId': 'a1', 'domain': 'a.example.com', 'email': 'a@example.com', 'redirects': []},
    'app_pull_deploy': {'appId': 'a1', 'imageUri': '123.dkr.ecr.us-east-1.amazonaws.com/app-a1:x', 'ecrRegistry': '123.dkr.ecr.us-east-1.amazonaws.com',
                        'awsCredentials': {'accessKeyId': 'k', 'secretAccessKey': 's', 'region': 'us-east-1'},
                        'appPort': 3000, 'domain': 'a.example.com', 'domains': ['a.example.com'], 'healthCheckPath': '/', 'envVars': {'A': 'b'},
                        'volumes': [], 'workers': [{'id': 'w1', 'name': 'q', 'command': 'true'}]},
    'database_backup': [{'databaseId': 'd1', 'backupId': 'b1', 'uploadUrl': 'http://x', 'engine': e, 'containerName': 'symplax-db-d-1',
                         'databaseName': 'app', 'username': 'u', 'password': 'p'} for e in ('POSTGRES', 'MYSQL', 'MONGODB', 'CLICKHOUSE', 'REDIS')],
    'database_restore': [{'databaseId': 'd1', 'backupId': 'b1', 'downloadUrl': 'http://x', 'engine': e, 'containerName': 'symplax-db-d-1',
                          'databaseName': 'app', 'username': 'u', 'password': 'p'} for e in ('POSTGRES', 'MYSQL', 'MONGODB', 'CLICKHOUSE', 'REDIS')],
    'set_database_public_access': {'port': 5432, 'publicAccess': True, 'allowedIps': ['203.0.113.4']},
    'detect_backup_targets': {'deploymentId': 'a1'},
    'app_backup': {'deploymentId': 'a1', 'backupId': 'b1', 'uploadUrl': 'http://x', 'name': 'app'},
    'restore_backup': {'deploymentId': 'a1', 'backupId': 'b1', 'downloadUrl': 'http://x', 'name': 'app'},
    'container_retire_original': {'originalContainerName': 'web', 'deploymentId': 'a1'},
    'container_switch_proxy': {'deploymentId': 'a1', 'shadowName': 'symplax_app_a1', 'domain': 'a.example.com', 'appPort': 3000},
    'setup_cron': {'jobId': 'j1', 'containerName': 'symplax_app_a1', 'command': 'true', 'schedule': '* * * * *'},
    'update_cron': {'jobId': 'j1', 'containerName': 'symplax_app_a1', 'command': 'true', 'schedule': '* * * * *'},
    'restart': {'target': 'nginx'},
    'container_shadow_start': {'deploymentId': 'a1', 'originalContainerName': 'web', 'image': 'nginx:alpine', 'appPort': 3000,
                               'envVars': {'A': 'b'}, 'mounts': [], 'healthCheckPath': '/', 'expectedStatus': 200},
    'container_preflight_check': {'containerName': 'web', 'deploymentId': 'a1'},
    'app_rollback': {'appId': 'a1', 'imageUri': 'nginx:alpine', 'appPort': 3000, 'domain': 'a.example.com', 'domains': ['a.example.com'], 'envVars': {'A': 'b'}},
    'workers_sync': {'appId': 'a1', 'workers': [{'id': 'w1', 'name': 'q', 'command': 'true'}]},
    'workers_status': {'appId': 'a1', 'workers': [{'id': 'w1', 'name': 'q', 'command': 'true'}]},
    'worker_restart': {'appId': 'a1', 'worker': {'id': 'w1', 'name': 'q', 'command': 'true'}},
    'app_build_cancel': {'appId': 'a1'},
    'backup_delete_local': {'backupId': 'b1', 'key': 'k'},
    'provision_database': [{'databaseId': 'd1', 'engine': e, 'version': v, 'containerName': 'symplax-db-d-1', 'port': 5432,
                            'databaseName': 'app', 'username': 'u', 'password': 'p'} for e, v in (('POSTGRES', '16'), ('REDIS', '7'), ('CLICKHOUSE', '24'))],
    'enable_postgres_ssl': {'databaseId': 'd1', 'containerName': 'symplax-db-d-1'},
    'stop_database': {'containerName': 'symplax-db-d-1'},
    'start_database': {'containerName': 'symplax-db-d-1'},
    'remove_database': {'databaseId': 'd1', 'containerName': 'symplax-db-d-1', 'port': 5432},
    'query_database': {'containerName': 'symplax-db-d-1', 'databaseName': 'app', 'username': 'u', 'password': 'p', 'query': 'select 1'},
    'query_mysql': {'containerName': 'symplax-db-d-1', 'databaseName': 'app', 'username': 'u', 'password': 'p', 'query': 'select 1'},
    'query_clickhouse': {'containerName': 'symplax-db-d-1', 'databaseName': 'app', 'username': 'u', 'password': 'p', 'query': 'select 1'},
    'mongo_eval': {'containerName': 'symplax-db-d-1', 'databaseName': 'app', 'username': 'u', 'password': 'p', 'script': '1'},
    'redis_command': {'containerName': 'symplax-db-d-1', 'password': 'p', 'command': 'PING', 'dbIndex': 0},
    'redis_list_keys': {'containerName': 'symplax-db-d-1', 'password': 'p', 'dbIndex': 0, 'limit': 10},
    'remove_cron': {'jobId': 'j1'},
    'pause_cron': {'jobId': 'j1'},
    'resume_cron': {'jobId': 'j1'},
    'server_setup_core': {'sshPort': 22},
}

# Commands that run inside the tenant's own container by design, never on the host.
BY_DESIGN = {('setup_cron', 'command'), ('update_cron', 'command'), ('app_pull_deploy', 'releaseCommand')}

def paths(value, prefix=()):
    if isinstance(value, dict):
        for k, v in value.items():
            yield from paths(v, prefix + (k,))
    elif isinstance(value, list):
        for i, v in enumerate(value):
            yield from paths(v, prefix + (i,))
    else:
        yield prefix

def put(payload, path, value):
    out = json.loads(json.dumps(payload))
    node = out
    for k in path[:-1]:
        node = node[k]
    node[path[-1]] = value
    return out

ran, tried = [], 0
def attempt(atype, payload, mark, label):
    global tried
    tried += 1
    try:
        agent.handle_action({'id': 'act1', 'type': atype, 'payload': payload})
    except Exception:
        pass
    if os.path.exists(mark):
        ran.append(label)
        os.remove(mark)

quiet = open(os.devnull, 'w')
real_out = sys.stdout
sys.stdout = quiet
unknown = [a for a in BASE if "'%s'" % a not in open('/work/agent.py').read()]
for atype, bases in BASE.items():
    for base in (bases if isinstance(bases, list) else [bases]):
        for path in paths(base):
            if (atype, path[0]) in BY_DESIGN:
                continue
            mark, texts = hostile()
            for text in texts:
                attempt(atype, put(base, path, text), mark, '%s.%s %s' % (atype, '.'.join(map(str, path)), base.get('engine', '')))

# Optional free-text fields not in the base payloads.
for key in ['healthCheckPath', 'releaseCommand', 'email', 'name', 'sourceUrl']:
    mark, texts = hostile()
    for text in texts:
        for atype in ('app_pull_deploy', 'app_backup', 'enable_ssl'):
            if (atype, key) not in BY_DESIGN:
                attempt(atype, dict(BASE[atype], **{key: text}), mark, '%s.%s' % (atype, key))

# A volume path the image declares (Dockerfile VOLUME) is read back from docker.
for template in ['/data$(touch__M__)', '/data;touch__M__', '/data`touch__M__`', "/data';touch__M__;'"]:
    mark, _ = hostile()
    # no spaces allowed in the trick: the shell's own field separator does the job
    dest = template.replace('__M__', '${IFS}' + mark)
    with open('/fake/inspect.json', 'w') as f:
        f.write(INSPECT.replace('__DEST__', dest.replace('"', '')))
    attempt('detect_backup_targets', BASE['detect_backup_targets'], mark, 'volume path ' + template)
os.remove('/fake/inspect.json')

# A restore reads volume names and paths out of the archive itself.
import io, tarfile
def archive(name, source):
    def write(url, path, *a, **k):
        meta = json.dumps({'targets': [{'name': name, 'type': 'volume', 'source': source, 'destination': '/d'}]}).encode()
        safe = name.replace('/', '_').replace(' ', '_')
        with tarfile.open(path, 'w:gz') as tar:
            for member, data in (('backup_meta.json', meta), (safe + '/file', b'x')):
                info = tarfile.TarInfo(member)
                info.size = len(data)
                tar.addfile(info, io.BytesIO(data))
    return write
plain = agent.fetch_backup
for i, trick in enumerate(['v$(touch${IFS}/tmp/arc%d)', 'v;touch${IFS}/tmp/arc%d;', 'v`touch${IFS}/tmp/arc%d`']):
    mark = '/tmp/arc%d' % i
    # the name loses its slashes, so it makes the file where the agent is
    for label, name, source, expect in [
        ('name', (trick % i).replace('/tmp/', ''), '/var/lib/docker/volumes/arcvol/_data', 'arc%d' % i),
        ('source', 'v', '/var/lib/docker/volumes/' + (trick % i).replace('/tmp/', '') + '/_data', 'arc%d' % i),
    ]:
        os.makedirs(source, exist_ok=True)
        agent.fetch_backup = archive(name, source)
        attempt('restore_backup', BASE['restore_backup'], expect, 'backup archive ' + label)
os.makedirs('/etc/keep', exist_ok=True)
open('/etc/keep/_data', 'w').close()
os.makedirs('/etc/keepme/_data', exist_ok=True)
open('/etc/keepme/_data/f', 'w').close()
agent.fetch_backup = archive('v', '/var/lib/docker/volumes/../../../../etc/keepme/_data')
attempt('restore_backup', BASE['restore_backup'], '/nonexistent', '')
if not os.path.exists('/etc/keepme/_data/f'):
    ran.append('backup archive source wiped a folder outside Docker volumes')
agent.fetch_backup = plain

# The firewall also takes what the periodic sweep brings back.
for key in ('port', 'address'):
    mark, texts = hostile()
    for text in texts + ['fe80::1%$(touch ' + mark + ')']:
        port, ips = (text, []) if key == 'port' else (5432, [text])
        try:
            agent.set_db_port_access(port, True, ips)
        except Exception:
            pass
        tried += 1
        if os.path.exists(mark):
            ran.append('set_db_port_access ' + key)
            os.remove(mark)
sys.stdout = real_out

# ── and ordinary values are still accepted ──────────────────────────────────
refused = []
GOOD = [
    {'domain': 'my-app.example.co.uk'}, {'domain': '*.example.com'}, {'domain': 'app-x1.10.0.0.1.sslip.io'}, {'domain': 'xn--bcher-kva.example'},
    {'containerName': 'symplax-db-my-db-a1b2c3'}, {'containerName': 'project_web_1'}, {'container': 'redis.cache'},
    {'imageUri': '123.dkr.ecr.us-east-1.amazonaws.com/app-cmabc:9f1c'}, {'imageUri': 'symplax-local/app-cmabc:latest'},
    {'image': 'ghcr.io/org/name@sha256:' + 'a' * 64}, {'image': 'nginx:1.27-alpine'}, {'imageUri': 'localhost:5000/a/b'},
    {'port': 5432}, {'appPort': '8080'}, {'appPort': None}, {'port': 65535}, {'version': '18-alpine'}, {'engine': 'CLICKHOUSE'},
    {'allowedIps': ['203.0.113.4', '10.0.0.0/8', '2001:db8::1']}, {'tail': 2000}, {'dbIndex': 0},
    {'appId': 'cmf1a2b3c4d5e6f7g8h9'}, {'appId': '3f2b8c1e-9a4d-4e6f-b1c2-0d9e8f7a6b5c'},
    {'domains': ['a.com', 'b.a.com'], 'redirects': [{'from': 'www.a.com', 'to': 'a.com'}], 'workers': [{'id': 'cm1'}]},
]
for payload in (GOOD if hasattr(agent, 'check_action_values') else []):
    try:
        agent.check_action_values(payload)
    except Exception as e:
        refused.append((payload, str(e)))

print('RESULT' + json.dumps({'tried': tried, 'ran': sorted(set(ran)), 'refused': refused, 'unknown': unknown}))
'''

work = tempfile.mkdtemp(prefix='hostile-', dir='/tmp')
open(os.path.join(work, 'agent.py'), 'w').write(src)
open(os.path.join(work, 'inside.py'), 'w').write(INSIDE)
# No network: an injection that did run could reach nothing.
done = subprocess.run(['docker', 'run', '--rm', '--network', 'none', '-v', work + ':/work:ro', 'python:3.12-slim',
                       'python3', '/work/inside.py'], capture_output=True, text=True, errors='replace', timeout=600)
import json, shutil
shutil.rmtree(work, ignore_errors=True)
try:
    result = json.loads(done.stdout[done.stdout.rindex('RESULT') + 6:].splitlines()[0])
except Exception:
    print(done.stdout[-3000:], done.stderr[-3000:])
    sys.exit('the tests did not finish')

fails = 0
def check(name, ok, detail=''):
    global fails
    fails += 0 if ok else 1
    print(('ok    ' if ok else 'FAIL  ') + name + ('' if ok else '\n        ' + str(detail)))
check('no hostile value ran as a command (%d tried)' % result['tried'], not result['ran'] and result['tried'] > 500, '\n        '.join(result['ran']))
check('every action named here is one the agent has', not result['unknown'], result['unknown'])
check('ordinary names, domains, images, ports and addresses are still accepted', not result['refused'], result['refused'])
sys.exit(1 if fails else 0)
