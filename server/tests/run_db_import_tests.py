"""
Importing a database from elsewhere, for real.

The agent copies an outside database into a Symplax one with the client tools
inside the new database's own container. This runs that code from the agent as
it lands on a server, against real throwaway databases on real Docker: an "old"
database on a private network standing in for Railway or Supabase, and a "new"
one made the way Symplax makes them. Each engine whose image is already on this
machine is exercised; the rest are skipped, by name, rather than pulled.

    python3 tests/run_db_import_tests.py
"""
import json, os, re, shlex, subprocess, sys, time, urllib.parse, urllib.request, uuid, shutil

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.join(HERE, '..')
rendered = subprocess.run(['npx', 'tsx', '-e', "process.stdout.write(require('./src/lib/agent-template').agentScript)"],
                          cwd=SERVER, capture_output=True, text=True)
if rendered.returncode != 0 or not rendered.stdout.startswith('#!'):
    print('FAIL  could not render the agent: ' + rendered.stderr[-300:]); sys.exit(1)
SRC = rendered.stdout

passed, failures = 0, []
def check(name, cond, detail=''):
    global passed
    if cond:
        passed += 1; print('ok    ' + name)
    else:
        failures.append(name); print('FAIL  ' + name + ('\n        ' + str(detail)[:600] if detail else ''))

def done():
    print('\n%d passed, %d failed' % (passed, len(failures))); sys.exit(1 if failures else 0)

# ── the actions, as the agent has them ──────────────────────────────────────
branch = re.search(r"^        elif atype in \('db_migrate_probe', 'db_migrate_copy'\):\n(.*?)(?=^        elif atype == )", SRC, re.S | re.M)
check('the agent handles both import actions', bool(branch))
body = branch.group(1) if branch else ''
check('the source address is never logged or put on a command line', 'print(' not in body and "payload.get('sourceUrl')" in body)
check('the agent is 2.1.54 or later',
      tuple(map(int, re.search(r"VERSION   = '([0-9.]+)'", SRC).group(1).split('.'))) >= (2, 1, 54))

helpers = re.search(r"^# ── importing a database from elsewhere.*?(?=^def stopped_containers_to_remove)", SRC, re.S | re.M)
redis_restore = re.search(r"^def restore_redis_rdb\(.*?(?=^def |^# ──)", SRC, re.S | re.M)
check('the import helpers and the Redis restore are in the agent', bool(helpers and redis_restore))
if not (helpers and redis_restore):
    done()

progress = []
ns = {'os': os, 'shlex': shlex, 'subprocess': subprocess, 'json': json, 'time': time, 'urllib': urllib, 'shutil': shutil, 'SERVER_ID': 'test',
      'api_post': lambda path, payload: progress.append(payload.get('message'))}
exec(redis_restore.group(0), ns)
exec(helpers.group(0), ns)

if subprocess.run(['docker', 'info'], capture_output=True).returncode != 0:
    print('SKIP  docker is not available, so no copy was exercised'); done()
have = set(subprocess.run(['docker', 'images', '--format', '{{.Repository}}:{{.Tag}}'], capture_output=True, text=True).stdout.split())

tag = uuid.uuid4().hex[:6]
net = f'imptest-{tag}'
made = []
def docker(*args, check_=True):
    r = subprocess.run(['docker', *args], capture_output=True, text=True)
    if check_ and r.returncode != 0:
        raise Exception(r.stderr.strip()[:300])
    return r
def run(name, image, *args, env=()):
    made.append(name)
    docker('run', '-d', '--name', name, '--network', net, *sum((['-e', e] for e in env), []), *args, image)
def wait_for(name, cmd, seconds=60):
    for _ in range(seconds):
        if docker('exec', name, 'sh', '-c', cmd, check_=False).returncode == 0:
            return True
        time.sleep(1)
    return False

