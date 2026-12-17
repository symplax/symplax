"""
A Postgres restore gives back the database as it was when the backup was made, or changes nothing. A backup that did
not finish is reported as failed.

It once piped the backup into the database as it stood and ignored errors: what had been added since stayed, old rows
stayed wherever a newer table pointed at them, and it reported success. A pg_dump that died was saved as a good backup,
because only gzip's result was looked at.

    python3 tests/run_pg_restore_tests.py            # the oldest and newest versions offered
    python3 tests/run_pg_restore_tests.py 15 16 17 18
"""
import gzip, os, subprocess, sys, time, uuid
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from agent_backup_harness import Bench, docker_available, run, wait_until

if not docker_available():
    print('SKIP  docker is not available, so no restore was run')
    sys.exit(0)

passed, failures = 0, []
def check(name, cond, detail=''):
    global passed
    if cond:
        passed += 1; print('ok    ' + name)
    else:
        failures.append(name); print('FAIL  ' + name + ('\n        ' + str(detail)[:600] if detail else ''))

SETUP = """
CREATE EXTENSION pgcrypto;
CREATE EXTENSION "uuid-ossp";
CREATE TABLE customers (id serial PRIMARY KEY, name text, ref uuid DEFAULT uuid_generate_v4());
CREATE TABLE orders (id serial PRIMARY KEY, customer_id int REFERENCES customers(id), note text);
CREATE SCHEMA reporting;
CREATE TABLE reporting.totals (day date, total int);
CREATE VIEW big_orders AS SELECT * FROM orders WHERE id > 1;
CREATE FUNCTION hello() RETURNS text LANGUAGE sql AS $$ SELECT 'hello'::text $$;
INSERT INTO customers (name) VALUES ('ada'), ('bo'), ('cy');
INSERT INTO orders (customer_id, note) VALUES (1, 'first'), (2, E'two\\nBEGIN;\\nCOMMIT;\\nlines'), (3, 'third');
INSERT INTO reporting.totals VALUES ('2026-01-01', 6);
SELECT lo_from_bytea(424242, 'a large object'::bytea);
"""

CHANGE = """
DELETE FROM orders WHERE id = 1;
INSERT INTO customers (name) VALUES ('added after the backup');
CREATE TABLE added_later (id serial PRIMARY KEY, customer_id int REFERENCES customers(id));
INSERT INTO added_later (customer_id) VALUES (1);
CREATE SCHEMA extra;
CREATE TABLE extra.more (x int);
SELECT lo_unlink(424242);
SELECT lo_from_bytea(555555, 'made after'::bytea);
"""

# Everything that should come back exactly, one line per thing.
SNAPSHOT = """
SELECT 'table ' || schemaname || '.' || tablename FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema') ORDER BY 1;
SELECT 'schema ' || nspname FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema' ORDER BY 1;
SELECT 'ext ' || extname FROM pg_extension ORDER BY 1;
SELECT 'customer ' || id || ' ' || name || ' ' || ref FROM customers ORDER BY id;
SELECT 'order ' || id || ' ' || customer_id || ' ' || replace(note, E'\\n', '/') FROM orders ORDER BY id;
SELECT 'total ' || day || ' ' || total FROM reporting.totals ORDER BY 1;
SELECT 'view ' || count(*) FROM big_orders;
SELECT 'fn ' || hello();
SELECT 'blob ' || oid || ' ' || convert_from(lo_get(oid), 'utf8') FROM pg_largeobject_metadata ORDER BY oid;
"""

sys.stdout.reconfigure(line_buffering=True)

