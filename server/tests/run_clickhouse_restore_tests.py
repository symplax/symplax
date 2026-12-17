"""
A ClickHouse restore loads the backup somewhere spare before it removes anything.

The database was dropped first and the backup loaded after, so a backup that would not load left nothing.

    python3 tests/run_clickhouse_restore_tests.py
"""
import os, sys, uuid
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from agent_backup_harness import Bench, docker_available, run, wait_until

sys.stdout.reconfigure(line_buffering=True)
passed, failures = 0, []
def check(name, cond, detail=''):
    global passed
    if cond:
        passed += 1; print('ok    ' + name)
    else:
        failures.append(name); print('FAIL  ' + name + ('\n        ' + str(detail)[:600] if detail else ''))

if not docker_available():
    print('SKIP  docker is not available'); sys.exit(0)

bench = Bench()
name = 'sx-chrestore-%s' % uuid.uuid4().hex[:6]
password = 'pw $x'
config = os.path.join(bench.work, 'backups.xml')
with open(config, 'w') as f:
    f.write('<clickhouse><storage_configuration><disks><backups><type>local</type><path>/var/lib/clickhouse/backups/</path></backups></disks></storage_configuration>'
            '<backups><allowed_disk>backups</allowed_disk><allowed_path>/var/lib/clickhouse/backups/</allowed_path></backups></clickhouse>')
os.chmod(config, 0o644)
run('docker', 'run', '-d', '--name', name, '-e', 'CLICKHOUSE_PASSWORD=' + password, '-e', 'CLICKHOUSE_DB=app',
    '-v', config + ':/etc/clickhouse-server/config.d/backups.xml:ro', 'clickhouse/clickhouse-server:24', check=True)

def sql(text):
    r = run('docker', 'exec', name, 'clickhouse-client', '--user', 'default', '--password', password, '--query', text)
    return r.stdout.strip() if r.returncode == 0 else 'ERROR ' + r.stderr[:200]

backup = lambda key: bench.act('database_backup', 'CLICKHOUSE', name, 'app', 'default', password, key)
restore = lambda key: bench.act('database_restore', 'CLICKHOUSE', name, 'app', 'default', password, key)

try:
    # On first run a temporary server answers on localhost only, then restarts. Ask on the container's own address.
    wait_until(lambda: run('docker', 'exec', '-e', 'PW=' + password, name, 'sh', '-c',
                           'clickhouse-client --host "$(hostname -i | cut -d" " -f1)" --password "$PW" --query "select 1"').returncode == 0, name, 120)
    sql('create table app.t (id Int32) engine = MergeTree order by id')
    sql('insert into app.t values (1), (2)')
    sql('create view app.v as select * from app.t')

    status, message = backup('good')
    check('a healthy database is backed up', status == 'completed', message)

    sql('insert into app.t values (3)')
    status, message = restore('good')
    check('restoring it puts the data back as it was', status == 'completed' and sql('select count() from app.t') == '2', (status, message, sql('select count() from app.t')))
    check('and a view still reads its own table', sql('select count() from app.v') == '2', sql('show create view app.v'))
    check('nothing spare is left behind', sql("select count() from system.databases where name like '%sx_trial'") == '0')

    sql('insert into app.t values (3)')
    with open(bench.file('broken'), 'wb') as f:
        f.write(b'not a backup at all')
    status, message = restore('broken')
    check('a backup that will not load changes nothing', status == 'failed' and 'as it was' in message and sql('select count() from app.t') == '3', (status, message, sql('select count() from app.t')))
    check('and leaves nothing spare behind', sql("select count() from system.databases where name like '%sx_trial'") == '0')
finally:
    run('docker', 'rm', '-f', '-v', name)

print('\n%d passed, %d failed' % (passed, len(failures)))
sys.exit(1 if failures else 0)
