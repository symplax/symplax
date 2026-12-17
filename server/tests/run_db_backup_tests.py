"""
A MySQL, MariaDB or MongoDB backup that did not finish is reported as failed, and nothing is kept for it.

The dump was piped into gzip and only gzip's result was looked at, so a dump that died part way, or never started, was
uploaded and shown as a good backup. It was found to be useless on the day it was needed.

    python3 tests/run_db_backup_tests.py

MySQL and MariaDB run for real. mongodump runs on the server itself, not in the container, so a stand-in for it is
put on the PATH.
"""
import gzip, os, sys, uuid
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

bench = Bench()

# MongoDB: the stand-in writes some of an archive and then exits as it is told to.
stub = os.path.join(bench.work, 'mongodump')
with open(stub, 'w') as f:
    f.write('#!/bin/sh\nprintf "half an archive"\n[ -f "$0.fail" ] && { echo "connection lost" >&2; exit 1; }\nexit 0\n')
os.chmod(stub, 0o755)
mongo = lambda key: bench.act('database_backup', 'MONGODB', 'sx-no-such-mongo', 'app', 'root', 'pw', key)
status, message = mongo('mongo-good')
check('MongoDB: a dump that finishes is a good backup', status == 'completed' and 'mongo-good' in bench.store, (status, message))
open(stub + '.fail', 'w').close()
status, message = mongo('mongo-bad')
check('MongoDB: a dump that dies part way is reported as failed', status == 'failed', (status, message))
check('MongoDB: and nothing is kept for it', 'mongo-bad' not in bench.store)

def mysql_like(engine, image, client):
    name = 'sx-dbbackup-%s-%s' % (engine.lower(), uuid.uuid4().hex[:6])
    password, database = 'pw $x', 'app'
    # The same logins a Symplax server makes: MySQL gives the app a user of its own, MariaDB uses root.
    user = 'app_abc123' if engine == 'MYSQL' else 'root'
    env = ['-e', 'MYSQL_DATABASE=' + database, '-e', 'MYSQL_ROOT_PASSWORD=' + password]
    if engine == 'MYSQL':
        env += ['-e', 'MYSQL_USER=' + user, '-e', 'MYSQL_PASSWORD=' + password]
    run('docker', 'run', '-d', '--name', name, *env, image, check=True)

    def sql(text, as_user=user):
        r = run('docker', 'exec', '-e', 'MYSQL_PWD=' + password, name, client, '-h', '127.0.0.1', '-u', as_user, database, '-e', text)
        if r.returncode != 0:
            raise RuntimeError(r.stderr)

    act = lambda key, db=database: bench.act('database_backup', engine, name, db, user, password, key)
    tag = image + ': '
    try:
        # Asked over TCP, which only the final server answers, not the one that sets the data up.
        wait_until(lambda: run('docker', 'exec', '-e', 'MYSQL_PWD=' + password, name, client, '-h', '127.0.0.1', '-u', user, database, '-e', 'select 1').returncode == 0, name, 180)
        sql('create table t (id int primary key, n text); insert into t values (1, "a"); create view v as select * from t; create procedure mine() select 1;')
        status, message = act('good-' + engine)
        check(tag + 'a healthy database is backed up', status == 'completed', message)
        if status == 'completed':
            whole = gzip.open(bench.store['good-' + engine], 'rb').read()
            check(tag + 'and the backup is whole', b'-- Dump completed' in whole)

        status, message = act('bad-' + engine, 'no_such_database')
        check(tag + 'a dump that fails is reported as failed', status == 'failed', (status, message))
        check(tag + 'and nothing is kept for it', 'bad-' + engine not in bench.store)

        if engine == 'MYSQL':
            # With the root password changed the backup runs as the app user, which may not read a procedure made
            # by root, and mysqldump gives up half way.
            sql('create procedure roots() select 2;', as_user='root')
            sql("alter user 'root'@'localhost' identified by 'changed'; alter user 'root'@'%' identified by 'changed';", as_user='root')
            status, message = act('partial-' + engine)
            check(tag + 'a dump that gives up half way is reported as failed, saying why', status == 'failed' and 'roots' in message, (status, message))
    finally:
        run('docker', 'rm', '-f', '-v', name)

if docker_available():
    mysql_like('MYSQL', 'mysql:8.4', 'mysql')
    mysql_like('MARIADB', 'mariadb:11', 'mariadb')
else:
    print('SKIP  docker is not available, so MySQL and MariaDB were not run')

print('\n%d passed, %d failed' % (passed, len(failures)))
sys.exit(1 if failures else 0)
