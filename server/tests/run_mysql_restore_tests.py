"""
MySQL and MariaDB: a backup holds what root made too, a backup that is not whole is refused at restore, and a restore
that stops says that it did.

The app's user may not read a procedure made by root, so every backup of such a database failed. A dump that had been
cut off was restored as far as it went and reported as a success.

    python3 tests/run_mysql_restore_tests.py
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

def mysql_like(engine, image, client):
    tag = image + ': '
    name = 'sx-myrestore-%s' % uuid.uuid4().hex[:6]
    password, database = 'pw $x', 'app'
    # The same logins a Symplax server makes: MySQL gives the app a user of its own, MariaDB uses root.
    user = 'app_abc123' if engine == 'MYSQL' else 'root'
    env = ['-e', 'MYSQL_DATABASE=' + database, '-e', 'MYSQL_ROOT_PASSWORD=' + password]
    if engine == 'MYSQL':
        env += ['-e', 'MYSQL_USER=' + user, '-e', 'MYSQL_PASSWORD=' + password]
    run('docker', 'run', '-d', '--name', name, *env, image, check=True)

    def query(text, as_user=user):
        return run('docker', 'exec', '-e', 'MYSQL_PWD=' + password, name, client, '-h', '127.0.0.1', '-N', '-u', as_user, database, '-e', text)

    def sql(text, as_user=user):
        r = query(text, as_user)
        if r.returncode != 0:
            raise RuntimeError(r.stderr)
        return r.stdout.strip()

    backup = lambda key: bench.act('database_backup', engine, name, database, user, password, key)
    restore = lambda key: bench.act('database_restore', engine, name, database, user, password, key)

    def put(key, data):
        with gzip.open(bench.file(key), 'wb') as f:
            f.write(data)
    try:
        wait_until(lambda: query('select 1').returncode == 0, name, 180)
        sql('create table t (id int primary key, n text); insert into t values (1, "a"), (2, "b");')
        sql('create procedure roots() select 2;', as_user='root')
        status, message = backup('good')
        check(tag + 'a database with a procedure made by root is backed up', status == 'completed', message)
        whole = gzip.open(bench.store['good'], 'rb').read() if 'good' in bench.store else b''
        check(tag + 'and the procedure is in it', b'roots' in whole and b'-- Dump completed' in whole)

        sql('drop table t; drop procedure roots;', as_user='root')
        status, message = restore('good')
        check(tag + 'restoring brings back the rows and the procedure',
              status == 'completed' and sql('select count(*) from t') == '2' and query('call roots()').returncode == 0, (status, message))

        sql('insert into t values (3, "since the backup")')
        put('cut', whole[:whole.index(b'INSERT INTO')])
        status, message = restore('cut')
        check(tag + 'a cut off backup is refused before anything changes', status == 'failed' and 'nothing was changed' in message and sql('select count(*) from t') == '3', (status, message))

        with open(bench.store['good'], 'rb') as f:
            packed = f.read()
        with open(bench.file('damaged'), 'wb') as f:
            f.write(packed[:len(packed) // 2])
        status, message = restore('damaged')
        check(tag + 'so is a damaged file', status == 'failed' and 'nothing was changed' in message and sql('select count(*) from t') == '3', (status, message))

        end = whole.rindex(b'-- Dump completed')
        put('stops', whole[:end] + b'this is not sql;\n' + whole[end:])
        status, message = restore('stops')
        check(tag + 'a restore that stops is reported, saying tables may have changed', status == 'failed' and 'part way' in message, (status, message))

        if engine == 'MYSQL':
            sql('drop procedure roots;', as_user='root')
            sql("alter user 'root'@'localhost' identified by 'changed'; alter user 'root'@'%' identified by 'changed';", as_user='root')
            status, message = backup('own-user')
            check(tag + 'where the root password was changed, the app user still backs up', status == 'completed', message)
    finally:
        run('docker', 'rm', '-f', '-v', name)

if not docker_available():
    print('SKIP  docker is not available'); sys.exit(0)
bench = Bench()
mysql_like('MYSQL', 'mysql:8.4', 'mysql')
mysql_like('MARIADB', 'mariadb:11', 'mariadb')

print('\n%d passed, %d failed' % (passed, len(failures)))
sys.exit(1 if failures else 0)
