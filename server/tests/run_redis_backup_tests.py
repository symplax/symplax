"""
A Redis or Valkey backup that did not save is reported as failed, and a bad one cannot replace the data.

A snapshot that could not be saved or copied was uploaded anyway (the previous one, or an empty file) and shown as a
good backup. Restoring the empty file wiped the database and reported success.

    python3 tests/run_redis_backup_tests.py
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

def redis_like(engine, image, server, client):
    tag = image + ': '
    name = 'sx-redisbak-%s' % uuid.uuid4().hex[:6]
    password = 'pw $x'
    run('docker', 'run', '-d', '--name', name, '-v', name + ':/data', image, server, '--requirepass', password, '--appendonly', 'yes', check=True)

    def cli(*args):
        return run('docker', 'exec', '-e', 'REDISCLI_AUTH=' + password, name, client, *args).stdout.strip()
    ready = lambda: wait_until(lambda: cli('ping') == 'PONG', name, 60)
    backup = lambda key, pw=password: bench.act('database_backup', engine, name, '', '', pw, key)
    restore = lambda key: bench.act('database_restore', engine, name, '', '', password, key)

    def put(key, data):
        with gzip.open(bench.file(key), 'wb') as f:
            f.write(data)
    try:
        ready()
        cli('set', 'k', 'kept')
        status, message = backup('good')
        check(tag + 'a healthy database is backed up', status == 'completed', message)
        snapshot = gzip.open(bench.store['good'], 'rb').read() if 'good' in bench.store else b''
        check(tag + 'and the backup is a whole snapshot', len(snapshot) > 18 and snapshot[-9] == 255, snapshot[:20])

        cli('set', 'k', 'changed')
        status, message = restore('good')
        ready()
        check(tag + 'restoring it brings the data back', status == 'completed' and cli('get', 'k') == 'kept', (status, message, cli('get', 'k')))

        status, message = backup('wrong-password', 'not the password')
        check(tag + 'a database that will not answer is a failed backup', status == 'failed' and 'wrong-password' not in bench.store, (status, message))

        # The database cannot write its snapshot: its folder is closed to it
        run('docker', 'exec', '-u', 'root', name, 'sh', '-c', 'chown root:root /data && chmod 755 /data', check=True)
        cli('set', 'k', 'not in any snapshot')
        status, message = backup('cannot-save')
        check(tag + 'a snapshot that could not be saved is a failed backup, not the old one again', status == 'failed' and 'cannot-save' not in bench.store, (status, message))
        owner = 'valkey' if 'valkey' in image else 'redis'
        run('docker', 'exec', '-u', 'root', name, 'chown', owner + ':' + owner, '/data', check=True)
        cli('bgsave')  # Redis refuses even a ping until a save works again
        ready()

        for key, data, what in (('empty', b'', 'an empty file'), ('half', snapshot[:len(snapshot) // 2], 'a cut off snapshot')):
            put(key, data)
            cli('set', 'k', 'still here')
            status, message = restore(key)
            ready()
            check(tag + what + ' is refused and the data stays', status == 'failed' and cli('get', 'k') == 'still here', (status, message, cli('get', 'k')))
    finally:
        run('docker', 'rm', '-f', '-v', name)
        run('docker', 'volume', 'rm', '-f', name)

if not docker_available():
    print('SKIP  docker is not available'); sys.exit(0)
bench = Bench()
redis_like('REDIS', 'redis:7-alpine', 'redis-server', 'redis-cli')
redis_like('REDIS', 'redis:8-alpine', 'redis-server', 'redis-cli')
redis_like('VALKEY', 'valkey/valkey:8-alpine', 'valkey-server', 'valkey-cli')
redis_like('VALKEY', 'valkey/valkey:9', 'valkey-server', 'valkey-cli')

print('\n%d passed, %d failed' % (passed, len(failures)))
sys.exit(1 if failures else 0)