docker('network', 'create', net)
try:
    # ── Postgres ────────────────────────────────────────────────────────────
    if {'postgres:16-alpine', 'postgres:17-alpine'} <= have:
        old, new = f'imp-old-pg-{tag}', f'symplax-db-new-{tag}'
        run(old, 'postgres:16-alpine', env=('POSTGRES_PASSWORD=old p@ss', 'POSTGRES_USER=railway', 'POSTGRES_DB=shop'))
        run(new, 'postgres:17-alpine', env=('POSTGRES_PASSWORD=newpass', 'POSTGRES_USER=u', 'POSTGRES_DB=app'))
        wait_for(old, 'pg_isready -U railway -d shop && psql -U railway -d shop -c "select 1"'); wait_for(new, 'pg_isready -U u -d app && psql -U u -d app -c "select 1"')
        docker('exec', old, 'psql', '-U', 'railway', '-d', 'shop', '-c',
               "create table users (id serial primary key, email text unique); insert into users (email) select 'u' || g || '@x.co' from generate_series(1, 1500) g;"
               "create table orders (id serial primary key, user_id int references users(id), total numeric); insert into orders (user_id, total) select (g % 1500) + 1, g from generate_series(1, 4200) g;")
        docker('exec', new, 'psql', '-U', 'u', '-d', 'app', '-c', "create table users (id int); insert into users values (999);")
        url = f'postgresql://railway:{urllib.parse.quote("old p@ss")}@{old}:5432/shop'
        target = {'containerName': new, 'username': 'u', 'password': 'newpass', 'databaseName': 'app'}
        env = ns['migrate_env']('POSTGRES', url, target)
        info = ns['migrate_probe']('POSTGRES', new, env)
        check('postgres: the check reads the old database: version, size, every table and its rows', info['version'].startswith('16') and info['sizeBytes'] > 0 and info['tables'] == {'public.orders': 4200, 'public.users': 1500}, info)
        check('postgres: and what the new one already holds, so it can warn before replacing it', info['targetTables'] == {'public.users': 1}, info.get('targetTables'))
        check('postgres: an older source copies into a newer Postgres', 'blocking' not in info)
        progress.clear()
        problems = ns['migrate_copy']('a1', 'POSTGRES', new, env)
        after = ns['migrate_counts']('POSTGRES', new, env, 'target')
        check('postgres: every row arrives, and what was there before is replaced', after == {'public.orders': 4200, 'public.users': 1500}, after)
        check('postgres: with no errors', problems == [], problems)
        check('postgres: the copy reports what it is doing as it goes', any(p and p.startswith('Copying') for p in progress), progress)
        fk = docker('exec', new, 'psql', '-U', 'u', '-d', 'app', '-Atc', "select count(*) from information_schema.table_constraints where constraint_type = 'FOREIGN KEY'").stdout.strip()
        check('postgres: keys and constraints come along, not just rows', fk == '1', fk)
        # A newer source than the new database's tools can read is refused before anything is touched.
        if 'postgres:18' in have:
            newer = f'imp-old-pg18-{tag}'
            run(newer, 'postgres:18', env=('POSTGRES_PASSWORD=x', 'POSTGRES_DB=shop'))
            wait_for(newer, 'pg_isready -U postgres -d shop && psql -U postgres -d shop -c "select 1"')
            info = ns['migrate_probe']('POSTGRES', new, ns['migrate_env']('POSTGRES', f'postgresql://postgres:x@{newer}:5432/shop', target))
            check('postgres: a newer source than this database can take is refused, saying what to create instead', 'Postgres 18' in info.get('blocking', ''), info)
        try:
            ns['migrate_probe']('POSTGRES', new, ns['migrate_env']('POSTGRES', f'postgresql://railway:wrong@{old}:5432/shop', target))
            check('postgres: a wrong password is reported, not swallowed', False)
        except Exception as e:
            check('postgres: a wrong password is reported, not swallowed', 'password' in str(e).lower(), e)
    else:
        print('SKIP  postgres: postgres:16-alpine and postgres:17-alpine are not both here')

    # ── Redis ───────────────────────────────────────────────────────────────
    if 'redis:7-alpine' in have:
        old, new = f'imp-old-redis-{tag}', f'symplax-db-redis-{tag}'
        run(old, 'redis:7-alpine')
        made.append(f'vol-{tag}')
        docker('run', '-d', '--name', new, '--network', net, '-v', f'vol-{tag}:/data', 'redis:7-alpine', 'redis-server', '--requirepass', 'newpw', '--appendonly', 'yes')
        made.remove(f'vol-{tag}'); made.append(new)
        wait_for(old, 'redis-cli ping'); wait_for(new, 'redis-cli -a newpw --no-auth-warning ping')
        docker('exec', old, 'sh', '-c', 'for i in $(seq 1 300); do redis-cli set "session:$i" "v$i" >/dev/null; done; redis-cli -n 2 set queue:a 1 >/dev/null')
        target = {'containerName': new, 'username': '', 'password': 'newpw', 'databaseName': ''}
        env = ns['migrate_env']('REDIS', f'redis://{old}:6379', target)
        info = ns['migrate_probe']('REDIS', new, env)
        check('redis: the check reads the version and the keys in each database', info['version'].startswith('7') and info['tables'] == {'db0': 300, 'db2': 1}, info)
        ns['migrate_copy']('a2', 'REDIS', new, env)
        wait_for(new, 'redis-cli -a newpw --no-auth-warning ping')
        after = ns['migrate_counts']('REDIS', new, env, 'target')
        check('redis: every key arrives, in the right databases', after == {'db0': 300, 'db2': 1}, after)
        got = docker('exec', new, 'redis-cli', '-a', 'newpw', '--no-auth-warning', 'get', 'session:42').stdout.strip()
        check('redis: with its value, and the new password still guards it', got == 'v42', got)
        docker('restart', new); wait_for(new, 'redis-cli -a newpw --no-auth-warning ping')
        check('redis: and it survives a restart', ns['migrate_counts']('REDIS', new, env, 'target') == {'db0': 300, 'db2': 1})
    else:
        print('SKIP  redis: redis:7-alpine is not here')

    # ── MySQL and MariaDB ───────────────────────────────────────────────────
    # The new database is made the way Symplax makes it: MySQL with its own
    # user, MariaDB as root. The old one is a version older, as when leaving a host.
    SHOP_SQL = ("create table users (id int primary key auto_increment, email varchar(100) unique);"
                "insert into users (email) select concat('u', n, '@x.co') from (select a.n + b.n * 10 + c.n * 100 + 1 n from "
                "(select 0 n union select 1 union select 2 union select 3 union select 4 union select 5 union select 6 union select 7 union select 8 union select 9) a, "
                "(select 0 n union select 1 union select 2 union select 3 union select 4 union select 5 union select 6 union select 7 union select 8 union select 9) b, "
                "(select 0 n union select 1 union select 2 union select 3 union select 4 union select 5 union select 6 union select 7 union select 8 union select 9) c) t;"
                "create table orders (id int primary key auto_increment, user_id int, total decimal(10,2), foreign key (user_id) references users(id));"
                "insert into orders (user_id, total) select id, id * 2 from users;"
                "create view big_orders as select * from orders where total > 1000;")
    for engine, old_image, new_image, client, new_env, tuser in (
        ('MYSQL', 'mysql:8.0', 'mysql:8.4', 'mysql', ('MYSQL_DATABASE=app', 'MYSQL_USER=u', 'MYSQL_PASSWORD=newpass', 'MYSQL_ROOT_PASSWORD=newpass'), 'u'),
        ('MARIADB', 'mariadb:10.11', 'mariadb:11', 'mariadb', ('MYSQL_DATABASE=app', 'MYSQL_ROOT_PASSWORD=newpass'), 'root'),
    ):
        e = engine.lower()
        if not {old_image, new_image} <= have:
            print(f'SKIP  {e}: {old_image} and {new_image} are not both here'); continue
        old, new = f'imp-old-{e}-{tag}', f'symplax-db-{e}-{tag}'
        run(old, old_image, env=('MYSQL_ROOT_PASSWORD=rootpw', 'MYSQL_DATABASE=shop', 'MYSQL_USER=railway', 'MYSQL_PASSWORD=old p@ss'))
        run(new, new_image, env=new_env)
        old_cli = 'mysql' if engine == 'MYSQL' else 'mariadb'
        wait_for(old, f'{old_cli} -uroot -prootpw -e "select 1" shop', 120); wait_for(new, f'{client} -u{tuser} -pnewpass -e "select 1" app', 120)
        docker('exec', old, old_cli, '-uroot', '-prootpw', 'shop', '-e', SHOP_SQL)
        docker('exec', new, client, f'-u{tuser}', '-pnewpass', 'app', '-e', 'create table users (id int); insert into users values (999);')
        url = f'mysql://railway:{urllib.parse.quote("old p@ss")}@{old}:3306/shop'
        target = {'containerName': new, 'username': tuser, 'password': 'newpass', 'databaseName': 'app'}
        env = ns['migrate_env'](engine, url, target)
        info = ns['migrate_probe'](engine, new, env)
        check(f'{e}: the check reads the old database: version, size, every table and its rows', info['version'][:2] in ('8.', '10') and info['tables'] == {'orders': 1000, 'users': 1000}, info)
        check(f'{e}: and what the new one already holds', info['targetTables'] == {'users': 1}, info.get('targetTables'))
        progress.clear()
        problems = ns['migrate_copy'](f'a-{e}', engine, new, env)
        after = ns['migrate_counts'](engine, new, env, 'target')
        check(f'{e}: every row arrives, and what was there before is replaced', after == {'orders': 1000, 'users': 1000}, after)
        check(f'{e}: with no errors', problems == [], problems)
        check(f'{e}: the copy reports what it is doing as it goes', any(p and p.startswith('Copying') for p in progress), progress)
        fk = docker('exec', new, client, f'-u{tuser}', '-pnewpass', 'app', '-N', '-B', '-e',
                    "select count(*) from information_schema.table_constraints where constraint_type = 'FOREIGN KEY' and table_schema = 'app'").stdout.strip()
        view = docker('exec', new, client, f'-u{tuser}', '-pnewpass', 'app', '-N', '-B', '-e', 'select count(*) from big_orders').stdout.strip()
        check(f'{e}: keys and views come along, not just rows', fk == '1' and view == '500', (fk, view))
        try:
            ns['migrate_probe'](engine, new, ns['migrate_env'](engine, f'mysql://railway:wrong@{old}:3306/shop', target))
            check(f'{e}: a wrong password is reported, not swallowed', False)
        except Exception as ex:
            check(f'{e}: a wrong password is reported, not swallowed', 'denied' in str(ex).lower(), ex)

    # ── MongoDB ─────────────────────────────────────────────────────────────
    if {'mongo:6', 'mongo:7'} <= have:
        old, new = f'imp-old-mongo-{tag}', f'symplax-db-mongo-{tag}'
        run(old, 'mongo:6', env=('MONGO_INITDB_ROOT_USERNAME=railway', 'MONGO_INITDB_ROOT_PASSWORD=old p@ss'))
        made.append(new)
        docker('run', '-d', '--name', new, '--network', net, '-e', 'MONGO_INITDB_ROOT_USERNAME=u', '-e', 'MONGO_INITDB_ROOT_PASSWORD=newpass',
               'mongo:7', 'mongod', '--auth', '--bind_ip', '0.0.0.0')
        wait_for(old, 'mongosh -u railway -p "old p@ss" --quiet --eval "db.runCommand({ping:1})"', 120)
        wait_for(new, 'mongosh -u u -p newpass --quiet --eval "db.runCommand({ping:1})"', 120)
        docker('exec', old, 'mongosh', '-u', 'railway', '-p', 'old p@ss', '--quiet', '--eval',
               'const s = db.getSiblingDB("shop"); s.users.insertMany(Array.from({length: 1500}, (_, i) => ({ email: "u" + i + "@x.co" }))); '
               's.orders.insertMany(Array.from({length: 4200}, (_, i) => ({ n: i }))); s.users.createIndex({ email: 1 }, { unique: true });')
        docker('exec', new, 'mongosh', '-u', 'u', '-p', 'newpass', '--quiet', '--eval', 'db.getSiblingDB("app").users.insertOne({ stale: true })')
        url = f'mongodb://railway:{urllib.parse.quote("old p@ss")}@{old}:27017/shop?authSource=admin'
        target = {'containerName': new, 'username': 'u', 'password': 'newpass', 'databaseName': 'app'}
        env = ns['migrate_env']('MONGODB', url, target)
        info = ns['migrate_probe']('MONGODB', new, env)
        check('mongodb: the check reads the old database: version and every collection', info['version'].startswith('6') and info['tables'] == {'orders': 4200, 'users': 1500} and info.get('sourceDatabase') == 'shop', info)
        check('mongodb: and what the new one already holds', info['targetTables'] == {'users': 1}, info.get('targetTables'))
        progress.clear()
        try:
            ns['migrate_copy']('a-mongo', 'MONGODB', new, env)
            after = ns['migrate_counts']('MONGODB', new, env, 'target')
            check('mongodb: every document arrives in this database, replacing what was there', after == {'orders': 4200, 'users': 1500}, after)
            idx = docker('exec', new, 'mongosh', '-u', 'u', '-p', 'newpass', '--quiet', '--eval', 'db.getSiblingDB("app").users.getIndexes().length').stdout.strip()
            check('mongodb: indexes come along', idx == '2', idx)
        except Exception as ex:
            check('mongodb: the copy runs', False, ex)
    else:
        print('SKIP  mongodb: mongo:6 and mongo:7 are not both here')
finally:
    subprocess.run(['docker', 'rm', '-f', *made], capture_output=True)
    subprocess.run(['docker', 'volume', 'rm', '-f', f'vol-{tag}'], capture_output=True)
    subprocess.run(['docker', 'network', 'rm', net], capture_output=True)

done()