def one_version(version, bench):
    name = 'sx-pgrestore-%s-%s' % (version, uuid.uuid4().hex[:6])
    user, password, database = 'app_user', 'pw $x', 'app'
    tag = 'Postgres %s: ' % version
    run('docker', 'run', '-d', '--name', name, '-e', 'POSTGRES_USER=' + user, '-e', 'POSTGRES_PASSWORD=' + password,
        '-e', 'POSTGRES_DB=' + database, 'postgres:%s-alpine' % version, check=True)

    def sql(text, db=database):
        r = run('docker', 'exec', '-i', name, 'psql', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-U', user, '-d', db, input=text)
        if r.returncode != 0:
            raise RuntimeError(r.stderr)
        return r.stdout

    def snapshot():
        try:
            return sql(SNAPSHOT)
        except RuntimeError as e:  # something that should be there is gone
            return str(e)

    act = lambda kind, key, db=database: bench.act(kind, 'POSTGRES', name, db, user, password, key)
    try:
        # The image restarts itself once while setting up, so ask over TCP, which only the final server answers.
        wait_until(lambda: run('docker', 'exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', user).returncode == 0, name)
        sql(SETUP)
        at_backup = snapshot()
        good = 'good-' + version
        status, message = act('database_backup', good)
        check(tag + 'a backup is made', status == 'completed', message)

        status, message = act('database_backup', 'bad-' + version, db='no_such_database')
        check(tag + 'a pg_dump that fails is reported as failed', status == 'failed', (status, message))
        check(tag + 'and nothing is kept for it', 'bad-' + version not in bench.store)

        sql(CHANGE)
        # A connection left open in the middle of a transaction, holding a table.
        holder = subprocess.Popen(['docker', 'exec', name, 'psql', '-X', '-U', user, '-d', database, '-c',
                                   'BEGIN; SELECT * FROM orders; SELECT pg_sleep(20); COMMIT;'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        time.sleep(2)
        status, message = act('database_restore', good)
        holder.wait(timeout=60)
        check(tag + 'a restore succeeds', status == 'completed', message)
        now = snapshot()
        check(tag + 'and the database is as it was at the backup, nothing added since and nothing missing', now == at_backup,
              'differs: %s' % sorted(set(now.splitlines()) ^ set(at_backup.splitlines())))

        sql("INSERT INTO customers (id, name) VALUES (900, 'must survive a failed restore');")
        before = snapshot()
        whole = gzip.open(bench.store[good], 'rb').read()

        with gzip.open(bench.file('cut-' + version), 'wb') as f:
            f.write(whole[:len(whole) // 2])
        status, message = act('database_restore', 'cut-' + version)
        check(tag + 'a backup that was cut short is refused', status == 'failed', (status, message))
        check(tag + 'and the data is untouched', snapshot() == before)

        half = whole.index(b'\n', len(whole) // 2) + 1
        with gzip.open(bench.file('broken-' + version), 'wb') as f:
            f.write(whole.replace(b'CREATE VIEW', b'CREATE NONSENSE', 1))
        status, message = act('database_restore', 'broken-' + version)
        check(tag + 'a statement that fails part way fails the restore', status == 'failed', (status, message))
        check(tag + 'and again the data is untouched', snapshot() == before)

        # More tables than one transaction can lock. Settings and grants on the database itself are not in a backup.
        for first in range(0, 1500, 250):
            sql(''.join('CREATE TABLE many_%d (id serial PRIMARY KEY, name text);' % i for i in range(first, first + 250)))
        sql('CREATE ROLE reader LOGIN;')
        for text in ('SET search_path TO reporting, public', "SET timezone TO 'Africa/Lagos'", 'CONNECTION LIMIT 50'):
            sql('ALTER DATABASE %s %s;' % (database, text))
        sql('GRANT CREATE ON DATABASE %s TO reader; REVOKE CONNECT ON DATABASE %s FROM PUBLIC;' % (database, database))
        DATABASE = ("SELECT datconnlimit || ' ' || coalesce((SELECT string_agg(x, ';' ORDER BY x) FROM pg_db_role_setting s, unnest(s.setconfig) x "
                    "WHERE s.setdatabase = d.oid), '') || ' ' || (SELECT string_agg(a, ',' ORDER BY a) FROM unnest(datacl::text[]) a) "
                    "FROM pg_database d WHERE datname = current_database();")
        TABLES = "SELECT count(*) FROM pg_tables WHERE schemaname = 'public';"
        leftovers = lambda: sql("SELECT count(*) FROM pg_database WHERE datname LIKE '%!_sx!_%' ESCAPE '!';", db='postgres').strip()
        settings, tables, at_backup = sql(DATABASE), sql(TABLES), snapshot()
        big = 'big-' + version
        status, message = act('database_backup', big)
        check(tag + '1,500 tables are backed up', status == 'completed', message)
        sql("DROP TABLE many_7; INSERT INTO customers (id, name) VALUES (901, 'after the big backup');")

        whole = gzip.open(bench.store[big], 'rb').read()
        with gzip.open(bench.file('bigbroken-' + version), 'wb') as f:
            f.write(whole.replace(b'CREATE VIEW', b'CREATE NONSENSE', 1))
        before = snapshot()
        status, message = act('database_restore', 'bigbroken-' + version)
        check(tag + 'and a restore of them that fails leaves them untouched', status == 'failed' and snapshot() == before, (status, message))
        check(tag + 'with no half-made database left behind', leftovers() == '0', leftovers())

        status, message = act('database_restore', big)
        check(tag + 'and they can be restored', status == 'completed', message)
        check(tag + 'as they were at the backup', snapshot() == at_backup and sql(TABLES) == tables, (sql(TABLES), tables))
        check(tag + 'with the database\'s own settings and grants kept', sql(DATABASE) == settings, (sql(DATABASE), settings))
        check(tag + 'and the old copy removed', leftovers() == '0', leftovers())
    finally:
        run('docker', 'rm', '-f', '-v', name)

bench = Bench()
for v in sys.argv[1:] or ['15', '18']:
    one_version(v, bench)
print('\n%d passed, %d failed' % (passed, len(failures)))
sys.exit(1 if failures else 0)
