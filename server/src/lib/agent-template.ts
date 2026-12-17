export const agentScript = `#!/usr/bin/env python3
import os, time, json, threading, urllib.request, urllib.error, platform, shutil, stat, subprocess, hashlib, socket, datetime, shlex

API_URL   = os.environ['SYMPLAX_API_URL']
SERVER_ID = os.environ['SYMPLAX_SERVER_ID']
SECRET    = os.environ['SYMPLAX_AGENT_SECRET']
INTERVAL  = int(os.environ.get('SYMPLAX_METRICS_INTERVAL', 30))

ALLOWED_ROOTS = ['/root', '/home', '/var/www', '/opt', '/srv', '/etc/nginx']
MAX_FILE_BYTES = 512 * 1024  # 512 KB

# Mutable - updated in-memory when rotate_agent_secret action is processed
_current_secret = SECRET

VERSION   = '2.1.106' # a backup that did not save is reported as failed on every engine, and a restore looks at the backup before it removes anything (2.1.105: a Postgres restore replaces the whole database or changes nothing, and a backup that did not finish is reported as failed (2.1.74: apps no longer serve .git or .env, old configs included (2.1.71: nothing in a request becomes a command: a volume path from a Dockerfile can no longer run on the server, and every value is checked or quoted (2.1.70: CPU load no longer counts time spent waiting on the disk as busy, and is averaged since the previous report instead of read from half a second (2.1.69: a container with no address (Docker 29 says invalid IP) never reaches nginx, and servers where it did are repaired; queries work on MariaDB 11; a long address no longer stops nginx; deleting one app no longer breaks another's install (2.1.68: two certificate requests that arrive together now take turns (2.1.67: the login banner links to this install's own dashboard, not symplax.com; a scan no longer offers Symplax's own containers for adoption (2.1.66: a certificate waits for a running certbot)))))))

# HTTP statuses that mean "still starting up", not "wrong endpoint". The deploy
# health check treats a mismatched status as terminal after 3 attempts, which is
# right for a 404 and wrong for these: an app that is mid-boot answers with one
# of them and then becomes healthy.
STARTING_UP_STATUSES = (502, 503, 504)
PROCESS_LOCK = threading.Lock()
ACTIVE_PROCESSES = {} # key: app_id, value: Popen object

#  Health Checks 
def detect_os():
    """
    The distribution, e.g. "Ubuntu 24.04.1 LTS".

    platform.system() + platform.release() reports the kernel — "Linux
    5.4.0-216-generic" — which is what this used to send. Every distro branch in
    the dashboard's OS-icon lookup was therefore unreachable, and every server
    ever connected displayed a generic penguin regardless of what it was
    running. /etc/os-release is standard on systemd distros, which is already a
    provisioning requirement.
    """
    try:
        with open('/etc/os-release') as _f:
            for _line in _f:
                if _line.startswith('PRETTY_NAME='):
                    _v = _line.split('=', 1)[1].strip().strip('"').strip("'")
                    if _v:
                        return _v
    except Exception:
        pass
    return platform.system() + ' ' + platform.release()

def container_address(name):
    """A container's IPv4 address, or '' when it has none right now.

    A container that is stopped, restarting or crash-looping has no address.
    Docker used to print nothing for that; Docker 29 prints the words "invalid
    IP". Taken as an address, that went into nginx as "proxy_pass
    http://invalid:3000", and nginx refuses to load any site while one is
    wrong. So only something shaped like an address is ever returned.
    """
    import re as _re
    try:
        out = subprocess.run(
            ['docker', 'inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}', name],
            capture_output=True, text=True, timeout=10).stdout
    except Exception:
        return ''
    for part in out.split():
        if _re.match('^[0-9]{1,3}([.][0-9]{1,3}){3}$', part):
            return part
    return ''

# Docker's image cleanup also deletes the half-downloaded layers of a pull that
# is still running (seen on Docker 29), and that pull then fails. Each action
# runs on its own thread, so deleting one app broke the install of another.
IMAGES_LOCK = threading.Lock()
IMAGES_ARRIVING = [0]

class image_arriving:
    """Held around a pull or a build: no cleanup starts meanwhile, and one already running is waited for."""
    def __enter__(self):
        with IMAGES_LOCK:
            IMAGES_ARRIVING[0] += 1
    def __exit__(self, *_):
        with IMAGES_LOCK:
            IMAGES_ARRIVING[0] -= 1

def prune_images(*flags):
    """docker image prune, or None when an image is arriving. The next deploy or delete cleans up instead."""
    with IMAGES_LOCK:
        if IMAGES_ARRIVING[0]:
            return None
        return subprocess.run(['docker', 'image', 'prune', '-f'] + list(flags), capture_output=True, text=True, timeout=120)

def prune_images_quietly():
    try:
        prune_images()
    except Exception as e:
        print('image cleanup error:', e)

def check_health(name, port, path='/', expected_status=200, timeout=8, host=None):
    start_time = time.time()
    res = {
        'tcp': 'fail',
        'httpStatus': None,
        'responseTimeMs': None,
        'result': 'fail',
        'error': None
    }

    # Do not follow redirects - capture the actual HTTP status code
    class _NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            return None
    _opener = urllib.request.build_opener(_NoRedirect())
    
    # 1. Get container IP on symplax_net
    container_ip = container_address(name) or '127.0.0.1'

    # 2. TCP Check
    try:
        with socket.create_connection((container_ip, port), timeout=timeout):
            res['tcp'] = 'ok'
    except Exception as e:
        res['error'] = 'TCP_CONNECTION_FAILED'
        res['responseTimeMs'] = int((time.time() - start_time) * 1000)
        return False, res

    # 2b. TCP-only mode, when the caller passes expected_status=None.
    #
    # For an image a user named themselves there is no catalog entry and nobody
    # has measured what it serves, so there is no honest expected status to
    # check against. Assuming 200 on / is not a safe default: Ghost answers 301
    # and Uptime Kuma 302 when probed by container IP, which killed two healthy
    # rollouts before the catalog started recording measured values. And an
    # image need not speak HTTP at all.
    #
    # "The container is listening on the port it said it would" is the strongest
    # claim that can be made without measuring, so it is the one made here.
    if expected_status is None:
        res['responseTimeMs'] = int((time.time() - start_time) * 1000)
        res['result'] = 'success'
        return True, res

    # 3. HTTP Check (redirects not followed - we capture the actual status code)
    url = f"http://{container_ip}:{port}{path}"
    try:
        _headers = {'User-Agent': 'SymplaxAgent/' + VERSION}
        # Simulate real traffic's Host header (nginx forwards the domain) so host-
        # restricted apps (Django ALLOWED_HOSTS / Sinatra host_authorization / Rails
        # config.hosts) are exercised the same way a real visitor would.
        if host:
            _headers['Host'] = host
        req = urllib.request.Request(url, headers=_headers)
        with _opener.open(req, timeout=timeout) as r:
            code = r.getcode()
            res['httpStatus'] = code
            res['responseTimeMs'] = int((time.time() - start_time) * 1000)
            
            # If expected_status is a range (tuple), check if code is in it
            if isinstance(expected_status, tuple):
                is_ok = (expected_status[0] <= code <= expected_status[1])
            else:
                is_ok = (code == expected_status)
            
            res['result'] = 'success' if is_ok else 'fail'
            return is_ok, res
    except urllib.error.HTTPError as e:
        code = e.getcode()
        res['httpStatus'] = code
        res['responseTimeMs'] = int((time.time() - start_time) * 1000)
        
        is_ok = False
        if isinstance(expected_status, tuple):
            is_ok = (expected_status[0] <= code <= expected_status[1])
        else:
            is_ok = (code == expected_status)
            
        res['result'] = 'success' if is_ok else 'fail'
        res['error'] = f"HTTP_{code}" if not is_ok else None
        return is_ok, res
    except socket.timeout:
        res['responseTimeMs'] = int((time.time() - start_time) * 1000)
        res['error'] = 'HTTP_TIMEOUT'
        res['result'] = 'fail'
        return False, res
    except Exception as e:
        res['responseTimeMs'] = int((time.time() - start_time) * 1000)
        res['error'] = 'REQUEST_FAILED'
        res['result'] = 'fail'
        return False, res

def _hmac_headers(method, path, body_bytes):
    import hmac as _hmac
    ts = str(int(time.time() * 1000))
    body_hash = hashlib.sha256(body_bytes).hexdigest()
    message = f"{method}\\n{path}\\n{ts}\\n{body_hash}".encode()
    sig = _hmac.new(_current_secret.encode(), message, hashlib.sha256).hexdigest()
    return {
        'Content-Type': 'application/json',
        'X-Server-ID': SERVER_ID,
        'X-Timestamp': ts,
        'X-Signature': sig,
        'x-agent-secret': _current_secret,  # legacy fallback header
        'User-Agent': 'SymplaxAgent/' + VERSION,
    }

def api_get(path):
    headers = _hmac_headers('GET', path, b'')
    req = urllib.request.Request(API_URL + path, headers=headers)
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.loads(r.read())

def api_post(path, payload):
    data = json.dumps(payload).encode()
    headers = _hmac_headers('POST', path, data)
    req  = urllib.request.Request(API_URL + path, data=data, headers=headers, method='POST')
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        body = e.read().decode()
        try:
            err_json = json.loads(body)
            msg = err_json.get('error') or err_json.get('message') or str(e)
            raise Exception(f"{msg}")
        except:
            raise Exception(f"HTTP {e.code}: {body[:100]}")
    except Exception as e:
        raise e

# Shared by provision_database (setting the initial state on a fresh
# container) and set_database_public_access (toggling it later without
# touching the container at all). Binding stays 0.0.0.0 always - the real
# restriction is this iptables rule.
#
# This MUST live in the raw table's PREROUTING chain, not DOCKER-USER.
# Confirmed live this actually matters, not just belt-and-suspenders: on a
# server with Docker's userland-proxy enabled (the default on plain
# docker.io installs, still common), a published port is ALSO served by a
# docker-proxy process listening directly on the host, which the kernel
# treats as locally-terminated traffic - it never enters the
# FORWARD/DOCKER-USER path at all, so a DOCKER-USER rule silently matches
# zero packets there. And even where DNAT-based forwarding is in play,
# Docker's PREROUTING DNAT rule rewrites the destination port to the
# container's *internal* port before the packet ever reaches FORWARD, so a
# DOCKER-USER rule matching the published port never fires there either.
# raw PREROUTING runs before both of those - before conntrack, before NAT,
# before routing, before docker-proxy's own listening socket ever gets the
# connection - so it sees the original port on the wire regardless of which
# path this particular server's Docker setup would otherwise take.
SYMPLAX_API_IP = '65.21.62.5'

def wan_iface():
    """The interface traffic from the internet actually arrives on.

    Every rule below must be scoped to it. raw/PREROUTING sees inbound packets,
    which is the point, but it ALSO sees packets forwarded out of containers —
    and those carry the same destination port when an app dials an external
    database of the same engine. An unscoped "--dport 27017 -j DROP" meant to
    keep a managed MongoDB private therefore also blocked every container on the
    box from reaching MongoDB Atlas. That cost a real deployment a day: the host
    could reach Atlas, a container on the same host could not, and nothing
    anywhere explained the difference.

    Constraining to the WAN interface only narrows what matches. Inbound is
    still dropped; container egress, which arrives on a docker bridge, no longer
    is.
    """
    try:
        _out = subprocess.run(['ip', 'route', 'show', 'default'],
                              capture_output=True, text=True, timeout=5).stdout.split()
        if 'dev' in _out:
            return _out[_out.index('dev') + 1]
    except Exception:
        pass
    return ''

def distro_codename():
    """This box's release codename, for picking a prebuilt package to download.

    Reads /etc/os-release rather than shelling out to lsb_release. lsb_release
    is the obvious way to ask and is absent from most minimal images, including
    debian:12-slim, and calling it unguarded raises FileNotFoundError. That
    exception skipped straight past the "or jammy" fallback written for exactly
    this case, so a MongoDB backup on a minimal Debian box died with a Python
    traceback instead of quietly using the default.

    /etc/os-release ships with systemd, so it is present wherever the agent can
    run at all. lsb_release stays as a second try for anything unusual enough to
    lack it.
    """
    try:
        with open('/etc/os-release') as _f:
            for _line in _f:
                if _line.startswith('VERSION_CODENAME='):
                    return _line.split('=', 1)[1].strip().strip('"')
    except Exception:
        pass
    if shutil.which('lsb_release'):
        try:
            return subprocess.run(['lsb_release', '-sc'], capture_output=True,
                                  text=True, timeout=5).stdout.strip()
        except Exception:
            pass
    return ''

# Managed Postgres offers SSL on every connection without requiring it. Apps that
# insist on SSL (Prisma or pg with ssl on, sslmode=require) failed with "The server
# does not support SSL connections"; apps that never ask for it are unaffected.
#
# Switched on in place: a self-signed certificate goes into the data directory,
# where Postgres looks by default, and ALTER SYSTEM turns SSL on with a reload.
# No restart and no new container, so it is safe on a database that is serving
# traffic, and both live in the data volume, so they survive every recreate.
# Running it again is harmless: an existing certificate is kept.
def pg_enable_ssl(container, log=None):
    """True once the database reports ssl on. Never raises."""
    def psql(sql):
        return subprocess.run(['docker', 'exec', '-u', 'postgres', container, 'sh', '-c',
                               'psql -U "$POSTGRES_USER" -d postgres -Atc "$0"', sql],
                              capture_output=True, text=True, timeout=30)
    try:
        has = subprocess.run(['docker', 'exec', '-u', 'postgres', container, 'sh', '-c',
                              'test -s "$PGDATA/server.crt" && test -s "$PGDATA/server.key"'],
                             capture_output=True, timeout=15).returncode == 0
        if not has:
            tmp = f'/tmp/symplax-pgssl-{os.getpid()}-{int(time.time() * 1000)}'
            os.makedirs(tmp, mode=0o700)
            try:
                subprocess.run(['openssl', 'req', '-new', '-x509', '-days', '3650', '-nodes',
                                '-newkey', 'rsa:2048', '-subj', f'/CN={container}',
                                '-keyout', f'{tmp}/server.key', '-out', f'{tmp}/server.crt'],
                               check=True, capture_output=True, timeout=60)
                # Written as the postgres user, so it owns both; Postgres refuses a
                # key anyone else can read.
                for name, mode in (('server.crt', '644'), ('server.key', '600')):
                    with open(f'{tmp}/{name}', 'rb') as f:
                        subprocess.run(['docker', 'exec', '-i', '-u', 'postgres', container, 'sh', '-c',
                                        f'umask 077 && cat > "$PGDATA/{name}.new" && chmod {mode} "$PGDATA/{name}.new" && mv "$PGDATA/{name}.new" "$PGDATA/{name}"'],
                                       stdin=f, check=True, capture_output=True, timeout=30)
            finally:
                shutil.rmtree(tmp, ignore_errors=True)
        r = psql('ALTER SYSTEM SET ssl = on')
        if r.returncode != 0:
            raise Exception((r.stderr or r.stdout).strip()[:300])
        psql('SELECT pg_reload_conf()')
        for _ in range(10):
            if psql('SHOW ssl').stdout.strip() == 'on':
                return True
            time.sleep(0.5)
        raise Exception('Postgres did not switch SSL on')
    except Exception as e:
        if log:
            log(f'SSL could not be switched on ({e}), so this database runs without it')
        return False

def set_db_port_access(port, public_access, allowed_ips=None):
    if not str(port).isdigit() or not 0 < int(port) < 65536:
        print('db port rule skipped: not a port number')
        return
    listed = allowed_ips or []
    allowed_ips = []
    for ip in listed:
        try:
            allowed_ips.append(safe_value('allowed address', ip, 'address'))
        except Exception:
            print('db port rule: an allowed address was skipped as not valid')
    # A list with nothing usable in it must not read as "no list", which is open.
    if listed and not allowed_ips:
        public_access = False
    _wan = wan_iface()
    # Falls back to the old unscoped form only if the default route cannot be
    # read at all, which would mean this box has no internet route to speak of.
    _if = f'-i {_wan} ' if _wan else ''

    # Idempotent teardown before rebuilding: every rule this function has
    # ever added always matches --dport {port} in the raw PREROUTING chain,
    # regardless of which state (private / open / allowlisted) created it,
    # so clearing by that alone is safe and complete. A loop is needed
    # (not a single delete) because the allowlisted state can leave several
    # rules for the same port - one ACCEPT per IP plus a catch-all DROP -
    # and re-querying line numbers fresh each iteration handles the shift
    # after each deletion correctly.
    for _ in range(50):
        line = subprocess.run(
            f"iptables -t raw -L PREROUTING -n --line-numbers | awk '/dpt:{port}([^0-9]|$)/{{print $1; exit}}'",
            shell=True, capture_output=True, text=True,
        ).stdout.strip()
        if not line:
            break
        subprocess.run(f'iptables -t raw -D PREROUTING {line}', shell=True)

    if public_access and not allowed_ips:
        return  # open to everyone - no restriction rule at all

    if not public_access:
        subprocess.run(f'iptables -t raw -I PREROUTING 1 {_if}-p tcp --dport {port} ! -s {SYMPLAX_API_IP} -j DROP', shell=True)
        return

    # Public, but restricted to a specific allowlist: one ACCEPT per allowed
    # IP (always including Symplax's own, so our management features keep
    # working the same as the open and private states), then a single
    # catch-all DROP for everyone else. Order among the ACCEPTs doesn't
    # matter (their source-IP matches don't overlap) - what matters is that
    # all of them precede the DROP, which -A (append to the end) guarantees
    # regardless of how many IPs are in the list.
    for ip in [SYMPLAX_API_IP] + allowed_ips:
        subprocess.run(f'iptables -t raw -I PREROUTING 1 {_if}-p tcp --dport {port} -s {ip} -j ACCEPT', shell=True)
    subprocess.run(f'iptables -t raw -A PREROUTING {_if}-p tcp --dport {port} -j DROP', shell=True)

#  Metrics

_cpu_last = None  # (when, idle, total) at the previous report

def _cpu_snap():
    with open('/proc/stat') as f:
        v = list(map(int, f.readline().split()[1:]))
    # user nice system idle iowait irq softirq steal. Guest time is already inside user, and an old
    # kernel may report fewer fields.
    v = (v + [0] * 8)[:8]
    # Time spent waiting on the disk is not the CPU working. top and htop count it as idle, and
    # counting it as busy read a box that was pulling images or building as 100% loaded.
    return v[3] + v[4], sum(v)

def read_cpu():
    # The share of CPU time in use since the previous report (30 seconds by default), so one busy
    # moment is not the whole reading. The first report, or one after a long gap, takes a short
    # sample instead.
    global _cpu_last
    t = time.time()
    idle, total = _cpu_snap()
    last = _cpu_last
    if last is None or t - last[0] > max(60, INTERVAL * 2):
        time.sleep(0.5)
        last = (t, idle, total)
        t = time.time()
        idle, total = _cpu_snap()
    _cpu_last = (t, idle, total)
    d_total = total - last[2]
    if d_total <= 0:
        return 0.0
    return round(max(0.0, min(100.0, 100 * (1 - (idle - last[1]) / d_total))), 1)

def read_mem():
    info = {}
    with open('/proc/meminfo') as f:
        for line in f:
            k, v = line.split(':')
            info[k.strip()] = int(v.split()[0])
    total = info.get('MemTotal', 1)
    avail = info.get('MemAvailable', 0)
    return round(100 * (1 - avail / total), 1), total // 1024

def app_container_memory_mb(requested_mb=None):
    # A quarter of the box's real RAM, not a flat cap that ignores which
    # tier the app is actually running on (was hardcoded 256m regardless of
    # server size). Floor matches that old fixed value so nothing regresses
    # on a small/BYO box; ceiling keeps one app from being able to claim
    # most of a large box when other apps or a database may be sharing it.
    _, total_mb = read_mem()
    default_mb = max(256, min(2048, total_mb // 4))

    # A catalog entry can ask for more, because a quarter is a sensible default
    # and wrong for some apps. Metabase is the case: a JVM that sits near 1GB,
    # which on a 3814MB box got a 953MB limit and ran at 97% of it - one traffic
    # spike from being OOM-killed.
    #
    # Still bounded by half the box. An app asking for more than that on a shared
    # server is a request to starve everything else, so the request is honoured
    # up to that line and clamped past it.
    if requested_mb:
        try:
            return max(default_mb, min(int(requested_mb), max(256, total_mb // 2)))
        except Exception:
            return default_mb
    return default_mb

def read_disk():
    u = shutil.disk_usage('/')
    return round(100 * u.used / u.total, 1), round(u.total / 1073741824, 1)

def read_net():
    try:
        with open('/proc/net/dev') as f:
            lines = f.readlines()[2:]
        rx = tx = 0
        for line in lines:
            parts = line.split()
            if parts[0].strip(':') in ('lo',): continue
            rx += int(parts[1]); tx += int(parts[9])
        time.sleep(1)
        with open('/proc/net/dev') as f:
            lines2 = f.readlines()[2:]
        rx2 = tx2 = 0
        for line in lines2:
            parts = line.split()
            if parts[0].strip(':') in ('lo',): continue
            rx2 += int(parts[1]); tx2 += int(parts[9])
        return max(0, rx2 - rx), max(0, tx2 - tx)
    except Exception:
        return 0, 0

def read_docker_stats():
    try:
        if not shutil.which('docker'): return []
        res = subprocess.run(['docker', 'stats', '--no-stream', '--format', '{{.ID}}|{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}|{{.MemPerc}}|{{.NetIO}}'], capture_output=True, text=True, timeout=5)
        stats = []
        for line in res.stdout.strip().split('\\n'):
            if not line: continue
            parts = line.split('|')
            if len(parts) >= 5:
                stats.append({'id': parts[0], 'name': parts[1], 'cpu': parts[2], 'mem': parts[3], 'memPerc': parts[4], 'netIO': parts[5] if len(parts) > 5 else '0B / 0B'})
        return stats
    except Exception:
        return []

def read_docker_df():
    try:
        if not shutil.which('docker'): return None
        out = subprocess.run(['docker', 'system', 'df'], capture_output=True, text=True, timeout=10).stdout
        rows = {}
        for line in out.strip().splitlines()[1:]:
            parts = line.split()
            if len(parts) < 4: continue
            num_idx = next((i for i, p in enumerate(parts) if p.isdigit() or (len(p) > 1 and p[:-1].replace('.','',1).isdigit())), None)
            if num_idx is None or num_idx == 0: continue
            kind = ' '.join(parts[:num_idx]).lower()
            rest = parts[num_idx:]
            rows[kind] = {'total': rest[0] if len(rest) > 0 else '0', 'active': rest[1] if len(rest) > 1 else '0', 'size': rest[2] if len(rest) > 2 else '0B', 'reclaimable': rest[3] if len(rest) > 3 else '0B'}
        return rows
    except Exception:
        return None

# ── File helpers ─────────────────────────────────────────────────────────────

def is_allowed(path):
    if not path:
        return True  # root listing is always allowed
    return any(path == r or path.startswith(r + '/') for r in ALLOWED_ROOTS) and '..' not in path

def list_directory(path):
    if not path:
        # Return whitelisted roots that actually exist
        entries = []
        for root in ALLOWED_ROOTS:
            if os.path.isdir(root):
                entries.append({'name': root, 'type': 'directory', 'size': 0})
        return entries
    entries = []
    try:
        for name in os.listdir(path):
            full = os.path.join(path, name)
            try:
                st = os.stat(full)
                ftype = 'directory' if stat.S_ISDIR(st.st_mode) else 'file'
                entries.append({'name': name, 'type': ftype, 'size': st.st_size if ftype == 'file' else 0})
            except Exception:
                pass
    except PermissionError:
        raise Exception('Permission denied reading directory')
    return entries

def read_file(path):
    size = os.path.getsize(path)
    if size > MAX_FILE_BYTES:
        raise Exception(f'File too large ({size // 1024} KB). Max 512 KB.')
    with open(path, 'r', errors='replace') as f:
        return f.read(), size

def confined_ok(path, confine):
    # A developer's file access, judged on REAL paths with symlinks resolved. The API
    # sends the rules and this applies them, so they are written once. Without this, a
    # project folder that is a symlink, or holds one, would carry a read anywhere the
    # agent is allowed to go, which includes root's keys and this agent's own secret.
    #   - the real path must be inside the real project folder
    #   - the real folder must sit at least depth levels below one of the bases
    #   - no part of the real folder may be a hidden directory
    #   - neither the folder nor the path may be inside a forbidden prefix
    try:
        root = os.path.realpath(confine.get('root') or '')
        real = os.path.realpath(path)
    except Exception:
        return False
    def under(p, base):
        return p == base or p.startswith(base.rstrip('/') + '/')
    if not root or not under(real, root):
        return False
    if any(part.startswith('.') for part in root.split('/') if part):
        return False
    for base in (confine.get('forbidden') or []):
        b = os.path.realpath(base)
        if under(root, b) or under(real, b):
            return False
    for item in (confine.get('bases') or []):
        b = os.path.realpath(item.get('path') or '')
        if root != b and under(root, b):
            below = [part for part in root[len(b):].split('/') if part]
            if len(below) >= int(item.get('depth') or 1):
                return True
    return False

def _is_noise(line: str) -> bool:
    """Returns True for lines that are internal infrastructure noise — never shown to users."""
    import re as _re
    s = line.strip()
    if not s:
        return True
    # Docker pull layer hashes and progress (e.g. "a1b2c3: Pull complete")
    if _re.match(r'^[a-f0-9]{7,12}:', s):
        return True
    # Docker pull digest / status lines
    if s.startswith('Digest: sha256:') or s.startswith('Status:'):
        return True
    # Docker login noise
    if 'Login Succeeded' in s or 'password-stdin' in s:
        return True
    # npm noise
    if s.startswith('npm notice') or s.startswith('npm warn') or 'npm fund' in s.lower():
        return True
    if _re.match(r'^\d+ packages? (are looking for funding|added|audited)', s):
        return True
    if s.startswith('run ') and ('npm fund' in s or 'npm audit' in s):
        return True
    # Pulling from registry (exposes ECR account ID)
    if s.startswith('Pulling from ') or s.startswith('Pulling fs layer'):
        return True
    return False

def stream_command(cmd, deployment_id, shell=False):
    try:
        process = subprocess.Popen(cmd, shell=shell, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors='replace')

        # Register process for potential cancellation
        with PROCESS_LOCK:
            ACTIVE_PROCESSES[deployment_id] = process

        # Background keepalive: ping the backend every 30s so the watchdog
        # doesn't mark the server offline during long operations (e.g. docker pull).
        keepalive_stop = threading.Event()
        def keepalive_loop():
            while not keepalive_stop.is_set():
                try:
                    api_post('/agent/heartbeat', {'serverId': SERVER_ID})
                except:
                    pass
                keepalive_stop.wait(timeout=30)
        keepalive_thread = threading.Thread(target=keepalive_loop, daemon=True)
        keepalive_thread.start()

        try:
            def read_output(pipe, deployment_id):
                for line in iter(pipe.readline, ''):
                    if line and not _is_noise(line):
                        try:
                            api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': line.strip()})
                        except:
                            pass
                pipe.close()

            thread = threading.Thread(target=read_output, args=(process.stdout, deployment_id))
            thread.daemon = True
            thread.start()

            exit_code = process.wait()
            thread.join(timeout=5) # Wait for logs to flush

            if exit_code != 0:
                if process.returncode < 0:
                    api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': f"!! Process cancelled by user (Signal {-process.returncode}) !!"})
                    return # Exit quietly on cancellation
                raise Exception(f"Command failed with exit code {process.returncode}")
        finally:
            keepalive_stop.set() # Stop the keepalive thread
            with PROCESS_LOCK:
                if deployment_id in ACTIVE_PROCESSES and ACTIVE_PROCESSES[deployment_id] == process:
                    del ACTIVE_PROCESSES[deployment_id]
    except Exception as e:
        raise e


def run_release_command(app_id, image_uri, release_command, env_args, vol_args, memory_mb):
    """Runs an app's release command in a one-off container, and says whether it worked.

    This used to run with docker exec inside the new version's running container,
    after that container had passed its health check. An app that cannot start
    until its migrations have run, which is any app that checks its database at
    boot, therefore never got as far as the migration: it crashed, the health
    check failed, and the release command that would have fixed it never ran.

    So it runs first, from the same image, on the same network, with the same
    environment and volumes, and the container is removed afterwards. Nothing of
    the new version is started until it has succeeded. --entrypoint sh matches what
    docker exec sh -c did: the command is the whole story, and the image's own
    entrypoint script does not wrap it.

    Returns (ok, detail). The caller decides what a failure means for the deploy.
    """
    name = f'symplax_app_{app_id}_release'

    def log(msg):
        # Returns whether the line survived. Every line used to be posted under a
        # bare except, so a failed post was indistinguishable from a command that
        # said nothing.
        try:
            api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': msg})
            return True
        except Exception:
            return False

    subprocess.run(['docker', 'rm', '-f', name], capture_output=True)
    cmd = ['docker', 'run', '--rm', '--name', name,
           '--network', 'symplax_net',
           '--memory', f'{memory_mb}m'] + env_args + vol_args + ['--entrypoint', 'sh', image_uri, '-c', release_command]
    try:
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=300)
    except subprocess.TimeoutExpired:
        subprocess.run(['docker', 'rm', '-f', name], capture_output=True)
        log('Release command timed out after 300 seconds.')
        return False, 'timed out after 300 seconds'

    lines = [l.strip() for l in (result.stdout + result.stderr).splitlines() if l.strip()]
    dropped = 0
    for line in lines[:200]:
        if not log(line):
            dropped += 1
    if len(lines) > 200:
        log('... and ' + str(len(lines) - 200) + ' more lines')
    if dropped:
        log('Note: ' + str(dropped) + ' line(s) of output could not be sent and are missing above.')
    if result.returncode != 0:
        return False, 'exited with code ' + str(result.returncode)

    # Exit 0 is not the same as "it worked". A payload migrate run found no
    # migrations, printed its complaint, exited 0, and the deploy reported success
    # twice while the app served 500s against an empty database. Said three ways
    # so the difference is visible in the log rather than inferred from it.
    bad = [l for l in lines if ('ERROR' in l or 'error:' in l or 'not found' in l or 'No migration' in l)]
    if not lines:
        log('Release command finished and printed nothing. If it was meant to do something, check that it exists in the image.')
    elif bad:
        log('Release command exited 0 but reported problems. Read its output above before trusting this deploy.')
    else:
        log('Release command completed (' + str(len(lines)) + ' lines of output)')
    return True, ''


def zip_directory(path, output_zip, deployment_id=None):
    # -c (create), -z (gzip), -f (file)
    # -C change to directory first to avoid absolute paths in tar
    cmd = ['tar', '-czf', output_zip, '-C', path, '.']
    if deployment_id:
        stream_command(cmd, deployment_id)
    else:
        subprocess.run(cmd, check=True)

# Backups on a self-hosted install with no storage set are kept on the server
# itself. The API then hands over local:<key> in place of a signed link.
LOCAL_BACKUP_DIR = '/var/lib/symplax/backups'

def local_backup_path(url):
    key = url[len('local:'):]
    # The key becomes a path written as root: plain segments only.
    parts = key.split('/')
    if not key or any(p in ('', '.', '..') for p in parts) or not all(
            all(ch.isalnum() or ch in '._-' for ch in p) for p in parts):
        raise Exception('Unsafe backup key')
    return os.path.join(LOCAL_BACKUP_DIR, *parts)

def fetch_backup(url, dest, timeout=120):
    if url.startswith('local:'):
        src = local_backup_path(url)
        if not os.path.exists(src):
            raise Exception('That backup is no longer on this server')
        shutil.copyfile(src, dest)
        return
    with urllib.request.urlopen(urllib.request.Request(url), timeout=timeout) as r, open(dest, 'wb') as f:
        shutil.copyfileobj(r, f)

def upload_file(url, file_path):
    if url.startswith('local:'):
        dest = local_backup_path(url)
        os.makedirs(os.path.dirname(dest), mode=0o700, exist_ok=True)
        os.chmod(LOCAL_BACKUP_DIR, 0o700)
        shutil.copyfile(file_path, dest)
        os.chmod(dest, 0o600)
        return 200
    size = os.path.getsize(file_path)
    with open(file_path, 'rb') as f:
        req = urllib.request.Request(url, data=f, method='PUT', headers={'Content-Type': 'application/x-tar', 'Content-Length': str(size)})
        with urllib.request.urlopen(req, timeout=300) as r: # Long timeout for big zips
            return r.status

def get_storage_id(git_url, branch, sub_dir):
    # Normalized storage key: repo + branch + sub_dir
    # This that even if a user deletes/recreates an app, we reuse the same folder and context.
    key = f"{git_url}|{branch}|{sub_dir}"
    return hashlib.md5(key.encode()).hexdigest()[:12]

def _proxy_lines(container_ip, app_port):
    return [
        "    location / {",
        "        proxy_pass http://" + str(container_ip) + ":" + str(app_port) + ";",
        "        proxy_http_version 1.1;",
        "        proxy_set_header Upgrade $http_upgrade;",
        "        proxy_set_header Connection 'upgrade';",
        "        proxy_set_header Host $host;",
        "        proxy_cache_bypass $http_upgrade;",
        "        proxy_set_header X-Real-IP $remote_addr;",
        "        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;",
        "        proxy_set_header X-Forwarded-Proto $scheme;",
        "        add_header 'Access-Control-Allow-Methods' 'GET, POST, OPTIONS, PUT, DELETE, PATCH' always;",
        "        add_header 'Access-Control-Allow-Headers' 'DNT,User-Agent,X-Requested-With,If-Modified-Since,Cache-Control,Type,Range,Authorization' always;",
        "    }",
    ]


def with_hidden_files_closed(body):
    """The same config, refusing .git, .env and the like before the app sees it.

    An app that serves its whole folder hands these to anyone: the repository
    with its history, and whatever secrets sit beside it. Added in front of
    every 'location /' that leads to an app. .well-known is not matched, so
    certificates still renew.
    """
    if 'proxy_pass' not in body:
        return body
    rule = 'location ~ /' + chr(92) + '.(git|svn|hg|env)(/|$|' + chr(92) + '.) { return 404; }'
    out = []
    for line in body.split(chr(10)):
        if line.strip() == 'location / {' and not (out and out[-1].strip() == rule):
            out.append(line[:len(line) - len(line.lstrip())] + rule)
        out.append(line)
    return chr(10).join(out)


def close_hidden_files():
    """Add that rule to app configs written before it existed.

    All or nothing: if nginx will not accept the result, every file goes back to
    what it was. Returns how many configs changed.
    """
    import glob as _glob
    before = {}
    for conf in _glob.glob('/etc/nginx/sites-enabled/*app_*.conf'):
        try:
            body = open(conf).read()
            closed = with_hidden_files_closed(body)
            if closed != body:
                before[conf] = body
                open(conf, 'w').write(closed)
        except Exception as e:
            print('hidden files: could not update ' + conf + ': ' + str(e))
    if not before:
        return 0
    if os.system('nginx -t') != 0:
        for conf, body in before.items():
            open(conf, 'w').write(body)
        print('hidden files: nginx refused the change, configs left as they were')
        return 0
    os.system('nginx -s reload')
    print('hidden files closed in ' + str(len(before)) + ' app configs')
    return len(before)


def make_nginx_conf(domains, container_ip, app_port):
    """Config for every name this app answers to.

    Takes a list now, not a single name. An app has a free *.symplax.app
    address and may also have a custom domain, and serving only one of them is
    what broke this: a custom domain replaced the subdomain's server block, the
    subdomain survived only by accident as nginx's default server, and neither
    name ever got a certificate.

    The two kinds get separate blocks rather than sharing one. The wildcard
    certificate only covers *.symplax.app, so putting a custom domain in the
    same 443 block would serve it a certificate for the wrong name, which
    every browser rejects. Custom domains get plain HTTP here, and certbot
    adds their own 443 block once their DNS points at this machine.

    Assembled from line lists rather than f-strings with newline escapes: this
    file is a TypeScript template literal before it is Python, and the literal
    eats a backslash, so an escape here arrives as a real line break and splits
    the string it was meant to be inside.
    """
    if isinstance(domains, str):
        domains = [domains]
    domains = [d for d in dict.fromkeys(domains or []) if d]
    if not domains:
        raise Exception('At least one domain is required')

    nl = chr(10)
    body = _proxy_lines(container_ip, app_port)
    wildcard_cert = '/etc/nginx/ssl/symplax.app/fullchain.pem'
    wildcard_key  = '/etc/nginx/ssl/symplax.app/privkey.pem'
    have_wildcard = os.path.exists(wildcard_cert)

    symplax = [d for d in domains if d.endswith('.symplax.app')]
    others  = [d for d in domains if not d.endswith('.symplax.app')]
    lines = []

    if symplax and have_wildcard:
        names = ' '.join(symplax)
        lines += ['server {', '    listen 80;', '    server_name ' + names + ';',
                  '    return 301 https://$host$request_uri;', '}']
        lines += ['server {', '    listen 443 ssl;', '    server_name ' + names + ';',
                  '    ssl_certificate     ' + wildcard_cert + ';',
                  '    ssl_certificate_key ' + wildcard_key + ';',
                  '    ssl_protocols TLSv1.2 TLSv1.3;',
                  '    ssl_ciphers HIGH:!aNULL:!MD5;'] + body + ['}']
    elif symplax:
        lines += ['server {', '    listen 80;', '    server_name ' + ' '.join(symplax) + ';'] + body + ['}']

    if others:
        lines += ['server {', '    listen 80;', '    server_name ' + ' '.join(others) + ';'] + body + ['}']

    return with_hidden_files_closed(nl.join(lines) + nl)


# ── Action handlers ──────────────────────────────────────────────────────────

def write_alias_redirects(app_id, redirects):
    """Answer on a second name and send it to the main one.

    www.example.com to example.com, or the other way round when the app's
    domain is the www one. Most people type www, and without this they got
    nothing at all.

    One file per name, apart from the app's own config, so certbot binds each
    name to its own certificate. A www record nobody has created yet then
    costs nothing: the main domain's certificate never depended on it.

    The redirect sits inside location /, not at server level. certbot answers
    the HTTP-01 challenge from an exact-match location it adds to this block,
    and exact matches win over /; a server-level return would answer the
    challenge with a redirect too, and the certificate would never issue.

    $scheme keeps http on http, so a main domain still waiting for its own
    certificate is not sent to an https address that does not work yet.
    """
    import glob as _glob, re as _re
    prefix = '/etc/nginx/sites-enabled/app_' + str(app_id) + '_alias_'
    keep = set()
    for r in redirects or []:
        src = str((r or {}).get('from') or '').lower()
        dst = str((r or {}).get('to') or '').lower()
        # These go into nginx config as root: plain hostnames only.
        if not (_re.match('^[a-z0-9.-]+$', src) and _re.match('^[a-z0-9.-]+$', dst)) or src == dst:
            continue
        path = prefix + src + '.conf'
        keep.add(path)
        target = 'return 301 $scheme://' + dst + '$request_uri;'
        existing = ''
        try:
            if os.path.exists(path):
                existing = open(path).read()
        except Exception:
            pass
        # certbot has bound this name to its certificate. Leave the file alone
        # while it still sends people to the same place, as write_app_nginx
        # does for the app's own config.
        if 'letsencrypt' in existing and target in existing:
            continue
        with open(path, 'w') as f:
            f.write(chr(10).join(['server {', '    listen 80;', '    server_name ' + src + ';',
                                  '    location / {', '        ' + target, '    }', '}', '']))
    for path in _glob.glob(prefix + '*.conf'):
        if path not in keep:
            os.remove(path)

# ── workers ──────────────────────────────────────────────────────────────────
# An app's always-on processes besides its web server: a Laravel queue worker,
# a Sidekiq or BullMQ consumer. Each runs in its own container, made from the
# exact image, variables and volumes of the app's running web container, so it
# always runs the same code against the same database. Health is "still
# running", not an HTTP answer: a worker serves nothing.

def _worker_name(app_id, worker_id):
    return 'symplax_worker_' + str(app_id) + '_' + str(worker_id)

def _inspect_json(name):
    r = subprocess.run(['docker', 'inspect', name], capture_output=True, text=True, timeout=20)
    if r.returncode != 0:
        return None
    try:
        return json.loads(r.stdout)[0]
    except Exception:
        return None

def worker_states(app_id, workers):
    out = []
    for w in workers or []:
        info = _inspect_json(_worker_name(app_id, w.get('id')))
        if not info:
            out.append({'id': w.get('id'), 'status': 'missing', 'restarts': 0})
            continue
        st = info.get('State') or {}
        running = bool(st.get('Running')) and not st.get('Restarting')
        status = 'running' if running else ('crashing' if st.get('Restarting') or st.get('ExitCode') else 'stopped')
        entry = {'id': w.get('id'), 'status': status, 'restarts': info.get('RestartCount') or 0,
                 'startedAt': st.get('StartedAt'), 'exitCode': st.get('ExitCode')}
        if not running:
            tail = subprocess.run(['docker', 'logs', '--tail', '15', _worker_name(app_id, w.get('id'))], capture_output=True, text=True, timeout=20)
            entry['logTail'] = ((tail.stdout or '') + (tail.stderr or '')).strip()[-1500:]
        out.append(entry)
    return out

def sync_workers(app_id, workers):
    """Make the app's worker containers match the list: start, replace or remove.

    A worker already running this image with this command is left alone, so a
    sync after editing one worker does not restart the others.
    """
    import hashlib as _hashlib, re as _re
    main = _inspect_json('symplax_app_' + str(app_id))
    if not main:
        raise Exception('The app is not running on this server, so its workers have nothing to start from. Deploy it first.')
    image = main.get('Image')
    env = (main.get('Config') or {}).get('Env') or []
    vols = []
    for m in main.get('Mounts') or []:
        if m.get('Type') == 'volume' and m.get('Name'):
            vols += ['-v', m['Name'] + ':' + m['Destination']]
        elif m.get('Type') == 'bind' and m.get('Source'):
            vols += ['-v', m['Source'] + ':' + m['Destination']]
    mem = ((main.get('HostConfig') or {}).get('Memory')) or 0
    mem_args = ['--memory', str(mem)] if mem else []

    wanted = set()
    started = False
    for w in workers or []:
        wid = str(w.get('id') or '')
        command = str(w.get('command') or '').strip()
        if not _re.match('^[a-z0-9]+$', wid) or not command:
            continue
        name = _worker_name(app_id, wid)
        wanted.add(name)
        # Variables and volumes are part of it: a redeploy after changing a
        # variable keeps the same image, and the worker must still pick it up.
        spec = _hashlib.sha256(chr(0).join([str(image), command] + sorted(env) + vols).encode()).hexdigest()[:16]
        existing = _inspect_json(name)
        labels = ((existing or {}).get('Config') or {}).get('Labels') or {}
        if existing and labels.get('symplax.spec') == spec and (existing.get('State') or {}).get('Running'):
            continue
        subprocess.run(['docker', 'rm', '-f', name], capture_output=True, timeout=60)
        args = (['docker', 'run', '-d', '--name', name, '--network', 'symplax_net', '--restart', 'unless-stopped',
                 '--label', 'symplax.app=' + str(app_id), '--label', 'symplax.worker=' + wid, '--label', 'symplax.spec=' + spec]
                + mem_args + sum((['-e', e] for e in env), []) + vols + ['--entrypoint', 'sh', image, '-c', command])
        r = subprocess.run(args, capture_output=True, text=True, timeout=120)
        if r.returncode != 0:
            raise Exception('Could not start worker ' + str(w.get('name') or wid) + ': ' + (r.stderr or r.stdout).strip()[-300:])
        started = True

    listed = subprocess.run(['docker', 'ps', '-a', '--filter', 'label=symplax.app=' + str(app_id), '--format', '{{.Names}}'], capture_output=True, text=True, timeout=30)
    for name in listed.stdout.split():
        if name.startswith('symplax_worker_') and name not in wanted:
            subprocess.run(['docker', 'rm', '-f', name], capture_output=True, timeout=60)

    # Long enough for a command that is wrong to have exited, so it shows as
    # crashing now rather than looking fine until someone checks again.
    if started:
        time.sleep(8)
    return worker_states(app_id, workers)

def remove_workers(app_id):
    listed = subprocess.run(['docker', 'ps', '-a', '--filter', 'label=symplax.app=' + str(app_id), '--format', '{{.Names}}'], capture_output=True, text=True, timeout=30)
    for name in listed.stdout.split():
        if name.startswith('symplax_worker_'):
            subprocess.run(['docker', 'rm', '-f', name], capture_output=True, timeout=60)

def report_workers(app_id, workers):
    """After a deploy or rollback: move the workers onto the new image, in the deploy log. Never fails the deploy."""
    if workers is None:
        return
    try:
        names = {str(w.get('id')): str(w.get('name') or w.get('id')) for w in workers}
        if workers:
            api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': 'Starting workers on the new version...'})
        for st in sync_workers(app_id, workers):
            label = names.get(str(st.get('id')), st.get('id'))
            if st.get('status') == 'running':
                api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': 'Worker ' + label + ' is running'})
            else:
                api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': 'Worker ' + label + ' is not running: ' + (st.get('logTail') or 'it exited').splitlines()[-1][:200]})
    except Exception as e:
        try: api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': 'Workers were not updated: ' + str(e)[:300]})
        except: pass

# ── background apps ──────────────────────────────────────────────────────────
# An app that serves no website: a Discord or Telegram bot, a queue consumer, a
# scheduler. There is nothing to send traffic to, so no port, no nginx and no
# HTTP health check. Healthy means it keeps running: it is watched for a while
# after it starts, and fails if it exits or Docker has to restart it.
#
# The old version is stopped before the new one starts. A web app runs both
# until the new one answers, so visitors never see a gap; a background app has
# no visitors, and two copies of a bot answer every message twice while two
# consumers can take the same job. If the new version does not stay up, it is
# removed and the old one started again.

BACKGROUND_STEADY_SECONDS = 20

def background_steady(name, seconds):
    """Watch a just-started container: (True, None) if it stayed up, else (False, reason)."""
    end = time.time() + seconds
    while True:
        info = _inspect_json(name)
        if not info:
            return False, 'BACKGROUND_CRASHED'
        st = info.get('State') or {}
        if (info.get('RestartCount') or 0) or st.get('Restarting') or not st.get('Running'):
            # Exit code 0 is a process that finished, not one that failed.
            return False, ('BACKGROUND_EXITED' if st.get('ExitCode') == 0 else 'BACKGROUND_CRASHED')
        if time.time() >= end:
            return True, None
        time.sleep(2)

def container_log_tail(name, lines=50):
    r = subprocess.run(['docker', 'logs', '--tail', str(lines), name], capture_output=True, text=True, timeout=20)
    out = [{'msg': l, 'src': 'stdout'} for l in (r.stdout or '').splitlines() if l.strip()]
    out += [{'msg': l, 'src': 'stderr'} for l in (r.stderr or '').splitlines() if l.strip()]
    return out[-100:]

def deploy_background(app_id, image_uri, env_args, vol_args, memory_mb, steady_seconds=None, log=None):
    """Run image_uri as the app, in place of whatever version is running.

    Returns (ok, reason, runtime_logs). When it is not ok, the previous version,
    if there was one, is running again exactly as it was.
    """
    say = log or (lambda m: None)
    steady = steady_seconds if steady_seconds is not None else BACKGROUND_STEADY_SECONDS
    main = 'symplax_app_' + str(app_id)
    old = main + '_old'
    for leftover in (old, main + '_shadow'):
        subprocess.run(['docker', 'rm', '-f', leftover], capture_output=True, timeout=60)
    had_old = _inspect_json(main) is not None
    if had_old:
        say('Stopping the running version...')
        subprocess.run(['docker', 'stop', '-t', '30', main], capture_output=True, timeout=120)
        moved = subprocess.run(['docker', 'rename', main, old], capture_output=True, text=True, timeout=30)
        if moved.returncode != 0:
            subprocess.run(['docker', 'start', main], capture_output=True, timeout=60)
            raise Exception('Could not move the running version aside: ' + (moved.stderr or moved.stdout).strip()[-300:])

    def restore():
        subprocess.run(['docker', 'rm', '-f', main], capture_output=True, timeout=60)
        if had_old:
            subprocess.run(['docker', 'rename', old, main], capture_output=True, timeout=30)
            subprocess.run(['docker', 'start', main], capture_output=True, timeout=60)
            say('The previous version is running again.')

    say('Starting the new version...')
    started = subprocess.run(['docker', 'run', '-d', '--name', main, '--network', 'symplax_net',
                              '--restart', 'unless-stopped', '--memory', str(memory_mb) + 'm',
                              '--label', 'symplax.background=1'] + env_args + vol_args + [image_uri],
                             capture_output=True, text=True, timeout=300)
    if started.returncode != 0:
        restore()
        return False, 'BACKGROUND_CRASHED', [{'msg': (started.stderr or started.stdout).strip()[-1000:], 'src': 'stderr'}]
    say('Making sure it keeps running (' + str(steady) + 's)...')
    ok, reason = background_steady(main, steady)
    runtime = container_log_tail(main)
    if not ok:
        restore()
        return False, reason, runtime
    if had_old:
        subprocess.run(['docker', 'rm', '-f', old], capture_output=True, timeout=60)
    return True, None, runtime

def finish_background(app_id, aid, payload, ok, reason, runtime, verb='deploy', result_extra=None):
    """Report a background app's deploy or rollback, the way the web path does."""
    if not ok:
        what = 'exited' if reason == 'BACKGROUND_EXITED' else 'stopped'
        # The line the user reads, so it says what to do, not only what happened.
        if reason == 'BACKGROUND_EXITED':
            told = ('The app finished and exited. A background app has to keep running. '
                    'If it is a job that runs and finishes, add it as a cron job instead.')
        else:
            told = ('The app stopped with an error soon after starting. Its last lines are below; '
                    'the most common cause is a missing variable, such as a token.')
        try:
            api_post('/agent/deployment-event', {
                'deploymentId': app_id, 'state': 'FAILED', 'failedPhase': 'VERIFYING',
                'message': told,
                'healthCheck': {'failReason': reason, 'checks': [], 'finalStatus': 'failed'},
                'runtimeLogs': runtime,
            })
        except: pass
        raise Exception('Background app ' + what + ' soon after starting (' + str(reason) + ')')
    try:
        api_post('/agent/deployment-event', {'deploymentId': app_id, 'state': 'SUCCESS', 'runtimeLogs': runtime[-20:]})
    except: pass
    report_workers(app_id, payload.get('workers'))
    if verb == 'deploy':
        prune_images_quietly()
    api_post('/agent/action-result', {
        'serverId': SERVER_ID, 'actionId': aid,
        'status': 'completed', 'result': dict({'message': 'App ' + str(app_id) + ' is running', 'appPort': None}, **(result_extra or {})),
    })

def nginx_server_names():
    """Every name some enabled nginx site declares in server_name."""
    import glob as _glob
    names = set()
    for path in _glob.glob('/etc/nginx/sites-enabled/*') + _glob.glob('/etc/nginx/conf.d/*.conf'):
        try:
            for line in open(path):
                line = line.strip()
                if line.startswith('server_name'):
                    names.update(line[len('server_name'):].strip().rstrip(';').split())
        except Exception:
            pass
    return names

def alias_names(app_id):
    """The names this app redirects, read back from its alias files."""
    import glob as _glob
    names = []
    for path in _glob.glob('/etc/nginx/sites-enabled/app_' + str(app_id) + '_alias_*.conf'):
        names.append(os.path.basename(path)[len('app_' + str(app_id) + '_alias_'):-len('.conf')])
    return names

# This agent runs each action on its own thread. Checking whether certbot is busy is not enough
# between them: two requests that arrive together (a domain and its www) both see it free, both
# start, and certbot refuses one. They take turns here first.
CERTBOT_LOCK = threading.RLock()


def run_certbot_in_turn(run, deployment_id=None):
    """Runs one certbot command: after this agent's own others, and after anyone else's."""
    with CERTBOT_LOCK:
        wait_for_certbot(deployment_id)
        return run()


def wait_for_certbot(deployment_id=None, max_wait=600):
    """Waits for any certbot already running on this server to finish.

    certbot allows one instance at a time and refuses a second outright
    ("Another instance of Certbot is already running"), before it even logs.
    Ubuntu's own renewal timer runs it twice a day, and a renewal that retries
    names no longer pointed here takes minutes. A new app's certificate asked
    for during that window was simply never issued, and the app stayed without
    https (found by the self-hosted test run, 2026-11-20).

    Matched by process name, not command line: Ubuntu's cron line sleeps up to
    twelve hours inside an sh whose command line says certbot.
    """
    start = time.time()
    told = False
    while time.time() - start < max_wait:
        try:
            busy = subprocess.run(['pgrep', '-x', 'certbot'], capture_output=True, timeout=10).returncode == 0
        except Exception:
            return True
        if not busy:
            return True
        if not told and deployment_id:
            told = True
            try:
                api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': 'Another certificate job is running on this server. Waiting for it to finish...'})
            except Exception:
                pass
        time.sleep(5)
    return False


def allow_long_names():
    """Let nginx serve names longer than about 46 characters.

    Its default table only fits names up to about that, and one longer name
    makes it refuse every site's config. Addresses on a self-hosted install get
    there easily: the app's name plus its server's IP plus .sslip.io. Does
    nothing when the size is already set somewhere, because setting it twice is
    an error as well.
    """
    import glob as _glob
    path = '/etc/nginx/conf.d/symplax-names.conf'
    if os.path.exists(path) or not os.path.isdir('/etc/nginx/conf.d'):
        return
    try:
        for f in ['/etc/nginx/nginx.conf'] + _glob.glob('/etc/nginx/conf.d/*.conf') + _glob.glob('/etc/nginx/sites-enabled/*'):
            if os.path.isfile(f) and any(l.strip().startswith('server_names_hash_bucket_size') for l in open(f, errors='replace')):
                return
        with open(path, 'w') as f:
            f.write('server_names_hash_bucket_size 256;' + chr(10))
    except Exception as e:
        print('nginx long names error:', e)

def write_app_nginx(conf_path, domains, container_ip, app_port, redirects=None):
    """Write an app's nginx config without undoing certbot.

    Two cases. A config certbot has never touched is regenerated outright from
    the full domain list, which is what fixes the original bug: the update path
    used to run sed 's/server_name .*/server_name <one domain>/g', replacing
    every name with a single one, so adding a custom domain silently deleted
    the free subdomain's server block.

    A config certbot HAS touched only gets its upstream moved. certbot writes
    its own 443 block into this same file and binds those names to the
    certificate it issued; rewriting server_name there would detach the two and
    serve the wrong certificate. The /g on that old sed hit certbot's block as
    well, which is the second half of the same bug.
    """
    import re as _re
    certbot_managed = False
    existing = ''
    if os.path.exists(conf_path):
        try:
            existing = open(conf_path).read()
            certbot_managed = 'letsencrypt' in existing
        except Exception:
            pass

    if certbot_managed:
        body = _re.sub('proxy_pass http://[^:/;]+:[0-9]+;',
                       'proxy_pass http://' + str(container_ip) + ':' + str(app_port) + ';',
                       existing)
        with open(conf_path, 'w') as f:
            f.write(body)
        # Certificates issued before 2.1.63 were installed without certbot's
        # http->https redirect, so http:// kept serving the site. Add it now to
        # any name here that has its own certificate and no redirect yet.
        # symplax.app names are left alone: Cloudflare redirects those.
        for d in domains or []:
            if not d or d.endswith('.symplax.app') or not _re.match('^[a-z0-9.-]+$', d):
                continue
            if not os.path.exists('/etc/letsencrypt/live/' + d + '/fullchain.pem'):
                continue
            if ('if ($host = ' + d + ')') in body:
                continue
            # --nginx is required: run non-interactively, certbot will not pick
            # an installer on its own and exits without changing anything.
            try:
                r = run_certbot_in_turn(lambda: subprocess.run(['certbot', 'enhance', '--nginx', '--redirect', '--cert-name', d, '--non-interactive'],
                                                               capture_output=True, text=True, timeout=90))
                if r.returncode != 0 or 'Missing command line flags' in (r.stdout + r.stderr):
                    print('[SSL] could not add the https redirect for ' + d + ':', (r.stdout + r.stderr).strip()[-300:])
            except Exception as e:
                print('[SSL] could not add the https redirect for ' + d + ':', e)
    else:
        with open(conf_path, 'w') as f:
            f.write(make_nginx_conf(domains, container_ip, app_port))
    # None means an API too old to know about redirects: leave them as they are.
    if redirects is not None:
        app_id = os.path.basename(conf_path)[len('app_'):-len('.conf')]
        write_alias_redirects(app_id, redirects)
    allow_long_names()
    os.system('nginx -t && nginx -s reload')


# Postgres restore. The backup is loaded into an emptied database, all as one transaction: either all of it happens
# or none of it. Piping it into the database as it stood kept whatever had been added since, left old rows as they
# were wherever a newer table pointed at them, and still called that a success.
# This runs first. Extensions go before schemas (their own cannot be dropped while they are there), and public is
# made again the way Postgres makes it.
PG_EMPTY_FOR_RESTORE = '''
BEGIN;
SET LOCAL lock_timeout = '60s';
SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid();
DO $empty$
DECLARE item record;
BEGIN
  PERFORM lo_unlink(oid) FROM pg_largeobject_metadata;
  FOR item IN SELECT extname FROM pg_extension WHERE extname <> 'plpgsql' LOOP
    EXECUTE format('DROP EXTENSION IF EXISTS %I CASCADE', item.extname);
  END LOOP;
  FOR item IN SELECT nspname FROM pg_namespace WHERE left(nspname, 3) <> 'pg_' AND nspname <> 'information_schema' LOOP
    EXECUTE format('DROP SCHEMA %I CASCADE', item.nspname);
  END LOOP;
  CREATE SCHEMA public;
  COMMENT ON SCHEMA public IS 'standard public schema';
  GRANT USAGE ON SCHEMA public TO PUBLIC;
  IF current_setting('server_version_num')::int < 150000 THEN
    GRANT CREATE ON SCHEMA public TO PUBLIC;
  ELSE
    ALTER SCHEMA public OWNER TO pg_database_owner;
  END IF;
END
$empty$;
'''

def unpack_backup(zip_name, path):
    import gzip
    try:
        with gzip.open(zip_name, 'rb') as packed, open(path, 'wb') as out:
            shutil.copyfileobj(packed, out)
    except (OSError, EOFError):
        raise Exception('This backup is damaged, so nothing was changed.')

def backup_ends_with(path, sign_off, at_end=False):
    # Reads the whole file, so a damaged one is found here too and not half way through a restore.
    import gzip
    tail = b''
    try:
        with gzip.open(path, 'rb') as f:
            for chunk in iter(lambda: f.read(1 << 20), b''):
                tail = (tail + chunk)[-4096:]
    except (OSError, EOFError):
        return False
    return tail.endswith(sign_off) if at_end else sign_off in tail

def mysql_user_for_backups(container_name, client, db_user, db_pass):
    # Root sees everything in the database, including procedures root made, which the app's user may not read.
    # Its password is the database's own. Where someone has changed it, the app's user is used as before.
    env = dict(os.environ)
    login = []
    if db_pass:
        env['MYSQL_PWD'] = str(db_pass)
        login = ['-e', 'MYSQL_PWD']
    r = subprocess.run(['docker', 'exec'] + login + [container_name, client, '-u', 'root', '-e', 'select 1'], capture_output=True, timeout=30, env=env)
    return 'root' if r.returncode == 0 else db_user

def pg_dump_is_whole(path):
    # pg_dump signs off at the end of the file. One without that was cut short, and must not replace anything.
    import gzip
    tail = b''
    with gzip.open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            tail = (tail + chunk)[-4096:]
    return b'PostgreSQL database dump complete' in tail

def without_its_own_transactions(lines):
    # pg_dump puts large objects inside a BEGIN and COMMIT of their own. Left in, that COMMIT saves the restore half
    # way through. Only those two lines, only in that section: table rows and function bodies are left alone.
    section, copying = b'', False
    for line in lines:
        text = line.rstrip()
        if copying:
            copying = text != bytes([92, 46])
        elif text.startswith(b'-- ') and b'; Type: ' in text:
            section = text.split(b'; Type: ', 1)[1].split(b';', 1)[0]
        elif section == b'TABLE DATA' and text.startswith(b'COPY ') and text.endswith(b'FROM stdin;'):
            copying = True
        elif section == b'BLOBS' and text in (b'BEGIN;', b'COMMIT;'):
            continue
        yield line

def pg_feed(command, env, chunks, said, seconds=300):
    # Hands psql a script. None when all of it ran, or else the first thing it said was wrong.
    with open(said, 'wb') as log:
        psql = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=log, env=env)
    timer = threading.Timer(seconds, psql.kill)
    timer.start()
    sent = False
    try:
        for chunk in chunks:
            psql.stdin.write(chunk)
        psql.stdin.close()
        sent = True
    except BrokenPipeError:
        pass  # psql stopped at an error; what it said is read below
    except BaseException:
        psql.kill()
        raise
    finally:
        try:
            psql.stdin.close()
        except OSError:
            pass  # it has gone; nothing left to hand it
        psql.wait()
        timer.cancel()
    if psql.returncode == 0 and sent:
        return None
    with open(said, 'rb') as log:
        lines = log.read()[-20000:].decode('utf-8', 'replace').splitlines()
    return ([line for line in lines if 'ERROR' in line] or lines[-1:] or ['it took too long'])[0]

# What belongs to the database itself and not to anything in it, so no backup carries it: its settings, who may
# connect to it, its connection limit and its comment. SOURCE and TARGET are names already checked to be plain.
PG_CARRY_OVER = '''
DO $carry$
DECLARE src record; item record; acl record; setting text; value text;
BEGIN
  SELECT oid, datacl, datdba, datconnlimit, shobj_description(oid, 'pg_database') AS note INTO src FROM pg_database WHERE datname = 'SOURCE';
  FOR item IN SELECT setrole, unnest(setconfig) AS pair FROM pg_db_role_setting WHERE setdatabase = src.oid LOOP
    setting := split_part(item.pair, '=', 1);
    value := substr(item.pair, length(setting) + 2);
    IF setting NOT IN ('search_path', 'temp_tablespaces', 'local_preload_libraries', 'session_preload_libraries') THEN
      value := quote_literal(value);
    END IF;
    IF item.setrole = 0 THEN
      EXECUTE format('ALTER DATABASE %I SET %s TO %s', 'TARGET', setting, value);
    ELSE
      EXECUTE format('ALTER ROLE %I IN DATABASE %I SET %s TO %s', pg_get_userbyid(item.setrole), 'TARGET', setting, value);
    END IF;
  END LOOP;
  IF src.datacl IS NOT NULL THEN
    EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', 'TARGET');
    FOR acl IN SELECT * FROM aclexplode(src.datacl) WHERE grantee <> src.datdba LOOP
      EXECUTE format('GRANT %s ON DATABASE %I TO %s %s', acl.privilege_type, 'TARGET',
        CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(acl.grantee)) END,
        CASE WHEN acl.is_grantable THEN 'WITH GRANT OPTION' ELSE '' END);
    END LOOP;
  END IF;
  EXECUTE format('ALTER DATABASE %I CONNECTION LIMIT %s', 'TARGET', src.datconnlimit);
  IF src.note IS NOT NULL THEN
    EXECUTE format('COMMENT ON DATABASE %I IS %L', 'TARGET', src.note);
  END IF;
END
$carry$;
'''

def restore_postgres(container_name, db_user, db_name, db_pass, zip_name):
    import gzip
    if not pg_dump_is_whole(zip_name):
        raise Exception('This backup is incomplete, so nothing was changed.')
    env = dict(os.environ)
    # Writes are allowed for this one session, for a database that was paused at its storage limit.
    env['PGOPTIONS'] = '-c default_transaction_read_only=off -c client_min_messages=warning'
    login = ['-e', 'PGOPTIONS']
    if db_pass:
        env['PGPASSWORD'] = db_pass
        login += ['-e', 'PGPASSWORD']
    said = zip_name + '.psql.log'

    def psql(database, chunks):
        command = ['docker', 'exec', '-i'] + login + [container_name, 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', db_user, '-d', database, '-f', '-']
        return pg_feed(command, env, chunks, said)

    def in_one_transaction():
        yield PG_EMPTY_FOR_RESTORE.encode()
        with gzip.open(zip_name, 'rb') as f:
            yield from without_its_own_transactions(f)
        # Only now, with the whole backup handed over. Stopped anywhere before this, nothing is kept.
        yield bytes([10]) + b'COMMIT;' + bytes([10])

    try:
        why = psql(db_name, in_one_transaction())
        # One transaction holds a lock on everything it drops and makes, and a Postgres has only so many. A database
        # with around a thousand tables does not fit, so it is loaded beside the old one instead.
        if why and 'out of shared memory' in why:
            why = restore_postgres_beside(container_name, db_user, db_name, env, login, zip_name, psql)
        if why:
            raise Exception('The restore stopped and your data is as it was. ' + why[:200])
    finally:
        if os.path.exists(said):
            os.remove(said)

def restore_postgres_beside(container_name, db_user, db_name, env, login, zip_name, psql):
    # Loads the backup into a new database and, only once all of it is in, gives that database the old one's name.
    # Nothing has happened to the old one until then. Returns None, or why it stopped.
    import gzip
    loading, before = db_name[:50] + '_sx_loading', db_name[:50] + '_sx_before'
    # Renaming a database is done from another one.
    home = 'template1' if db_name == 'postgres' else 'postgres'

    def run_sql(database, text):
        return psql(database, [text.encode()])

    def drop(name):
        return run_sql(home, "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE datname = '" + name + "';"
                       + ' DROP DATABASE IF EXISTS "' + name + '";')

    def load():
        with gzip.open(zip_name, 'rb') as f:
            yield from f

    asked = subprocess.run(['docker', 'exec'] + login + [container_name, 'psql', '-X', '-A', '-t', '-U', db_user, '-d', home, '-c',
        "SELECT pg_get_userbyid(datdba), pg_encoding_to_char(encoding), datcollate, datctype FROM pg_database WHERE datname = '" + db_name + "'"],
        capture_output=True, text=True, timeout=60, env=env)
    made = asked.stdout.strip().split('|')
    if asked.returncode != 0 or len(made) != 4 or any(chr(39) in part or chr(34) in part for part in made):
        return 'The database could not be read: ' + asked.stderr[:150]
    owner, encoding, collate, ctype = made

    why = drop(loading) or drop(before) or run_sql(home,
        'CREATE DATABASE "' + loading + '" TEMPLATE template0 OWNER "' + owner + '" ENCODING ' + chr(39) + encoding + chr(39)
        + ' LC_COLLATE ' + chr(39) + collate + chr(39) + ' LC_CTYPE ' + chr(39) + ctype + chr(39) + ';')
    if why:
        return why
    swapped = False
    try:
        why = psql(loading, load()) or run_sql(loading, PG_CARRY_OVER.replace('SOURCE', db_name).replace('TARGET', loading))
        if why:
            return why
        # Both renames or neither. An app that reconnects in between makes it wait, so it is tried a few times.
        swap = ("SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE datname IN ('" + db_name + "', '" + loading + "') AND pid <> pg_backend_pid();"
                + ' BEGIN; ALTER DATABASE "' + db_name + '" RENAME TO "' + before + '";'
                + ' ALTER DATABASE "' + loading + '" RENAME TO "' + db_name + '"; COMMIT;')
        for attempt in range(5):
            why = run_sql(home, swap)
            if not why:
                swapped = True
                break
            time.sleep(2)
        return why
    finally:
        drop(before if swapped else loading)

def redis_rdb_is_whole(path):
    # A snapshot starts with its name and ends with an end mark and an 8 byte checksum.
    if os.path.getsize(path) < 18:
        return False
    with open(path, 'rb') as f:
        head = f.read(6)
        f.seek(-9, 2)
        mark = f.read(1)
    return (head.startswith(b'REDIS') or head == b'VALKEY') and mark == bytes([255])

def save_redis_rdb(container_name, db_pass, rdb_path):
    # Has Redis or Valkey write a fresh snapshot and copies it out. Raises unless it really did.
    cli = _redis_cli(container_name)
    env = dict(os.environ)
    auth = []
    if db_pass:
        env['REDISCLI_AUTH'] = str(db_pass)
        auth = ['-e', 'REDISCLI_AUTH']

    def say(*args):
        r = subprocess.run(['docker', 'exec'] + auth + [container_name, cli] + list(args), capture_output=True, text=True, timeout=30, env=env)
        if r.returncode != 0:
            raise Exception('Redis did not answer: ' + (r.stderr or r.stdout).strip()[:200])
        return r.stdout.strip()

    def saving():
        reply = say('INFO', 'persistence')
        state = dict(line.strip().split(':', 1) for line in reply.splitlines() if ':' in line)
        if 'rdb_bgsave_in_progress' not in state:
            raise Exception('Redis did not answer: ' + reply[:200])
        return state

    deadline = time.monotonic() + 300
    while True:
        reply = say('BGSAVE')
        if reply.startswith('Background saving started'):
            break
        # Another save or rewrite is running: wait for it, then ask again
        if time.monotonic() > deadline or not ('in progress' in reply or 'child process' in reply):
            raise Exception('Redis would not save a snapshot: ' + reply[:200])
        time.sleep(2)
    while saving()['rdb_bgsave_in_progress'] != '0':
        if time.monotonic() > deadline:
            raise Exception('Redis did not finish saving its snapshot in time.')
        time.sleep(1)
    if saving().get('rdb_last_bgsave_status') != 'ok':
        raise Exception('Redis could not write its snapshot. Check that the server has free disk space and memory.')
    r = subprocess.run(['docker', 'cp', container_name + ':/data/dump.rdb', rdb_path], capture_output=True, text=True, timeout=120)
    if r.returncode != 0 or not redis_rdb_is_whole(rdb_path):
        raise Exception('The snapshot could not be copied out of the database. ' + r.stderr.strip()[:200])

def restore_redis_rdb(container_name, rdb_path):
    # Puts an RDB file in place of a Redis or Valkey container's data and restarts it.
    subprocess.run(['docker', 'stop', container_name], capture_output=True, timeout=30)
    # Redis runs with --appendonly yes. With AOF enabled, Redis loads ONLY the AOF on
    # startup and IGNORES dump.rdb entirely. So to restore an RDB we rebuild the
    # multi-part AOF (Redis 7+): the restored RDB becomes the base file, with an empty
    # incr file and a fresh manifest. We also write dump.rdb as a fallback for any
    # container running with appendonly disabled. Ownership is copied from /data so
    # the redis user can read/write the files after restart.
    _fmt_name = '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}'
    _fmt_src  = '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Source}}{{end}}{{end}}'
    vol_inspect = subprocess.run(
        f"docker inspect {container_name} --format '{_fmt_name}'",
        shell=True, capture_output=True, text=True, timeout=10
    )
    target = vol_inspect.stdout.strip()
    if not target:
        src_inspect = subprocess.run(
            f"docker inspect {container_name} --format '{_fmt_src}'",
            shell=True, capture_output=True, text=True, timeout=10
        )
        target = src_inspect.stdout.strip()
    # The new files are written beside the old ones and only then take their place, so a full disk or a failed
    # copy leaves the data as it was.
    rebuild = (
        'set -e; trap "rm -rf /d/appendonlydir.new /d/dump.rdb.new" EXIT; '
        'OWNER=$(stat -c "%u:%g" /d 2>/dev/null || echo 999:1000); '
        'rm -rf /d/appendonlydir.new; mkdir -p /d/appendonlydir.new; '
        'cp /in.rdb /d/appendonlydir.new/appendonly.aof.1.base.rdb; '
        ': > /d/appendonlydir.new/appendonly.aof.1.incr.aof; '
        'echo "file appendonly.aof.1.base.rdb seq 1 type b" > /d/appendonlydir.new/appendonly.aof.manifest; '
        'echo "file appendonly.aof.1.incr.aof seq 1 type i" >> /d/appendonlydir.new/appendonly.aof.manifest; '
        'cp /in.rdb /d/dump.rdb.new; '
        'chown -R "$OWNER" /d/appendonlydir.new /d/dump.rdb.new; '
        'rm -rf /d/appendonlydir; mv /d/appendonlydir.new /d/appendonlydir; mv /d/dump.rdb.new /d/dump.rdb'
    )
    try:
        if not target:
            raise Exception('Could not find where this database keeps its data, so nothing was changed.')
        r = subprocess.run(
            f"docker run --rm -v {shlex.quote(target)}:/d -v {shlex.quote(rdb_path)}:/in.rdb:ro alpine sh -c '{rebuild}'",
            shell=True, capture_output=True, text=True, timeout=120
        )
        if r.returncode != 0:
            raise Exception('The restore stopped and your data is as it was. ' + r.stderr.strip()[-200:])
    finally:
        subprocess.run(['docker', 'start', container_name], capture_output=True, timeout=30)

# ── importing a database from elsewhere ──────────────────────────────────────
# Copies an outside database (Railway, Supabase, Neon, Render, anywhere) into a
# Symplax one, from this server, with the client tools already inside the new
# database's own container. Nothing passes through Symplax. Every secret goes
# into the container by name (docker exec -e NAME), never on a command line,
# and every SQL statement goes in the same way, so nothing needs quoting.

import urllib.parse

MIGRATE_LOG_EVERY = 2.0

def migrate_progress(aid, line):
    try:
        api_post('/agent/deployment-logs', {'deploymentId': aid, 'message': str(line)[:400]})
    except Exception:
        pass

def _in_db(container, script, env=None, timeout=120):
    env = env or {}
    args = ['docker', 'exec', '-i']
    for k in env:
        args += ['-e', k]
    args += [container, 'sh', '-c', script]
    return subprocess.run(args, capture_output=True, text=True, timeout=timeout, env={**os.environ, **{k: str(v) for k, v in env.items()}})

def _url_parts(url):
    u = urllib.parse.urlparse(url)
    return {
        'host': u.hostname or '', 'port': str(u.port or ''),
        'user': urllib.parse.unquote(u.username or ''), 'password': urllib.parse.unquote(u.password or ''),
        'db': urllib.parse.unquote((u.path or '').lstrip('/').split('/')[0]),
    }

def _first_err(res):
    text = (res.stderr or res.stdout or '').strip()
    lines = [l for l in text.splitlines() if l.strip() and 'Warning' not in l and 'Deprecated' not in l]
    return (lines[-1] if lines else text)[:300]

def _major(version_text):
    for tok in str(version_text).replace('-', ' ').split():
        head = tok.split('.')[0]
        if head.isdigit():
            return int(head)
    return 0

def _mysql_bins(container):
    r = _in_db(container, 'command -v mariadb-dump >/dev/null && echo mariadb || echo mysql', timeout=20)
    return ('mariadb', 'mariadb-dump') if r.stdout.strip() == 'mariadb' else ('mysql', 'mysqldump')

def _redis_cli(container):
    r = _in_db(container, 'command -v redis-cli || command -v valkey-cli', timeout=20)
    return r.stdout.strip().splitlines()[0] if r.stdout.strip() else 'redis-cli'

def migrate_env(engine, url, target):
    """The names every script below reads: S* for the source, T* for this server's database."""
    env = {'SRC': url, 'TUSER': target.get('username') or '', 'TDB': target.get('databaseName') or '', 'TPW': target.get('password') or ''}
    p = _url_parts(url)
    env.update({'SH': p['host'], 'SP': p['port'] or ('3306' if engine in ('MYSQL', 'MARIADB') else ''), 'SU': p['user'], 'SPW': p['password'], 'SDB': p['db']})
    if engine == 'MONGODB':
        user = urllib.parse.quote(target.get('username') or '', safe='')
        pw = urllib.parse.quote(target.get('password') or '', safe='')
        env['TURI'] = f'mongodb://{user}:{pw}@127.0.0.1:27017/?authSource=admin' if user else 'mongodb://127.0.0.1:27017/'
    return env

def _pg_counts(container, env, side):
    q = ("select table_schema||'.'||table_name, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text "
         "from information_schema.tables where table_type = 'BASE TABLE' and table_schema not in ('pg_catalog', 'information_schema') order by 1 limit 200")
    conn = 'psql "$SRC"' if side == 'source' else 'PGPASSWORD="$TPW" psql -U "$TUSER" -d "$TDB"'
    r = _in_db(container, conn + ' -XAt -F "|" -c "$Q"', {**env, 'Q': q, 'PGOPTIONS': '-c statement_timeout=120000'}, timeout=900)
    if r.returncode != 0:
        raise Exception(_first_err(r))
    out = {}
    for line in r.stdout.splitlines():
        if '|' in line:
            name, n = line.rsplit('|', 1)
            out[name] = int(n) if n.isdigit() else None
    return out

def _mysql_conn(side, client):
    return (f'MYSQL_PWD="$SPW" {client} -h "$SH" -P "$SP" -u "$SU" "$SDB"' if side == 'source'
            else f'MYSQL_PWD="$TPW" {client} -u "$TUSER" "$TDB"')

def _mysql_tables(container, env, side, client, limit=200):
    r = _in_db(container, _mysql_conn(side, client) + ' -N -B -e "$Q"', {**env, 'Q': "select table_name from information_schema.tables where table_schema = database() and table_type = 'BASE TABLE' order by 1 limit " + str(limit)}, timeout=120)
    if r.returncode != 0:
        raise Exception(_first_err(r))
    return [n for n in r.stdout.splitlines() if n.strip()]

def _mysql_counts(container, env, side, client):
    conn = _mysql_conn(side, client)
    names = _mysql_tables(container, env, side, client)
    if not names:
        return {}
    bt = chr(96)
    q = ' union all '.join(f"select '{n}', count(*) from {bt}{n.replace(bt, bt + bt)}{bt}" for n in names if "'" not in n)
    r = _in_db(container, conn + ' -N -B -e "$Q"', {**env, 'Q': q}, timeout=900)
    if r.returncode != 0:
        raise Exception(_first_err(r))
    out = {}
    for line in r.stdout.splitlines():
        parts = line.split(chr(9))
        if len(parts) == 2:
            out[parts[0]] = int(parts[1]) if parts[1].isdigit() else None
    return out

def _mongo_counts(container, env, side):
    js = ('const d = process.env.PICK ? db.getSiblingDB(process.env.PICK) : db; const out = {}; d.getCollectionNames().filter(c => !c.startsWith("system.")).slice(0, 200)'
          '.forEach(c => { out[c] = d.getCollection(c).countDocuments({}); }); print(JSON.stringify(out));')
    uri = '"$SRC"' if side == 'source' else '"$TURI"'
    r = _in_db(container, f'(command -v mongosh >/dev/null && mongosh {uri} --quiet --eval "$Q") || mongo {uri} --quiet --eval "$Q"', {**env, 'Q': js, 'PICK': '' if side == 'source' else env.get('TDB', '')}, timeout=900)
    if r.returncode != 0:
        raise Exception(_first_err(r))
    lines = [l for l in r.stdout.splitlines() if l.startswith('{')]
    return json.loads(lines[-1]) if lines else {}

def _redis_counts(container, env, side):
    cli = _redis_cli(container)
    conn = f'{cli} -u "$SRC"' if side == 'source' else f'REDISCLI_AUTH="$TPW" {cli}'
    r = _in_db(container, conn + ' INFO keyspace', env, timeout=60)
    if r.returncode != 0:
        raise Exception(_first_err(r))
    out = {}
    for line in r.stdout.splitlines():
        if line.startswith('db') and ':keys=' in line:
            name, rest = line.split(':', 1)
            out[name] = int(rest.split(',')[0].split('=')[1])
    return out

def migrate_counts(engine, container, env, side):
    if engine == 'POSTGRES':
        return _pg_counts(container, env, side)
    if engine in ('MYSQL', 'MARIADB'):
        return _mysql_counts(container, env, side, _mysql_bins(container)[0])
    if engine == 'MONGODB':
        return _mongo_counts(container, env, side)
    return _redis_counts(container, env, side)

def migrate_probe(engine, container, env):
    """Can this server reach the old database, what is in it, and can it be copied here?"""
    info = {'engine': engine}
    if engine == 'POSTGRES':
        r = _in_db(container, 'psql "$SRC" -XAt -F "|" -c "$Q"', {**env, 'Q': "select current_setting('server_version'), pg_database_size(current_database())"}, timeout=60)
        if r.returncode != 0:
            raise Exception(_first_err(r))
        version, size = r.stdout.strip().splitlines()[0].split('|')
        tools = _in_db(container, 'pg_dump --version', timeout=20).stdout
        info.update({'version': version, 'sizeBytes': int(size)})
        if _major(tools) and _major(version) > _major(tools):
            info['blocking'] = f'The old database runs Postgres {_major(version)}, newer than this one ({_major(tools)}). Create a Postgres {_major(version)} database here and import into that.'
    elif engine in ('MYSQL', 'MARIADB'):
        client = _mysql_bins(container)[0]
        r = _in_db(container, f'MYSQL_PWD="$SPW" {client} -h "$SH" -P "$SP" -u "$SU" "$SDB" -N -B -e "$Q"',
                   {**env, 'Q': 'select version(), coalesce((select sum(data_length + index_length) from information_schema.tables where table_schema = database()), 0)'}, timeout=60)
        if r.returncode != 0:
            raise Exception(_first_err(r))
        version, size = r.stdout.strip().splitlines()[-1].split(chr(9))
        info.update({'version': version, 'sizeBytes': int(float(size or 0))})
        if not env.get('SDB'):
            info['blocking'] = 'Put the database name at the end of the address, after the last slash.'
    elif engine == 'MONGODB':
        js = 'print(JSON.stringify({ v: db.version(), size: db.stats().dataSize, name: db.getName() }))'
        r = _in_db(container, '(command -v mongosh >/dev/null && mongosh "$SRC" --quiet --eval "$Q") || mongo "$SRC" --quiet --eval "$Q"', {**env, 'Q': js}, timeout=60)
        if r.returncode != 0:
            raise Exception(_first_err(r))
        got = json.loads([l for l in r.stdout.splitlines() if l.startswith('{')][-1])
        info.update({'version': got['v'], 'sizeBytes': int(got.get('size') or 0), 'sourceDatabase': got['name']})
        if not env.get('SDB'):
            info['blocking'] = f'Put the database name in the address, after the host (it would copy "{got["name"]}", which is usually not the one you want).'
    else:
        cli = _redis_cli(container)
        r = _in_db(container, f'{cli} -u "$SRC" INFO server', env, timeout=60)
        if r.returncode != 0 or 'redis_version' not in r.stdout and 'valkey_version' not in r.stdout:
            raise Exception(_first_err(r) or 'Could not read the old Redis.')
        version = next((l.split(':', 1)[1].strip() for l in r.stdout.splitlines() if l.startswith(('valkey_version:', 'redis_version:'))), '')
        mem = _in_db(container, f'{cli} -u "$SRC" INFO memory', env, timeout=60).stdout
        used = next((l.split(':', 1)[1].strip() for l in mem.splitlines() if l.startswith('used_memory:')), '0')
        info.update({'version': version, 'sizeBytes': int(used) if used.isdigit() else 0})
    info['tables'] = migrate_counts(engine, container, env, 'source')
    try:
        info['targetTables'] = migrate_counts(engine, container, env, 'target')
    except Exception:
        info['targetTables'] = {}
    return info

def _stream(aid, args, env, timeout, keep):
    """Runs a copy, sending the lines keep() picks out as progress, and returns (code, all stderr lines)."""
    proc = subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True, env={**os.environ, **{k: str(v) for k, v in env.items()}})
    lines, last = [], 0.0
    deadline = time.time() + timeout
    for line in proc.stderr:
        line = line.rstrip()
        lines.append(line)
        shown = keep(line)
        if shown and time.time() - last >= MIGRATE_LOG_EVERY:
            migrate_progress(aid, shown)
            last = time.time()
        if time.time() > deadline:
            proc.kill()
            raise Exception('The copy took longer than six hours and was stopped.')
    return proc.wait(), lines

def migrate_copy(aid, engine, container, env):
    args = lambda script: ['docker', 'exec', '-i'] + sum((['-e', k] for k in env), []) + [container, 'sh', '-c', script]
    six_hours = 6 * 3600
    if engine == 'POSTGRES':
        migrate_progress(aid, 'Copying with pg_dump into psql')
        script = ('(set -o pipefail) 2>/dev/null && set -o pipefail; pg_dump "$SRC" --verbose --no-owner --no-privileges --clean --if-exists '
                  '| PGPASSWORD="$TPW" psql -X -q -v ON_ERROR_STOP=0 -U "$TUSER" -d "$TDB" > /dev/null')
        pick = lambda l: ('Copying ' + l.split('dumping contents of table', 1)[1].strip().strip('"')) if 'dumping contents of table' in l else None
        code, lines = _stream(aid, args(script), env, six_hours, pick)
        fatal = [l for l in lines if l.startswith('pg_dump: error')]
        if code != 0 and fatal:
            raise Exception(fatal[0][:300])
        # psql carries on past an error, so one bad object does not lose the rest.
        problems = [l for l in lines if 'ERROR:' in l]
    elif engine in ('MYSQL', 'MARIADB'):
        client, dumper = _mysql_bins(container)
        extra = '--set-gtid-purged=OFF --column-statistics=0' if dumper == 'mysqldump' else ''
        # Drop the tables the copy brings, first. mysqldump recreates them one
        # at a time in name order, so a table whose foreign key points at one
        # not yet replaced met the old version of it, say a users table an
        # app's migrations made without the key, and MySQL refused to create
        # it at all (error 6125). Postgres has no such problem: pg_dump
        # creates every table before adding any key.
        bt = chr(96)
        coming = _mysql_tables(container, env, 'source', client, 100000)
        if coming:
            drop = 'SET FOREIGN_KEY_CHECKS=0; DROP TABLE IF EXISTS ' + ', '.join(bt + n.replace(bt, bt + bt) + bt for n in coming) + ';'
            r = _in_db(container, _mysql_conn('target', client) + ' -e "$Q"', {**env, 'Q': drop}, timeout=600)
            if r.returncode != 0:
                raise Exception('Could not clear the tables being replaced: ' + _first_err(r))
        # Views, routines and triggers name an owner (DEFINER=root@%) that this
        # database's user may not create objects for, so it is taken out and
        # they belong to the user doing the import. Only on the lines that
        # create them; rows of data start with INSERT. chr(92) is a backslash,
        # which cannot be written here directly.
        bs = chr(92)
        migrate_progress(aid, f'Copying with {dumper} into {client}')
        script = (f'(set -o pipefail) 2>/dev/null && set -o pipefail; MYSQL_PWD="$SPW" {dumper} -h "$SH" -P "$SP" -u "$SU" --verbose --single-transaction --quick '
                  f'--routines --triggers --events --no-tablespaces {extra} "$SDB" '
                  f"| sed -E '/^(CREATE|{bs}/{bs}*!50)/ s/DEFINER=[^ ]+ //' "
                  f'| MYSQL_PWD="$TPW" {client} --force -u "$TUSER" "$TDB"')
        pick = lambda l: ('Copying ' + l.split('Retrieving table structure for table', 1)[1].strip().rstrip('.')) if 'Retrieving table structure for table' in l else None
        code, lines = _stream(aid, args(script), env, six_hours, pick)
        problems = [l for l in lines if l.startswith('ERROR')]
        # Not every image's sh knows pipefail, so a failed dump is also read from its own words.
        fatal = [l for l in lines if l.startswith((dumper + ':', 'mysqldump:', 'mariadb-dump:')) and ('error' in l.lower() or "couldn't" in l.lower())]
        if fatal:
            raise Exception(fatal[0][:300])
        if code != 0 and not problems:
            raise Exception(next((l for l in reversed(lines) if l.strip() and 'Warning' not in l), 'The copy failed.')[:300])
    elif engine == 'MONGODB':
        migrate_progress(aid, 'Copying with mongodump into mongorestore')
        script = ('(set -o pipefail) 2>/dev/null && set -o pipefail; mongodump --uri "$SRC" --archive '
                  '| mongorestore --uri "$TURI" --archive --drop --nsFrom "$SDB.*" --nsTo "$TDB.*"')
        pick = lambda l: l.split(None, 1)[1] if 'done dumping' in l else None
        code, lines = _stream(aid, args(script), env, six_hours, pick)
        failed = [l for l in lines if 'Failed:' in l]
        if code != 0 or failed:
            raise Exception((failed or [next((l for l in reversed(lines) if 'error' in l.lower()), 'The copy failed.')])[0][:300])
        problems = []
    else:
        cli = _redis_cli(container)
        migrate_progress(aid, 'Taking a snapshot of the old Redis')
        r = _in_db(container, f'{cli} -u "$SRC" --rdb /tmp/import.rdb', env, timeout=six_hours)
        if r.returncode != 0:
            raise Exception((_first_err(r) or 'The old Redis did not hand over a snapshot.') + ' Some hosts (Upstash, for one) do not allow it.')
        rdb_path = f'/tmp/dbimport_{aid}.rdb'
        subprocess.run(['docker', 'cp', f'{container}:/tmp/import.rdb', rdb_path], check=True, capture_output=True, timeout=600)
        _in_db(container, 'rm -f /tmp/import.rdb', timeout=30)
        migrate_progress(aid, 'Loading it into this Redis')
        try:
            restore_redis_rdb(container, rdb_path)
        finally:
            try: os.remove(rdb_path)
            except Exception: pass
        time.sleep(3)
        problems = []
    migrate_progress(aid, 'Counting what arrived')
    return problems

def stopped_containers_to_remove(keep):
    # Cleanup used to run docker container prune, which removes every stopped
    # container. A stopped database is a stopped container: its data stayed in
    # the volume, but Start then had nothing to start. Only stopped containers
    # Symplax did not make, and the API did not name as one of this server's
    # apps or databases, are removed. With no list from the API, none are.
    if keep is None:
        return []
    keep = set(keep)
    out = subprocess.run(['docker', 'ps', '-a', '--filter', 'status=exited', '--filter', 'status=created', '--filter', 'status=dead', '--format', '{{.Names}}'],
                         capture_output=True, text=True, timeout=30)
    names = [n.strip() for n in out.stdout.splitlines() if n.strip()]
    return [n for n in names if n not in keep and not n.startswith(('symplax_', 'symplax-', 'app_'))]

# ── what a request may put into a command ───────────────────────────────────
# Values from an action end up in shell commands, file paths and nginx config,
# all as root. Each of those has one allowed shape, checked here before any of
# them is used. The API checks most of them too, and this does not rely on it.
# Free text (variables, passwords, commands that run inside a container) is not
# listed: it is passed as an argument or quoted where it is used.
SAFE_SHAPES = {
    'id': '[A-Za-z0-9][A-Za-z0-9_-]{0,127}',
    'container': '[A-Za-z0-9][A-Za-z0-9_.-]{0,254}',
    'domain': '([*][.])?[A-Za-z0-9_][A-Za-z0-9_.-]{0,252}',
    'image': '[A-Za-z0-9][A-Za-z0-9_./:@-]{0,510}',
    'registry': '[A-Za-z0-9][A-Za-z0-9.-]{0,254}(:[0-9]{1,5})?',
    'region': '[a-z][a-z0-9-]{1,30}',
    'word': '[A-Za-z0-9][A-Za-z0-9_.-]{0,63}',
    'number': '[0-9]{1,9}',
    'port': '[0-9]{1,5}',
    'address': '[0-9A-Fa-f:.]{2,45}(/[0-9]{1,3})?',
}
SAFE_FIELDS = {
    'appId': 'id', 'deploymentId': 'id', 'databaseId': 'id', 'backupId': 'id', 'jobId': 'id',
    'containerName': 'container', 'container': 'container', 'originalContainerName': 'container', 'shadowName': 'container',
    'domain': 'domain', 'imageUri': 'image', 'image': 'image', 'ecrRegistry': 'registry',
    'engine': 'word', 'version': 'word', 'port': 'port', 'appPort': 'port', 'publicPort': 'port',
    'dbIndex': 'number', 'tail': 'number',
}

def safe_value(label, value, shape):
    import re as _re
    if value is None or value == '':
        return value
    text = str(value)
    ok = not isinstance(value, (dict, list, bool)) and _re.fullmatch(SAFE_SHAPES[shape], text) is not None
    if ok and shape == 'port':
        ok = 0 < int(text) < 65536
    if ok and shape == 'address':
        import ipaddress
        try:
            ipaddress.ip_network(text, strict=False)
        except ValueError:
            ok = False
    if not ok:
        raise Exception('Refused: ' + label + ' is not a valid value')
    return value

def check_action_values(payload):
    for key, shape in SAFE_FIELDS.items():
        safe_value(key, payload.get(key), shape)
    for name in payload.get('domains') or []:
        safe_value('domains', name, 'domain')
    for redirect in payload.get('redirects') or []:
        safe_value('redirects', redirect.get('from'), 'domain')
        safe_value('redirects', redirect.get('to'), 'domain')
    for address in payload.get('allowedIps') or []:
        safe_value('allowedIps', address, 'address')
    for worker in (payload.get('workers') or []) + [payload.get('worker') or {}]:
        safe_value('worker id', worker.get('id'), 'id')
    safe_value('region', (payload.get('awsCredentials') or {}).get('region'), 'region')

def handle_action(action):
    try:
        aid     = action['id']
        atype   = action.get('type', '')
        payload = action.get('payload') or {}

        try:
            check_action_values(payload)
        except Exception as e:
            # A deploy is waited on, so it is told as well as the action.
            if atype in ('app_pull_deploy', 'app_rollback'):
                try:
                    api_post('/agent/deployment-event', {'deploymentId': payload.get('appId'), 'state': 'FAILED', 'message': str(e)})
                except Exception:
                    pass
            raise

        if atype in ['server_list_directory', 'list_directory']:
            relativePath = payload.get('relativePath') or ''
            projectRoot  = payload.get('projectRoot') or payload.get('browsePath') or ''
            # If a projectRoot is given, resolve relative to it; otherwise use browsePath
            if projectRoot:
                path = os.path.join(projectRoot, relativePath) if relativePath else projectRoot
            else:
                path = relativePath or ''
            if not is_allowed(path):
                raise Exception('Path not in allowed roots')
            confine = payload.get('confine')
            if confine and not confined_ok(path, confine):
                raise Exception('Path is outside the project folder')
            entries = list_directory(path)
            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid,
                'status': 'completed', 'result': {'entries': entries}
            })

        elif atype in ['server_read_file', 'read_file']:
            relativePath = payload.get('relativePath') or ''
            projectRoot  = payload.get('projectRoot') or payload.get('browsePath') or ''
            if projectRoot:
                path = os.path.join(projectRoot, relativePath) if relativePath else projectRoot
            else:
                path = relativePath or ''
            if not path or not is_allowed(path):
                raise Exception('Path not in allowed roots')
            confine = payload.get('confine')
            if confine and not confined_ok(path, confine):
                raise Exception('Path is outside the project folder')
            content, size = read_file(path)
            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid,
                'status': 'completed', 'result': {'content': content, 'size': size}
            })

        elif atype == 'logs':
            log_type  = payload.get('type', 'syslog')
            container = payload.get('container', '') or ''
            tail_n    = str(payload.get('tail', 500))
            static_cmds = {
                'nginx':  'tail -n 200 /var/log/nginx/access.log 2>/dev/null || echo "No nginx logs"',
                'syslog': 'journalctl -n 200 --no-pager 2>/dev/null || tail -n 200 /var/log/syslog 2>/dev/null || echo "No syslog"',
                'pm2':    'pm2 logs --nostream --lines 200 2>/dev/null || echo "PM2 not running"',
            }

            if log_type == 'docker':
                # argv form (NO shell) - the container name can never be interpreted as a
                # command, which closes a root RCE via a crafted container value.
                if not container:
                    logs = 'No container specified'
                else:
                    docker_cmd = ['docker', 'logs', '--tail', tail_n, '--timestamps', container]
                    logs = ''
                    # Retry if the container doesn't exist yet - happens when the frontend
                    # fetches logs right after a deploy while the container is being renamed
                    # from _shadow to its canonical name.
                    for _attempt in range(12):
                        result = subprocess.run(docker_cmd, capture_output=True, text=True, timeout=30)
                        logs = result.stdout + result.stderr
                        if 'No such container' not in logs:
                            break
                        logs = ''  # don't leak the error - return empty until container is ready
                        time.sleep(1)
            elif log_type in static_cmds:
                result = subprocess.run(static_cmds[log_type], shell=True, capture_output=True, text=True, timeout=30)
                logs = result.stdout + result.stderr
                # Strip daemon errors from any log output
                _clean = [l for l in logs.splitlines() if 'Error response from daemon' not in l and 'No such container' not in l]
                logs = chr(10).join(_clean)
            else:
                logs = 'Unknown log type'

            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid,
                'status': 'completed', 'result': {'logs': logs}
            })

        elif atype == 'restart':
            target = payload.get('target', '')
            
            if target == 'server':
                # For server reboot, we MUST report success first, then trigger after a delay
                # otherwise the agent dies before the API call finishes.
                def do_reboot():
                    time.sleep(5)
                    subprocess.run('sudo reboot || reboot || sudo shutdown -r now || shutdown -r now', shell=True)
                
                threading.Thread(target=do_reboot, daemon=True).start()
                
                api_post('/agent/action-result', {
                    'serverId': SERVER_ID, 'actionId': aid,
                    'status': 'completed', 'result': {'message': 'Server rebooting in 5 seconds...'}
                })
                return

            # For other targets (nginx, pm2, docker), restart is immediate and doesn't kill the agent
            systemctl = shutil.which('systemctl') or 'systemctl'
            pm2 = shutil.which('pm2') or '/usr/local/bin/pm2' or 'pm2'
            
            cmds = {
                'nginx':  f'{systemctl} restart nginx || sudo {systemctl} restart nginx || true',
                'pm2':    f'{pm2} restart all || sudo {pm2} restart all || true',
                'docker': f'{systemctl} restart docker || sudo {systemctl} restart docker || true',
            }
            cmd = cmds.get(target)
            if not cmd:
                raise Exception(f'Unknown restart target: {target}')
            subprocess.run(cmd, shell=True, check=True, timeout=30)
            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid,
                'status': 'completed', 'result': {'message': f'{target} restarted'}
            })

        elif atype == 'server_setup_core':
            api_post('/agent/deployment-logs', {'deploymentId': aid, 'message': '--- Initializing Infrastructure ---'})
            
            # 1. Install Docker - try official script first, then distro-specific fallbacks
            is_rpm = shutil.which('dnf') or shutil.which('yum')
            if not is_rpm:
                os.system('apt-get update -y || true')
                os.system('apt-get install -y ca-certificates curl gnupg nginx git certbot python3-certbot-nginx cron || true')
            else:
                os.system('yum install -y ca-certificates curl gnupg nginx git cronie || true')
                # certbot for SSL - RHEL needs EPEL and isn't covered by the apt line above.
                os.system('yum install -y epel-release 2>/dev/null; yum install -y certbot python3-certbot-nginx 2>/dev/null || dnf install -y certbot python3-certbot-nginx 2>/dev/null || true')
            # Ensure the cron daemon is installed AND running - scheduled jobs write to
            # /etc/cron.d and rely on it. Many minimal / RHEL-family / container images
            # ship without it enabled, which would make cron jobs silently never fire.
            os.system('systemctl enable --now cron 2>/dev/null || systemctl enable --now crond 2>/dev/null || service cron start 2>/dev/null || service crond start 2>/dev/null || true')

            # Ensure nginx includes our per-app config dir (sites-enabled). Debian's
            # nginx.conf includes it by default; RHEL/Alma/Rocky include ONLY conf.d, so
            # every app's routing + SSL config would be written but never loaded (silent
            # 404s / deploy reported failed after the container already went live).
            os.makedirs('/etc/nginx/sites-enabled', exist_ok=True)
            os.makedirs('/etc/nginx/sites-available', exist_ok=True)
            try:
                with open('/etc/nginx/nginx.conf') as _nf:
                    _ngx = _nf.read()
                if 'sites-enabled' not in _ngx:
                    _inc = 'include /etc/nginx/sites-enabled/*.conf;'
                    if 'include /etc/nginx/conf.d/*.conf;' in _ngx:
                        _ngx = _ngx.replace('include /etc/nginx/conf.d/*.conf;', 'include /etc/nginx/conf.d/*.conf;\\n    ' + _inc, 1)
                    elif 'http {' in _ngx:
                        _ngx = _ngx.replace('http {', 'http {\\n    ' + _inc, 1)
                    with open('/etc/nginx/nginx.conf', 'w') as _nf:
                        _nf.write(_ngx)
            except Exception as _e:
                api_post('/agent/deployment-logs', {'deploymentId': aid, 'message': f'WARNING: could not ensure nginx sites-enabled include: {_e}'})
            if not shutil.which('docker'):
                result = os.system('curl -fsSL https://get.docker.com | sh')
                if result != 0 or not shutil.which('docker'):
                    if not is_rpm:
                        # Debian/Ubuntu fallback: docker.io works regardless of codename quirks
                        os.system('apt-get install -y docker.io')
                    elif shutil.which('dnf'):
                        # Fedora/RHEL/Alma/Rocky fallback
                        os.system('dnf install -y docker')
                    else:
                        # CentOS/older RHEL fallback
                        os.system('yum install -y docker')
                    os.system('systemctl start docker || true')
                    os.system('systemctl enable docker || true')

            try:
                arch = subprocess.check_output("dpkg --print-architecture", shell=True).decode().strip()
            except Exception:
                # RPM-based fallback: uname -m → map to docker arch names
                raw = subprocess.check_output("uname -m", shell=True).decode().strip()
                arch = {'x86_64': 'amd64', 'aarch64': 'arm64', 'armv7l': 'armhf'}.get(raw, 'amd64')
            
            # 2. Buildx Binary Fallback
            if not shutil.which('docker-buildx') and not os.path.exists('/usr/libexec/docker/cli-plugins/docker-buildx'):
                api_post('/agent/deployment-logs', {'deploymentId': aid, 'message': '--- Buildx plugin missing, downloading binary fallback ---'})
                os.makedirs('/usr/libexec/docker/cli-plugins', exist_ok=True)
                arch_map = {"amd64": "amd64", "arm64": "arm64", "armhf": "arm-v7", "armv7l": "arm-v7"}
                target_arch = arch_map.get(arch, "amd64")
                os.system(f'curl -L https://github.com/docker/buildx/releases/download/v0.12.1/buildx-v0.12.1.linux-{target_arch} -o /usr/libexec/docker/cli-plugins/docker-buildx')
                os.system('chmod +x /usr/libexec/docker/cli-plugins/docker-buildx')
            os.system('docker buildx install || true')

            # --- 2.5 Kernel Hardening (Cgroup Swap Fix) ---
            api_post('/agent/deployment-logs', {'deploymentId': aid, 'message': '--- Configuring Kernel Cgroup Swap ---'})
            try:
                with open('/etc/default/grub', 'r') as f:
                    grub_content = f.read()
                if 'cgroup_enable=memory swapaccount=1' not in grub_content:
                    if 'GRUB_CMDLINE_LINUX="' in grub_content:
                        grub_content = grub_content.replace('GRUB_CMDLINE_LINUX="', 'GRUB_CMDLINE_LINUX="cgroup_enable=memory swapaccount=1 ')
                    elif 'GRUB_CMDLINE_LINUX_DEFAULT="' in grub_content:
                         grub_content = grub_content.replace('GRUB_CMDLINE_LINUX_DEFAULT="', 'GRUB_CMDLINE_LINUX_DEFAULT="cgroup_enable=memory swapaccount=1 ')
                    
                    with open('/etc/default/grub', 'w') as f:
                        f.write(grub_content)
                    # Regenerate grub config - Debian uses update-grub, RHEL-family uses
                    # grub2-mkconfig against the BIOS or EFI config path.
                    if shutil.which('update-grub'):
                        os.system('update-grub')
                    elif shutil.which('grub2-mkconfig'):
                        os.system('grub2-mkconfig -o /boot/grub2/grub.cfg 2>/dev/null || grub2-mkconfig -o "$(readlink -f /etc/grub2-efi.cfg 2>/dev/null)" 2>/dev/null || true')
                    else:
                        os.system('update-grub2 2>/dev/null || true')
                    api_post('/agent/deployment-logs', {'deploymentId': aid, 'message': '--- GRUB Updated. REBOOT REQUIRED to enable Swap Limits ---'})
            except Exception as e:
                api_post('/agent/deployment-logs', {'deploymentId': aid, 'message': f'WARNING: Failed to update GRUB: {e}'})

            # 3. Swap (2GB)
            if not os.path.exists('/swapfile'):
                api_post('/agent/deployment-logs', {'deploymentId': aid, 'message': '--- Configuring 2GB Swap ---'})
                # fallocate fails on some filesystems (ZFS/btrfs) - fall back to dd.
                _sw = os.system('fallocate -l 2G /swapfile')
                if _sw != 0 or not os.path.exists('/swapfile'):
                    os.system('rm -f /swapfile; dd if=/dev/zero of=/swapfile bs=1M count=2048')
                if os.path.exists('/swapfile'):
                    _ok = os.system('chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile')
                    if _ok == 0:
                        with open('/etc/fstab', 'a') as f:
                            f.write('/swapfile none swap sw 0 0\\n')
                    else:
                        api_post('/agent/deployment-logs', {'deploymentId': aid, 'message': 'WARNING: swap file created but could not be enabled — skipping'})
            
            # 4. Networking & Firewall Hardening
            api_post('/agent/deployment-logs', {'deploymentId': aid, 'message': '--- Hardening Firewall ---'})
            os.system('docker network create symplax_net || true')

            # Detect the SSH port(s) actually in use so enabling the firewall can NEVER
            # lock us (or the user) out. Honour a custom Port in sshd_config AND the port
            # the control plane connected on (passed in the action payload).
            ssh_ports = set()
            try:
                with open('/etc/ssh/sshd_config') as _sf:
                    for _ln in _sf:
                        _ln = _ln.strip()
                        if _ln.lower().startswith('port ') and not _ln.startswith('#'):
                            _p = _ln.split()[1].strip()
                            if _p.isdigit():
                                ssh_ports.add(_p)
            except Exception:
                pass
            _payload_port = str(payload.get('sshPort') or '').strip()
            if _payload_port.isdigit():
                ssh_ports.add(_payload_port)
            if not ssh_ports:
                ssh_ports.add('22')

            # Whatever this box already exposed stays exposed. Turning a firewall
            # on over someone's existing server must not change what the outside
            # world can reach: a customer connected a box running an Outline VPN,
            # which binds a random high port for its access keys, and a blanket
            # deny would have cut off every one of their VPN users seconds after
            # they clicked connect, with nothing in the product saying so.
            #
            # Only sockets bound to a non-loopback address are preserved. Those
            # were already reachable before Symplax arrived, so allowing them
            # keeps the status quo rather than opening anything new. Anything on
            # 127.0.0.1 stays private, which is what it already was.
            #
            # UDP matters as much as TCP here - Outline, WireGuard and every
            # game server are UDP, and a TCP-only sweep would look correct while
            # still breaking them.
            preexisting = []
            try:
                for _proto, _flag in (('tcp', '-ltn'), ('udp', '-lun')):
                    _out = subprocess.run(['ss', _flag], capture_output=True, text=True, timeout=15).stdout
                    for _line in _out.splitlines():
                        _cols = _line.split()
                        if len(_cols) < 4:
                            continue
                        # The header line survives this loop harmlessly: its
                        # fourth column is "Address:Port", whose port half is
                        # not a digit, so it falls out at the isdigit check.
                        _addr, _sep, _port = _cols[3].rpartition(':')
                        if not _sep or not _port.isdigit():
                            continue
                        _addr = _addr.strip('[]')
                        if _addr.startswith('127.') or _addr in ('::1', ''):
                            continue
                        if _port in ssh_ports or _port in ('80', '443'):
                            continue
                        if (_port, _proto) not in preexisting:
                            preexisting.append((_port, _proto))
            except Exception as _e:
                api_post('/agent/deployment-logs', {'deploymentId': aid, 'message': f'WARNING: could not read which ports are already in use ({_e}) — the firewall will allow only SSH, 80 and 443, so any other service on this server will need its port allowed manually'})

            if shutil.which('ufw'):
                # Debian/Ubuntu - UFW
                for _p in ssh_ports:
                    os.system(f'ufw allow {_p}/tcp')
                os.system('ufw allow 80/tcp')
                os.system('ufw allow 443/tcp')
                for _p, _proto in preexisting:
                    os.system(f'ufw allow {_p}/{_proto}')
                # Allow Docker bridge networking (essential for inter-container & proxy)
                os.system('ufw allow in on docker0 || true')
                os.system('ufw allow in on symplax_net || true')
                os.system('echo "y" | ufw enable')
                if preexisting:
                    api_post('/agent/deployment-logs', {'deploymentId': aid, 'message': 'Left open, already in use before Symplax: ' + ', '.join(f'{_p}/{_proto}' for _p, _proto in preexisting)})
            elif shutil.which('firewall-cmd'):
                # RHEL/Alma/Rocky/Fedora - firewalld
                os.system('systemctl enable --now firewalld 2>/dev/null || true')
                for _p in ssh_ports:
                    os.system(f'firewall-cmd --permanent --add-port={_p}/tcp 2>/dev/null || true')
                os.system('firewall-cmd --permanent --add-service=ssh 2>/dev/null || true')
                os.system('firewall-cmd --permanent --add-port=80/tcp 2>/dev/null || true')
                os.system('firewall-cmd --permanent --add-port=443/tcp 2>/dev/null || true')
                # Same preservation rule as the UFW branch above.
                for _p, _proto in preexisting:
                    os.system(f'firewall-cmd --permanent --add-port={_p}/{_proto} 2>/dev/null || true')
                # Trust the docker bridge so container/proxy traffic isn't dropped
                os.system('firewall-cmd --permanent --zone=trusted --add-interface=docker0 2>/dev/null || true')
                os.system('firewall-cmd --reload 2>/dev/null || true')
                if preexisting:
                    api_post('/agent/deployment-logs', {'deploymentId': aid, 'message': 'Left open, already in use before Symplax: ' + ', '.join(f'{_p}/{_proto}' for _p, _proto in preexisting)})
            else:
                api_post('/agent/deployment-logs', {'deploymentId': aid, 'message': 'WARNING: no ufw/firewalld found — skipping firewall config (no supported firewall on this host)'})
            
            # 5. Anti-Brute Force (Fail2Ban)
            api_post('/agent/deployment-logs', {'deploymentId': aid, 'message': '--- Installing Fail2Ban Protection ---'})
            if shutil.which('apt-get'):
                os.system('apt-get install -y fail2ban')
            elif shutil.which('dnf'):
                os.system('dnf install -y epel-release 2>/dev/null; dnf install -y fail2ban')
            elif shutil.which('yum'):
                os.system('yum install -y epel-release 2>/dev/null; yum install -y fail2ban')
            # Watch the auth log this distro actually writes to (Debian: auth.log,
            # RHEL: secure); fall back to the systemd journal backend if neither
            # file exists (journald-only hosts) so the jail is never a silent no-op.
            if os.path.exists('/var/log/auth.log'):
                _f2b_source = 'logpath = /var/log/auth.log'
            elif os.path.exists('/var/log/secure'):
                _f2b_source = 'logpath = /var/log/secure'
            else:
                _f2b_source = 'backend = systemd'
            _f2b_ports = ','.join(sorted(ssh_ports)) if ssh_ports else '22'
            # Never ban the machine that manages this server.
            #
            # Symplax hardens the box with fail2ban and then reaches it over
            # SSH for every agent update and every recovery. With no ignoreip,
            # five failed logins from the API server are enough for the
            # server's own hardening to lock Symplax out, and the recovery
            # that would fix it is the same SSH it just blocked. That is not
            # hypothetical: it happened, and the ban outlived several reboots
            # because fail2ban persists bans to disk.
            #
            # Derived from the API URL the agent already has rather than
            # hardcoded, so this stays correct across environments and when
            # the control plane moves.
            try:
                import socket as _sk
                from urllib.parse import urlparse as _up
                _api_host = _up(API_URL).hostname
                _cp_ips = sorted({ai[4][0] for ai in _sk.getaddrinfo(_api_host, None)})
            except Exception:
                _cp_ips = []
            _ignore = ' '.join(['127.0.0.1/8', '::1'] + _cp_ips)
            f2b_conf = f"""[DEFAULT]
ignoreip = {_ignore}

[sshd]
enabled = true
port = {_f2b_ports}
filter = sshd
{_f2b_source}
maxretry = 5
bantime = 3600
"""
            os.makedirs('/etc/fail2ban', exist_ok=True)
            with open('/etc/fail2ban/jail.local', 'w') as f:
                f.write(f2b_conf)
            os.system('systemctl enable --now fail2ban 2>/dev/null || true')
            os.system('systemctl restart fail2ban 2>/dev/null || service fail2ban restart 2>/dev/null || true')

            # Verify the essentials actually installed before declaring success - otherwise
            # the server shows "ready" and every later deploy fails with a confusing error.
            _missing = [t for t in ('docker', 'nginx') if not shutil.which(t)]
            if _missing:
                api_post('/agent/action-result', {
                    'serverId': SERVER_ID, 'actionId': aid,
                    'status': 'failed',
                    # Names the cause that actually happens, rather than only the
                    # one that sounds likely. "Check your internet access" sent a
                    # user hunting a network problem on a Debian 11 box whose
                    # only fault was that bullseye had gone end of life and its
                    # security Release file had expired days earlier, so apt
                    # refused every package. The distro is the first thing to
                    # check, not the last.
                    'error': f'Core setup incomplete — could not install: {", ".join(_missing)}. The usual cause is an operating system past end of life, whose package repositories stop serving (Debian 10 and 11, CentOS 7 and 8). Run "apt-get update" or "dnf check-update" on the server to confirm. Otherwise check it has internet access and is Debian/Ubuntu or RHEL-family.'
                })
            else:
                api_post('/agent/action-result', {
                    'serverId': SERVER_ID, 'actionId': aid,
                    'status': 'completed', 'result': {'message': 'Core setup & Hardening completed. REBOOT RECOMMENDED.'}
                })

        elif atype == 'app_deploy':
            # LEGACY: Redirect to app_pull_deploy or fail if ECR is not ready
            try:
                api_post('/agent/deployment-logs', {'deploymentId': payload.get('appId'), 'message': 'Local builds are disabled. Use AWS CodeBuild flow.'})
            except: pass
            raise Exception('Local builds (Nixpacks on VPS) are no longer supported. Please use the updated deployment flow.')

        elif atype == 'app_local_build':
            # A self-hosted install has no build service, so the app is built
            # here, on the server it runs on. The API hands over the whole script
            # (the buildspec's shared sections, then builder/local-build.sh) and
            # the settings CodeBuild would get. The script sends its own log and
            # result to /builds/log and /builds/complete, as CodeBuild does, and
            # the API then sends app_pull_deploy with the local image as usual.
            # So nothing is reported from here except whether the script ran.
            import tempfile as _tf
            app_id = payload.get('appId')
            script = payload.get('script')
            if not app_id or not script:
                raise Exception('appId and script are required')
            build_env = dict(os.environ)
            build_env.pop('SYMPLAX_AGENT_SECRET', None)
            for _k, _v in (payload.get('env') or {}).items():
                build_env[str(_k)] = '' if _v is None else str(_v)
            # The address this agent reaches the API on is the one that works
            # from this server, whatever the API thinks its own address is.
            _base = API_URL.rstrip('/')
            build_env['SYMPLAX_API_URL'] = _base[:-4] if _base.endswith('/api') else _base

            workdir = _tf.mkdtemp(prefix='symplax-build-')
            tail = []
            proc = None
            try:
                script_path = os.path.join(workdir, 'build.sh')
                with open(script_path, 'w') as f:
                    f.write(script)
                os.chmod(script_path, 0o700)
                src_dir = os.path.join(workdir, 'src')
                os.makedirs(src_dir)
                # Its own process group, so a cancel stops docker and git too.
                proc = subprocess.Popen(['bash', script_path], cwd=src_dir, env=build_env,
                                        stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                        text=True, errors='replace', start_new_session=True)
                with PROCESS_LOCK:
                    ACTIVE_PROCESSES[app_id] = proc
                with image_arriving():
                    for line in proc.stdout:
                        tail.append(line.rstrip())
                        del tail[:-30]
                    rc = proc.wait()
            finally:
                with PROCESS_LOCK:
                    if proc is not None and ACTIVE_PROCESSES.get(app_id) is proc:
                        del ACTIVE_PROCESSES[app_id]
                shutil.rmtree(workdir, ignore_errors=True)

            if rc != 0:
                # The script has already said why, through /builds/complete.
                raise Exception(f'Build exited with {rc}: ' + ' | '.join(tail[-5:]))
            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid,
                'status': 'completed', 'result': {'message': 'Built on this server'}
            })

        elif atype == 'backup_send_local':
            # A download of a backup kept on this disk. The API relays what is
            # sent here straight to the person's browser, once, by token.
            key = payload.get('key') or ''
            rel = payload.get('path') or ''
            if not rel.startswith('/backup-stream/'):
                raise Exception('Unexpected download path')
            path = local_backup_path('local:' + key)
            if not os.path.exists(path):
                raise Exception('That backup is no longer on this server')
            size = os.path.getsize(path)
            with open(path, 'rb') as f:
                req = urllib.request.Request(API_URL + rel, data=f, method='PUT', headers={
                    'Content-Type': 'application/octet-stream', 'Content-Length': str(size),
                    # Cloudflare in front of the API refuses Python's default
                    # user agent, as it does for every other call this makes.
                    'x-server-id': SERVER_ID, 'User-Agent': 'SymplaxAgent/' + VERSION})
                with urllib.request.urlopen(req, timeout=900) as r:
                    r.read()
            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid,
                'status': 'completed', 'result': {'sent': size}
            })

        elif atype == 'backup_delete_local':
            # A backup kept on this server's own disk, expired or deleted.
            key = payload.get('key') or ''
            path = local_backup_path('local:' + key)
            existed = os.path.exists(path)
            if existed:
                os.remove(path)
            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid,
                'status': 'completed', 'result': {'deleted': existed}
            })

        elif atype == 'app_build_cancel':
            # A newer push, a timeout, or the user. Stops the whole build, not
            # just the shell running it.
            app_id = payload.get('appId')
            with PROCESS_LOCK:
                proc = ACTIVE_PROCESSES.get(app_id)
            stopped = False
            if proc is not None and proc.poll() is None:
                try:
                    os.killpg(proc.pid, 15)
                    stopped = True
                    time.sleep(2)
                    if proc.poll() is None:
                        os.killpg(proc.pid, 9)
                except Exception:
                    pass
            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid,
                'status': 'completed', 'result': {'stopped': stopped}
            })

        elif atype == 'app_pull_deploy':
            app_id          = payload.get('appId')
            image_uri       = payload.get('imageUri')
            app_port        = payload.get('appPort', 3000)
            env_vars        = payload.get('envVars', {})
            domain          = payload.get('domain')
            app_domains     = payload.get('domains') or ([domain] if domain else [])
            release_command = payload.get('releaseCommand')
            if not app_id or not image_uri:
                raise Exception('appId and imageUri are required')

            # --- DELIVERING ---
            try:
                api_post('/agent/deployment-event', {'deploymentId': app_id, 'state': 'DELIVERING'})
            except: pass
            
            # Extract registry from image URI
            try:
                registry = image_uri.split('/')[0]
                region   = registry.split('.')[3]
            except:
                region   = 'us-east-1'
                registry = image_uri.split('/')[0]

            try:
                pass  # auth hidden from logs
            except: pass

            # ECR is the only registry this agent ever authenticates against, and
            # both branches below raise on a failed login. So a public image -
            # docker.io/louislam/uptime-kuma for a marketplace install - would
            # abort here before it was ever pulled, because the registry parsing
            # above yields 'docker.io' and an ECR login against that cannot
            # succeed. Public registries need no credentials at all, so skip the
            # whole block rather than trying and tolerating a failure: a real ECR
            # auth problem must still be loud.
            is_ecr = '.dkr.ecr.' in registry and registry.endswith('.amazonaws.com')

            if is_ecr:
                ecr_password = payload.get('ecrPassword')
                ecr_registry = payload.get('ecrRegistry') or registry

                if ecr_password:
                    # Fast path: server pre-fetched the ECR token, no AWS CLI needed on VPS
                    import subprocess as _sp
                    login_result = _sp.run(
                        ['docker', 'login', '--username', 'AWS', '--password-stdin', ecr_registry],
                        input=ecr_password, capture_output=True, text=True
                    )
                    if login_result.returncode != 0:
                        raise Exception(f'Docker login failed: {login_result.stderr.strip()}')
                else:
                    # Fallback: use AWS CLI with credentials from payload (cross-distro install)
                    if not shutil.which('aws'):
                        os.system('apt-get update -qq && apt-get install -y -qq awscli 2>/dev/null || dnf install -y awscli 2>/dev/null || yum install -y awscli 2>/dev/null || pip3 install awscli 2>/dev/null || true')
                    aws_creds = payload.get('awsCredentials')
                    if aws_creds:
                        os.environ['AWS_ACCESS_KEY_ID']     = aws_creds.get('accessKeyId', '')
                        os.environ['AWS_SECRET_ACCESS_KEY'] = aws_creds.get('secretAccessKey', '')
                        os.environ['AWS_DEFAULT_REGION']    = aws_creds.get('region', region)
                        region = os.environ['AWS_DEFAULT_REGION']
                    aws_bin = shutil.which('aws') or 'aws'
                    login_ret = os.system(f'{aws_bin} ecr get-login-password --region {region} | docker login --username AWS --password-stdin {registry}')
                    if login_ret != 0:
                        raise Exception('ECR authentication failed — check AWS credentials and IAM permissions')

            if image_uri.startswith('symplax-local/'):
                # Built on this server (a self-hosted install), so it is already
                # here and there is nowhere to pull it from.
                if subprocess.run(['docker', 'image', 'inspect', image_uri], capture_output=True).returncode != 0:
                    raise Exception('The image built for this version is no longer on the server. Deploy again to rebuild it.')
            else:
                try:
                    api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': 'Pulling image to your server...'})
                except: pass
                with image_arriving():
                    stream_command(['docker', 'pull', image_uri], app_id)

            # Which image this actually is, not just what it was called.
            #
            # Catalog tags are floating majors (ghost:5, n8n:1), so the tag says
            # nothing about whether a newer build exists - it is the same string
            # forever while the image behind it is rebuilt every few weeks. The
            # digest is what moves, so it is the only thing the dashboard can
            # compare against the registry to know an update is available.
            #
            # RepoDigests[0] is the manifest-list digest, which is what a
            # registry reports for a tag, so the two are directly comparable
            # across architectures. Best effort: a missing digest costs the
            # update badge, and is never a reason to fail a working deploy.
            image_digest = ''
            try:
                _dg = subprocess.run(
                    ['docker', 'image', 'inspect', image_uri, '--format', '{{index .RepoDigests 0}}'],
                    capture_output=True, text=True, timeout=20
                )
                if _dg.returncode == 0:
                    image_digest = _dg.stdout.strip()
            except Exception:
                pass

            # When no port was given, ask the image where it listens.
            #
            # EXPOSE is documentation rather than a binding, but it is the only
            # statement an image makes about itself, and every well-maintained
            # one gets it right: nginx says 80, redis 6379, meilisearch 7700.
            # Reading it here means the common case never has to be typed.
            #
            # Deliberately not a guess when it is absent or ambiguous. A health
            # check aimed at the wrong port fails after the entire budget with
            # nothing explaining why, so an honest error beats a plausible
            # number - that exact failure is why this exists.
            if not app_port and not payload.get('background'):
                _ports = []
                try:
                    _pr = subprocess.run(
                        ['docker', 'image', 'inspect', image_uri, '--format', '{{json .Config.ExposedPorts}}'],
                        capture_output=True, text=True, timeout=20
                    )
                    _declared = json.loads(_pr.stdout.strip() or 'null') or {}
                    _ports = sorted({int(str(k).split('/')[0]) for k in _declared
                                     if str(k).endswith('/tcp')})
                except Exception:
                    _ports = []

                if len(_ports) == 1:
                    app_port = _ports[0]
                    api_post('/agent/deployment-logs', {'deploymentId': app_id,
                        'message': f'This image listens on port {app_port}'})
                elif len(_ports) > 1:
                    raise Exception(
                        'This image declares more than one port ('
                        + ', '.join(str(_p) for _p in _ports)
                        + '). Set the container port on the app and deploy again.'
                    )
                else:
                    raise Exception(
                        'This image does not say which port it listens on. '
                        'Set the container port on the app and deploy again.'
                    )

            # --- SHADOW START ---
            # REPLACING, not PREPARING. PREPARING is phase 1 of the pipeline and
            # has already happened by now, so reusing it here sent the progress
            # stepper backwards to "Getting things ready" after the image had
            # landed - and with no message it fell back to the default copy,
            # "Validating repository and environment", on an app that may have
            # no repository at all. Booting the shadow container is exactly what
            # REPLACING ("Swapping in the new version") already describes.
            try:
                api_post('/agent/deployment-event', {'deploymentId': app_id, 'state': 'REPLACING'})
            except: pass
            shadow_name = f'symplax_app_{app_id}_shadow'
            old_name = f'symplax_app_{app_id}_old'
            main_name = f'symplax_app_{app_id}'
            volumes = payload.get('volumes', [])

            # When none were given, ask the image which paths hold its data.
            #
            # Every other path already knows: the builder reads VOLUME out of a
            # Dockerfile and reports it back, and a marketplace entry declares
            # them by hand. An image the user named had neither, so nothing was
            # mounted and everything it wrote lived inside the container.
            # Vaultwarden says so in its own startup logs -- "No persistent
            # volume!" -- and would lose every stored password on the next
            # deploy.
            #
            # Config.Volumes is the same metadata Config.ExposedPorts came from,
            # read off the image that was just pulled. Unlike the port there is
            # nothing to resolve: an image declaring none genuinely needs none,
            # so there is no ambiguous case and nothing to refuse.
            if not volumes:
                try:
                    _vr = subprocess.run(
                        ['docker', 'image', 'inspect', image_uri, '--format', '{{json .Config.Volumes}}'],
                        capture_output=True, text=True, timeout=20
                    )
                    _declared_vols = json.loads(_vr.stdout.strip() or 'null') or {}
                    volumes = sorted(str(_v) for _v in _declared_vols if str(_v).strip())
                    if volumes:
                        api_post('/agent/deployment-logs', {'deploymentId': app_id,
                            'message': 'Keeping your data safe on ' + ', '.join(volumes)})
                except Exception:
                    volumes = []

            # Clean up any previous failed state just in case
            os.system(f'docker rm -f {shadow_name} 2>/dev/null || true')
            os.system(f'docker rm -f {old_name} 2>/dev/null || true')

            env_args = []
            for k, v in env_vars.items():
                env_args += ['-e', f'{k}={v}']

            vol_args = []
            for vol_path in volumes:
                if vol_path.strip():
                    # Create a unique but stable host volume name for this app and path
                    path_hash = hashlib.md5(vol_path.strip().encode()).hexdigest()[:6]
                    vol_name = f'symplax_vol_{app_id}_{path_hash}'
                    vol_args += ['-v', f'{vol_name}:{vol_path.strip()}']
            
            # --- RELEASE COMMAND (runs before the new version starts; failure aborts) ---
            #
            # Before, not after, the new container is up. Migrations belong to the
            # release, and an app that needs them to start was never able to reach
            # the health check that used to gate this. If it fails nothing of the
            # new version has run: the previous one, if there is one, is untouched.
            if release_command:
                try:
                    api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': 'Running release command before the new version starts...'})
                except: pass
                _rc_ok, _rc_detail = run_release_command(
                    app_id, image_uri, release_command, env_args, vol_args,
                    app_container_memory_mb(payload.get("containerMemoryMb")))
                if not _rc_ok:
                    # Only claim a previous version is live if one actually exists:
                    # on a first deploy there is nothing running, so saying it was
                    # kept would be misleading.
                    _has_prev = subprocess.run(
                        ['docker', 'ps', '-q', '-f', f'name=^{main_name}$'],
                        capture_output=True, text=True
                    ).stdout.strip()
                    _log_tail = 'the new version was not started and the previous version is still live' if _has_prev else 'the new version was not started and no traffic was switched'
                    _evt_tail = 'Previous version is still live.' if _has_prev else 'No traffic was switched.'
                    try:
                        api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': f'Release command failed ({_rc_detail}). Deployment aborted: {_log_tail}.'})
                        api_post('/agent/deployment-event', {'deploymentId': app_id, 'state': 'FAILED', 'message': f'Release command failed. The new version was not started. {_evt_tail}'})
                    except: pass
                    raise Exception(f'Release command {_rc_detail}')

            if payload.get('background'):
                try:
                    api_post('/agent/deployment-event', {'deploymentId': app_id, 'state': 'VERIFYING'})
                except: pass
                _ok, _why, _runtime = deploy_background(
                    app_id, image_uri, env_args, vol_args,
                    app_container_memory_mb(payload.get('containerMemoryMb')),
                    log=lambda m: api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': m}))
                finish_background(app_id, aid, payload, _ok, _why, _runtime, 'deploy',
                                  {'imageDigest': image_digest, 'volumes': volumes})
                return

            try:
                api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': 'Booting shadow container...'})
            except: pass
            run_cmd = ['docker', 'run', '-d',
                       '--name', shadow_name,
                       '--network', 'symplax_net',
                       '--restart', 'unless-stopped',
                       '--memory', f'{app_container_memory_mb(payload.get("containerMemoryMb"))}m'] + env_args + vol_args + [image_uri]
            
            stream_command(run_cmd, app_id)

            # --- VERIFYING (Robust Healthcheck Loop) ---
            try:
                api_post('/agent/deployment-event', {'deploymentId': app_id, 'state': 'VERIFYING'})
            except: pass

            # --- SMART HEALTH RESOLUTION ---
            custom_path = payload.get('healthCheckPath', '/')
            custom_status = payload.get('expectedStatus', 200)
            
            mode = "custom"
            resolved_path = custom_path
            target_status = custom_status

            # A caller that knows the app's real readiness contract says so, and
            # then it is honoured exactly. The auto-detection below is a good
            # guess for an unknown app, but its widest fallback accepts ANY http
            # response as healthy - which passed a Ghost install that was still
            # serving its 503 maintenance page, reporting success on an app
            # nobody could use yet.
            strict_health = bool(payload.get('strictHealthCheck'))

            if not strict_health and custom_path == "/" and custom_status == 200:
                # --- AUTO-DETECT /health WITH RETRY ---
                # Only auto-detect when the user hasn't explicitly set a custom status.
                # If they set a non-200 expected status, respect it and skip auto-detection.
                probe_start = time.time()
                while True:
                    probe_ok, probe_res = check_health(shadow_name, app_port, "/health", 200)
                    if probe_ok:
                        mode = "auto-health"
                        resolved_path = "/health"
                        target_status = 200
                        break

                    status = probe_res.get('httpStatus')
                    if status and 200 <= status < 400:
                        # /health responded with a 2xx/3xx - treat as healthy.
                        # Keep accepting that same range on subsequent checks:
                        # a /health that redirects (e.g. blanket auth
                        # middleware catching every path, including /health)
                        # would never satisfy a hardcoded exact-200 check and
                        # would time out the deploy even though the app is up.
                        mode = "auto-health"
                        resolved_path = "/health"
                        target_status = (200, 399)
                        break
                    elif status:
                        # /health returned an HTTP response (any status) - app IS running.
                        # Accept any HTTP response as healthy: 4xx means no health endpoint,
                        # not that the app is down. Only TCP failure = truly down.
                        mode = "fallback-root"
                        resolved_path = "/"
                        target_status = (1, 599)
                        break

                    # If we haven't reached a decision (TCP fail, etc), wait and retry unless timed out (15s)
                    if time.time() - probe_start > 15:
                        mode = "fallback-root"
                        resolved_path = "/"
                        target_status = (200, 399)
                        break
                    
                    time.sleep(2)
            else:
                pass

            # Configurable, because 60s is not enough for an app that runs its
            # database migrations on first boot: n8n gets through ~48 of them,
            # and was being rolled back while it was still healthy and working.
            max_wait = int(payload.get('healthTimeoutSeconds') or 60)
            start_time = time.time()
            is_healthy = False
            last_reason = "Initiating checks..."
            
            health_results = {
                "attempts": 0,
                "timeToHealthy": None,
                "finalStatus": "failed",
                "failReason": None,
                "checks": []
            }
            consecutive_successes = 0
            target_consecutive = 3

            # Drives the change-based logging in the loop: what was last
            # reported and when, so an unchanging wait stays quiet.
            last_logged_status = None
            last_log_elapsed = -30

            # No path to name when the check is TCP-only, so describe what is
            # actually being waited on rather than printing "at None".
            _health_where = f'at {resolved_path}' if target_status is not None else f'on port {app_port}'
            api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': f'EVENT:VERIFYING:Waiting for app to become healthy {_health_where} (timeout {max_wait}s)...'})

            while time.time() - start_time < max_wait:
                health_results["attempts"] += 1
                # First check if container is even running
                is_running = os.system(f'docker inspect -f "{{{{.State.Running}}}}" {shadow_name} 2>/dev/null | grep true') == 0
                if not is_running:
                    last_reason = "CONTAINER_CRASHED"
                    health_results["failReason"] = last_reason
                    break

                ok, res = check_health(shadow_name, app_port, resolved_path, target_status)
                check_entry = {
                    "timestamp": datetime.datetime.now().isoformat(),
                    "tcp": res['tcp'],
                    "httpStatus": res['httpStatus'],
                    "responseTimeMs": res['responseTimeMs'],
                    "result": res['result'],
                    "error": res['error']
                }
                health_results["checks"].append(check_entry)

                if ok:
                    consecutive_successes += 1
                    if consecutive_successes >= target_consecutive:
                        is_healthy = True
                        health_results["finalStatus"] = "success"
                        health_results["timeToHealthy"] = f"{time.time() - start_time:.1f}s"
                        break
                else:
                    consecutive_successes = 0
                    last_reason = res['error']
                    # Answering HTTP but with the wrong status. Usually terminal:
                    # a 404 or a 401 will not fix itself, so burning the whole
                    # budget only delays a failure that is already decided.
                    #
                    # Except for the statuses that mean "not ready yet", which is
                    # what STARTING_UP_STATUSES holds. Ghost is the case that
                    # proves the distinction - it serves 503 while it finishes
                    # booting its frontend, so this branch killed a healthy
                    # deploy at attempt 3, six seconds into a 300 second budget,
                    # while Ghost's own logs read "Ghost server started in
                    # 2.654s" and "Database is in a ready state".
                    #
                    # It was worse for being random. A fresh install flapped TCP
                    # for three minutes while the container restarted, and the
                    # run ended the first time a probe happened to land while it
                    # was up and still returning 503: the same app failing at
                    # attempt 3 or attempt 71 depending purely on timing.
                    #
                    # Those statuses now wait for the boot budget, which is the
                    # number that is meant to decide this. Everything else still
                    # exits early.
                    if (res['tcp'] == 'ok' and res['httpStatus']
                            and res['httpStatus'] not in STARTING_UP_STATUSES
                            and health_results["attempts"] >= 3):
                        last_reason = f"HTTP_{res['httpStatus']}"
                        health_results["failReason"] = last_reason
                        break

                # Update server with current state and attempt
                try:
                    final_target_status = target_status if not isinstance(target_status, tuple) else 200
                    api_post('/agent/deployment-event', {
                        'deploymentId': app_id,
                        'state': 'VERIFYING',
                        'attempt': health_results["attempts"],
                        'consecutive': consecutive_successes,
                        'healthCheck': {
                            **health_results,
                            "mode": mode,
                            "resolvedPath": resolved_path,
                            "expectedStatus": final_target_status,
                            "lastResult": check_entry
                        }
                    })
                except: pass

                # Log when the situation CHANGES, not every third attempt.
                #
                # Every 3 attempts meant a line roughly every 7 seconds, so a
                # Metabase install printed twenty and nineteen said the same
                # thing. The information in that wall was three facts: nothing is
                # listening yet, now it answers but with a 503, then it passed.
                # The rest was filler that made a normal boot look like something
                # going wrong.
                #
                # A change is a new HTTP status, or the shift from silence to
                # answering. The 30s heartbeat exists so a genuinely long wait
                # does not look frozen - without it, two minutes of unchanging
                # 503s would print nothing at all.
                http_status = check_entry.get('httpStatus') or 'no response'
                elapsed = int(time.time() - start_time)
                state_key = ('tcp-ok' if ok else 'tcp-wait') if target_status is None else http_status
                if state_key != last_logged_status or elapsed - last_log_elapsed >= 30:
                    last_logged_status = state_key
                    last_log_elapsed = elapsed
                    if target_status is None:
                        # TCP-only: there is no HTTP status to report, so the
                        # httpStatus-driven wording below would say "waiting for
                        # the app to start listening" even while the check was
                        # passing, making a successful deploy read like a stuck
                        # one right up until it swapped.
                        msg = (
                            f'App is listening on port {app_port}, confirming before switching over... ({elapsed}s)'
                            if ok
                            else f'Waiting for the app to listen on port {app_port}... ({elapsed}s)'
                        )
                    elif http_status == 'no response':
                        msg = f'Waiting for the app to start listening... ({elapsed}s)'
                    elif ok:
                        # Already the status we wanted, so it IS ready - this is
                        # the run of consecutive passes before the swap. Saying
                        # "waiting for it to be ready" here read as though a 200
                        # were somehow not good enough.
                        msg = f'App is responding correctly, confirming before switching over... ({elapsed}s)'
                    else:
                        msg = f'App is responding with HTTP {http_status}, waiting for it to be ready... ({elapsed}s)'
                    try:
                        api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': msg})
                    except: pass

                time.sleep(2)

            # --- HOST-AUTHORIZATION VERIFICATION ---
            # Real traffic arrives with the app's domain as the Host header (nginx forwards
            # it). Some frameworks accept the container-IP probe but reject the domain
            # (Django ALLOWED_HOSTS / Sinatra host_authorization / Rails config.hosts) - so
            # the app passes health yet 400/403s every visitor. Re-probe once with the domain
            # Host and fail ONLY if it's rejected while the normal probe was fine (differential
            # - so we never flag an app that legitimately 4xx's on all hosts).
            if is_healthy and domain:
                _prev_status = res.get('httpStatus') if isinstance(res, dict) else None
                _dh_ok, _dh_res = check_health(shadow_name, app_port, resolved_path, target_status, host=domain)
                _dh_status = _dh_res.get('httpStatus')
                if _dh_status in (400, 403) and _prev_status not in (400, 403):
                    is_healthy = False
                    last_reason = f"HOST_REJECTED_{_dh_status}"
                    health_results["finalStatus"] = "failed"
                    health_results["failReason"] = last_reason
                    try:
                        api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': f'App rejected its own domain "{domain}" with HTTP {_dh_status} before going live — real visitors would be blocked. Add the host to your app allow-list (Django ALLOWED_HOSTS / Sinatra host_authorization / Rails config.hosts).'})
                    except: pass

            if not is_healthy:
                health_results["failReason"] = last_reason
                # Capture structured runtime logs before tearing down the container
                _log_result = subprocess.run(['docker', 'logs', '--tail', '50', shadow_name], capture_output=True, text=True)
                _runtime_logs = []
                for _line in _log_result.stdout.splitlines():
                    if _line.strip(): _runtime_logs.append({'msg': _line, 'src': 'stdout'})
                for _line in _log_result.stderr.splitlines():
                    if _line.strip(): _runtime_logs.append({'msg': _line, 'src': 'stderr'})
                _runtime_logs = _runtime_logs[-100:]

                # Detect Alpine/musl vs glibc mismatch and surface a specific fix
                _all_log_text = _log_result.stdout + _log_result.stderr
                if 'Error loading shared library libstdc++' in _all_log_text or \
                   'Error loading shared library libgcc_s' in _all_log_text or \
                   ('Error relocating' in _all_log_text and 'symbol not found' in _all_log_text):
                    _hint = (
                        'Library mismatch detected: your image uses Alpine (musl libc) '
                        'but the runtime needs glibc. '
                        'Fix: change your Dockerfile base image from e.g. node:20-alpine to node:20-slim, '
                        'python:3.12-alpine to python:3.12-slim, etc.'
                    )
                    try:
                        api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': _hint})
                    except: pass

                try:
                    api_post('/agent/deployment-event', {
                        'deploymentId': app_id,
                        'state': 'FAILED',
                        'failedPhase': 'VERIFYING',
                        'message': f'Healthcheck failed: {last_reason}',
                        'healthCheck': {
                            **health_results,
                            "lastResult": check_entry if 'check_entry' in locals() else None
                        },
                        'runtimeLogs': _runtime_logs
                    })
                except: pass

                os.system(f'docker stop {shadow_name} 2>/dev/null || true')
                os.system(f'docker rm -f {shadow_name} 2>/dev/null || true')
                raise Exception(f'Shadow container healthcheck failed: {last_reason}')

            # --- ATOMIC SWAP ---
            try:
                api_post('/agent/deployment-event', {'deploymentId': app_id, 'state': 'ROUTING'})
            except: pass
            try:
                api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': 'Healthcheck passed. Performing atomic swap...'})
            except: pass
            
            # 1. Rename old out of the way (might not exist on first deploy)
            old_exists = os.system(f'docker inspect {main_name} >/dev/null 2>&1') == 0
            if old_exists:
                res = os.system(f'docker rename {main_name} {old_name}')
                if res != 0:
                    api_post('/agent/deployment-event', {'deploymentId': app_id, 'state': 'FAILED', 'message': 'Failed to rename old container. Deploy aborted.'})
                    os.system(f'docker rm -f {shadow_name} 2>/dev/null || true')
                    raise Exception('Failed to rename old container.')

            # 2. Rename shadow to canonical name
            res = os.system(f'docker rename {shadow_name} {main_name}')
            if res != 0:
                api_post('/agent/deployment-event', {'deploymentId': app_id, 'state': 'FAILED', 'message': 'Failed to rename shadow container to canonical name. Rolling back...'})
                # Rollback
                if old_exists:
                    os.system(f'docker rename {old_name} {main_name}')
                os.system(f'docker rm -f {shadow_name} 2>/dev/null || true')
                raise Exception('Atomic swap failed at shadow rename.')

            # 3. POST-SWAP SPOT CHECK
            # Old container is still alive (renamed to old_name) as a safety net.
            # We probe the now-live main container before committing. If it crashes
            # immediately (e.g. a container that was flaky but passed the pre-swap
            # gate by luck), we can still restore the previous version.
            post_swap_ok = False
            try:
                api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': 'Performing post-swap health verification...'})
            except: pass
            # Was a flat 3 attempts 2s apart, so about 6 seconds - thinner than
            # any real boot. Scaled off the same budget as the pre-swap wait, and
            # still capped so a wedged container cannot hold the deploy open.
            post_swap_attempts = max(3, min(30, max_wait // 10))
            for attempt in range(post_swap_attempts):
                time.sleep(2)
                ok, res = check_health(main_name, app_port, resolved_path, target_status)
                if ok:
                    post_swap_ok = True
                    break
                try:
                    api_post('/agent/deployment-logs', {
                        'deploymentId': app_id,
                        'message': f'Post-swap check {attempt + 1}/{post_swap_attempts} failed ({res["error"]}). Container may be unstable.'
                    })
                except: pass

            if not post_swap_ok:
                # Emergency rollback: swap new container back out, restore old
                _psl = subprocess.run(['docker', 'logs', '--tail', '50', main_name], capture_output=True, text=True)
                _post_logs = []
                for _line in _psl.stdout.splitlines():
                    if _line.strip(): _post_logs.append({'msg': _line, 'src': 'stdout'})
                for _line in _psl.stderr.splitlines():
                    if _line.strip(): _post_logs.append({'msg': _line, 'src': 'stderr'})
                _post_logs = _post_logs[-100:]
                try:
                    api_post('/agent/deployment-event', {
                        'deploymentId': app_id,
                        'state': 'FAILED',
                        'message': 'Container crashed immediately after swap. Emergency rollback in progress.',
                        'runtimeLogs': _post_logs
                    })
                except: pass
                os.system(f'docker rename {main_name} {shadow_name} 2>/dev/null || true')
                if old_exists:
                    os.system(f'docker rename {old_name} {main_name} 2>/dev/null || true')
                    os.system(f'docker start {main_name} 2>/dev/null || true')
                    try:
                        api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': 'Previous version restored successfully.'})
                    except: pass
                os.system(f'docker rm -f {shadow_name} 2>/dev/null || true')
                raise Exception('Post-swap health check failed. Previous version restored.')

            # 4. Cleanup old (deferred until post-swap check confirms new container is stable)
            if old_exists:
                try:
                    api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': 'All good — tidying up the old container'})
                except: pass
                os.system(f'docker stop {old_name} 2>/dev/null || true')
                os.system(f'docker rm -f {old_name} 2>/dev/null || true')

            # 5. First-time Nginx setup (if needed)
            if domain:
                # Resolve the active container's bridge IP for Nginx
                container_ip = container_address(main_name) or '127.0.0.1'

                conf_path = f'/etc/nginx/sites-enabled/app_{app_id}.conf'
                if not os.path.exists(conf_path):
                    api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': f'Generating initial Nginx config for {domain}...'})
                    os.system(f"grep -rl 'server_name {domain};' /etc/nginx/sites-enabled/ 2>/dev/null | xargs -r rm -f")
                    os.system(f"grep -rl 'server_name {domain};' /etc/nginx/sites-available/ 2>/dev/null | xargs -r rm -f")

                    write_app_nginx(conf_path, app_domains, container_ip, app_port, payload.get('redirects'))
                else:
                    api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': f'Updating existing Nginx config for {domain} on port {app_port} ({container_ip})...'})
                    write_app_nginx(conf_path, app_domains, container_ip, app_port, payload.get('redirects'))

            # --- SUCCESS ---
            try:
                _sl = subprocess.run(['docker', 'logs', '--tail', '20', main_name], capture_output=True, text=True)
                _success_logs = [{'msg': l, 'src': 'stdout'} for l in _sl.stdout.splitlines() if l.strip()][-20:]
            except:
                _success_logs = []
            try:
                api_post('/agent/deployment-event', {'deploymentId': app_id, 'state': 'SUCCESS', 'runtimeLogs': _success_logs})
            except: pass
            
            # Final Cleanup: Remove dangling images to save disk space
            try:
                api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': 'EVENT:CLEANUP:Pruning unused Docker images...'})
            except: pass
            report_workers(app_id, payload.get('workers'))
            prune_images_quietly()

            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid,
                'status': 'completed', 'result': {
                    'message': f'App {app_id} deployed successfully',
                    'imageDigest': image_digest,
                    # So the row reflects what was actually used, whether given
                    # or read off the image.
                    'appPort': app_port,
                    'volumes': volumes,
                }
            })

        elif atype == 'app_rollback':
            app_id = payload.get('appId')
            image_uri = payload.get('imageUri')
            env_vars = payload.get('envVars', {})
            domain = payload.get('domain', '')
            # Was never set in this branch, so every rollback of an app with a
            # domain (all of them) crashed at the nginx step after the swap.
            app_domains = payload.get('domains') or ([domain] if domain else [])
            app_port = payload.get('appPort', 3000)

            if not app_id or not image_uri:
                raise Exception('appId and imageUri are required for app_rollback')
            if image_uri.startswith('symplax-local/') and subprocess.run(['docker', 'image', 'inspect', image_uri], capture_output=True).returncode != 0:
                raise Exception('That version was built on this server and is no longer here (the server keeps the last 3). Deploy it again from its commit instead.')

            # --- SHADOW START ---
            # REPLACING for the same reason as app_pull_deploy above.
            api_post('/agent/deployment-event', {'deploymentId': app_id, 'state': 'REPLACING'})
            shadow_name = f'symplax_app_{app_id}_shadow'
            old_name = f'symplax_app_{app_id}_old'
            main_name = f'symplax_app_{app_id}'
            volumes = payload.get('volumes', [])
            
            os.system(f'docker rm -f {shadow_name} 2>/dev/null || true')
            os.system(f'docker rm -f {old_name} 2>/dev/null || true')

            env_args = []
            for k, v in env_vars.items():
                env_args += ['-e', f'{k}={v}']

            vol_args = []
            for vol_path in volumes:
                if vol_path.strip():
                    path_hash = hashlib.md5(vol_path.strip().encode()).hexdigest()[:6]
                    vol_name = f'symplax_vol_{app_id}_{path_hash}'
                    vol_args += ['-v', f'{vol_name}:{vol_path.strip()}']
            
            if payload.get('background'):
                api_post('/agent/deployment-event', {'deploymentId': app_id, 'state': 'VERIFYING'})
                _ok, _why, _runtime = deploy_background(
                    app_id, image_uri, env_args, vol_args,
                    app_container_memory_mb(payload.get('containerMemoryMb')),
                    log=lambda m: api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': m}))
                finish_background(app_id, aid, payload, _ok, _why, _runtime, 'rollback')
                return

            api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': f'Booting rollback shadow container with image: {image_uri} ...'})
            run_cmd = ['docker', 'run', '-d',
                       '--name', shadow_name,
                       '--network', 'symplax_net',
                       '--restart', 'unless-stopped',
                       '--memory', f'{app_container_memory_mb(payload.get("containerMemoryMb"))}m'] + env_args + vol_args + [image_uri]
            
            stream_command(run_cmd, app_id)

            # --- VERIFYING (Robust Healthcheck Loop) ---
            api_post('/agent/deployment-event', {'deploymentId': app_id, 'state': 'VERIFYING'})
            
            # --- SMART HEALTH RESOLUTION ---
            custom_path = payload.get('healthCheckPath', '/')
            custom_status = payload.get('expectedStatus', 200)
            
            mode = "custom"
            resolved_path = custom_path
            target_status = custom_status

            if custom_path == "/":

                probe_ok, probe_res = check_health(shadow_name, app_port, "/health", 200)
                if probe_ok:
                    mode = "auto-health"
                    resolved_path = "/health"
                    target_status = 200
                    api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': 'EVENT:VERIFYING:Detected /health endpoint — using it for verification'})
                else:
                    mode = "fallback-root"
                    resolved_path = "/"
                    target_status = (200, 399)
                    api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': 'EVENT:VERIFYING:No health endpoint detected — using / (accepting 2xx/3xx)'})
            else:
                api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': f'EVENT:VERIFYING:Using custom health check: {resolved_path}'})

            max_wait = 60
            start_time = time.time()
            is_healthy = False
            last_reason = "Initiating rollback checks..."
            
            health_results = {
                "attempts": 0,
                "timeToHealthy": None,
                "finalStatus": "failed",
                "failReason": None,
                "checks": []
            }
            consecutive_successes = 0
            target_consecutive = 3

            # No path to name when the check is TCP-only, so describe what is
            # actually being waited on rather than printing "at None".
            _health_where = f'at {resolved_path}' if target_status is not None else f'on port {app_port}'
            api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': f'EVENT:VERIFYING:Waiting for rollback app to become healthy {_health_where} (timeout {max_wait}s)...'})

            while time.time() - start_time < max_wait:
                health_results["attempts"] += 1
                is_running = os.system(f'docker inspect -f "{{{{.State.Running}}}}" {shadow_name} 2>/dev/null | grep true') == 0
                if not is_running:
                    last_reason = "ROLLBACK_CONTAINER_CRASHED"
                    health_results["failReason"] = last_reason
                    break

                ok, res = check_health(shadow_name, app_port, resolved_path, target_status)
                check_entry = {
                    "timestamp": datetime.datetime.now().isoformat(),
                    "tcp": res['tcp'],
                    "httpStatus": res['httpStatus'],
                    "responseTimeMs": res['responseTimeMs'],
                    "result": res['result'],
                    "error": res['error']
                }
                health_results["checks"].append(check_entry)

                if ok:
                    consecutive_successes += 1
                    if consecutive_successes >= target_consecutive:
                        is_healthy = True
                        health_results["finalStatus"] = "success"
                        health_results["timeToHealthy"] = f"{time.time() - start_time:.1f}s"
                        break
                else:
                    consecutive_successes = 0
                    last_reason = res['error']

                try:
                    final_target_status = target_status if not isinstance(target_status, tuple) else 200
                    api_post('/agent/deployment-event', {
                        'deploymentId': app_id,
                        'state': 'VERIFYING',
                        'attempt': health_results["attempts"],
                        'consecutive': consecutive_successes,
                        'healthCheck': {
                            **health_results,
                            "mode": mode,
                            "resolvedPath": resolved_path,
                            "expectedStatus": final_target_status
                        }
                    })
                except: pass

                # Keepalive log every 3 attempts
                if health_results["attempts"] % 3 == 0:
                    elapsed = int(time.time() - start_time)
                    http_status = check_entry.get('httpStatus') or 'no response'
                    try:
                        api_post('/agent/deployment-logs', {
                            'deploymentId': app_id,
                            'message': f'Still waiting for rollback app to become healthy... ({elapsed}s elapsed, last status: {http_status})'
                        })
                    except: pass

                time.sleep(2)

            if not is_healthy:
                health_results["failReason"] = last_reason
                try:
                    api_post('/agent/deployment-event', {
                        'deploymentId': app_id,
                        'state': 'FAILED',
                        'message': f'Rollback healthcheck failed: {last_reason}',
                        'healthCheck': health_results
                    })
                except: pass
                logs = subprocess.run(['docker', 'logs', '--tail', '50', shadow_name], capture_output=True, text=True).stdout
                api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': f'ROLLBACK SHADOW LOGS:\\n{logs}'})
                
                os.system(f'docker stop {shadow_name} 2>/dev/null || true')
                os.system(f'docker rm -f {shadow_name} 2>/dev/null || true')
                raise Exception(f'Rollback healthcheck failed: {last_reason}')

            # --- ATOMIC SWAP ---
            api_post('/agent/deployment-event', {'deploymentId': app_id, 'state': 'ROUTING'})
            api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': 'Rollback healthcheck passed. Swapping identity...'})
            
            old_exists = os.system(f'docker inspect {main_name} >/dev/null 2>&1') == 0
            if old_exists:
                res = os.system(f'docker rename {main_name} {old_name}')
                if res != 0:
                    api_post('/agent/deployment-event', {'deploymentId': app_id, 'state': 'FAILED', 'message': 'Failed to rename active container. Rollback aborted.'})
                    os.system(f'docker rm -f {shadow_name} 2>/dev/null || true')
                    raise Exception('Failed to rename active container.')

            res = os.system(f'docker rename {shadow_name} {main_name}')
            if res != 0:
                api_post('/agent/deployment-event', {'deploymentId': app_id, 'state': 'FAILED', 'message': 'Failed to swap rollback container. Restoring active container...'})
                if old_exists:
                    os.system(f'docker rename {old_name} {main_name}')
                os.system(f'docker rm -f {shadow_name} 2>/dev/null || true')
                raise Exception('Atomic swap failed for rollback shadow.')

            if old_exists:
                api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': 'Cleaning up old active container...'})
                os.system(f'docker stop {old_name} 2>/dev/null || true')
                os.system(f'docker rm -f {old_name} 2>/dev/null || true')

            # First-time Nginx setup (should typically exist on rollback, but just in case)
            if domain:
                container_ip = container_address(main_name) or '127.0.0.1'

                conf_path = f'/etc/nginx/sites-enabled/app_{app_id}.conf'
                nginx_reload_ok = True
                if not os.path.exists(conf_path):
                    api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': 'Generating missing Nginx config...'})
                    os.system(f"grep -rl 'server_name {domain};' /etc/nginx/sites-enabled/ 2>/dev/null | xargs -r rm -f")
                    os.system(f"grep -rl 'server_name {domain};' /etc/nginx/sites-available/ 2>/dev/null | xargs -r rm -f")

                    write_app_nginx(conf_path, app_domains, container_ip, app_port, payload.get('redirects'))
                    nginx_reload_ok = os.system('nginx -t') == 0
                else:
                    api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': f'Updating existing Nginx config for {domain} ({container_ip})...'})
                    write_app_nginx(conf_path, app_domains, container_ip, app_port, payload.get('redirects'))
                    nginx_reload_ok = os.system('nginx -t') == 0

                if not nginx_reload_ok:
                    api_post('/agent/deployment-event', {'deploymentId': app_id, 'state': 'FAILED', 'message': 'Rollback swapped the container but Nginx failed to reload — routing may be stale.'})
                    raise Exception('Nginx reload failed after rollback swap')

            # --- POST-SWAP VERIFICATION ---
            # The swap itself (docker rename) doesn't restart the container, but
            # confirm it's still actually serving before declaring success -
            # cheap insurance against a container that dies immediately after rename.
            post_swap_ok, post_swap_res = check_health(main_name, app_port, resolved_path, target_status)
            if not post_swap_ok:
                api_post('/agent/deployment-event', {'deploymentId': app_id, 'state': 'FAILED', 'message': f'Rollback container failed post-swap verification: {post_swap_res.get("error")}'})
                raise Exception(f'Post-swap health check failed: {post_swap_res.get("error")}')

            api_post('/agent/deployment-event', {'deploymentId': app_id, 'state': 'SUCCESS'})
            report_workers(app_id, payload.get('workers'))
            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid,
                'status': 'completed', 'result': {'message': f'Rollback to {image_uri} completed successfully'}
            })

        elif atype == 'app_update_domain':
            app_id   = payload.get('appId')
            domain   = payload.get('domain')
            # Every name this app should answer to. Older API versions send
            # only a single domain, so fall back to it rather than losing config.
            app_domains = payload.get('domains') or ([domain] if domain else [])
            app_port = payload.get('appPort', 3000)

            if not app_id or not domain:
                raise Exception('appId and domain are required for app_update_domain')

            main_name = f'symplax_app_{app_id}'

            api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': f'EVENT:ROUTING:Applying domain {domain} to running container...'})

            # Resolve container IP
            container_ip = container_address(main_name) or '127.0.0.1'

            # Remove any existing nginx conf for this app (old domain)
            for conf_name in [f'app_{app_id}', main_name]:
                old_path = f'/etc/nginx/sites-enabled/{conf_name}.conf'
                if os.path.exists(old_path):
                    os.remove(old_path)

            # Remove any conf that was referencing this domain (just in case)
            os.system(f"find /etc/nginx/sites-enabled/ -name '*.conf' -exec grep -l 'server_name {domain}' {{}} \\; | xargs -r rm -f || true")

            # Write fresh nginx config for every name this app answers to.
            #
            # This built its own single-domain config inline and ignored
            # write_app_nginx entirely, which is how a custom domain still
            # erased the free subdomain after the rest of the codebase had
            # been fixed: both deploy paths were updated, this one was not.
            # A live app ended up with a certificate issued for a subdomain
            # nginx no longer served, so certbot could not install it and the
            # server had no 443 listener at all.
            conf_path = f'/etc/nginx/sites-enabled/app_{app_id}.conf'
            write_app_nginx(conf_path, app_domains, container_ip, app_port, payload.get('redirects'))

            api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': f'EVENT:SUCCESS:Domain {domain} is now live on http://{domain}'})
            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid,
                'status': 'completed', 'result': {'message': f'Domain {domain} applied successfully'}
            })

        elif atype == 'workers_sync':
            app_id = payload.get('appId')
            if not app_id:
                raise Exception('appId is required')
            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid,
                'status': 'completed', 'result': {'workers': sync_workers(app_id, payload.get('workers') or [])}
            })

        elif atype == 'workers_status':
            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid,
                'status': 'completed', 'result': {'workers': worker_states(payload.get('appId'), payload.get('workers') or [])}
            })

        elif atype == 'worker_restart':
            app_id = payload.get('appId')
            worker = payload.get('worker') or {}
            import re as _re
            if not _re.match('^[a-z0-9]+$', str(worker.get('id') or '')):
                raise Exception('A worker id is required')
            r = subprocess.run(['docker', 'restart', _worker_name(app_id, worker.get('id'))], capture_output=True, text=True, timeout=90)
            if r.returncode != 0:
                raise Exception('Could not restart the worker: ' + (r.stderr or '').strip()[-300:])
            time.sleep(5)
            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid,
                'status': 'completed', 'result': {'workers': worker_states(app_id, [worker])}
            })

        elif atype == 'app_restart':
            app_id = payload.get('appId')
            if not app_id:
                raise Exception('appId is required for app_restart')
            container_name = payload.get('containerName', f'symplax_app_{app_id}')
            check = subprocess.run(['docker', 'inspect', container_name], capture_output=True)
            if check.returncode != 0:
                alt = f'app_{app_id}'
                check2 = subprocess.run(['docker', 'inspect', alt], capture_output=True)
                if check2.returncode == 0:
                    container_name = alt
                else:
                    raise Exception(f'Container not found: tried {container_name} and {alt}')
            result = subprocess.run(
                ['docker', 'restart', container_name],
                capture_output=True, text=True, timeout=60
            )
            if result.returncode != 0:
                raise Exception(f'docker restart failed: {result.stderr.strip()}')
            # Its workers too: restarting an app is how people clear a stuck state.
            _wl = subprocess.run(['docker', 'ps', '-a', '--filter', 'label=symplax.app=' + str(app_id), '--format', '{{.Names}}'], capture_output=True, text=True, timeout=30)
            for _wn in _wl.stdout.split():
                if _wn.startswith('symplax_worker_'):
                    subprocess.run(['docker', 'restart', _wn], capture_output=True, timeout=60)
            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid,
                'status': 'completed', 'result': {'message': f'Container {container_name} restarted'}
            })

        elif atype == 'app_remove':

            app_id = payload.get('appId')
            if not app_id:
                raise Exception('appId is required for app_remove')
            
            # Use explicit containerName if provided (for adopted containers), else default
            container_name = payload.get('containerName', f'symplax_app_{app_id}')
            
            # --- 0. Cancel any active deployment/action for this app ---
            with PROCESS_LOCK:
                if app_id in ACTIVE_PROCESSES:
                    proc = ACTIVE_PROCESSES[app_id]
                    try:
                        api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': '--- Termination Request Received: Killing active processes ---'})
                        proc.terminate() # SIGTERM
                        # Give it a tiny moment to die, or just kill it
                        time.sleep(0.5)
                        if proc.poll() is None:
                            proc.kill() # SIGKILL
                    except: pass
            
            # 1. Stop and Remove Container
            #
            # -t 3, not the default 10. docker stop sends SIGTERM and waits the
            # full grace period before SIGKILL, and a Node app that does not
            # handle SIGTERM uses all of it, which is why removing an app took
            # ten seconds while removing a database was instant: Postgres and
            # Redis exit on the signal straight away.
            #
            # Three seconds is enough for anything that does listen, and the
            # container is being destroyed either way, so there is nothing to
            # flush that a longer wait would protect.
            os.system(f'docker stop -t 3 {container_name} || true')
            os.system(f'docker rm -f {container_name} || true')
            remove_workers(app_id)
            
            # 2. Remove Nginx Config (try both naming patterns), and the
            #    www redirect with its certificate.
            for alias in alias_names(app_id):
                os.system(f'certbot delete --cert-name {alias} --non-interactive || true')
            write_alias_redirects(app_id, [])
            for conf_name in [f'app_{app_id}', container_name]:
                conf_path = f'/etc/nginx/sites-enabled/{conf_name}.conf'
                if os.path.exists(conf_path):
                    os.remove(conf_path)
            os.system('nginx -t && nginx -s reload || true')
            
            # 3. Cleanup files
            api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': 'EVENT:CLEANUP:Removing application files...'})
            os.system(f'rm -rf /var/www/apps/{app_id} || true')

            # 4. Remove SSL Certificates + Nginx SSL config blocks
            domain = payload.get('domain')
            if domain:
                api_post('/agent/deployment-logs', {'deploymentId': app_id, 'message': f'EVENT:CLEANUP:Removing SSL certificates and config for {domain}'})
                
                # Also try to remove the SSL-specific nginx conf that certbot --nginx creates
                # certbot --nginx writes to a separate file like /etc/nginx/sites-enabled/app_<id>.conf
                # but it ALSO writes a redirect conf - remove any remnant ssl conf files for this domain
                os.system(f"find /etc/nginx/sites-enabled/ -name '*.conf' -exec grep -l 'server_name {domain}' {{}} \\; | xargs -r rm -f || true")
                os.system(f"find /etc/nginx/sites-available/ -name '*.conf' -exec grep -l 'server_name {domain}' {{}} \\; | xargs -r rm -f || true")
                # Also check /etc/nginx/conf.d/ which certbot sometimes uses
                os.system(f"find /etc/nginx/conf.d/ -name '*.conf' -exec grep -l 'server_name {domain}' {{}} \\; | xargs -r rm -f || true")
                os.system('nginx -t && nginx -s reload || true')
                

                os.system(f'certbot delete --cert-name {domain} --non-interactive || true')

            # 5. Global Cleanup
            prune_images_quietly()

            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid,
                'status': 'completed', 'result': {'message': f'Container {container_name} and SSL for {domain} removed'}
            })

        elif atype == 'enable_ssl':
            domain = payload.get('domain')
            app_id = payload.get('appId')
            email  = payload.get('email', 'admin@' + domain)
            if not domain:
                raise Exception('Domain is required for SSL')

            # The www redirect is written here too, not only on a deploy. An
            # agent updated to 2.1.52 had no redirect file until the app next
            # deployed, the sweep asked for the www certificate before that,
            # and certbot installed it on nginx's default site: a customer's
            # www showed "Welcome to nginx!".
            if app_id and payload.get('redirects') is not None:
                write_alias_redirects(app_id, payload.get('redirects'))
                os.system('nginx -t && nginx -s reload')

            # Never let certbot pick a block. With no site answering to this
            # name, certbot --nginx grafts it onto whichever block it chooses,
            # usually the default one.
            if domain not in nginx_server_names():
                raise Exception(f'No site on this server answers to {domain} yet, so no certificate was requested.')

            # --- Nginx Pre-flight Check (Surgical Sanitization) ---
            try:
                # Check if nginx -t fails
                inspect = subprocess.run(['nginx', '-t'], capture_output=True, text=True)
                if inspect.returncode != 0:
                    api_post('/agent/deployment-logs', {
                        'deploymentId': app_id or aid, 
                        'message': f'Warning: Nginx configuration is broken. Cleaning up broken SSL state for {domain}...'
                    })
                    
                    conf_path = f'/etc/nginx/sites-enabled/app_{app_id}.conf'
                    if os.path.exists(conf_path):
                        with open(conf_path, 'r') as f:
                            lines = f.readlines()
                        
                        new_lines = []
                        for line in lines:
                            stripped = line.strip()
                            if any(x in stripped for x in ['ssl_certificate', 'ssl_certificate_key', 'listen 443', 'ssl on', 'ssl_protocols']) and not stripped.startswith('#'):
                                new_lines.append(f"    # {line.lstrip()}")
                            else:
                                new_lines.append(line)
                        
                        with open(conf_path, 'w') as f:
                            f.writelines(new_lines)
                        
                        subprocess.run(['nginx', '-s', 'reload'])
            except Exception as e:
                print(f"[SSL] Sanitization failed: {e}")

            api_post('/agent/deployment-logs', {'deploymentId': app_id or aid, 'message': f'EVENT:SSL:Requesting certificate for {domain}'})
            # --redirect: once a name has its certificate, http:// sends people to
            # https://. Without it certbot (non-interactive) left plain HTTP serving
            # the site too, and a browser that came in on http:// stayed there,
            # "Not Secure". symplax.app names never showed it, Cloudflare redirects
            # those; a custom domain or a self-hosted sslip.io name did.
            cmd = ['certbot', '--nginx', '-d', domain, '--non-interactive', '--agree-tos', '--redirect', '-m', email]
            
            ssl_success = False
            try:
                # Use stream_command for live output to the dashboard terminal
                run_certbot_in_turn(lambda: stream_command(cmd, app_id or aid), app_id or aid)
                ssl_success = True
            except Exception as e:
                # Check if the certificate was actually issued despite a return code error
                cert_path = f'/etc/letsencrypt/live/{domain}/fullchain.pem'
                if os.path.exists(cert_path):
                    api_post('/agent/deployment-logs', {
                        'deploymentId': app_id or aid, 
                        'message': 'Warning: Certbot returned an error, but certificate exists. Success.'
                    })
                    ssl_success = True
                else:
                    api_post('/agent/deployment-logs', {'deploymentId': app_id or aid, 'message': f'EVENT:SSL:Failed - {str(e)[:200]}'})
                    raise e
            
            if ssl_success:
                # Get certificate expiry date
                expiry_date = None
                try:
                    cert_result = subprocess.run(['certbot', 'certificates', '-d', domain], capture_output=True, text=True, timeout=30)
                    for line in cert_result.stdout.split('\\n'):
                        if 'Expiry Date:' in line:
                            date_part = line.split('Expiry Date:')[1].strip().split(' ')[0]
                            expiry_date = date_part
                            break
                except:
                    pass
                
                api_post('/agent/deployment-logs', {'deploymentId': app_id or aid, 'message': f'EVENT:SSL:Certificate installed successfully'})
                
                api_post('/agent/action-result', {
                    'serverId': SERVER_ID, 'actionId': aid,
                    'status': 'completed', 
                    'result': {
                        'message': f'SSL enabled for {domain}', 
                        'sslEnabled': True, 
                        'expiryDate': expiry_date, 
                        'appId': app_id
                    }
                })

        elif atype == 'shell_exec':
            cmd = payload.get('command')
            if not cmd:
                raise Exception('No command provided')
            
            result = subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=60)
            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid,
                'status': 'completed', 'result': {
                    'stdout': result.stdout,
                    'stderr': result.stderr,
                    'exitCode': result.returncode
                }
            })

        elif atype == 'app_backup':
            deployment_id = payload.get('deploymentId')
            backup_id     = payload.get('backupId')
            upload_url    = payload.get('uploadUrl')
            app_name      = payload.get('name', 'app')

            if not deployment_id or not upload_url:
                raise Exception('deploymentId and uploadUrl are required')

            api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': f'EVENT:BACKUP:Detecting data volumes for {app_name}'})
            
            container_name = f'symplax_app_{deployment_id}'
            zip_name = f'/tmp/backup_{backup_id}.tar.gz'
            staging_dir = f'/tmp/backup_staging_{backup_id}'
            
            try:
                # 0. Check if container exists
                insp = subprocess.run(['docker', 'inspect', container_name], capture_output=True, text=True, timeout=10)
                if insp.returncode != 0:
                    api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': 'EVENT:BACKUP:No container found. Skipping backup.'})
                    api_post('/agent/action-result', {
                        'serverId': SERVER_ID, 'actionId': aid,
                        'status': 'failed', 'result': {'message': 'Skipped (no container)', 'size': 0}
                    })
                    return

                data = json.loads(insp.stdout)[0]
                mounts = data.get('Mounts', [])

                # Filter to meaningful mounts (volumes + bind mounts, skip tmpfs)
                backup_targets = []
                for m in mounts:
                    mtype = m.get('Type', '')
                    dest = m.get('Destination', '')
                    src = m.get('Source', '')
                    # Skip tmpfs mounts and Docker internal paths
                    if mtype == 'tmpfs':
                        continue
                    if '/proc' in dest or '/sys' in dest or '/dev' in dest:
                        continue
                    backup_targets.append({
                        'type': mtype,
                        'source': src,
                        'destination': dest,
                        'name': m.get('Name', os.path.basename(dest))
                    })

                os.makedirs(staging_dir, exist_ok=True)

                if not backup_targets:
                    # No volumes found , fall back to backing up /app data directory
                    api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': 'EVENT:BACKUP:No volumes found. Backing up application data directory.'})
                    os.system(f'docker cp {container_name}:/app {staging_dir}/ 2>/dev/null || true')
                else:
                    api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': f'EVENT:BACKUP:Found {len(backup_targets)} data volume(s) to back up'})
                    
                    for i, target in enumerate(backup_targets):
                        target_name = target['name'] or f'volume_{i}'
                        safe_name = target_name.replace('/', '_').replace(' ', '_')
                        dest_path = target['destination']
                        
                        api_post('/agent/deployment-logs', {
                            'deploymentId': deployment_id,
                            'message': f'EVENT:BACKUP:Copying volume: {dest_path}'
                        })
                        
                        volume_staging = os.path.join(staging_dir, safe_name)
                        os.makedirs(volume_staging, exist_ok=True)
                        
                        # Copy data from container mount point
                        cp_result = subprocess.run(
                            ['docker', 'cp', f'{container_name}:{dest_path}/.', volume_staging],
                            capture_output=True, text=True, timeout=120
                        )
                        if cp_result.returncode != 0:
                            api_post('/agent/deployment-logs', {
                                'deploymentId': deployment_id,
                                'message': f'EVENT:BACKUP:Warning: Could not copy {dest_path}: {cp_result.stderr[:100]}'
                            })

                # Write metadata file so restore knows the layout
                # datetime import removed (using global)
                meta = {
                    'timestamp': datetime.datetime.utcnow().isoformat(),
                    'container': container_name,
                    'targets': backup_targets,
                    'deploymentId': deployment_id
                }
                with open(os.path.join(staging_dir, 'backup_meta.json'), 'w') as mf:
                    json.dump(meta, mf, indent=2)


                api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': 'EVENT:BACKUP:Compressing backup data...'})
                zip_directory(staging_dir, zip_name, deployment_id)
                size = os.path.getsize(zip_name)
                if size > 1024 * 1024:
                    size_display = f"{size / (1024 * 1024):.1f} MB"
                elif size > 1024:
                    size_display = f"{size / 1024:.1f} KB"
                else:
                    size_display = f"{size} bytes"

                # Upload to S3
                api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': f'EVENT:BACKUP:Uploading backup ({size_display})...'})
                upload_file(upload_url, zip_name)

                api_post('/agent/action-result', {
                    'serverId': SERVER_ID, 'actionId': aid,
                    'status': 'completed', 'result': {
                        'message': 'Backup completed successfully',
                        'size': size,
                        'targets': len(backup_targets)
                    }
                })
                api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': f'EVENT:BACKUP:Backup complete ({size_display})'})
            except Exception as e:
                api_post('/agent/action-result', {
                    'serverId': SERVER_ID, 'actionId': aid,
                    'status': 'failed', 'result': {'message': str(e), 'size': 0}
                })
                api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': f'EVENT:BACKUP:Backup failed: {str(e)}'})
            finally:
                if os.path.exists(zip_name):
                    os.remove(zip_name)
                if os.path.exists(staging_dir):
                    shutil.rmtree(staging_dir, ignore_errors=True)

        elif atype == 'restore_backup':
            deployment_id = payload.get('deploymentId')
            backup_id     = payload.get('backupId')
            download_url  = payload.get('downloadUrl')
            app_name      = payload.get('name', 'app')

            if not deployment_id or not download_url:
                raise Exception('deploymentId and downloadUrl are required')

            api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': f'EVENT:RESTORE:Starting restore for {app_name}...'})
            api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': 'EVENT:RESTORE:Downloading backup archive from S3...'})
            
            container_name = f'symplax_app_{deployment_id}'
            zip_name = f'/tmp/restore_{backup_id}.tar.gz'
            staging_dir = f'/tmp/restore_staging_{backup_id}'
            
            try:
                # 1. Download Backup Archive
                fetch_backup(download_url, zip_name)
                
                os.makedirs(staging_dir, exist_ok=True)
                
                # 2. Extract Archive
                api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': 'EVENT:RESTORE:Extracting backup archive...'})
                
                # Check absolute structure of tarball for backwards compatibility with older backups
                # If the tarball has a wrapping 'backup_staging_...' directory, we need to strip it!
                tar_list = subprocess.run(['tar', '-tf', zip_name], capture_output=True, text=True)
                strip_args = []
                if 'backup_staging_' in tar_list.stdout.splitlines()[0]:
                    strip_args = ['--strip-components=1']

                extract_result = subprocess.run(['tar', '-xzf', zip_name, '-C', staging_dir] + strip_args, capture_output=True, text=True, timeout=120)
                if extract_result.returncode != 0:
                    raise Exception(f'Extraction failed: {extract_result.stderr[:100]}')

                meta_path = os.path.join(staging_dir, 'backup_meta.json')
                has_meta = os.path.exists(meta_path)
                
                # 3. Stop Container
                api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': 'EVENT:RESTORE:Stopping container to prevent writes...'})
                subprocess.run(['docker', 'stop', container_name], capture_output=True, timeout=30)
                
                # 4. Restore Data
                if has_meta:
                    with open(meta_path, 'r') as mf:
                        meta = json.load(mf)
                    
                    targets = meta.get('targets', [])
                    if not targets:
                        # Fallback for old /app logic
                        api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': 'EVENT:RESTORE:Restoring application data directory...'})
                        cp_res = subprocess.run(['docker', 'cp', f'{staging_dir}/app/.', f'{container_name}:/app/'], capture_output=True, text=True)
                        if cp_res.returncode != 0:
                            api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': f'EVENT:RESTORE:Warning: Docker cp failed: {cp_res.stderr[:100]}'})
                    else:
                        api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': f'EVENT:RESTORE:Restoring {len(targets)} data volume(s)...'})
                        for i, target in enumerate(targets):
                            target_name = target.get('name') or f'volume_{i}'
                            safe_name = target_name.replace('/', '_').replace(' ', '_')
                            src_type = target.get('type')
                            dest_path = target.get('destination')
                            volume_source = target.get('source')
                            
                            extracted_vol_path = os.path.join(staging_dir, safe_name)
                            if not os.path.exists(extracted_vol_path):
                                api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': f'EVENT:RESTORE:Warning: Volume data missing for {target_name}'})
                                continue
                                
                            api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': f'EVENT:RESTORE:Restoring volume layout: {dest_path}'})
                            
                            if src_type == 'volume' and volume_source and volume_source.startswith('/var/lib/docker/volumes/'):
                                # Host volume direct restore
                                data_dir = os.path.join(volume_source, '_data') if not volume_source.endswith('_data') else volume_source
                                if os.path.exists(data_dir):
                                    # Shell glob so '*' actually expands - argv form left the
                                    # literal '*' and rm errored, so the target was never wiped
                                    # and restores overlaid onto stale data. Include dotfiles.
                                    if not os.path.realpath(data_dir).startswith('/var/lib/docker/volumes/'):
                                        raise Exception('Refused: the backup names a path outside Docker volumes')
                                    _data = shlex.quote(data_dir)
                                    subprocess.run(f'rm -rf {_data}/* {_data}/.[!.]* 2>/dev/null || true', shell=True)
                                    subprocess.run(f'cp -r {shlex.quote(extracted_vol_path)}/* {_data}/ 2>/dev/null || true', shell=True)
                                else:
                                    # Fallback through docker cp if host path is inaccessible
                                    subprocess.run(['docker', 'cp', f'{extracted_vol_path}/.', f'{container_name}:{dest_path}'], capture_output=True)
                            else:
                                # Bind mounts or others: use docker cp to stopped container
                                subprocess.run(['docker', 'cp', f'{extracted_vol_path}/.', f'{container_name}:{dest_path}'], capture_output=True)
                else:

                    api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': 'EVENT:RESTORE:Restoring application data directory (legacy format)...'})
                    cp_res = subprocess.run(['docker', 'cp', f'{staging_dir}/app/.', f'{container_name}:/app/'], capture_output=True, text=True)
                    if cp_res.returncode != 0:
                        api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': f'EVENT:RESTORE:Warning: Docker cp legacy failed: {cp_res.stderr[:200]}'})
                    
                # 5. Restart Container
                api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': 'EVENT:RESTORE:Restarting container...'})
                subprocess.run(['docker', 'start', container_name], capture_output=True, timeout=30)
                
                # 6. Verify Container Status
                insp = subprocess.run(['docker', 'inspect', '-f', '{{.State.Running}}', container_name], capture_output=True, text=True)
                if 'true' not in insp.stdout.lower():
                    raise Exception('Container failed to restart after restore')
                
                api_post('/agent/action-result', {
                    'serverId': SERVER_ID, 'actionId': aid,
                    'status': 'completed', 'result': {'message': 'Restore completed successfully'}
                })
                api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': 'EVENT:RESTORE:Restore completed successfully.'})
                
            except Exception as e:
                # Ensure the container is at least attempted to be started again
                subprocess.run(['docker', 'start', container_name], capture_output=True)
                
                api_post('/agent/action-result', {
                    'serverId': SERVER_ID, 'actionId': aid,
                    'status': 'failed', 'result': {'message': str(e)}
                })
                api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': f'EVENT:RESTORE:Restore failed: {str(e)}'})
            finally:
                if os.path.exists(zip_name):
                    os.remove(zip_name)
                if os.path.exists(staging_dir):
                    shutil.rmtree(staging_dir, ignore_errors=True)

        elif atype == 'database_backup':
            database_id    = payload.get('databaseId')
            backup_id      = payload.get('backupId')
            upload_url     = payload.get('uploadUrl')
            engine         = payload.get('engine', 'POSTGRES')
            container_name = payload.get('containerName')
            db_name        = payload.get('databaseName')
            db_user        = payload.get('username', '')
            db_pass        = payload.get('password', '')

            if not backup_id or not upload_url or not container_name:
                raise Exception('backupId, uploadUrl, and containerName are required')

            zip_name = f'/tmp/dbbackup_{backup_id}.gz'
            # DB/user/container names are interpolated into shell commands - allow only a
            # safe identifier charset so they can't inject. Passwords are passed via the
            # process environment (never the command string).
            import re as _re
            for _v, _lbl in ((db_user, 'username'), (db_name, 'database name'), (container_name, 'container name')):
                if _v and not _re.fullmatch('[A-Za-z0-9_.-]+', str(_v)):
                    raise Exception(f'Unsafe {_lbl} for backup')
            try:
                if engine == 'POSTGRES':
                    _env = {**os.environ, 'PGPASSWORD': db_pass} if db_pass else dict(os.environ)
                    _pgflag = '-e PGPASSWORD ' if db_pass else ''
                    cmd = f'set -o pipefail; docker exec {_pgflag}{container_name} pg_dump -U {db_user} --clean --if-exists {db_name} | gzip > {zip_name}'
                    result = subprocess.run(cmd, shell=True, executable='/bin/bash', capture_output=True, text=True, timeout=300, env=_env)
                    if result.returncode != 0:
                        raise Exception(f'pg_dump failed: {result.stderr[:200]}')
                elif engine == 'MONGODB':
                    # mongo:6+ removed mongodump from its image - install tools on the host.
                    # Use Python urllib to download the .deb directly (no curl/apt-repo needed).
                    if subprocess.run(['which', 'mongodump'], capture_output=True).returncode != 0:
                        _arch = subprocess.run(['uname', '-m'], capture_output=True, text=True, timeout=5).stdout.strip() or 'x86_64'
                        if shutil.which('dpkg'):
                            _os   = distro_codename() or 'jammy'
                            _os_tag = 'ubuntu2004' if _os == 'focal' else 'ubuntu2204'
                            _pkg_url = f'https://fastdl.mongodb.org/tools/db/mongodb-database-tools-{_os_tag}-{_arch}-100.9.4.deb'
                            _pkg_path = '/tmp/mdb-tools.deb'
                            _pkg_install = ['dpkg', '-i', _pkg_path]
                        else:
                            # RHEL/Alma/Rocky/Fedora - use the rpm build
                            _pkg_url = f'https://fastdl.mongodb.org/tools/db/mongodb-database-tools-rhel80-{_arch}-100.9.4.rpm'
                            _pkg_path = '/tmp/mdb-tools.rpm'
                            _pkg_install = ['rpm', '-i', '--replacepkgs', _pkg_path]
                        try:
                            with urllib.request.urlopen(_pkg_url, timeout=120) as _r, open(_pkg_path, 'wb') as _f:
                                shutil.copyfileobj(_r, _f)
                            subprocess.run(_pkg_install, check=True, timeout=120)
                        finally:
                            try: os.remove(_pkg_path)
                            except: pass
                    if subprocess.run(['which', 'mongodump'], capture_output=True).returncode != 0:
                        raise Exception('mongodump install failed — dpkg -i returned non-zero')
                    port_out = subprocess.run(
                        ['docker', 'port', container_name, '27017'],
                        capture_output=True, text=True, timeout=10
                    ).stdout.strip()
                    host_port = port_out.splitlines()[0].split(':')[-1].strip() if port_out else '27017'
                    _env = {**os.environ, 'MONGOPASS': db_pass}
                    # "$MONGOPASS" is expanded by the shell from the env value, so the
                    # password is never part of the command text (no injection / no breakage).
                    auth_args = f'-u {db_user} -p "$MONGOPASS" --authenticationDatabase admin' if db_user else ''
                    # pipefail: without it only gzip's result is seen, and a dump that died is saved as a good backup
                    cmd = f'set -o pipefail; mongodump {auth_args} --host 127.0.0.1 --port {host_port} --db {db_name} --archive | gzip > {zip_name}'
                    result = subprocess.run(cmd, shell=True, executable='/bin/bash', capture_output=True, text=True, timeout=300, env=_env)
                    if result.returncode != 0:
                        raise Exception(f'mongodump failed: {result.stderr[:300]}')
                elif engine in ('MYSQL', 'MARIADB'):
                    _env = {**os.environ, 'MYSQL_PWD': db_pass} if db_pass else dict(os.environ)
                    _myflag = '-e MYSQL_PWD ' if db_pass else ''
                    dump_bin = 'mariadb-dump' if engine == 'MARIADB' else 'mysqldump'
                    who = mysql_user_for_backups(container_name, 'mariadb' if engine == 'MARIADB' else 'mysql', db_user, db_pass)
                    cmd = f"set -o pipefail; docker exec {_myflag}{container_name} {dump_bin} -u {who} --single-transaction --routines --triggers {db_name} | gzip > {zip_name}"
                    result = subprocess.run(cmd, shell=True, executable='/bin/bash', capture_output=True, text=True, timeout=300, env=_env)
                    if result.returncode != 0:
                        # The end of what it said: a harmless warning comes first, the reason it stopped comes last
                        raise Exception(f'{dump_bin} failed: {result.stderr[-300:]}')
                elif engine == 'CLICKHOUSE':
                    # Native BACKUP writes to the 'backups' disk declared in config.d at
                    # provision time - it produces its own .zip, no extra gzip needed.
                    # db_name is already validated (^[A-Za-z0-9_.-]+$ above) so it never
                    # needs identifier quoting here.
                    _ch_user = db_user or 'default'
                    backup_file = f'ch_backup_{backup_id}.zip'
                    cmd = (
                        f"docker exec {container_name} clickhouse-client --user {_ch_user} --password {shlex.quote(str(db_pass))} "
                        f"--query \\"BACKUP DATABASE {db_name} TO Disk('backups', '{backup_file}')\\""
                    )
                    result = subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=300)
                    if result.returncode != 0:
                        raise Exception(f'ClickHouse BACKUP failed: {result.stderr[:300] or result.stdout[:300]}')
                    zip_name = f'/tmp/dbbackup_{backup_id}.zip'
                    subprocess.run(f'docker cp {container_name}:/var/lib/clickhouse/backups/{backup_file} {zip_name}', shell=True, check=True, timeout=60)
                    subprocess.run(f'docker exec {container_name} rm -f /var/lib/clickhouse/backups/{backup_file}', shell=True, timeout=30)
                else:
                    rdb_path = f'/tmp/dbbackup_{backup_id}.rdb'
                    try:
                        save_redis_rdb(container_name, db_pass, rdb_path)
                        import gzip
                        with open(rdb_path, 'rb') as source, gzip.open(zip_name, 'wb') as packed:
                            shutil.copyfileobj(source, packed)
                    finally:
                        if os.path.exists(rdb_path):
                            os.remove(rdb_path)

                size = os.path.getsize(zip_name)
                upload_file(upload_url, zip_name)

                api_post('/agent/action-result', {
                    'serverId': SERVER_ID, 'actionId': aid,
                    'status': 'completed', 'result': {'message': 'Database backup completed', 'size': size}
                })
            except Exception as e:
                api_post('/agent/action-result', {
                    'serverId': SERVER_ID, 'actionId': aid,
                    'status': 'failed', 'result': {'message': str(e)}
                })
            finally:
                if os.path.exists(zip_name):
                    os.remove(zip_name)

        elif atype == 'database_restore':
            database_id    = payload.get('databaseId')
            backup_id      = payload.get('backupId')
            download_url   = payload.get('downloadUrl')
            engine         = payload.get('engine', 'POSTGRES')
            container_name = payload.get('containerName')
            db_name        = payload.get('databaseName')
            db_user        = payload.get('username', '')
            db_pass        = payload.get('password', '')

            if not download_url or not container_name:
                raise Exception('downloadUrl and containerName are required')

            zip_name = f'/tmp/dbrestore_{backup_id}.gz'
            # Same as backup: identifiers must be safe shell tokens; password via env only.
            import re as _re
            for _v, _lbl in ((db_user, 'username'), (db_name, 'database name'), (container_name, 'container name')):
                if _v and not _re.fullmatch('[A-Za-z0-9_.-]+', str(_v)):
                    raise Exception(f'Unsafe {_lbl} for restore')
            try:
                fetch_backup(download_url, zip_name)

                if engine == 'POSTGRES':
                    restore_postgres(container_name, db_user, db_name, db_pass, zip_name)
                elif engine == 'MONGODB':
                    if subprocess.run(['which', 'mongorestore'], capture_output=True).returncode != 0:
                        _arch = subprocess.run(['uname', '-m'], capture_output=True, text=True, timeout=5).stdout.strip() or 'x86_64'
                        if shutil.which('dpkg'):
                            _os   = distro_codename() or 'jammy'
                            _os_tag = 'ubuntu2004' if _os == 'focal' else 'ubuntu2204'
                            _pkg_url = f'https://fastdl.mongodb.org/tools/db/mongodb-database-tools-{_os_tag}-{_arch}-100.9.4.deb'
                            _pkg_path = '/tmp/mdb-tools.deb'
                            _pkg_install = ['dpkg', '-i', _pkg_path]
                        else:
                            # RHEL/Alma/Rocky/Fedora - use the rpm build
                            _pkg_url = f'https://fastdl.mongodb.org/tools/db/mongodb-database-tools-rhel80-{_arch}-100.9.4.rpm'
                            _pkg_path = '/tmp/mdb-tools.rpm'
                            _pkg_install = ['rpm', '-i', '--replacepkgs', _pkg_path]
                        try:
                            with urllib.request.urlopen(_pkg_url, timeout=120) as _r, open(_pkg_path, 'wb') as _f:
                                shutil.copyfileobj(_r, _f)
                            subprocess.run(_pkg_install, check=True, timeout=120)
                        finally:
                            try: os.remove(_pkg_path)
                            except: pass
                    if subprocess.run(['which', 'mongorestore'], capture_output=True).returncode != 0:
                        raise Exception('mongorestore install failed — dpkg -i returned non-zero')
                    port_out = subprocess.run(
                        ['docker', 'port', container_name, '27017'],
                        capture_output=True, text=True, timeout=10
                    ).stdout.strip()
                    host_port = port_out.splitlines()[0].split(':')[-1].strip() if port_out else '27017'
                    _env = {**os.environ, 'MONGOPASS': db_pass}
                    auth_args = f'-u {db_user} -p "$MONGOPASS" --authenticationDatabase admin' if db_user else ''
                    # A finished archive ends with four bytes of 255. mongorestore drops each collection before it
                    # loads it, so a cut off one must not get that far.
                    if not backup_ends_with(zip_name, bytes([255]) * 4, at_end=True):
                        raise Exception('This backup is incomplete, so nothing was changed.')
                    cmd = f'set -o pipefail; zcat {zip_name} | mongorestore {auth_args} --host 127.0.0.1 --port {host_port} --archive --drop'
                    result = subprocess.run(cmd, shell=True, executable='/bin/bash', capture_output=True, text=True, timeout=300, env=_env)
                    if result.returncode != 0:
                        raise Exception(f'The restore stopped part way, so some collections may already be replaced. {result.stderr[-200:]}')
                elif engine in ('MYSQL', 'MARIADB'):
                    _env = {**os.environ, 'MYSQL_PWD': db_pass} if db_pass else dict(os.environ)
                    _myflag = '-e MYSQL_PWD ' if db_pass else ''
                    mysql_bin = 'mariadb' if engine == 'MARIADB' else 'mysql'
                    if not backup_ends_with(zip_name, b'-- Dump completed'):
                        raise Exception('This backup is incomplete, so nothing was changed.')
                    who = mysql_user_for_backups(container_name, mysql_bin, db_user, db_pass)
                    cmd = f"set -o pipefail; zcat {zip_name} | docker exec -i {_myflag}{container_name} {mysql_bin} -u {who} {db_name}"
                    result = subprocess.run(cmd, shell=True, executable='/bin/bash', capture_output=True, text=True, timeout=300, env=_env)
                    if result.returncode != 0:
                        # MySQL cannot undo a restore that stops half way, so say what state things are in
                        raise Exception(f'The restore stopped part way, so some tables may already be replaced. {result.stderr[-200:]}')
                elif engine == 'CLICKHOUSE':
                    # RESTORE DATABASE refuses to run into a non-empty database, so drop
                    # and let RESTORE recreate it. db_name is already regex-validated above.
                    _ch_user = db_user or 'default'
                    restore_file = f'ch_restore_{backup_id}.zip'
                    subprocess.run(f'docker cp {zip_name} {container_name}:/var/lib/clickhouse/backups/{restore_file}', shell=True, check=True, timeout=60)
                    def ch(query, seconds=300):
                        command = (
                            f"docker exec {container_name} clickhouse-client --user {_ch_user} --password {shlex.quote(str(db_pass))} "
                            f'--query "{query}"'
                        )
                        r = subprocess.run(command, shell=True, capture_output=True, text=True, timeout=seconds)
                        return '' if r.returncode == 0 else (r.stderr or r.stdout)[:300]

                    # RESTORE will not run into a database that has tables, so the old one has to go first. The
                    # backup is loaded into a spare database before that, to know that it does load.
                    trial = f'{db_name}_sx_trial'
                    try:
                        ch(f"DROP DATABASE IF EXISTS {trial} SYNC", 60)
                        why = ch(f"RESTORE DATABASE {db_name} AS {trial} FROM Disk('backups', '{restore_file}')")
                        ch(f"DROP DATABASE IF EXISTS {trial} SYNC", 60)
                        if why:
                            raise Exception('The restore stopped and your data is as it was. ' + why[:200])
                        why = ch(f"DROP DATABASE IF EXISTS {db_name} SYNC", 60)
                        why = why or ch(f"RESTORE DATABASE {db_name} FROM Disk('backups', '{restore_file}')")
                        if why:
                            raise Exception('ClickHouse RESTORE failed, so restore again: ' + why[:200])
                    finally:
                        subprocess.run(f'docker exec {container_name} rm -f /var/lib/clickhouse/backups/{restore_file}', shell=True, timeout=30)
                else:
                    rdb_path = f'/tmp/dbrestore_{backup_id}.rdb'
                    try:
                        unpack_backup(zip_name, rdb_path)
                        # Looked at before anything is touched: this file is about to replace the data
                        if not redis_rdb_is_whole(rdb_path):
                            raise Exception('This backup is not a complete snapshot, so nothing was changed.')
                        restore_redis_rdb(container_name, rdb_path)
                    finally:
                        if os.path.exists(rdb_path):
                            os.remove(rdb_path)

                api_post('/agent/action-result', {
                    'serverId': SERVER_ID, 'actionId': aid,
                    'status': 'completed', 'result': {'message': 'Database restore completed'}
                })
            except Exception as e:
                # Try to restart container if stopped
                subprocess.run(['docker', 'start', container_name], capture_output=True)
                api_post('/agent/action-result', {
                    'serverId': SERVER_ID, 'actionId': aid,
                    'status': 'failed', 'result': {'message': str(e)}
                })
            finally:
                if os.path.exists(zip_name):
                    os.remove(zip_name)

        elif atype in ('db_migrate_probe', 'db_migrate_copy'):
            engine    = payload.get('engine', 'POSTGRES')
            container = payload.get('containerName') or ''
            try:
                if not container or not all(c.isalnum() or c in '_.-' for c in container):
                    raise Exception('Unsafe container name')
                env = migrate_env(engine, payload.get('sourceUrl') or '', payload)
                if atype == 'db_migrate_probe':
                    result = migrate_probe(engine, container, env)
                else:
                    started = time.time()
                    problems = migrate_copy(aid, engine, container, env)
                    result = {
                        'source': migrate_counts(engine, container, env, 'source'),
                        'target': migrate_counts(engine, container, env, 'target'),
                        'problems': problems[:20], 'problemCount': len(problems),
                        'seconds': int(time.time() - started),
                    }
                api_post('/agent/action-result', {'serverId': SERVER_ID, 'actionId': aid, 'status': 'completed', 'result': result})
            except Exception as e:
                api_post('/agent/action-result', {'serverId': SERVER_ID, 'actionId': aid, 'status': 'failed', 'result': {'message': str(e)[:400]}})

        elif atype == 'detect_backup_targets':
            deployment_id = payload.get('deploymentId')
            if not deployment_id:
                raise Exception('deploymentId is required')

            # For adopted containers, the actual name on the VPS differs from symplax_app_<deploymentId>
            # The payload does not contain adoptionData, so we default to the standard name.
            container_name = f'symplax_app_{deployment_id}'
            try:
                insp = subprocess.run(['docker', 'inspect', container_name], capture_output=True, text=True, timeout=10)
                if insp.returncode != 0:
                    api_post('/agent/action-result', {
                        'serverId': SERVER_ID, 'actionId': aid,
                        'status': 'completed', 'result': {'hasContainer': False, 'volumes': [], 'totalSizeMB': 0}
                    })
                    return

                data = json.loads(insp.stdout)[0]
                mounts = data.get('Mounts', [])

                volumes = []
                total_size = 0
                for m in mounts:
                    mtype = m.get('Type', '')
                    dest = m.get('Destination', '')
                    src = m.get('Source', '')
                    if mtype == 'tmpfs' or '/proc' in dest or '/sys' in dest or '/dev' in dest:
                        continue

                    # Try to get size of volume data
                    size_bytes = 0
                    try:
                        du = subprocess.run(
                            ['docker', 'exec', container_name, 'du', '-sb', dest],
                            capture_output=True, text=True, timeout=10
                        )
                        if du.returncode == 0 and du.stdout.strip():
                            size_bytes = int(du.stdout.strip())
                    except:
                        pass

                    total_size += size_bytes
                    volumes.append({
                        'type': mtype,
                        'source': src,
                        'destination': dest,
                        'name': m.get('Name', os.path.basename(dest)),
                        'sizeMB': round(size_bytes / (1024*1024), 2)
                    })

                api_post('/agent/action-result', {
                    'serverId': SERVER_ID, 'actionId': aid,
                    'status': 'completed', 'result': {
                        'hasContainer': True,
                        'volumes': volumes,
                        'totalSizeMB': round(total_size / (1024*1024), 2)
                    }
                })
            except Exception as e:
                raise Exception(f'Backup target detection failed: {str(e)}')

        elif atype == 'server_discover_services':
            # One coherent, read-only inventory for the Discovery tab. Keep the
            # data deliberately narrow: no environment values, configuration
            # files, VPN peers, or credentials ever leave the server.
            try:
                services = []

                def classify_discovery(name, source, default):
                    value = (str(name) + ' ' + str(source)).lower()
                    if any(x in value for x in ['wireguard', 'wg-quick', 'openvpn', 'tailscale']):
                        return 'vpn'
                    if any(x in value for x in ['postgres', 'mysql', 'mariadb', 'mongodb', 'mongo', 'redis', 'valkey', 'rabbitmq', 'clickhouse']):
                        return 'database'
                    if any(x in value for x in ['nginx', 'caddy', 'traefik', 'haproxy', 'apache', 'httpd']):
                        return 'proxy'
                    return default

                # Docker containers: only ordinary application containers are
                # eligible for adoption. Databases, proxies, and VPN images are
                # still surfaced, but as read-only detected services.
                # A server that has not finished setup, or whose Docker install
                # failed, has no docker binary. That is an empty inventory of
                # containers, not a failed scan: running it raises
                # FileNotFoundError, which used to fail the whole discovery.
                if shutil.which('docker'):
                    docker = subprocess.run(['docker', 'ps', '-a', '--format', '{{.ID}}'], capture_output=True, text=True, timeout=12)
                    _ids = [c for c in docker.stdout.strip().split('\\n') if c]
                else:
                    _ids = []
                # One inspect for every container, not one each. docker inspect
                # takes a list and answers with an array, so N process spawns
                # collapse to one -- and the timeout stops being per container,
                # which is what made a box with a slow daemon able to push this
                # action past any sane bound. A container that disappears
                # between ps and inspect is simply absent from the array, so the
                # per-call returncode check is no longer needed either.
                _inspected = []
                if _ids:
                    _ins = subprocess.run(['docker', 'inspect'] + _ids, capture_output=True, text=True, timeout=30)
                    if _ins.returncode == 0 or _ins.stdout.strip():
                        try:
                            _inspected = json.loads(_ins.stdout or '[]')
                        except Exception:
                            _inspected = []
                for data in _inspected:
                    cid = (data.get('Id') or '')[:12]
                    name = data.get('Name', '').lstrip('/')
                    if name.startswith(('symplax_app_', 'symplax_worker_', 'symplax-db-')):
                        continue
                    image = data.get('Config', {}).get('Image', '')
                    ports = []
                    for container_port, bindings in (data.get('HostConfig', {}).get('PortBindings') or {}).items():
                        for binding in bindings or []:
                            ports.append({'container': container_port, 'host': binding.get('HostPort')})
                    category = classify_discovery(name, image, 'docker_app')
                    # A container is only a proxy if it actually behaves like
                    # one, which means owning port 80 or 443 on the host.
                    #
                    # The name and image alone are not enough: plenty of people
                    # serve a static site from the nginx image on a port of their
                    # choosing, and calling that a proxy moved it out of the
                    # adoptable list entirely, so the one thing they came to
                    # Symplax to manage was the one thing they could not.
                    # A real reverse proxy publishes 80 or 443; an app does not.
                    if category == 'proxy':
                        _host_ports = {str(pp.get('host')) for pp in ports if pp.get('host')}
                        if not ({'80', '443'} & _host_ports):
                            category = 'docker_app'
                    services.append({
                        'id': 'docker:' + cid,
                        'source': 'docker', 'category': category, 'name': name,
                        'status': 'running' if data.get('State', {}).get('Running') else data.get('State', {}).get('Status', 'unknown'),
                        'manageable': category == 'docker_app' and bool(data.get('State', {}).get('Running')),
                        'metadata': {
                            'containerId': cid, 'image': image, 'ports': ports,
                            'mountCount': len(data.get('Mounts', [])),
                            'restartPolicy': data.get('HostConfig', {}).get('RestartPolicy', {}).get('Name') or None,
                        }
                    })

                # PM2 has useful process-level telemetry but stays read-only.
                # HOME must be set, or pm2 reports nothing at all.
                #
                # pm2 locates its daemon through $HOME/.pm2, and the agent runs
                # as a systemd service with no HOME in its environment, so this
                # returned an empty list on every server. Measured on a box
                # running five processes: with HOME it reports five, without it
                # reports zero. Discovery has therefore never shown a PM2 app to
                # anyone, and said nothing while doing it.
                _pm2_env = dict(os.environ, HOME=os.environ.get('HOME') or '/root')
                _pm2_env.setdefault('PM2_HOME', _pm2_env['HOME'] + '/.pm2')
                pm2 = subprocess.run('command -v pm2 && pm2 jlist 2>/dev/null', shell=True, capture_output=True, text=True, timeout=12, env=_pm2_env)
                raw = pm2.stdout.strip()
                pm2_data = None
                for line in raw.splitlines():
                    line = line.strip()
                    if line.startswith('[{') or line == '[]':
                        try:
                            pm2_data = json.loads(line)
                            break
                        except Exception:
                            pass
                if isinstance(pm2_data, list):
                    now_ms = int(time.time() * 1000)
                    for proc in pm2_data:
                        env = proc.get('pm2_env', {})
                        monit = proc.get('monit', {})
                        port = env.get('PORT')
                        try:
                            port = int(port) if port is not None else None
                        except Exception:
                            port = None
                        services.append({
                            'id': 'pm2:root:' + str(proc.get('pm_id', proc.get('name', 'unknown'))),
                            'source': 'pm2', 'category': 'process', 'name': proc.get('name', 'unknown'),
                            'status': env.get('status', 'unknown'), 'manageable': False,
                            'metadata': {
                                'port': port, 'scriptPath': env.get('pm_exec_path', ''),
                                'cpu': monit.get('cpu', 0), 'memory': monit.get('memory', 0),
                                'uptime': max(0, (now_ms - env.get('pm_uptime', now_ms)) // 1000),
                            }
                        })

                # Active system services cover conventional VPNs, reverse
                # proxies, and custom applications without exposing their unit
                # files or any configuration secrets.
                units = subprocess.run(['systemctl', 'list-units', '--type=service', '--state=running', '--no-pager', '--no-legend'], capture_output=True, text=True, timeout=15)
                skipped = ('symplax', 'systemd-', 'dbus', 'ssh', 'cron', 'rsyslog', 'network', 'docker', 'containerd', 'snapd', 'polkit', 'getty', 'udev')
                for line in units.stdout.strip().splitlines():
                    parts = line.split()
                    if len(parts) < 4:
                        continue
                    unit, active, sub = parts[0], parts[2], parts[3]
                    if unit.startswith(skipped):
                        continue
                    description = ' '.join(parts[4:])
                    category = classify_discovery(unit, description, 'service')
                    services.append({
                        'id': 'systemd:' + unit, 'source': 'systemd', 'category': category,
                        'name': unit.replace('.service', ''), 'status': sub or active,
                        'manageable': False,
                        'metadata': {'unit': unit, 'description': description}
                    })

                api_post('/agent/action-result', {
                    'serverId': SERVER_ID, 'actionId': aid, 'status': 'completed',
                    # utcnow() is deprecated from 3.12 and warns on every call.
                    'result': {'scannedAt': datetime.datetime.now(datetime.timezone.utc).isoformat(), 'services': services}
                })
            except Exception as e:
                raise Exception(f'Service discovery failed: {str(e)}')

        elif atype == 'server_scan_containers':
            try:
                # 1. List all container IDs
                res = subprocess.run(['docker', 'ps', '-a', '--format', '{{.ID}}'], capture_output=True, text=True, timeout=10)
                ids = res.stdout.strip().split('\\n')
                
                containers = []
                for cid in ids:
                    if not cid: continue
                    
                    # 2. Inspect each container
                    insp_res = subprocess.run(['docker', 'inspect', cid], capture_output=True, text=True, timeout=5)
                    if insp_res.returncode != 0: continue
                    
                    data = json.loads(insp_res.stdout)[0]
                    
                    # 3. Extract relevant metadata
                    # Mask sensitive env values - only send keys
                    env_keys = []
                    for env_str in data.get('Config', {}).get('Env', []):
                        if '=' in env_str:
                            env_keys.append(env_str.split('=')[0])

                    # Extract simplified mounts
                    mounts = []
                    for m in data.get('Mounts', []):
                        mounts.append({
                            'type': m.get('Type'),
                            'source': m.get('Source'),
                            'destination': m.get('Destination'),
                            'rw': m.get('RW')
                        })

                    # Extract simplified ports
                    ports = []
                    port_bindings = data.get('HostConfig', {}).get('PortBindings') or {}
                    for cont_port, host_bindings in port_bindings.items():
                        if host_bindings:
                            ports.append({
                                'container': cont_port,
                                'host': host_bindings[0].get('HostPort')
                            })

                    name = data.get('Name', '').lstrip('/')
                    # Skip Symplax-managed containers (apps and databases), and Symplax's own: on a
                    # self-hosted install the API, dashboard and database run on the same server,
                    # and adopting one of them would let it be stopped or deleted like an app.
                    if name.startswith(('symplax_app_', 'symplax_worker_', 'symplax-db-',
                                        'symplax-api', 'symplax-web', 'symplax-postgres')):
                        continue

                    containers.append({
                        'id': cid,
                        'name': name,
                        'image': data.get('Config', {}).get('Image'),
                        'status': data.get('State', {}).get('Status'),
                        'running': data.get('State', {}).get('Running'),
                        'restartPolicy': data.get('HostConfig', {}).get('RestartPolicy', {}).get('Name'),
                        'mounts': mounts,
                        'ports': ports,
                        'ipAddress': data.get('NetworkSettings', {}).get('IPAddress') or
                                     next(iter(data.get('NetworkSettings', {}).get('Networks', {}).values()), {}).get('IPAddress'),
                        'envKeys': env_keys,
                        'createdAt': data.get('Created')
                    })

                api_post('/agent/action-result', {
                    'serverId': SERVER_ID, 'actionId': aid,
                    'status': 'completed', 'result': {'containers': containers}
                })

            except Exception as e:
                raise Exception(f'Discovery scan failed: {str(e)}')

        # ── Managed Conversion Handlers ─────────────────────────────────────

        elif atype == 'container_preflight_check':
            container_name = payload.get('containerName')
            if not container_name:
                raise Exception('containerName is required')

            try:
                insp = subprocess.run(['docker', 'inspect', container_name], capture_output=True, text=True, timeout=10)
                if insp.returncode != 0:
                    raise Exception(f'Container not found: {container_name}')

                data = json.loads(insp.stdout)[0]
                config = data.get('Config', {})
                host_config = data.get('HostConfig', {})
                net_settings = data.get('NetworkSettings', {})

                image = config.get('Image', '')
                env_list = config.get('Env', [])
                env_keys = [e.split('=')[0] for e in env_list if '=' in e]

                mounts = []
                for m in data.get('Mounts', []):
                    mounts.append({'type': m.get('Type'), 'source': m.get('Source'), 'destination': m.get('Destination'), 'rw': m.get('RW')})

                ports = []
                port_bindings = host_config.get('PortBindings') or {}
                for cp, binds in port_bindings.items():
                    if binds:
                        for b in binds:
                            ports.append({'container': cp, 'host': b.get('HostPort', '')})

                restart_policy = host_config.get('RestartPolicy', {}).get('Name', '')
                network_mode = host_config.get('NetworkMode', '')
                healthcheck = config.get('Healthcheck')


                networks = list((net_settings.get('Networks') or {}).keys())

                # Build readiness report
                blockers = []
                warnings = []
                can_reclaim = False

                if network_mode == 'host':
                    blockers.append('Container uses host networking. Cannot convert.')
                if 'symplax_net' in networks:
                    can_reclaim = True

                for p in ports:
                    if p['host'] in ('80', '443'):
                        warnings.append(f"Container binds to host port {p['host']}. Will be released during conversion.")
                if not restart_policy or restart_policy == 'no':
                    warnings.append('No restart policy set.')
                if not healthcheck:
                    warnings.append('No Docker healthcheck defined. Will use stability check.')

                report = {
                    'image': image,
                    'envKeys': env_keys,
                    'mounts': mounts,
                    'ports': ports,
                    'restartPolicy': restart_policy,
                    'networkMode': network_mode,
                    'networks': networks,
                    'hasHealthcheck': healthcheck is not None,
                    'blockers': blockers,
                    'warnings': warnings,
                    'canReclaim': can_reclaim,
                    'ready': len(blockers) == 0
                }

                api_post('/agent/action-result', {
                    'serverId': SERVER_ID, 'actionId': aid,
                    'status': 'completed', 'result': report
                })
            except Exception as e:
                raise Exception(f'Preflight check failed: {str(e)}')

        elif atype == 'container_shadow_start':
            deployment_id = payload.get('deploymentId')
            original_name = payload.get('originalContainerName')
            image         = payload.get('image')
            env_vars      = payload.get('envVars', {})
            mounts_spec   = payload.get('mounts', [])
            app_port      = payload.get('appPort', 3000)

            if not deployment_id or not original_name or not image:
                raise Exception('deploymentId, originalContainerName, and image are required')

            shadow_name = f'symplax_app_{deployment_id}'

            try:

                api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': f'Pulling image: {image}'})
                with image_arriving():
                    pull_res = subprocess.run(['docker', 'pull', image], capture_output=True, text=True, timeout=120)
                if pull_res.returncode != 0:
                    raise Exception(f'Image pull failed: {pull_res.stderr[:200]}')

                # Remove existing shadow if present (idempotent)
                os.system(f'docker stop {shadow_name} 2>/dev/null || true')
                os.system(f'docker rm {shadow_name} 2>/dev/null || true')

                # Build run command
                run_cmd = ['docker', 'run', '-d', '--name', shadow_name, '--network', 'symplax_net', '--restart', 'unless-stopped']


                for k, v in env_vars.items():
                    run_cmd += ['-e', f'{k}={v}']

                # Mounts (preserve exactly)
                for m in mounts_spec:
                    src = m.get('source', '')
                    dst = m.get('destination', '')
                    mtype = m.get('type', 'bind')
                    rw = m.get('rw', True)
                    if src and dst:
                        opt = f'{src}:{dst}'
                        if not rw:
                            opt += ':ro'
                        if mtype == 'volume':
                            run_cmd += ['-v', opt]
                        else:
                            run_cmd += ['-v', opt]

                run_cmd.append(image)

                api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': f'Starting shadow container: {shadow_name}'})
                res = subprocess.run(run_cmd, capture_output=True, text=True, timeout=30)
                if res.returncode != 0:
                    raise Exception(f'Shadow container failed to start: {res.stderr[:200]}')

                # Health check (Polling)
                health_path = payload.get('healthCheckPath', '/')
                expected_status = payload.get('expectedStatus', 200)
                app_port = payload.get('appPort', 3000)
                max_wait = 60
                start_time = time.time()
                is_healthy = False
                last_reason = "Initiating migration checks..."
                
                health_results = {
                    "attempts": 0,
                    "timeToHealthy": None,
                    "finalStatus": "failed",
                    "failReason": None,
                    "checks": []
                }
                consecutive_successes = 0
                target_consecutive = 3

                api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': f'EVENT:VERIFYING:Waiting for migrated app to become healthy at {health_path} (timeout {max_wait}s)...'})

                while time.time() - start_time < max_wait:
                    health_results["attempts"] += 1
                    is_running = os.system(f'docker inspect -f "{{{{.State.Running}}}}" {shadow_name} 2>/dev/null | grep true') == 0
                    if not is_running:
                        last_reason = "MIGRATION_CONTAINER_CRASHED"
                        health_results["failReason"] = last_reason
                        break

                    ok, res = check_health(shadow_name, app_port, health_path, expected_status)
                    check_entry = {
                        "timestamp": datetime.datetime.now().isoformat(),
                        "tcp": res['tcp'],
                        "httpStatus": res['httpStatus'],
                        "responseTimeMs": res['responseTimeMs'],
                        "result": res['result'],
                        "error": res['error']
                    }
                    health_results["checks"].append(check_entry)

                    if ok:
                        is_healthy = True
                        break

                    # Derive the reason from the probe result (mirrors the deploy health loop).
                    # Previously referenced an undefined variable -> NameError on the first
                    # non-ready probe, which aborted every managed-conversion migration.
                    last_reason = res.get('error') or (f"HTTP_{res['httpStatus']}" if res.get('httpStatus') else "not ready yet")
                    time.sleep(2)

                if not is_healthy:
                    logs = subprocess.run(['docker', 'logs', '--tail', '20', shadow_name], capture_output=True, text=True, timeout=5)
                    os.system(f'docker stop {shadow_name} 2>/dev/null || true')
                    os.system(f'docker rm {shadow_name} 2>/dev/null || true')
                    raise Exception(f'Migrated container unhealthy: {last_reason}. Logs: {logs.stdout[:300]}')

                api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': 'Shadow container healthy and running.'})
                api_post('/agent/action-result', {
                    'serverId': SERVER_ID, 'actionId': aid,
                    'status': 'completed', 'result': {'shadowName': shadow_name, 'healthy': True}
                })
            except Exception as e:
                # Cleanup on failure
                os.system(f'docker stop {shadow_name} 2>/dev/null || true')
                os.system(f'docker rm {shadow_name} 2>/dev/null || true')
                raise Exception(f'Shadow start failed: {str(e)}')

        elif atype == 'container_switch_proxy':
            deployment_id = payload.get('deploymentId')
            shadow_name   = payload.get('shadowName')
            domain        = payload.get('domain')
            app_port      = payload.get('appPort', 3000)
            original_conf = payload.get('originalNginxConf')

            if not deployment_id or not shadow_name:
                raise Exception('deploymentId and shadowName are required')

            try:
                # Resolve shadow container IP on symplax_net
                container_ip = container_address(shadow_name)
                if not container_ip:
                    raise Exception(f'{shadow_name} has no network address')

                if domain:
                    # Backup existing nginx config
                    conf_path = f'/etc/nginx/sites-enabled/app_{deployment_id}.conf'
                    backup_path = f'/tmp/nginx_backup_{deployment_id}.conf'
                    if os.path.exists(conf_path):
                        shutil.copy2(conf_path, backup_path)

                    conf = f\"\"\"server {{
    listen 80;
    server_name {domain};

    location / {{
        proxy_pass http://{container_ip}:{app_port};
        proxy_http_version 1.1;
        proxy_set_header Upgrade \\$http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host \\$host;
        proxy_cache_bypass \\$http_upgrade;
        proxy_set_header X-Real-IP \\$remote_addr;
        proxy_set_header X-Forwarded-For \\$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \\$scheme;
    }}
}}
\"\"\"
                    # Write new config
                    with open(conf_path, 'w') as f:
                        f.write(with_hidden_files_closed(conf))
                    os.system('nginx -t && nginx -s reload')

                    # Wait then verify
                    time.sleep(3)
                    try:
                        verify = subprocess.run(['curl', '-s', '-o', '/dev/null', '-w', '%{{http_code}}', f'http://localhost', '-H', f'Host: {domain}'], capture_output=True, text=True, timeout=10)
                        status_code = verify.stdout.strip()
                    except:
                        status_code = '000'

                    if status_code not in ('200', '301', '302', '304'):

                        api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': f'Proxy verification failed (HTTP {status_code}). Reverting...'})
                        if os.path.exists(backup_path):
                            shutil.copy2(backup_path, conf_path)
                            os.system('nginx -t && nginx -s reload')
                        raise Exception(f'Proxy verification failed with HTTP {status_code}')

                api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': 'Traffic switched to managed container.'})
                api_post('/agent/action-result', {
                    'serverId': SERVER_ID, 'actionId': aid,
                    'status': 'completed', 'result': {'switched': True}
                })
            except Exception as e:
                raise Exception(f'Proxy switch failed: {str(e)}')

        elif atype == 'container_retire_original':
            original_name = payload.get('originalContainerName')
            deployment_id = payload.get('deploymentId')

            if not original_name:
                raise Exception('originalContainerName is required')

            try:
                # datetime import removed (using global)
                ts = datetime.datetime.now().strftime('%Y%m%d%H%M%S')
                retired_name = f'old_{original_name}_{ts}'

                api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': f'Stopping original container: {original_name}'})
                os.system(f'docker stop {original_name}')

                api_post('/agent/deployment-logs', {'deploymentId': deployment_id, 'message': f'Renaming to: {retired_name}'})
                os.system(f'docker rename {original_name} {retired_name}')

                api_post('/agent/action-result', {
                    'serverId': SERVER_ID, 'actionId': aid,
                    'status': 'completed', 'result': {'retiredAs': retired_name}
                })
            except Exception as e:
                raise Exception(f'Retire failed: {str(e)}')

        elif atype == 'pm2_scan_readonly':
            try:
                # Check if PM2 is installed
                chk = subprocess.run('command -v pm2', shell=True, capture_output=True, text=True)
                if chk.returncode != 0:
                    api_post('/agent/action-result', {
                        'serverId': SERVER_ID, 'actionId': aid,
                        'status': 'completed', 'result': {'installed': False, 'apps': []}
                    })
                    return # Exit handler early
                
                # Determine which users might run pm2. Root is default, plus common non-root users.
                users_to_check = ['root']
                
                # Find common default users
                try:
                    with open('/etc/passwd', 'r') as f:
                        passwd = f.read()
                        for u in ['ubuntu', 'debian', 'ec2-user', 'centos', 'admin']:
                            if f'{u}:x' in passwd:
                                users_to_check.append(u)
                except:
                    pass
                
                apps = []
                now = int(time.time() * 1000)
                error_msg = None
                
                for user in users_to_check:
                    try:
                        # Build command and env to run pm2 jlist as the specific user safely
                        # Must pass HOME so PM2 can find its daemon socket ($HOME/.pm2/pub.sock)
                        import os as _os
                        base_env = {**_os.environ}
                        if user == 'root':
                            cmd = 'pm2 jlist 2>/dev/null'
                            base_env['HOME'] = '/root'
                            base_env['PM2_HOME'] = '/root/.pm2'
                        else:
                            # su - launches a login shell which sets HOME automatically
                            cmd = f'su - {user} -c "HOME=/home/{user} PM2_HOME=/home/{user}/.pm2 pm2 jlist 2>/dev/null"'
                            
                        res = subprocess.run(cmd, shell=True, capture_output=True, text=True, env=base_env)
                        raw = res.stdout.strip()
                        
                        # PM2 can output daemon startup logs to stdout mixed with the JSON.
                        # Find the actual JSON array by trying each line that starts with '['
                        data = None
                        for line in raw.splitlines():
                            line = line.strip()
                            if line.startswith('[{') or line == '[]':
                                try:
                                    data = json.loads(line)
                                    break
                                except:
                                    pass
                        
                        # Fallback: try the whole stdout in case it's a multi-line JSON array
                        if data is None and raw:
                            try:
                                data = json.loads(raw)
                            except:
                                pass
                                
                        if not data:
                            continue
                        
                        # Process and append found apps
                        for proc in data:
                            pm2_env = proc.get('pm2_env', {})
                            monit = proc.get('monit', {})

                            uptime_ms = pm2_env.get('pm_uptime', now)
                            running_seconds = max(0, (now - uptime_ms) // 1000)

                            port_val = pm2_env.get('PORT')
                            if port_val is not None:
                                try:
                                    port_val = int(port_val)
                                except:
                                    port_val = None
                            else:
                                port_val = None

                            # Fallback: check args for something like --port 3000
                            if port_val is None:
                                args = pm2_env.get('args', [])
                                if isinstance(args, str):
                                    # sometimes args is a string instead of an array depending on PM2 version
                                    if '--port' in args:
                                        try:
                                            port_val = int(args.split('--port')[1].strip().split()[0])
                                        except:
                                            pass
                                elif isinstance(args, list):
                                    for i, arg in enumerate(args):
                                        if arg == '--port' and i + 1 < len(args):
                                            try:
                                                port_val = int(args[i + 1])
                                            except:
                                                pass

                            apps.append({
                                'name': proc.get('name', 'unknown'),
                                'pmId': proc.get('pm_id', 0),
                                'status': pm2_env.get('status', 'unknown'),
                                'memory': monit.get('memory', 0),
                                'cpu': monit.get('cpu', 0),
                                'uptime': running_seconds,
                                'port': port_val,
                                'scriptPath': pm2_env.get('pm_exec_path', ''),
                                'user': user # Optionally track which user owns it internally
                            })
                    except Exception as e:
                        # Log internally but continue checking other users
                        error_msg = str(e)

                payload_result = {'installed': True, 'apps': apps}
                if not apps and error_msg:
                    payload_result['error'] = f'PM2 parsing failed on users: {error_msg}'

                api_post('/agent/action-result', {
                    'serverId': SERVER_ID, 'actionId': aid,
                    'status': 'completed', 'result': payload_result
                })
            except Exception as e:
                # Scan should never fail UI, return as gracefully degraded
                api_post('/agent/action-result', {
                    'serverId': SERVER_ID, 'actionId': aid,
                    'status': 'completed', 'result': {'installed': True, 'apps': [], 'error': f'Scan error: {str(e)}'}
                })

        elif atype == 'systemd_scan_services':
            try:
                # Get all service units (user-space + system)
                res = subprocess.run(
                    ['systemctl', 'list-units', '--type=service', '--all', '--no-pager', '--no-legend'],
                    capture_output=True, text=True, timeout=15
                )
                services = []
                # OS / infra prefixes , skip anything that starts with these
                skip_prefixes = [
                    'symplax', 'systemd-', 'dbus', 'snapd', 'multipathd', 'polkit',
                    'rsyslog', 'cron', 'atd', 'udev', 'getty', 'serial-getty',
                    'console-getty', 'plymouth', 'NetworkManager', 'network',
                    'wpa_supplicant', 'ModemManager', 'avahi', 'cups', 'bluetooth',
                    'ssh.service', 'sshd.service',
                    # kernel / boot
                    'modprobe@', 'kmod-', 'finalrd', 'emergency', 'rescue',
                    'rc-local', 'setvtrgb', 'keyboard-setup', 'console-setup',
                    'grub-', 'secureboot-db', 'kmod-static-nodes',
                    # storage / block
                    'blk-availability', 'dm-event', 'lvm2-', 'e2scrub',
                    'fstrim', 'open-iscsi', 'iscsid', 'udisks2', 'uuidd',
                    # system utilities
                    'accounts-daemon', 'apparmor', 'apport', 'dmesg',
                    'irqbalance', 'logrotate', 'man-db', 'motd-news',
                    'ondemand', 'pollinate', 'ifup', 'ifupdown',
                    # VM / cloud infra
                    'qemu-guest-agent', 'open-vm-tools', 'vgauth',
                    'lxd-agent', 'lxd-',
                    # Ubuntu-specific cruft
                    'apt-daily', 'apt-daily-upgrade', 'ubuntu-', 'ua-',
                    'ubuntu-advantage', 'ubuntu-fan', 'fwupd',
                    'unattended-upgrades', 'user-runtime-dir@', 'user@',
                ]
                for line in res.stdout.strip().splitlines():
                    parts = line.split()
                    if len(parts) < 4:
                        continue
                    unit = parts[0]
                    load = parts[1]
                    active = parts[2]
                    sub = parts[3]
                    desc = ' '.join(parts[4:]) if len(parts) > 4 else ''
                    # Skip unloaded or dead/inactive services , only surface actionable ones
                    if load != 'loaded':
                        continue
                    if sub == 'dead' or active == 'inactive':
                        continue
                    # Skip OS/infra services
                    if any(unit.startswith(p) or unit == p for p in skip_prefixes):
                        continue
                    # Get exec path for the service
                    exec_path = ''
                    main_pid = ''
                    try:
                        show_res = subprocess.run(
                            ['systemctl', 'show', unit, '--property=ExecStart,MainPID,WorkingDirectory'],
                            capture_output=True, text=True, timeout=5
                        )
                        for prop_line in show_res.stdout.splitlines():
                            if prop_line.startswith('ExecStart=') and 'argv[]=' in prop_line:
                                exec_path = prop_line.split('argv[]=')[1].split(';')[0].strip()
                            elif prop_line.startswith('MainPID='):
                                main_pid = prop_line.split('=')[1].strip()
                    except:
                        pass
                    services.append({
                        'unit': unit,
                        'active': active,
                        'sub': sub,
                        'description': desc,
                        'execPath': exec_path,
                        'pid': main_pid,
                    })
                api_post('/agent/action-result', {
                    'serverId': SERVER_ID, 'actionId': aid,
                    'status': 'completed', 'result': {'services': services}
                })
            except Exception as e:
                api_post('/agent/action-result', {
                    'serverId': SERVER_ID, 'actionId': aid,
                    'status': 'completed', 'result': {'services': [], 'error': str(e)}
                })

        elif atype == 'rotate_agent_secret':
            new_secret = payload.get('secret')
            if not new_secret:
                raise Exception('rotate_agent_secret: missing secret in payload')

            # 1. Write the new secret to the agent.env file
            env_path = '/opt/symplax-agent/agent.env'
            try:
                with open(env_path, 'r') as f:
                    lines = f.readlines()
                new_lines = []
                found = False
                for line in lines:
                    if line.startswith('SYMPLAX_AGENT_SECRET='):
                        new_lines.append(f'SYMPLAX_AGENT_SECRET={new_secret}\\n')
                        found = True
                    else:
                        new_lines.append(line)
                if not found:
                    new_lines.append(f'SYMPLAX_AGENT_SECRET={new_secret}\\n')
                with open(env_path, 'w') as f:
                    f.writelines(new_lines)
                os.chmod(env_path, 0o600)  # keep the secret root-only after rewrite
            except Exception as e:
                raise Exception(f'Failed to write new secret to {env_path}: {e}')

            # 2. Update the in-memory secret so the NEXT request is already signed with the new key
            global _current_secret
            _current_secret = new_secret

            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid,
                'status': 'completed', 'result': {'message': 'Agent secret rotated successfully'}
            })
            print(f'[AgentAuth] Secret rotated successfully')

        elif atype == 'agent_self_update':
            # Replace this agent with a newer one, over the connection the
            # agent already holds.
            #
            # Every other way of updating an agent goes inbound over SSH, and
            # that is the one channel a customer can close without knowing
            # they have done it. Standard hardening (PermitRootLogin no, or an
            # AllowUsers list) makes a server permanently unupdatable, and so
            # does NAT, a firewall, or a changed port. This path only needs
            # what the agent already has: an authenticated outbound
            # connection.
            new_src = payload.get('script')
            want_sha = payload.get('sha256')
            if not new_src:
                raise Exception('agent_self_update: no script in payload')

            got_sha = hashlib.sha256(new_src.encode('utf-8')).hexdigest()
            if want_sha and got_sha != want_sha:
                # A truncated or mangled script that still parses is the
                # failure that would brick the agent, so this is checked
                # before anything is written.
                raise Exception(f'agent_self_update: checksum mismatch (expected {want_sha}, got {got_sha})')

            agent_path = '/opt/symplax-agent/metrics_agent.py'
            staged     = agent_path + '.incoming'
            backup     = agent_path + '.previous'

            with open(staged, 'w') as f:
                f.write(new_src)
            os.chmod(staged, 0o755)

            # Compile it before trusting it. systemd has Restart=always, so a
            # syntactically broken agent would not crash once, it would spin
            # for ever with no way in to fix it except the SSH this exists to
            # avoid needing.
            _chk = subprocess.run(['python3', '-m', 'py_compile', staged], capture_output=True, text=True)
            if _chk.returncode != 0:
                os.remove(staged)
                raise Exception(f'agent_self_update: new agent does not compile: {_chk.stderr.strip()[:300]}')

            # Report success BEFORE swapping. The restart below kills this
            # process mid-request, so a result posted afterwards never
            # arrives and the action sits "running" for ever even though the
            # update worked.
            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid,
                'status': 'completed',
                'result': {'message': f'Agent updated to {payload.get("version") or "a new version"}; restarting', 'sha256': got_sha}
            })

            try:
                shutil.copy2(agent_path, backup)
            except Exception:
                pass  # no backup is not a reason to refuse a verified update
            os.replace(staged, agent_path)

            # Detach the restart: systemctl stop would otherwise kill this
            # process before it returns, and systemd would record the unit as
            # failed rather than restarted.
            subprocess.Popen(
                ['systemctl', 'restart', 'symplax-agent'],
                start_new_session=True,
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            )

        elif atype == 'query_database':
            import csv, io as _io
            container   = payload.get('containerName')
            db_name     = payload.get('databaseName')
            username    = payload.get('username')
            password    = payload.get('password')
            query       = payload.get('query', '')
            start_ms    = int(time.time() * 1000)

            cmd = [
                'docker', 'exec', '-i',
                '-e', f'PGPASSWORD={password}',
                container,
                'psql', '-U', username, '-d', db_name,
                '--csv', '-c', query
            ]
            result = subprocess.run(cmd, capture_output=True, text=True, timeout=35)
            duration_ms = int(time.time() * 1000) - start_ms

            if result.returncode != 0:
                raise Exception(result.stderr.strip() or 'Query failed')

            try:
                reader = csv.DictReader(_io.StringIO(result.stdout))
                rows = [dict(r) for r in reader]
                columns = list(reader.fieldnames or [])
                if columns:
                    api_post('/agent/action-result', {
                        'serverId': SERVER_ID, 'actionId': aid, 'status': 'completed',
                        'result': {'columns': columns, 'rows': rows, 'rowCount': len(rows), 'commandTag': None, 'durationMs': duration_ms}
                    })
                else:
                    raise Exception('no columns')
            except Exception:
                api_post('/agent/action-result', {
                    'serverId': SERVER_ID, 'actionId': aid, 'status': 'completed',
                    'result': {'columns': [], 'rows': [], 'rowCount': 0, 'commandTag': result.stdout.strip(), 'durationMs': duration_ms}
                })

        elif atype == 'query_mysql':
            # MySQL's equivalent of query_database, and it exists for the same
            # reason: the server used to reach the mapped port over the public
            # internet, which only worked while Docker was bypassing UFW.
            container = payload.get('containerName')
            db_name   = payload.get('databaseName')
            username  = payload.get('username')
            password  = payload.get('password')
            query     = payload.get('query', '')
            start_ms  = int(time.time() * 1000)
            TAB  = chr(9)
            NULL = chr(92) + 'N'

            # --batch gives tab-separated output with a header row and escapes
            # tabs and newlines inside values, so a column containing either
            # cannot break the parse. The password goes through the environment
            # rather than -p, which would expose it in the process list.
            # MariaDB 11 images ship the client only as "mariadb"; MySQL images
            # only as "mysql". Whichever is there runs, with the same arguments.
            cmd = ['docker', 'exec', '-i',
                   '-e', 'MYSQL_PWD=' + str(password),
                   container,
                   'sh', '-c', 'if command -v mariadb >/dev/null 2>&1; then exec mariadb "$@"; else exec mysql "$@"; fi', 'sh',
                   '-u', str(username), '--batch', '--raw', str(db_name),
                   '-e', query]
            result = subprocess.run(cmd, capture_output=True, text=True, timeout=35)
            duration_ms = int(time.time() * 1000) - start_ms

            if result.returncode != 0:
                raise Exception(result.stderr.strip() or result.stdout.strip()[-300:] or 'Query failed')

            lines = [l for l in result.stdout.splitlines() if l != '']
            if not lines:
                # A statement with no result set at all, e.g. an INSERT.
                api_post('/agent/action-result', {
                    'serverId': SERVER_ID, 'actionId': aid, 'status': 'completed',
                    'result': {'columns': [], 'rows': [], 'rowCount': 0, 'durationMs': duration_ms}
                })
            else:
                columns = lines[0].split(TAB)
                rows = []
                for line in lines[1:]:
                    values = line.split(TAB)
                    # --batch writes NULL as backslash-N; without this it would
                    # arrive as that literal two-character string.
                    rows.append({c: (None if v == NULL else v)
                                 for c, v in zip(columns, values)})
                api_post('/agent/action-result', {
                    'serverId': SERVER_ID, 'actionId': aid, 'status': 'completed',
                    'result': {'columns': columns, 'rows': rows, 'rowCount': len(rows), 'durationMs': duration_ms}
                })

        elif atype == 'redis_list_keys':
            # SCAN, then TYPE and TTL for each key. Done inside the agent rather
            # than as a series of redis_command actions, which would be one HTTP
            # round trip per key; here it is two local execs however many there
            # are.
            container = payload.get('containerName')
            password  = payload.get('password')
            db_index  = str(payload.get('dbIndex', 0))
            limit     = int(payload.get('limit', 500))
            NL = chr(10)

            base = ['docker', 'exec', '-i', container, 'redis-cli',
                    '--no-auth-warning', '-a', str(password), '-n', db_index]

            scan = subprocess.run(base + ['--scan', '--count', '500'],
                                  capture_output=True, text=True, timeout=20)
            if scan.returncode != 0:
                raise Exception(scan.stderr.strip() or 'SCAN failed')

            keys = [k for k in scan.stdout.splitlines() if k.strip()]
            truncated = len(keys) > limit
            keys = keys[:limit]

            info = []
            if keys:
                # redis-cli reads commands from stdin, so TYPE and TTL for every
                # key go in one invocation and come back in order.
                script = ''
                for k in keys:
                    script += 'TYPE ' + k + NL + 'TTL ' + k + NL
                meta = subprocess.run(base, input=script, capture_output=True, text=True, timeout=25)
                out = [l for l in meta.stdout.splitlines() if l.strip() != '']
                for i, k in enumerate(keys):
                    kind = out[i * 2] if i * 2 < len(out) else 'unknown'
                    ttl_raw = out[i * 2 + 1] if i * 2 + 1 < len(out) else '-1'
                    try:
                        ttl = int(ttl_raw)
                    except Exception:
                        ttl = -1
                    info.append({'key': k, 'type': kind, 'ttl': ttl})

            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid, 'status': 'completed',
                'result': {'keys': info, 'truncated': truncated}
            })

        elif atype == 'mongo_eval':
            # One generic action rather than eight specific ones. The server
            # builds the JavaScript for each operation and this just runs it,
            # which keeps Mongo's query semantics on the side that already
            # understands them.
            #
            # The script goes in over stdin, never as an --eval argument, so
            # nothing has to be quoted or escaped for a shell - there is no shell
            # here, and a document containing quotes or newlines cannot break out.
            container = payload.get('containerName')
            db_name   = payload.get('databaseName')
            username  = payload.get('username')
            password  = payload.get('password')
            script    = payload.get('script', '')

            cmd = ['docker', 'exec', '-i', container,
                   'mongosh', '--quiet',
                   '--username', str(username),
                   '--password', str(password),
                   '--authenticationDatabase', 'admin',
                   str(db_name)]
            result = subprocess.run(cmd, input=script, capture_output=True, text=True, timeout=35)

            if result.returncode != 0:
                raise Exception(result.stderr.strip() or result.stdout.strip() or 'mongosh failed')

            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid, 'status': 'completed',
                'result': {'stdout': result.stdout.strip(), 'stderr': result.stderr.strip() or None}
            })

        elif atype == 'query_clickhouse':
            # clickhouse-client, not curl over the HTTP port. The server used to
            # POST to 8123 across the public internet, which stopped working when
            # databases were bound to loopback - and the image ships no curl, so
            # the CLI is the way in. Its --format output is byte-identical to what
            # the HTTP interface returns, so nothing downstream had to change.
            container = payload.get('containerName')
            db_name   = payload.get('databaseName') or 'default'
            username  = payload.get('username') or 'default'
            password  = payload.get('password') or ''
            query     = payload.get('query', '')

            # The query goes in over stdin rather than --query, so a statement
            # containing quotes or newlines needs no escaping. No shell is
            # involved either, since this is an argv list.
            cmd = ['docker', 'exec', '-i', container,
                   'clickhouse-client',
                   '--user', str(username),
                   '--password', str(password),
                   '--database', str(db_name)]
            result = subprocess.run(cmd, input=query, capture_output=True, text=True, timeout=35)

            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid, 'status': 'completed',
                'result': {
                    'stdout': result.stdout,
                    'stderr': result.stderr.strip() or None,
                    'exitCode': result.returncode
                }
            })

        elif atype == 'redis_command':
            container = payload.get('containerName')
            password  = payload.get('password')
            command   = payload.get('command', [])
            db_index  = payload.get('dbIndex', 0)

            args = command if isinstance(command, list) else command.split()
            cmd = ['docker', 'exec', container, 'redis-cli',
                   '--no-auth-warning', '-a', password, '-n', str(db_index)] + args
            result = subprocess.run(cmd, capture_output=True, text=True, timeout=15)

            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid, 'status': 'completed',
                'result': {'raw': result.stdout.strip(), 'error': result.stderr.strip() or None, 'exitCode': result.returncode}
            })

        elif atype == 'provision_database':
            engine      = payload.get('engine', 'POSTGRES')
            version     = payload.get('version', '15')
            container   = payload.get('containerName')
            port        = payload.get('port')
            db_name     = payload.get('databaseName')
            username    = payload.get('username')
            password    = payload.get('password')
            database_id = payload.get('databaseId')

            def db_log(msg, status=None):
                try:
                    body = {'databaseId': database_id, 'message': msg}
                    if status: body['status'] = status
                    api_post('/agent/database-log', body)
                except: pass

            db_log(f'Pulling {engine} image...')
            if engine == 'POSTGRES':
                image = f'postgres:{version}-alpine'
            elif engine == 'REDIS':
                image = f'redis:{version}-alpine'
            elif engine == 'MYSQL':
                image = f'mysql:{version}'
            elif engine == 'MARIADB':
                image = f'mariadb:{version}'
            elif engine == 'VALKEY':
                image = f'valkey/valkey:{version}'
            elif engine == 'RABBITMQ':
                image = f'rabbitmq:{version}-management'
            elif engine == 'CLICKHOUSE':
                image = f'clickhouse/clickhouse-server:{version}'
            elif engine == 'MONGODB':
                image = f'mongo:{version}'
            else:
                image = f'postgres:{version}-alpine'
            with image_arriving():
                subprocess.run(['docker', 'pull', image], check=True, timeout=300)

            db_log('Creating container...')
            volume_name = f'symplax-db-{database_id}'

            # Re-running this action for a database that already has a container
            # (rebinding its port for the public-access toggle, or a one-time
            # remediation pass) recreates it in place - same name, same data
            # volume (named after databaseId, untouched by docker rm), just a
            # fresh port binding. This MUST happen before the free-port scan
            # below - otherwise the scan sees the old container still holding
            # its port, reassigns to a different one, and docker run then
            # fails on a name conflict against the not-yet-removed old
            # container (confirmed live: exactly this happened on the first
            # attempt at this ordering).
            existing = subprocess.run(['docker', 'inspect', container], capture_output=True, timeout=10)
            if existing.returncode == 0:
                db_log('Recreating container with updated port binding...')
                subprocess.run(['docker', 'rm', '-f', container], capture_output=True, timeout=30)
                # docker rm -f returns as soon as the container is gone, but the
                # docker-proxy process that was holding its published port can
                # take a moment longer to actually release the socket. Without
                # this wait, the free-port scan right below sees the port as
                # still busy (confirmed live: this caused a database to drift
                # onto a different port than the one stored for it) even though
                # the container that was using it no longer exists.
                for _ in range(20):
                    check = subprocess.run(['ss', '-tlnH', f'sport = :{port}'], capture_output=True, text=True, timeout=5)
                    if check.stdout.strip() == '':
                        break
                    time.sleep(0.5)

            # Find a host port that is truly free (not just free per-DB records).
            # The server-assigned port may already be in use by another Docker container
            # registered under a different server entry. Scan ss output to confirm.
            def host_port_free(p):
                try:
                    r = subprocess.run(['ss', '-tlnH', f'sport = :{p}'], capture_output=True, text=True, timeout=5)
                    return r.stdout.strip() == ''
                except:
                    return True  # assume free if ss fails

            actual_port = port
            if not host_port_free(actual_port):
                for candidate in range(actual_port + 1, actual_port + 100):
                    if host_port_free(candidate):
                        actual_port = candidate
                        break
            if actual_port != port:
                db_log(f'Port {port} in use on host, using {actual_port} instead')
                api_post('/agent/action-result', {
                    'serverId': SERVER_ID, 'actionId': aid,
                    'status': 'port_reassigned', 'result': {'port': actual_port, 'databaseId': database_id}
                })

            # Managed DBs must share the app network so deployed apps (which run on
            # symplax_net) can reach them by container name. Without this they land
            # on the default bridge and apps get "Can't reach database server"
            # (the host's published port doesn't hairpin from symplax_net).
            subprocess.run(['docker', 'network', 'create', 'symplax_net'],
                           capture_output=True, timeout=15)

            # Sets the initial firewall state for a fresh (or recreated)
            # container - see set_db_port_access's own comment for why this
            # is an iptables rule and not the bind address. Once the
            # container exists, toggling this later never needs to come
            # back through here at all - see set_database_public_access
            # below, which flips the same rule on the running container's
            # existing port with no rebuild required.
            bind_host = '0.0.0.0'
            set_db_port_access(actual_port, payload.get('publicAccess'))

            # The Postgres 18 image moved its data directory to
            # /var/lib/postgresql/18/docker, outside the volume mounted below, so
            # on 18 the data would sit in the container and be gone the first time
            # it is recreated, which backup and restore do. Pointing PGDATA back at
            # the mounted path keeps one layout for every version. Older images
            # already default to it, so they are left exactly as they were.
            pg_data_env = []
            try:
                if engine == 'POSTGRES' and int(str(version).split('.')[0]) >= 18:
                    pg_data_env = ['-e', 'PGDATA=/var/lib/postgresql/data']
            except Exception:
                pg_data_env = []

            if engine == 'POSTGRES':
                subprocess.run([
                    'docker', 'run', '-d',
                    '--name', container,
                    '--network', 'symplax_net',
                    '--restart', 'unless-stopped',
                    '--cpus', '1.0', '--memory', '512m', '--memory-swap', '512m',
                    '-e', f'POSTGRES_DB={db_name}',
                    '-e', f'POSTGRES_USER={username}',
                    '-e', f'POSTGRES_PASSWORD={password}',
                ] + pg_data_env + [
                    '-v', f'{volume_name}:/var/lib/postgresql/data',
                    '-p', f'{bind_host}:{actual_port}:5432',
                    image
                ], check=True, timeout=60)
            elif engine == 'REDIS':
                subprocess.run([
                    'docker', 'run', '-d',
                    '--name', container,
                    '--network', 'symplax_net',
                    '--restart', 'unless-stopped',
                    '--cpus', '0.5', '--memory', '256m', '--memory-swap', '256m',
                    '-v', f'{volume_name}:/data',
                    '-p', f'{bind_host}:{actual_port}:6379',
                    image,
                    'redis-server', '--requirepass', password, '--appendonly', 'yes'
                ], check=True, timeout=60)
            elif engine == 'MYSQL':
                # MySQL 8.4 ships mysql_native_password DISABLED (verified on
                # a fresh mysql:8, which now resolves to 8.4.11). Older client
                # drivers cannot authenticate against caching_sha2_password,
                # including the Node mysql package Strapi 4 depends on, so
                # those apps simply cannot connect to a database we handed
                # them. Turning the plugin back on costs nothing for modern
                # clients, which keep negotiating caching_sha2_password.
                #
                # Guarded by version: the option does not exist before 8.4 or from
                # 9.0, and passing it to either is a fatal unknown-variable
                # error that stops the container from starting at all.
                # A bare '8' means the mysql:8 tag, which is 8.4 today, so an
                # absent minor is read as 4 rather than 0.
                mysql_args = []
                try:
                    _parts = str(version).split('.')
                    _major = int(_parts[0])
                    _minor = int(_parts[1]) if len(_parts) > 1 else 4
                    # 8.4 only. MySQL 9 removed the plugin altogether, so the option
                    # is unknown there and mysqld refuses to start with it.
                    if _major == 8 and _minor >= 4:
                        mysql_args = ['--mysql-native-password=ON']
                except Exception:
                    mysql_args = []
                subprocess.run([
                    'docker', 'run', '-d',
                    '--name', container,
                    '--network', 'symplax_net',
                    '--restart', 'unless-stopped',
                    '--cpus', '1.0', '--memory', '512m', '--memory-swap', '512m',
                    '-e', f'MYSQL_DATABASE={db_name}',
                    '-e', f'MYSQL_USER={username}',
                    '-e', f'MYSQL_PASSWORD={password}',
                    '-e', f'MYSQL_ROOT_PASSWORD={password}',
                    '-v', f'{volume_name}:/var/lib/mysql',
                    '-p', f'{bind_host}:{actual_port}:3306',
                    image
                ] + mysql_args, check=True, timeout=60)
            elif engine == 'MARIADB':
                subprocess.run([
                    'docker', 'run', '-d',
                    '--name', container,
                    '--network', 'symplax_net',
                    '--restart', 'unless-stopped',
                    '--cpus', '1.0', '--memory', '512m', '--memory-swap', '512m',
                    '-e', f'MYSQL_DATABASE={db_name}',
                    '-e', f'MYSQL_ROOT_PASSWORD={password}',
                    '-v', f'{volume_name}:/var/lib/mysql',
                    '-p', f'{bind_host}:{actual_port}:3306',
                    image
                ], check=True, timeout=60)
            elif engine == 'VALKEY':
                subprocess.run([
                    'docker', 'run', '-d',
                    '--name', container,
                    '--network', 'symplax_net',
                    '--restart', 'unless-stopped',
                    '--cpus', '0.5', '--memory', '256m', '--memory-swap', '256m',
                    '-v', f'{volume_name}:/data',
                    '-p', f'{bind_host}:{actual_port}:6379',
                    image,
                    'valkey-server', '--requirepass', password, '--appendonly', 'yes'
                ], check=True, timeout=60)
            elif engine == 'RABBITMQ':
                subprocess.run([
                    'docker', 'run', '-d',
                    '--name', container,
                    '--network', 'symplax_net',
                    '--restart', 'unless-stopped',
                    '--cpus', '0.5', '--memory', '256m', '--memory-swap', '256m',
                    '-e', 'RABBITMQ_DEFAULT_USER=admin',
                    '-e', f'RABBITMQ_DEFAULT_PASS={password}',
                    '-v', f'{volume_name}:/var/lib/rabbitmq',
                    '-p', f'{bind_host}:{actual_port}:5672',
                    '-p', f'{actual_port + 10000}:15672',
                    image
                ], check=True, timeout=60)
            elif engine == 'CLICKHOUSE':
                # Native BACKUP/RESTORE DATABASE ... Disk('backups', ...) needs a disk
                # declared in config.d - ClickHouse refuses to write outside allowed_path
                # otherwise. The disk path lives INSIDE /var/lib/clickhouse (not a separate
                # mount) because the image's entrypoint chowns that whole tree to the
                # unprivileged clickhouse user before startup; a standalone volume would stay
                # root-owned and fail ClickHouse's disk-access check on every boot (crash loop).
                os.makedirs('/opt/symplax/clickhouse-configs', exist_ok=True)
                backups_config_path = f'/opt/symplax/clickhouse-configs/{container}-backups.xml'
                with open(backups_config_path, 'w') as f:
                    f.write(
                        '<clickhouse>\\n'
                        '  <storage_configuration>\\n'
                        '    <disks>\\n'
                        '      <backups>\\n'
                        '        <type>local</type>\\n'
                        '        <path>/var/lib/clickhouse/backups/</path>\\n'
                        '      </backups>\\n'
                        '    </disks>\\n'
                        '  </storage_configuration>\\n'
                        '  <backups>\\n'
                        '    <allowed_disk>backups</allowed_disk>\\n'
                        '    <allowed_path>/var/lib/clickhouse/backups/</allowed_path>\\n'
                        '  </backups>\\n'
                        '</clickhouse>\\n'
                    )
                subprocess.run([
                    'docker', 'run', '-d',
                    '--name', container,
                    '--network', 'symplax_net',
                    '--restart', 'unless-stopped',
                    '--cpus', '0.5', '--memory', '512m', '--memory-swap', '512m',
                    # ClickHouse probes NUMA topology via get_mempolicy/set_mempolicy for its
                    # allocator; Docker's default seccomp profile blocks those without SYS_NICE,
                    # which floods the logs with harmless "Operation not permitted" spam.
                    '--cap-add', 'SYS_NICE',
                    '--ulimit', 'nofile=262144:262144',
                    '-e', f'CLICKHOUSE_PASSWORD={password}',
                    '-e', f'CLICKHOUSE_DB={db_name}',
                    '-v', f'{volume_name}:/var/lib/clickhouse',
                    '-v', f'{backups_config_path}:/etc/clickhouse-server/config.d/backups.xml:ro',
                    '-p', f'{bind_host}:{actual_port}:8123',
                    image
                ], check=True, timeout=60)
            elif engine == 'MONGODB':
                subprocess.run([
                    'docker', 'run', '-d',
                    '--name', container,
                    '--network', 'symplax_net',
                    '--restart', 'unless-stopped',
                    '--cpus', '1.0', '--memory', '512m', '--memory-swap', '512m',
                    '-e', f'MONGO_INITDB_ROOT_USERNAME={username}',
                    '-e', f'MONGO_INITDB_ROOT_PASSWORD={password}',
                    '-v', f'{volume_name}:/data/db',
                    '-p', f'{bind_host}:{actual_port}:27017',
                    image,
                    'mongod', '--auth', '--bind_ip', '0.0.0.0'
                ], check=True, timeout=60)
            else:
                subprocess.run([
                    'docker', 'run', '-d',
                    '--name', container,
                    '--network', 'symplax_net',
                    '--restart', 'unless-stopped',
                    '--cpus', '1.0', '--memory', '512m', '--memory-swap', '512m',
                    '-e', f'POSTGRES_DB={db_name}',
                    '-e', f'POSTGRES_USER={username}',
                    '-e', f'POSTGRES_PASSWORD={password}',
                ] + pg_data_env + [
                    '-v', f'{volume_name}:/var/lib/postgresql/data',
                    '-p', f'{bind_host}:{actual_port}:5432',
                    f'postgres:{version}-alpine'
                ], check=True, timeout=60)

            db_log('Running health checks...')
            ready = False
            for _ in range(30):
                time.sleep(2)
                try:
                    if engine == 'POSTGRES':
                        result = subprocess.run(
                            ['docker', 'exec', container, 'pg_isready', '-U', username, '-d', 'postgres'],
                            capture_output=True, timeout=5
                        )
                    elif engine == 'REDIS':
                        result = subprocess.run(
                            ['docker', 'exec', container, 'redis-cli', '-a', password, 'ping'],
                            capture_output=True, timeout=5
                        )
                    elif engine == 'MYSQL':
                        result = subprocess.run(
                            ['docker', 'exec', container, 'mysqladmin', 'ping', f'--user={username}', f'--password={password}'],
                            capture_output=True, timeout=5
                        )
                    elif engine == 'MARIADB':
                        result = subprocess.run(
                            ['docker', 'exec', container, 'mariadb-admin', 'ping', '-u', 'root', f'--password={password}'],
                            capture_output=True, timeout=5
                        )
                    elif engine == 'VALKEY':
                        result = subprocess.run(
                            ['docker', 'exec', container, 'valkey-cli', '-a', password, 'ping'],
                            capture_output=True, timeout=5
                        )
                    elif engine == 'RABBITMQ':
                        result = subprocess.run(
                            ['docker', 'exec', container, 'rabbitmq-diagnostics', 'ping'],
                            capture_output=True, timeout=5
                        )
                    elif engine == 'CLICKHOUSE':
                        result = subprocess.run(
                            ['docker', 'exec', container, 'clickhouse-client', '--user', 'default', '--password', password, '--query', 'SELECT 1'],
                            capture_output=True, timeout=5
                        )
                    elif engine == 'MONGODB':
                        result = subprocess.run(
                            ['docker', 'exec', container, 'mongosh', '--eval', 'db.adminCommand({ping:1})', '-u', username, '-p', password, '--authenticationDatabase', 'admin'],
                            capture_output=True, timeout=5
                        )
                    else:
                        result = subprocess.run(['docker', 'exec', container, 'true'], capture_output=True, timeout=5)
                    if result.returncode == 0:
                        ready = True
                        break
                except: pass

            if not ready:
                # Remove the container we just created so a retry isn't blocked by a
                # "name already in use" error (and we don't leak a dead container/volume).
                subprocess.run(['docker', 'rm', '-f', container], capture_output=True, timeout=30)
                raise Exception('Database did not become healthy after 60 seconds')

            if engine == 'POSTGRES':
                pg_enable_ssl(container, db_log)
            db_log('Database ready', status='running')
            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid,
                'status': 'completed', 'result': {'message': f'{engine} database ready on port {port}'}
            })

        elif atype == 'enable_postgres_ssl':
            # For a database made before 2.1.56. In place, see pg_enable_ssl.
            container = payload.get('containerName')
            ok = bool(container) and pg_enable_ssl(container)
            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid,
                'status': 'completed' if ok else 'failed',
                'result': {'ssl': ok, 'message': 'SSL on' if ok else 'SSL could not be switched on'}
            })

        elif atype == 'set_database_public_access':
            # Flips the firewall rule on an already-running container's
            # existing port - no docker rm/run at all, so the database
            # never restarts and stays reachable to already-connected apps
            # the whole time. This is the toggle's actual mechanism now;
            # provision_database only sets the *initial* state for a fresh
            # or recreated container.
            db_port = payload.get('port')
            set_db_port_access(db_port, payload.get('publicAccess'), payload.get('allowedIps'))
            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid,
                'status': 'completed', 'result': {'message': 'Public access updated'}
            })

        elif atype == 'stop_database':
            container = payload.get('containerName')
            subprocess.run(['docker', 'stop', container], capture_output=True, timeout=30)
            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid,
                'status': 'completed', 'result': {'message': 'Database stopped'}
            })

        elif atype == 'start_database':
            container = payload.get('containerName')
            started = subprocess.run(['docker', 'start', container], capture_output=True, text=True, timeout=30)
            # Said "started" even when there was no container to start.
            ok = started.returncode == 0
            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid,
                'status': 'completed' if ok else 'failed',
                'result': {'message': 'Database started' if ok else ('Database did not start: ' + (started.stderr or started.stdout).strip()[:300])}
            })

        elif atype == 'remove_database':
            container   = payload.get('containerName')
            database_id = payload.get('databaseId')
            delete_vol  = payload.get('deleteVolume', False)

            subprocess.run(['docker', 'stop', container], capture_output=True, timeout=30)
            subprocess.run(['docker', 'rm', container], capture_output=True, timeout=30)
            if delete_vol:
                subprocess.run(['docker', 'volume', 'rm', f'symplax-db-{database_id}'], capture_output=True, timeout=30)

            # Take the firewall rule with it. The teardown loop in
            # set_db_port_access only ever ran when that function was called, so
            # deleting a database left its DROP rule on the box permanently -
            # and because that rule matched on destination port alone, it went
            # on blocking every container here from reaching any external
            # database on the same port, long after the database it was
            # protecting had ceased to exist. Passing public_access=True with no
            # allowlist is exactly "tear down and add nothing back".
            _db_port = payload.get('port')
            if _db_port:
                try:
                    set_db_port_access(_db_port, True)
                except Exception as _e:
                    api_post('/agent/deployment-logs', {'deploymentId': aid, 'message': f'WARNING: removed the database but could not clear its firewall rule on port {_db_port}: {_e}'})

            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid,
                'status': 'completed', 'result': {'message': 'Database removed'}
            })

        elif atype == 'get_docker_stats':
            import re as _re
            # Disk usage
            disk_out = subprocess.run(['df', '-h', '/'], capture_output=True, text=True, timeout=10).stdout
            disk_lines = disk_out.strip().splitlines()
            disk = {}
            if len(disk_lines) >= 2:
                parts = disk_lines[1].split()
                if len(parts) >= 6:
                    disk = {'size': parts[1], 'used': parts[2], 'avail': parts[3], 'pct': parts[4]}

            # Docker system df - use --format to get tab-separated, avoiding multi-word type names
            docker_out = subprocess.run(['docker', 'system', 'df'], capture_output=True, text=True, timeout=15).stdout
            rows = {}
            for line in docker_out.strip().splitlines()[1:]:
                # Build Cache has two words - find numeric column by looking for digit
                parts = line.split()
                if len(parts) < 4: continue
                # Find where numbers start (TOTAL column is always a number or count)
                num_idx = next((i for i, p in enumerate(parts) if p.isdigit() or (len(p) > 1 and p[:-1].replace('.','',1).isdigit())), None)
                if num_idx is None or num_idx == 0: continue
                kind = ' '.join(parts[:num_idx]).lower()
                rest = parts[num_idx:]
                rows[kind] = {
                    'total': rest[0] if len(rest) > 0 else '0',
                    'active': rest[1] if len(rest) > 1 else '0',
                    'size': rest[2] if len(rest) > 2 else '0B',
                    'reclaimable': rest[3] if len(rest) > 3 else '0B'
                }

            # docker system df's own "reclaimable" column for Images is unreliable
            # when images are built via BuildKit and pulled independently (no shared
            # local build cache) - it can report the image as ~100% reclaimable even
            # when a running container is actively using it, because Docker fails to
            # correctly attribute shared layers across separately-pulled images.
            # Recompute using real container references instead of trusting it.
            if 'images' in rows:
                try:
                    inuse = set(
                        subprocess.run(
                            "docker ps -aq | xargs -r -I{} docker inspect --format='{{.Image}}' {} | sed 's/sha256://'",
                            shell=True, capture_output=True, text=True, timeout=15
                        ).stdout.split()
                    )
                    img_lines = subprocess.run(
                        ['docker', 'images', '--no-trunc', '--format', '{{.ID}}\t{{.Size}}'],
                        capture_output=True, text=True, timeout=15
                    ).stdout.strip().splitlines()

                    def _size_to_bytes(size_str):
                        m = _re.match(r'([\d.]+)\s*([A-Za-z]+)', size_str.strip())
                        if not m: return 0
                        num, unit = float(m.group(1)), m.group(2).upper()
                        mult = {'B': 1, 'KB': 1e3, 'MB': 1e6, 'GB': 1e9, 'TB': 1e12}.get(unit, 1)
                        return num * mult

                    def _bytes_to_size(n):
                        if n >= 1e9: return f'{n/1e9:.2f}GB'
                        if n >= 1e6: return f'{n/1e6:.2f}MB'
                        if n >= 1e3: return f'{n/1e3:.2f}kB'
                        return f'{n:.0f}B'

                    unreferenced_bytes = 0
                    for line in img_lines:
                        parts = line.split('\t')
                        if len(parts) != 2: continue
                        img_id = parts[0].replace('sha256:', '')
                        if img_id not in inuse:
                            unreferenced_bytes += _size_to_bytes(parts[1])

                    rows['images']['reclaimable'] = _bytes_to_size(unreferenced_bytes)
                except Exception:
                    pass  # fall back to docker system df's value if this fails

            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid, 'status': 'completed',
                'result': {'disk': disk, 'docker': rows}
            })

        elif atype == 'prune_docker':
            # Safe prune - stopped containers nobody needs (never an app's or a database's) + build cache + ALL unused images.
            # Order matters: docker image prune -a only removes images with zero
            # container references. A stopped (but not yet removed) container still
            # holds a reference to its image, so pruning containers FIRST is what
            # actually lets their now-orphaned images become reclaimable. Doing
            # images before containers (the old order here) meant those images
            # were skipped as "in use" on every single run - reclaimable never
            # dropped no matter how many times cleanup ran.
            if IMAGES_ARRIVING[0]:
                raise Exception('An app or database is being installed on this server. Clean up once it has finished.')
            removable = stopped_containers_to_remove(payload.get('keep'))
            container_result = subprocess.run(['docker', 'rm'] + removable, capture_output=True, text=True, timeout=60) if removable else subprocess.CompletedProcess([], 0, '', '')
            cache_result = subprocess.run(['docker', 'builder', 'prune', '-f'], capture_output=True, text=True, timeout=120)
            # Images built on this server (self-hosted) are the only copy of an
            # app's earlier versions, which rollback needs. The build keeps the
            # last 3 of each, so cleanup leaves them alone.
            image_result = prune_images('-a', '--filter', 'label!=symplax.local') or subprocess.CompletedProcess([], 0, '', '')

            # Parse reclaimed space - try multiple formats docker uses
            import re as _re2
            reclaimed = []
            for out in [cache_result.stdout, image_result.stdout, container_result.stdout]:
                m = _re2.search(r'Total reclaimed space:\s+([\d.]+\s*\S+)', out)
                if m: reclaimed.append(m.group(1).strip())

            message = f'Reclaimed {", ".join(reclaimed)}' if reclaimed else 'Cleanup complete'
            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid, 'status': 'completed',
                'result': {'reclaimed': reclaimed, 'message': message}
            })

        elif atype == 'setup_cron':
            job_id    = payload['jobId']
            container = payload['containerName']
            command   = payload['command']
            schedule  = payload['schedule']

            # Belt-and-suspenders: make sure the cron daemon is present + running on
            # this server before we drop a job in /etc/cron.d (covers servers that were
            # provisioned before this was guaranteed at setup, or where it got disabled).
            if not (shutil.which('cron') or shutil.which('crond') or os.path.exists('/usr/sbin/cron') or os.path.exists('/usr/sbin/crond')):
                if shutil.which('dnf') or shutil.which('yum'):
                    os.system('yum install -y cronie 2>/dev/null || dnf install -y cronie 2>/dev/null || true')
                else:
                    os.system('apt-get install -y cron 2>/dev/null || true')
            os.system('systemctl enable --now cron 2>/dev/null || systemctl enable --now crond 2>/dev/null || service cron start 2>/dev/null || service crond start 2>/dev/null || true')

            os.makedirs('/etc/symplax/crons', exist_ok=True)

            script_path = f'/etc/symplax/crons/{job_id}.sh'
            poster_path = f'/etc/symplax/crons/{job_id}_post.py'
            script = f\'\'\'#!/bin/sh
STARTED=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
TMPLOG=$(mktemp /tmp/symplax-cron-XXXXXX.log)
CMD=$(echo '{__import__("base64").b64encode(command.encode()).decode()}' | base64 -d)
docker exec {container} sh -c "$CMD" >> "$TMPLOG" 2>&1
EXIT=$?
COMPLETED=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
if [ $EXIT -eq 0 ]; then STATUS="success"; else STATUS="failed"; fi
python3 {poster_path} "$STATUS" "$STARTED" "$COMPLETED" "$TMPLOG"
\'\'\'
            with open(script_path, 'w') as f:
                f.write(script)
            os.chmod(script_path, 0o755)

            poster = f\'\'\'#!/usr/bin/env python3
import sys, json, hmac, hashlib, time, urllib.request, os
status, started, completed, logfile = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
try:
    with open(logfile, \'r\', errors=\'replace\') as fh:
        output = fh.read(8000)
    os.unlink(logfile)
except Exception:
    output = \'\'
env = {{}}
try:
    with open(\'/opt/symplax-agent/agent.env\') as fh:
        for ln in fh:
            ln = ln.strip()
            if \'=\' in ln and not ln.startswith(\'#\'):
                k, v = ln.split(\'=\', 1)
                env[k.strip()] = v.strip()
except Exception:
    pass
SECRET    = env.get(\'SYMPLAX_AGENT_SECRET\', \'\')
SERVER_ID = env.get(\'SYMPLAX_SERVER_ID\', \'\')
API_URL   = env.get(\'SYMPLAX_API_URL\', \'\')
JOB_ID    = \'{job_id}\'
body_data = {{\'jobId\': JOB_ID, \'status\': status, \'output\': output, \'startedAt\': started, \'completedAt\': completed}}
body      = json.dumps(body_data).encode()
ts        = str(int(time.time() * 1000))
bh        = hashlib.sha256(body).hexdigest()
NL        = chr(10)
msg       = NL.join([\'POST\', \'/agent/cron-log\', ts, bh]).encode()
sig       = hmac.new(SECRET.encode(), msg, hashlib.sha256).hexdigest()
req       = urllib.request.Request(
    API_URL + \'/agent/cron-log\',
    data=body,
    headers={{\'Content-Type\': \'application/json\', \'X-Server-ID\': SERVER_ID, \'X-Timestamp\': ts, \'X-Signature\': sig, \'User-Agent\': \'SymplaxAgent/2.1.16\'}},
    method=\'POST\'
)
try:
    urllib.request.urlopen(req, timeout=10)
except Exception as e:
    print(\'cron-log post failed:\', e, file=sys.stderr)
\'\'\'
            with open(poster_path, 'w') as f:
                f.write(poster)
            os.chmod(poster_path, 0o755)

            # Reject anything that isn't a plain single-line cron expression so a crafted
            # schedule can't inject extra root cron lines into /etc/cron.d.
            import re as _re
            if not _re.fullmatch(r'^[0-9A-Za-z*/,\\- ]+$', str(schedule)):
                raise Exception('Invalid cron schedule')
            cron_path = f'/etc/cron.d/symplax-{job_id}'
            with open(cron_path, 'w') as f:
                f.write(f'{schedule} root {script_path}\\n')
            os.chmod(cron_path, 0o644)

            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid,
                'status': 'completed', 'result': {'message': f'Cron job {job_id} installed'}
            })

        elif atype == 'update_cron':
            job_id    = payload['jobId']
            container = payload['containerName']
            command   = payload['command']
            schedule  = payload['schedule']
            paused    = payload.get('paused', False)

            os.makedirs('/etc/symplax/crons', exist_ok=True)

            script_path = f'/etc/symplax/crons/{job_id}.sh'
            poster_path = f'/etc/symplax/crons/{job_id}_post.py'
            script = f\'\'\'#!/bin/sh
STARTED=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
TMPLOG=$(mktemp /tmp/symplax-cron-XXXXXX.log)
CMD=$(echo '{__import__("base64").b64encode(command.encode()).decode()}' | base64 -d)
docker exec {container} sh -c "$CMD" >> "$TMPLOG" 2>&1
EXIT=$?
COMPLETED=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
if [ $EXIT -eq 0 ]; then STATUS="success"; else STATUS="failed"; fi
python3 {poster_path} "$STATUS" "$STARTED" "$COMPLETED" "$TMPLOG"
\'\'\'
            with open(script_path, 'w') as f:
                f.write(script)
            os.chmod(script_path, 0o755)

            poster = f\'\'\'#!/usr/bin/env python3
import sys, json, hmac, hashlib, time, urllib.request, os
status, started, completed, logfile = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
try:
    with open(logfile, \'r\', errors=\'replace\') as fh:
        output = fh.read(8000)
    os.unlink(logfile)
except Exception:
    output = \'\'
env = {{}}
try:
    with open(\'/opt/symplax-agent/agent.env\') as fh:
        for ln in fh:
            ln = ln.strip()
            if \'=\' in ln and not ln.startswith(\'#\'):
                k, v = ln.split(\'=\', 1)
                env[k.strip()] = v.strip()
except Exception:
    pass
SECRET    = env.get(\'SYMPLAX_AGENT_SECRET\', \'\')
SERVER_ID = env.get(\'SYMPLAX_SERVER_ID\', \'\')
API_URL   = env.get(\'SYMPLAX_API_URL\', \'\')
JOB_ID    = \'{job_id}\'
body_data = {{\'jobId\': JOB_ID, \'status\': status, \'output\': output, \'startedAt\': started, \'completedAt\': completed}}
body      = json.dumps(body_data).encode()
ts        = str(int(time.time() * 1000))
bh        = hashlib.sha256(body).hexdigest()
NL        = chr(10)
msg       = NL.join([\'POST\', \'/agent/cron-log\', ts, bh]).encode()
sig       = hmac.new(SECRET.encode(), msg, hashlib.sha256).hexdigest()
req       = urllib.request.Request(
    API_URL + \'/agent/cron-log\',
    data=body,
    headers={{\'Content-Type\': \'application/json\', \'X-Server-ID\': SERVER_ID, \'X-Timestamp\': ts, \'X-Signature\': sig, \'User-Agent\': \'SymplaxAgent/2.1.16\'}},
    method=\'POST\'
)
try:
    urllib.request.urlopen(req, timeout=10)
except Exception as e:
    print(\'cron-log post failed:\', e, file=sys.stderr)
\'\'\'
            with open(poster_path, 'w') as f:
                f.write(poster)
            os.chmod(poster_path, 0o755)

            # Reject anything that isn't a plain single-line cron expression (see setup_cron).
            import re as _re
            if not _re.fullmatch(r'^[0-9A-Za-z*/,\\- ]+$', str(schedule)):
                raise Exception('Invalid cron schedule')
            cron_path = f'/etc/cron.d/symplax-{job_id}'
            prefix = '# ' if paused else ''
            with open(cron_path, 'w') as f:
                f.write(f'{prefix}{schedule} root {script_path}\\n')
            os.chmod(cron_path, 0o644)

            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid,
                'status': 'completed', 'result': {'message': f'Cron job {job_id} updated'}
            })

        elif atype == 'remove_cron':
            job_id = payload['jobId']
            for path in [f'/etc/cron.d/symplax-{job_id}', f'/etc/symplax/crons/{job_id}.sh', f'/etc/symplax/crons/{job_id}_post.py']:
                try:
                    os.remove(path)
                except FileNotFoundError:
                    pass
            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid,
                'status': 'completed', 'result': {'message': f'Cron job {job_id} removed'}
            })

        elif atype == 'pause_cron':
            job_id    = payload['jobId']
            cron_path = f'/etc/cron.d/symplax-{job_id}'
            try:
                with open(cron_path, 'r') as f:
                    content = f.read()
                lines = []
                for line in content.splitlines(keepends=True):
                    if line.strip() and not line.startswith('#'):
                        line = '# ' + line
                    lines.append(line)
                with open(cron_path, 'w') as f:
                    f.writelines(lines)
            except FileNotFoundError:
                pass
            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid,
                'status': 'completed', 'result': {'message': f'Cron job {job_id} paused'}
            })

        elif atype == 'resume_cron':
            job_id    = payload['jobId']
            cron_path = f'/etc/cron.d/symplax-{job_id}'
            try:
                with open(cron_path, 'r') as f:
                    content = f.read()
                lines = []
                for line in content.splitlines(keepends=True):
                    if line.startswith('# '):
                        line = line[2:]
                    lines.append(line)
                with open(cron_path, 'w') as f:
                    f.writelines(lines)
            except FileNotFoundError:
                pass
            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid,
                'status': 'completed', 'result': {'message': f'Cron job {job_id} resumed'}
            })

        else:
            raise Exception(f'Unknown action type: {atype}')

    except Exception as e:
        print(f"Action thread failed: {e}")
        try:
            api_post('/agent/action-result', {
                'serverId': SERVER_ID, 'actionId': aid,
                'status': 'failed', 'result': {'message': str(e)}
            })
        except:
            pass

# ── Main ────────────────────────────────────────────────────────────────────

def _db_port_rules(port):
    """Every raw-PREROUTING rule currently governing this port."""
    out = subprocess.run('iptables -t raw -S PREROUTING', shell=True,
                         capture_output=True, text=True).stdout
    marker = '--dport ' + str(port) + ' '
    return [l for l in out.splitlines() if marker in (l + ' ')]


def _db_access_state(port):
    """What the firewall currently says about this port, as a comparable value."""
    import re as _re
    rules = _db_port_rules(port)
    if not rules:
        return ('open',)
    accepts = []
    restricted_drops = 0
    catchall_drops = 0
    for r in rules:
        if '-j ACCEPT' in r:
            m = _re.search('-s ([0-9./]+)', r)
            if m:
                accepts.append(m.group(1).split('/')[0])
        elif '-j DROP' in r:
            if '! -s' in r:
                restricted_drops += 1
            else:
                catchall_drops += 1
    if restricted_drops == 1 and not accepts and catchall_drops == 0:
        return ('private',)
    if accepts and catchall_drops == 1 and restricted_drops == 0:
        return ('allow', tuple(sorted(set(accepts))))
    # Anything else is a shape this agent did not write: the legacy rules that
    # matched a container IP landed here, and so would a half-applied change.
    return ('unknown',)


def _desired_db_state(public_access, allowed_ips):
    if not public_access:
        return ('private',)
    if not allowed_ips:
        return ('open',)
    return ('allow', tuple(sorted(set(list(allowed_ips) + [SYMPLAX_API_IP]))))


def reconcile_db_port_access():
    """Put every database's firewall rule back to its stored setting.

    publicAccess lives in Symplax's database, not on this box, so the agent
    has to ask. Without this, a rule written before the format changed, or
    lost to any other drift, stays wrong until a person notices. Two customer
    databases sat open to the internet for at least three weeks exactly that
    way: both marked private, both created before the current rule format, and
    nothing ever re-applied it. Their stale rules matched a container IP, which
    an inbound packet never carries, so they blocked nothing.

    Compares before writing. set_db_port_access tears its rules down and
    rebuilds them, so calling it unconditionally on a schedule would churn
    iptables constantly and, worse, leave a short window with no DROP rule at
    all every time it ran. A port already in the right state is left alone.
    """
    try:
        data = api_get('/agent/db-access?serverId=' + SERVER_ID)
    except Exception as e:
        print('db access fetch error:', e)
        return 0
    if not data.get('success'):
        return 0

    fixed = 0
    for db in data.get('databases') or []:
        port = db.get('port')
        if not port:
            continue
        allowed = db.get('allowedIps') or []
        want = _desired_db_state(db.get('publicAccess'), allowed)
        have = _db_access_state(port)
        if have == want:
            continue
        set_db_port_access(port, db.get('publicAccess'), allowed)
        print('db port %s corrected: %s -> %s' % (port, have[0], want[0]))
        fixed += 1
    return fixed


def motd_dashboard_url(api_url):
    """The dashboard address the login banner shows.

    Hosted servers talk to api.symplax.com and their dashboard is symplax.com. A self-hosted
    install serves both from one address, so its servers show that address instead of
    sending people to a site that does not know them.
    """
    try:
        u = urllib.parse.urlparse(api_url or '')
        host = u.hostname or ''
        if host and not host.endswith('symplax.com'):
            return u.scheme + '://' + u.netloc + '/dashboard'
    except Exception:
        pass
    return 'https://symplax.com/dashboard'


def write_motd():
    """Put a Symplax banner on the login message.

    Hetzner ships clean Ubuntu, so a server provisioned through Symplax
    otherwise greets you with the stock welcome and no sign of who manages it.
    The branding is the lesser half of why this exists: the real point is the
    warning. Someone who SSHes in directly, outside the dashboard, needs to
    know the box is under management before they hand-edit an nginx config
    that the agent will rewrite underneath them.

    Numbered 99 so it prints last, immediately above the prompt, which is the
    line people actually read. Counts are computed when the message is shown
    rather than baked in, so the file never goes stale.

    Built with chr() instead of backslash escapes on purpose. This file is a
    TypeScript template literal before it is ever Python, and the template
    literal eats a backslash: a plain newline escape here arrives as a real
    line break and splits the string it was supposed to be inside.
    """
    motd_dir = '/etc/update-motd.d'
    if not os.path.isdir(motd_dir):
        return  # not a Debian/Ubuntu style MOTD setup; leave the host alone

    esc = chr(27)   # ESC, for the colour codes
    nl = chr(10)    # a real newline, between lines of the script
    bs = chr(92)    # a literal backslash, for printf's own escapes

    # Block letters rather than a figlet font. Figlet's glyphs are built from
    # backslashes and slashes, and a backslash does not survive this file: it
    # is a TypeScript template literal before it is Python, and the literal
    # eats it. Solid blocks contain no escapes at all.
    banner = [
        '',
        '  ' + esc + '[32m' + '█████ █   █ █   █ ████  █      ███  █   █' + esc + '[0m',
        '  ' + esc + '[32m' + '█      █ █  ██ ██ █   █ █     █   █  █ █ ' + esc + '[0m',
        '  ' + esc + '[32m' + '█████   █   █ █ █ ████  █     █████   █  ' + esc + '[0m',
        '  ' + esc + '[32m' + '    █   █   █   █ █     █     █   █  █ █ ' + esc + '[0m',
        '  ' + esc + '[32m' + '█████   █   █   █ █     █████ █   █ █   █' + esc + '[0m',
    ]

    # A quoted heredoc rather than printf per row: the rows carry literal ESC
    # bytes and block characters, and cat reproduces them verbatim with no
    # second layer of shell quoting to get wrong.
    lines = [
        '#!/bin/sh',
        '# Managed by Symplax. Rewritten by the agent each time it starts.',
        'APPS=$(docker ps --filter name=symplax_app_ --format "{{.Names}}" 2>/dev/null | wc -l | tr -d " ")',
        'DBS=$(docker ps --filter name=symplax-db- --format "{{.Names}}" 2>/dev/null | wc -l | tr -d " ")',
        "cat <<'SYMPLAX_BANNER'",
    ] + banner + [
        'SYMPLAX_BANNER',
        'printf "  %s app(s), %s database(s) running' + bs + 'n" "$APPS" "$DBS"',
        'printf "  ' + esc + '[33mChanges made here can be overwritten on the next deploy.' + esc + '[0m' + bs + 'n"',
        # % is printf's own escape, so a % in an address must be doubled.
        'printf "  ' + motd_dashboard_url(API_URL).replace('%', '%%') + bs + 'n' + bs + 'n"',
    ]

    body = nl.join(lines) + nl

    path = os.path.join(motd_dir, '99-symplax')
    try:
        if os.path.exists(path):
            with open(path) as f:
                if f.read() == body:
                    return  # unchanged; do not churn the file on every restart
        with open(path, 'w') as f:
            f.write(body)
        os.chmod(path, 0o755)
        print('motd banner written')
    except Exception as e:
        print('motd write error:', e)


def reconcile_nginx_ips():
    """Re-point nginx at wherever the app containers actually are now.

    nginx runs on the host, so it cannot use Docker's embedded DNS and its
    configs carry a literal container IP. Docker hands out a new IP whenever a
    container restarts, so a host reboot, a Docker daemon restart, a PAYG wallet
    pause and resume, or a single app crash-looping under unless-stopped all
    leave a config pointing at an address nobody answers on. The app is running
    and healthy, nginx returns 502, and nothing notices: one app sat like that
    for twelve hours while the dashboard reported it deployed.

    Called at startup and again on every metrics tick. Startup alone was not
    enough. It covers the whole machine coming back, but not the much more
    common case of one container restarting while the server stays up, which is
    what happened to nj.symplax.app: its upload route crashed the process, Docker
    restarted it on a new IP, and every redeploy fixed it only until the next
    crash. Running it on the tick means that heals itself within INTERVAL
    instead of waiting for someone to notice and redeploy.

    Returns the number of configs rewritten, so the caller can stay quiet when
    there was nothing to do, which is almost always.
    """
    # Local imports, matching how the rest of this file uses re.
    import re as _re
    import glob as _glob
    _apps = subprocess.run(['docker', 'ps', '--filter', 'name=symplax_app_', '--format', '{{.Names}}'],
                           capture_output=True, text=True, timeout=15).stdout.split()
    _fixed = 0
    # Agents before 2.1.69 could write "invalid" as an app's address (see
    # container_address), and nginx then refuses every site's config, not only
    # that app's. Point it somewhere valid first, whether or not the app is up.
    for _conf in _glob.glob('/etc/nginx/sites-enabled/*.conf'):
        try:
            _body = open(_conf).read()
            if 'proxy_pass http://invalid:' in _body:
                open(_conf, 'w').write(_body.replace('proxy_pass http://invalid:', 'proxy_pass http://127.0.0.1:'))
                print('nginx repaired ' + _conf + ': it had no valid address')
                _fixed += 1
        except Exception:
            continue
    for _c in _apps:
        _ip = container_address(_c)
        if not _ip:
            continue
        # Match by globbing rather than by guessing the filename.
        #
        # Two naming patterns are in use, app_<id>.conf and <container>.conf,
        # and 2.1.36 guessed a third that has never existed: it looked for
        # app_<id> with no extension, found nothing on any server, and silently
        # reconciled nothing at all. nginx only includes *.conf, so the
        # extension is not optional. Globbing on the id matches whatever the
        # file is actually called and cannot be defeated by a fourth pattern.
        _app_id = _c.replace('symplax_app_', '')
        for _conf in _glob.glob('/etc/nginx/sites-enabled/*' + _app_id + '*.conf'):
            if not os.path.exists(_conf):
                continue
            try:
                _body = open(_conf).read()
            except Exception:
                continue
            _m = _re.search(r'proxy_pass http://([0-9.]+):(\\d+);', _body)
            if not _m or _m.group(1) == _ip:
                continue
            _port = _m.group(2)
            open(_conf, 'w').write(
                _re.sub(r'proxy_pass http://[0-9.]+:\\d+;',
                       'proxy_pass http://' + _ip + ':' + _port + ';', _body))
            print('nginx re-pointed ' + _c + ': ' + _m.group(1) + ' -> ' + _ip)
            _fixed += 1
    if _fixed:
        os.system('nginx -t && nginx -s reload')
    return _fixed


def main():
    print(f'EasyVPS Agent started for server {SERVER_ID}')
    # One-time heal: attach any pre-existing managed DBs to symplax_net so deployed
    # apps (which run on symplax_net) can reach them by container name. New DBs are
    # created on the network directly; this repairs DBs provisioned before that fix.
    try:
        subprocess.run(['docker', 'network', 'create', 'symplax_net'], capture_output=True, timeout=15)
        _dbs = subprocess.run(['docker', 'ps', '-a', '--filter', 'name=symplax-db-', '--format', '{{.Names}}'],
                              capture_output=True, text=True, timeout=15).stdout.split()
        for _c in _dbs:
            subprocess.run(['docker', 'network', 'connect', 'symplax_net', _c], capture_output=True, timeout=15)
    except Exception as e:
        print('db network reconcile error:', e)

    # Re-point nginx at every app container's current IP. See
    # reconcile_nginx_ips for why this is needed; the agent starts with the
    # machine, so this is the moment the IPs have just changed.
    allow_long_names()
    try:
        reconcile_nginx_ips()
    except Exception as e:
        print('nginx reconcile error:', e)
    try:
        close_hidden_files()
    except Exception as e:
        print('hidden files error:', e)

    # Databases first: an open port is the one thing here worth fixing before
    # the agent starts doing anything else.
    try:
        reconcile_db_port_access()
    except Exception as e:
        print('db port reconcile error:', e)

    # Cosmetic, and never worth failing a start over.
    try:
        write_motd()
    except Exception as e:
        print('motd error:', e)

    last_metrics = 0
    first = True
    while True:
        try:
            # 1. Check for actions (Fast Poll)
            try:
                data = api_get('/agent/pending-actions?serverId=' + SERVER_ID)
                if data.get('success') and data.get('action'):
                    threading.Thread(target=handle_action, args=(data['action'],), daemon=True).start()
                    continue # Check for more actions immediately
            except Exception as e:
                print('action fetch error:', e)
            
            # 2. Check metrics (Slow Poll)
            now = time.time()
            if now - last_metrics > INTERVAL:
                # Heal nginx before reporting metrics, so an app whose container
                # restarted between ticks is reachable again within INTERVAL
                # rather than staying 502 until somebody redeploys it. Costs one
                # one docker ps plus one inspect per app when nothing moved,
                # and nothing is written or reloaded unless an IP actually
                # changed.
                try:
                    reconcile_nginx_ips()
                except Exception as e:
                    print('nginx reconcile error:', e)
                # On the tick too: certbot and older paths rewrite these files.
                try:
                    close_hidden_files()
                except Exception as e:
                    print('hidden files error:', e)

                # Every 10 minutes rather than every tick. Drift here comes
                # from deploys and manual edits, not from anything that
                # changes second to second, and each pass costs an API call.
                if not hasattr(main, '_last_db_access') or now - main._last_db_access > 600:
                    main._last_db_access = now
                    try:
                        reconcile_db_port_access()
                    except Exception as e:
                        print('db port reconcile error:', e)

                cpu             = read_cpu()
                mem_pct, mem_mb = read_mem()
                disk_pct, disk_gb = read_disk()
                net_in, net_out = read_net()
                docker_stats    = read_docker_stats()

                # Include docker df + disk df every 5 minutes (not every metric interval)
                docker_df = None
                disk_df = None
                if not hasattr(main, '_last_docker_df') or now - main._last_docker_df > 300:
                    docker_df = read_docker_df()
                    # Capture full df -h breakdown alongside dockerDf for maintenance page cache
                    try:
                        df_out = subprocess.run(['df', '-h', '/'], capture_output=True, text=True, timeout=5).stdout
                        df_lines = df_out.strip().splitlines()
                        if len(df_lines) >= 2:
                            df_parts = df_lines[1].split()
                            if len(df_parts) >= 5:
                                disk_df = {'size': df_parts[1], 'used': df_parts[2], 'avail': df_parts[3], 'pct': df_parts[4]}
                    except Exception:
                        pass
                    main._last_docker_df = now

                payload = {
                    'cpuUsage': cpu, 'memoryUsage': mem_pct, 'diskUsage': disk_pct,
                    'networkIn': net_in, 'networkOut': net_out,
                    'dockerStats': docker_stats,
                    'agentVersion': VERSION,
                    **(({'dockerDf': docker_df, 'diskDf': disk_df}) if docker_df is not None else {})
                }
                if first:
                    payload.update({
                        'os':       detect_os(),
                        'kernel':   platform.release(),
                        'hostname': platform.node(),
                        'cpuCores': os.cpu_count() or 1,
                        'memoryMb': mem_mb,
                        'diskGb':   disk_gb,
                    })
                    first = False
                api_post(f'/agent/servers/{SERVER_ID}/metrics', payload)
                last_metrics = now
        except Exception as e:
            print('agent main loop error:', e)
        time.sleep(1) # Fast poll loop

if __name__ == '__main__':
    main()
`;
