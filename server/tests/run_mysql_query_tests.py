"""
The dashboard's query runner against real MySQL and MariaDB.

MariaDB 11 images have no "mysql" command, only "mariadb", so every query on one
failed with nothing but "Query failed". Runs the agent's own query_mysql code
against real containers. Pulls the images it does not have.

    python3 tests/run_mysql_query_tests.py
"""
import os, re, subprocess, sys, textwrap, time
SERVER = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
src = subprocess.run(['npx','tsx','-e',"process.stdout.write(require('./src/lib/agent-template').agentScript)"],cwd=SERVER,capture_output=True,text=True).stdout
m = re.search(r"        elif atype == 'query_mysql':\n(.*?)\n        elif atype ==", src, re.S)
assert m
code = compile(textwrap.dedent(m.group(1)), 'query_mysql', 'exec')
passed=[0]; fails=[]
def check(n,c,d=''):
    if c: passed[0]+=1; print('ok   ',n)
    else: fails.append(n); print('FAIL ',n, d)
def query(container, q):
    out = []
    ns = {'payload': {'containerName': container, 'databaseName': 'app', 'username': 'root', 'password': "pw $x", 'query': q},
          'subprocess': subprocess, 'time': time, 'SERVER_ID': 's', 'aid': 'a', 'api_post': lambda _p, b: out.append(b)}
    exec(code, ns)
    return out[0]['result']
for image in ['mysql:8.4', 'mariadb:11', 'mariadb:10.11']:
    name = 'sx-mysqltest-' + re.sub('[^a-z0-9]', '', image)
    subprocess.run(['docker','rm','-f',name],capture_output=True)
    r = subprocess.run(['docker','run','-d','--name',name,'-e',"MYSQL_ROOT_PASSWORD=pw $x",'-e','MYSQL_DATABASE=app',image],capture_output=True,text=True)
    try:
        assert r.returncode == 0, r.stderr
        err = ''
        for _ in range(90):
            try: query(name, 'SELECT 1'); err = ''; break
            except Exception as e: err = str(e); time.sleep(1)
        check(image + ': answers', not err, err)
        if err: continue
        time.sleep(3)  # the image restarts its server once after first setup
        for _ in range(30):
            try: query(name, 'CREATE TABLE IF NOT EXISTS t (id int, note text)'); break
            except Exception: time.sleep(1)
        query(name, "INSERT INTO t VALUES (1, 'it''s \"quoted\" $HOME `x`'), (2, NULL)")
        rows = query(name, 'SELECT * FROM t ORDER BY id')['rows']
        check(image + ': a value with quotes and shell characters comes back as written', rows[0]['note'] == 'it\'s "quoted" $HOME `x`', rows)
        try: query(name, 'SELECT * FROM nope'); check(image + ': an error is reported', False)
        except Exception as e: check(image + ': a wrong query says why', 'nope' in str(e), str(e))
    finally:
        subprocess.run(['docker','rm','-f','-v',name],capture_output=True)
try: query('sx-no-such-container', 'SELECT 1'); check('a missing container is an error', False)
except Exception as e: check('a missing container says why', 'sx-no-such-container' in str(e) or 'No such container' in str(e), str(e))
print(f'\n{passed[0]} passed, {len(fails)} failed'); sys.exit(1 if fails else 0)
