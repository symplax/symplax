"""
Postgres SSL, for real: the agent's own pg_enable_ssl, on a running Postgres
started the way the agent starts one, for every version Symplax offers.

SSL has to become available without a restart, without being required, and
stay on after the container is recreated from the same volume.

    python3 tests/run_pg_ssl_tests.py
"""
import os, re, shutil, subprocess, sys, time, uuid

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.join(HERE, '..')
SRC = subprocess.run(['npx', 'tsx', '-e', "process.stdout.write(require('./src/lib/agent-template').agentScript)"], cwd=SERVER, capture_output=True, text=True).stdout

passed, failures = 0, []
def check(name, cond, detail=''):
    global passed
    if cond:
        passed += 1; print('ok    ' + name)
    else:
        failures.append(name); print('FAIL  ' + name + ('\n        ' + str(detail)[:600] if detail else ''))
def done():
    print('\n%d passed, %d failed' % (passed, len(failures))); sys.exit(1 if failures else 0)

check('the agent is 2.1.56 or later',
      tuple(map(int, re.search(r"VERSION   = '([0-9.]+)'", SRC).group(1).split('.'))) >= (2, 1, 56))
block = re.search(r"^def pg_enable_ssl\(.*?(?=^def set_db_port_access)", SRC, re.S | re.M)
check('the SSL helper is in the agent', bool(block))
provision = SRC[SRC.index("elif atype == 'provision_database':"):SRC.index("elif atype == 'set_database_public_access':")]
check('a new Postgres gets SSL once it is healthy', "if engine == 'POSTGRES':\n                pg_enable_ssl(container, db_log)\n            db_log('Database ready'" in provision)
check('an existing one can be given it', "elif atype == 'enable_postgres_ssl':" in SRC)
check('no Postgres is started with SSL options, so a failure can never stop one starting', 'ssl=on' not in provision)
if not block:
    done()

ns = {'os': os, 'subprocess': subprocess, 'time': time, 'shutil': shutil}
exec(block.group(0), ns)
enable = ns['pg_enable_ssl']

if subprocess.run(['docker', 'info'], capture_output=True).returncode != 0:
    print('SKIP  docker is not available'); done()

def sh(*a, **k): return subprocess.run(list(a), capture_output=True, text=True, **k)
Q = "select ssl from pg_stat_ssl where pid=pg_backend_pid()"
def conn(name, mode):
    return sh('docker', 'exec', name, 'psql', f'postgresql://arrow:pw@localhost/app?sslmode={mode}', '-Atc', Q)

def start(name, vol, version):
    env = ['-e', 'PGDATA=/var/lib/postgresql/data'] if int(version) >= 18 else []
    sh('docker', 'run', '-d', '--name', name, '-e', 'POSTGRES_DB=app', '-e', 'POSTGRES_USER=arrow', '-e', 'POSTGRES_PASSWORD=pw',
       *env, '-v', f'{vol}:/var/lib/postgresql/data', f'postgres:{version}-alpine')
    for _ in range(60):
        if sh('docker', 'exec', name, 'pg_isready', '-U', 'arrow', '-d', 'postgres').returncode == 0: break
        time.sleep(1)
    time.sleep(2)

versions = sys.argv[1:] or ['15', '16', '17', '18']
for v in versions:
    name = f'pgssl{v}' + uuid.uuid4().hex[:5]
    vol = name + '-data'
    try:
        start(name, vol, v)
        check(f'{v}: before, it has no SSL', conn(name, 'require').returncode != 0)
        started = sh('docker', 'inspect', '-f', '{{.State.StartedAt}}', name).stdout
        logged = []
        check(f'{v}: SSL is switched on', enable(name, logged.append) is True, logged)
        check(f'{v}: without a restart', sh('docker', 'inspect', '-f', '{{.State.StartedAt}}', name).stdout == started)
        check(f'{v}: a connection that requires SSL gets it', conn(name, 'require').stdout.strip() == 't')
        check(f'{v}: one that does not want it still connects', conn(name, 'disable').stdout.strip() == 'f')
        key = sh('docker', 'exec', name, 'sh', '-c', 'stat -c "%U %a" "$PGDATA/server.key"').stdout.strip()
        check(f'{v}: the key belongs to postgres and nobody else can read it', key == 'postgres 600', key)
        crt = sh('docker', 'exec', name, 'sh', '-c', 'cat "$PGDATA/server.crt"').stdout
        check(f'{v}: running it again keeps the same certificate', enable(name) is True and sh('docker', 'exec', name, 'sh', '-c', 'cat "$PGDATA/server.crt"').stdout == crt)
        sh('docker', 'rm', '-f', name)
        start(name, vol, v)
        check(f'{v}: still on after the container is recreated from its volume', conn(name, 'require').stdout.strip() == 't')
    finally:
        sh('docker', 'rm', '-f', name); sh('docker', 'volume', 'rm', '-f', vol)

check('a container that is not there fails quietly', enable('no-such-container-' + uuid.uuid4().hex[:6]) is False)
done()
