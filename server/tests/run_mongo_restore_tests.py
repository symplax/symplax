"""
A MongoDB backup that is cut off or damaged is refused before the restore drops anything.

mongorestore drops each collection before loading it, and only its own result was looked at, so a cut off archive
could replace part of the data.

    python3 tests/run_mongo_restore_tests.py

mongodump and mongorestore run on the server itself. Here the ones inside the database's own image stand in.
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

if not docker_available():
    print('SKIP  docker is not available'); sys.exit(0)

bench = Bench()
name = 'sx-mongorestore-%s' % uuid.uuid4().hex[:6]
password = 'pw $x'
for tool in ('mongodump', 'mongorestore'):
    stub = os.path.join(bench.work, tool)
    with open(stub, 'w') as f:
        f.write('#!/usr/bin/env python3\nimport os, sys\nargs = sys.argv[1:]\n'
                'args[args.index("--port") + 1] = "27017"\n'
                'os.execvp("docker", ["docker", "exec", "-i", "%s", "%s"] + args)\n' % (name, tool))
    os.chmod(stub, 0o755)

run('docker', 'run', '-d', '--name', name, '-p', '127.0.0.1::27017',
    '-e', 'MONGO_INITDB_ROOT_USERNAME=root', '-e', 'MONGO_INITDB_ROOT_PASSWORD=' + password, 'mongo:8', 'mongod', '--auth', '--bind_ip', '0.0.0.0', check=True)

def mongo(js, database='app'):
    return run('docker', 'exec', name, 'mongosh', '--quiet', '-u', 'root', '-p', password, '--authenticationDatabase', 'admin',
               'mongodb://127.0.0.1:27017/' + database, '--eval', js).stdout.strip()

backup = lambda key, db='app': bench.act('database_backup', 'MONGODB', name, db, 'root', password, key)
restore = lambda key, db='app': bench.act('database_restore', 'MONGODB', name, db, 'root', password, key)

try:
    wait_until(lambda: mongo('db.runCommand({ping: 1}).ok') == '1', name, 120)
    mongo('for (const c of ["users", "orders"]) db[c].insertMany(Array.from({length: 2000}, (_, i) => ({ n: i, note: "x".repeat(100) })))')
    count = lambda: mongo('db.users.countDocuments() + db.orders.countDocuments()')

    status, message = backup('good')
    check('a healthy database is backed up', status == 'completed', message)
    archive = gzip.open(bench.store['good'], 'rb').read()

    mongo('db.users.drop(); db.orders.deleteMany({})')
    status, message = restore('good')
    check('restoring it brings the data back', status == 'completed' and count() == '4000', (status, message, count()))

    status, message = backup('nothing-in-it', 'untouched')
    check('an empty database is backed up', status == 'completed', message)
    status, message = restore('nothing-in-it', 'untouched')
    check('and its backup is not taken for a cut off one', status == 'completed', message)

    mongo('db.users.insertOne({ n: -1, note: "since the backup" })')
    for key, data, what in (('half', archive[:len(archive) // 2], 'a cut off archive'), ('most', archive[:-200], 'one cut near the end')):
        with gzip.open(bench.file(key), 'wb') as f:
            f.write(data)
        status, message = restore(key)
        check(what + ' is refused before anything changes', status == 'failed' and 'nothing was changed' in message and count() == '4001', (status, message, count()))

    with open(bench.store['good'], 'rb') as f:
        packed = f.read()
    with open(bench.file('damaged'), 'wb') as f:
        f.write(packed[:len(packed) // 2])
    status, message = restore('damaged')
    check('so is a damaged file', status == 'failed' and 'nothing was changed' in message and count() == '4001', (status, message, count()))
finally:
    run('docker', 'rm', '-f', '-v', name)

print('\n%d passed, %d failed' % (passed, len(failures)))
sys.exit(1 if failures else 0)
