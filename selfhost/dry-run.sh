#!/usr/bin/env bash
# Runs the installer start to finish in a clean Ubuntu container, twice (a fresh install, then an
# update), and checks what it leaves behind.
#
#   bash selfhost/dry-run.sh [path/to/get.sh]
#
# Only what needs a real server is replaced by a stand-in: Docker, systemd, nginx, certbot, apt and
# the network. Everything else is real, including openssh-server, because the installer once stopped,
# silently, on a server where `sshd -T` fails. The installer stops at the first error, so a command
# that works on the machine it was written on and fails on another ends the whole install; this is
# how that is found before a customer does.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script="${1:-$here/get.sh}"
image="${DRYRUN_IMAGE:-ubuntu:24.04}"

[ -f "$script" ] || { echo "no installer at $script"; exit 2; }

log="$(mktemp)"; trap 'rm -f "$log"' EXIT
rc=0
docker run --rm -i -v "$script:/get.sh:ro" "$image" bash -s <<'INNER' 2>&1 | tee "$log" || rc=$?
set -u
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq >/dev/null 2>&1
apt-get install -y -qq openssh-server openssl curl iproute2 >/dev/null 2>&1
ssh-keygen -A >/dev/null 2>&1

# Stand-ins, found before the real programs. curl answers the two things the installer asks the network.
mkdir -p /stubs /etc/nginx/sites-available /etc/nginx/sites-enabled
w() { printf '#!/bin/sh\n%s\n' "$2" > "/stubs/$1"; chmod +x "/stubs/$1"; }
w docker 'case "$1" in
  version) echo 29.0.0;;
  compose)
    [ "$2" = version ] && { echo "Docker Compose v2"; exit 0; }
    echo "compose $*" >> /tmp/docker-calls
    # The real one attaches to stdin and reads all of it. If the installer lets it, it swallows the
    # installer itself when that is piped in (curl | bash), which ended an update silently once.
    case "$2" in exec) cat >/dev/null;; esac
    case "$*" in
      # Only running the script can fail; asking whether it exists (test -f) always finds it.
      *"node dist/scripts/instance-backup.js"*) exit ${SX_BACKUP_RC:-0};;
      *instance-backup.js*) exit 0;;
      *psql*) cat >/dev/null; exit 0;;
    esac;;
  manifest) case "$*" in *ghcr.io/symplax/*) [ -z "$SX_NEW_REPO_MISSING" ] || exit 1;; esac; echo "manifest $*" >> /tmp/docker-calls;;
  image) echo "SYMPLAX_VERSION=${SX_IMAGE_VERSION:-0.1.6}";;
  run)
    echo "docker $*" >> /tmp/docker-calls
    case "$*" in *instance-restore.js*)
      [ -z "$SX_RESTORE_FAIL" ] || { echo "The recovery key does not open this backup, or the file is damaged." >&2; exit 1; }
      for a in "$@"; do case "$a" in *:/out) out="${a%:/out}";; esac; done
      cp /fixture/env "$out/env"; cp /fixture/host_key "$out/host_key"; printf "SELECT 1;" | gzip > "$out/database.sql.gz"
      echo "{\"version\":\"${SX_BACKUP_VERSION:-0.1.5}\",\"createdAt\":\"2026-12-01T03:30:00Z\",\"frontendUrl\":\"https://${SX_OLD_DOMAIN:-symplax.1-2-3-4.sslip.io}\",\"hostIp\":\"1.2.3.4\"}";;
    esac;;
  *) echo "$*" >> /tmp/docker-calls;;
esac; exit 0'
w apt-get 'exit 0'
w systemctl 'exit 0'
w nginx 'exit 0'
w swapon 'echo "/swapfile file 2G 0B -2"'
# The machine running this test is not the server being tested: a CI runner has about 11 GB free and
# the installer rightly wants 15. (The checks themselves are covered by tests/selfhost-installer.test.ts.)
w df 'printf "Avail\n100G\n"'
w certbot 'mkdir -p "/etc/letsencrypt/live/$3"; : > "/etc/letsencrypt/live/$3/fullchain.pem"; exit 0'
w curl 'case "$*" in *ipify*|*ifconfig*|*icanhazip*) echo 203.0.113.9;; *) echo "{}";; esac; exit 0'
export PATH="/stubs:$PATH"

fails=0
ok()   { echo "ok    $1"; }
fail() { echo "FAIL  $1"; fails=$((fails + 1)); }
has()  { grep -q -- "$2" "$1" 2>/dev/null; }

echo "== a fresh install"
bash /get.sh > /tmp/out1.txt 2>&1; rc=$?
cat /tmp/out1.txt | sed 's/^/      /'
[ "$rc" = 0 ] && ok "it finishes" || fail "it finished with exit $rc, not 0"
has /tmp/out1.txt "Symplax is ready" && ok "and says so, with the address" || fail "it never said Symplax is ready (it stopped part way)"
has /tmp/out1.txt "https://symplax.203-0-113-9.sslip.io" && ok "the address is the server's" || fail "no dashboard address in the output"
for k in POSTGRES_PASSWORD JWT_SECRET ENCRYPTION_KEY AGENT_SECRET FRONTEND_URL APP_URL SYMPLAX_HOST_IP SYMPLAX_HOST_NAME SYMPLAX_HOST_SSH_PORT SYMPLAX_HOST_OS; do
  has /opt/symplax/.env "^$k=." && ok "settings: $k" || fail "settings: $k is missing"
done
has /opt/symplax/.env "^SYMPLAX_HOST_SSH_PORT=22$" && ok "the SSH port is 22" || fail "the SSH port is not 22: $(grep SSH_PORT /opt/symplax/.env)"
has /opt/symplax/.env "^SYMPLAX_HOST_OS=ubuntu 24.04" && ok "the system is recorded" || fail "the system is not recorded"
has /opt/symplax/.env "^SYMPLAX_TELEMETRY" && fail "usage counts were switched off without being asked" || ok "usage counts are on unless asked otherwise"
[ -f /opt/symplax/docker-compose.yml ] && ok "the compose file is written" || fail "no compose file"
[ -f /etc/nginx/sites-available/symplax-dashboard.conf ] && has /etc/nginx/sites-available/symplax-dashboard.conf "symplax.203-0-113-9.sslip.io" && ok "the dashboard's nginx site is written" || fail "no nginx site for the dashboard"
[ -f /opt/symplax/host_key ] && grep -q "$(cut -d' ' -f2 /opt/symplax/host_key.pub)" /root/.ssh/authorized_keys && ok "the key for connecting this server is made and allowed" || fail "the host key is not set up"
has /tmp/docker-calls "up -d" && ok "it started Symplax" || fail "it never started Symplax"

echo "== an update (run again)"
before=$(grep -E '^(JWT_SECRET|ENCRYPTION_KEY|POSTGRES_PASSWORD)=' /opt/symplax/.env | md5sum)
bash /get.sh > /tmp/out2.txt 2>&1; rc=$?
cat /tmp/out2.txt | sed 's/^/      /'
[ "$rc" = 0 ] && ok "it finishes" || fail "the update finished with exit $rc"
has /tmp/out2.txt "this is an update" && ok "it knows it is an update" || fail "it did not recognise the existing install"
has /tmp/out2.txt "Symplax is updated" && ok "and finishes" || fail "the update stopped part way"
has /tmp/out2.txt "create your admin account" && fail "an update tells someone to create an admin account" || ok "and does not ask for an admin account again"
after=$(grep -E '^(JWT_SECRET|ENCRYPTION_KEY|POSTGRES_PASSWORD)=' /opt/symplax/.env | md5sum)
[ "$before" = "$after" ] && ok "every secret is kept" || fail "an update changed a secret"

echo "== a fresh install with usage counts off, and a port moved off 22"
rm -rf /opt/symplax /etc/nginx/sites-available/symplax-dashboard.conf /etc/letsencrypt /root/.ssh
mkdir -p /etc/ssh/sshd_config.d; echo "Port 2222" > /etc/ssh/sshd_config.d/99-test.conf
SYMPLAX_TELEMETRY=off bash /get.sh > /tmp/out3.txt 2>&1; rc=$?
[ "$rc" = 0 ] && ok "it finishes" || { fail "it finished with exit $rc"; sed 's/^/      /' /tmp/out3.txt; }
has /opt/symplax/.env "^SYMPLAX_TELEMETRY=off$" && ok "usage counts are off when asked" || fail "SYMPLAX_TELEMETRY=off was not kept"
has /tmp/out3.txt "Anonymous usage counts: off" && ok "and it says so" || fail "no message that they are off"
has /opt/symplax/.env "^SYMPLAX_HOST_SSH_PORT=2222$" && ok "a moved SSH port is found from the config" || fail "the moved SSH port was not found: $(grep SSH_PORT /opt/symplax/.env)"

# ── a backup before an update, and a restore onto a new server ──
echo "== an update backs up first, and stops if it must"
before_calls=$(grep -c "instance-backup.js" /tmp/docker-calls || true)
rm -rf /opt/symplax /etc/nginx/sites-available/symplax-dashboard.conf /etc/letsencrypt /root/.ssh; : > /tmp/docker-calls
bash /get.sh > /tmp/out5.txt 2>&1
has /tmp/docker-calls "instance-backup.js" && fail "a fresh install tried to back up" || ok "a fresh install has nothing to back up"
: > /tmp/docker-calls
bash /get.sh > /tmp/out6.txt 2>&1; rc=$?
has /tmp/docker-calls "node dist/scripts/instance-backup.js" && ok "an update runs the backup first" || fail "an update did not back up"
has /tmp/out6.txt "Backed up Symplax" && [ "$rc" = 0 ] && ok "and carries on when it worked" || fail "a backup that worked did not carry on (exit $rc)"
SX_BACKUP_RC=3 bash /get.sh > /tmp/out7.txt 2>&1; rc=$?
[ "$rc" = 0 ] && has /tmp/out7.txt "Symplax is updated" && ! has /tmp/out7.txt "could not back itself up" && ok "backups turned off: the update just goes ahead" || fail "an install with backups off was held up (exit $rc)"
SX_BACKUP_RC=1 bash /get.sh > /tmp/out8.txt 2>&1; rc=$?
[ "$rc" != 0 ] && has /tmp/out8.txt "could not back itself up before updating" && has /tmp/out8.txt "SYMPLAX_SKIP_BACKUP=1" && ! has /tmp/out8.txt "Symplax is updated" && ok "a backup that failed stops the update, and says how to go on anyway" || fail "a failed backup did not stop the update (exit $rc)"
SX_BACKUP_RC=1 SYMPLAX_SKIP_BACKUP=1 bash /get.sh > /tmp/out9.txt 2>&1; rc=$?
[ "$rc" = 0 ] && has /tmp/out9.txt "Symplax is updated" && ok "SYMPLAX_SKIP_BACKUP=1 updates anyway" || fail "SYMPLAX_SKIP_BACKUP=1 did not skip it (exit $rc)"

echo "== updating and installing the way people really run it: the installer piped in"
: > /tmp/docker-calls
cat /get.sh | bash > /tmp/out-pipe-update.txt 2>&1; rc=$?
[ "$rc" = 0 ] && has /tmp/out-pipe-update.txt "Symplax is updated" && ok "a piped update runs to its end" || { fail "a piped update stopped part way (exit $rc)"; tail -5 /tmp/out-pipe-update.txt | sed 's/^/      /'; }
has /tmp/out-pipe-update.txt "Backed up Symplax" && has /tmp/docker-calls "compose pull" && has /tmp/docker-calls "compose up -d" && ok "after the backup step it still downloads and starts Symplax" || fail "a piped update never reached the download and the start"
fresh_server_pipe() { rm -rf /opt/symplax /etc/nginx/sites-available/symplax-dashboard.conf /etc/letsencrypt /root/.ssh; : > /tmp/docker-calls; }
fresh_server_pipe
cat /get.sh | bash > /tmp/out-pipe-fresh.txt 2>&1; rc=$?
[ "$rc" = 0 ] && has /tmp/out-pipe-fresh.txt "Symplax is ready" && ok "a piped fresh install runs to its end" || { fail "a piped fresh install stopped part way (exit $rc)"; tail -5 /tmp/out-pipe-fresh.txt | sed 's/^/      /'; }
bash /get.sh > /dev/null 2>&1 </dev/null

echo "== a restore onto a new server"
mkdir -p /fixture && ssh-keygen -t ed25519 -N '' -C fixture -f /fixture/host_key >/dev/null
cat > /fixture/env <<ENV
POSTGRES_PASSWORD=pgpass-from-the-backup
JWT_SECRET=jwt-from-the-backup
ENCRYPTION_KEY=enc-from-the-backup
AGENT_SECRET=agent-from-the-backup
FRONTEND_URL=https://symplax.1-2-3-4.sslip.io
APP_URL=https://symplax.1-2-3-4.sslip.io
SYMPLAX_API_URL=https://symplax.1-2-3-4.sslip.io
AGENT_API_URL=https://symplax.1-2-3-4.sslip.io/api
SYMPLAX_API_IMAGE=ghcr.io/lazy-code-x01/symplax-api:0.1.5
SYMPLAX_WEB_IMAGE=ghcr.io/lazy-code-x01/symplax-web:0.1.5
SYMPLAX_HOST_IP=1.2.3.4
SYMPLAX_HOST_NAME=oldserver
ENV
echo "pretend backup" > /root/backup.symbak
fresh_server() { rm -rf /opt/symplax /etc/nginx/sites-available/symplax-dashboard.conf /etc/letsencrypt /root/.ssh; : > /tmp/docker-calls; }
fresh_server
SYMPLAX_RESTORE=/root/backup.symbak SYMPLAX_RECOVERY_KEY=AAAA bash /get.sh > /tmp/out10.txt 2>&1; rc=$?
[ "$rc" = 0 ] && ok "it finishes" || { fail "the restore finished with exit $rc"; sed 's/^/      /' /tmp/out10.txt; }
has /tmp/out10.txt "Symplax is restored" && ok "and says so" || fail "it never said Symplax is restored"
for k in POSTGRES_PASSWORD JWT_SECRET ENCRYPTION_KEY AGENT_SECRET; do has /opt/symplax/.env "^$k=.*-from-the-backup$" && ok "$k is the backup's, not a new one" || fail "$k was not restored from the backup"; done
has /opt/symplax/.env "^FRONTEND_URL=https://symplax.203-0-113-9.sslip.io$" && has /opt/symplax/.env "^AGENT_API_URL=https://symplax.203-0-113-9.sslip.io/api$" && has /opt/symplax/.env "^SYMPLAX_API_URL=https://symplax.203-0-113-9.sslip.io$" && ok "a new free address on a new server" || fail "the address was not moved: $(grep URL /opt/symplax/.env | tr '
' ' ')"
has /opt/symplax/.env "^SYMPLAX_MOVED_FROM=https://symplax.1-2-3-4.sslip.io$" && ok "the old address is remembered, so servers can be reconnected" || fail "the move was not recorded"
has /opt/symplax/.env "^SYMPLAX_HOST_IP=203.0.113.9$" && ok "this server is the install's own server now" || fail "the host address was not updated"
cmp -s /opt/symplax/host_key /fixture/host_key && [ -f /opt/symplax/host_key.pub ] && grep -q "$(cut -d' ' -f2 /opt/symplax/host_key.pub)" /root/.ssh/authorized_keys && ok "the connection key is the backup's and is allowed in" || fail "the connection key was not restored"
has /tmp/docker-calls "compose up -d postgres" && [ ! -e /opt/symplax/restore.sql.gz ] && ok "the database was loaded and the dump removed" || fail "the database was not loaded"
has /tmp/out10.txt "reconnect your servers" && ok "it says to reconnect the servers" || fail "no word about reconnecting servers"
has /opt/symplax/.env "^SYMPLAX_API_IMAGE=ghcr.io/symplax/symplax-api:latest$" && ok "and runs the release being installed, from the new place, not the old release from the old one" || fail "the old release was kept: $(grep IMAGE /opt/symplax/.env | tr '
' ' ')"
ls -d /tmp/symplax-restore.* >/dev/null 2>&1 && fail "the opened backup was left in /tmp" || ok "nothing of the opened backup is left in /tmp"

SYMPLAX_RESTORE=/root/backup.symbak SYMPLAX_RECOVERY_KEY=AAAA bash /get.sh > /tmp/out11.txt 2>&1; rc=$?
[ "$rc" != 0 ] && has /tmp/out11.txt "already has Symplax" && ok "a server that already has Symplax is never restored over" || fail "a restore ran over an existing install"

fresh_server
SX_RESTORE_FAIL=1 SYMPLAX_RESTORE=/root/backup.symbak SYMPLAX_RECOVERY_KEY=WRONG bash /get.sh > /tmp/out12.txt 2>&1; rc=$?
[ "$rc" != 0 ] && has /tmp/out12.txt "does not open this backup" && [ ! -e /opt/symplax/.env ] && ok "a wrong key says so, and nothing is set up" || fail "a wrong key was not refused cleanly (exit $rc)"
fresh_server
SX_BACKUP_VERSION=9.9.9 SYMPLAX_RESTORE=/root/backup.symbak SYMPLAX_RECOVERY_KEY=AAAA bash /get.sh > /tmp/out13.txt 2>&1; rc=$?
[ "$rc" != 0 ] && has /tmp/out13.txt "newer Symplax (9.9.9)" && [ ! -e /opt/symplax/.env ] && ok "a backup from a newer Symplax is refused" || fail "a newer backup was restored into an older Symplax (exit $rc)"
fresh_server
SYMPLAX_RESTORE=/root/missing.symbak SYMPLAX_RECOVERY_KEY=AAAA bash /get.sh > /tmp/out14.txt 2>&1; rc=$?
[ "$rc" != 0 ] && has /tmp/out14.txt "Could not find the backup file" && ok "a missing file says so" || fail "a missing backup file was not reported"
fresh_server
SX_OLD_DOMAIN=dash.example.com SYMPLAX_RESTORE=/root/backup.symbak SYMPLAX_RECOVERY_KEY=AAAA bash /get.sh > /tmp/out15.txt 2>&1
sed -i 's#symplax.1-2-3-4.sslip.io#dash.example.com#' /fixture/env
fresh_server
SX_OLD_DOMAIN=dash.example.com SYMPLAX_RESTORE=/root/backup.symbak SYMPLAX_RECOVERY_KEY=AAAA bash /get.sh > /tmp/out15.txt 2>&1; rc=$?
has /opt/symplax/.env "^FRONTEND_URL=https://dash.example.com$" && ! has /opt/symplax/.env "^SYMPLAX_MOVED_FROM" && ok "an install with its own domain keeps it, and has nothing to reconnect" || fail "a custom domain was changed: $(grep -E 'URL|MOVED' /opt/symplax/.env | tr '
' ' ')"

echo "== where the images come from"
fresh_server
bash /get.sh > /tmp/out20.txt 2>&1; rc=$?
has /opt/symplax/.env "^SYMPLAX_API_IMAGE=ghcr.io/symplax/symplax-api:latest$" && has /opt/symplax/.env "^SYMPLAX_WEB_IMAGE=ghcr.io/symplax/symplax-web:latest$" && ok "a new install runs the images from ghcr.io/symplax" || fail "a new install did not use ghcr.io/symplax: $(grep IMAGE /opt/symplax/.env | tr '\n' ' ')"
fresh_server
SX_NEW_REPO_MISSING=1 bash /get.sh > /tmp/out21.txt 2>&1; rc=$?
[ "$rc" = 0 ] && has /opt/symplax/.env "^SYMPLAX_API_IMAGE=ghcr.io/lazy-code-x01/symplax-api:latest$" && has /opt/symplax/.env "^SYMPLAX_WEB_IMAGE=ghcr.io/lazy-code-x01/symplax-web:latest$" && ok "if the new place has no such image, the old place is used instead of stopping" || fail "no fallback to the old place (exit $rc): $(grep IMAGE /opt/symplax/.env | tr '\n' ' ')"
fresh_server
SX_NEW_REPO_MISSING=1 SYMPLAX_IMAGE_REPO=registry.example.com/mine bash /get.sh > /tmp/out22.txt 2>&1; rc=$?
has /opt/symplax/.env "^SYMPLAX_API_IMAGE=registry.example.com/mine/symplax-api:latest$" && ok "a registry chosen with SYMPLAX_IMAGE_REPO is never replaced" || fail "SYMPLAX_IMAGE_REPO was overridden: $(grep IMAGE /opt/symplax/.env | tr '\n' ' ')"
# An install on the old place moves to the new one by updating.
sed -i 's#^SYMPLAX_API_IMAGE=.*#SYMPLAX_API_IMAGE=ghcr.io/lazy-code-x01/symplax-api:0.1.5#; s#^SYMPLAX_WEB_IMAGE=.*#SYMPLAX_WEB_IMAGE=ghcr.io/lazy-code-x01/symplax-web:0.1.5#' /opt/symplax/.env
SYMPLAX_VERSION=0.1.16 bash /get.sh > /tmp/out23.txt 2>&1; rc=$?
has /opt/symplax/.env "^SYMPLAX_API_IMAGE=ghcr.io/symplax/symplax-api:0.1.16$" && ok "an install on the old place moves to the new one when it updates" || fail "an update left the install on the old place: $(grep IMAGE /opt/symplax/.env | tr '\n' ' ')"

echo "== a command that fails is never silent"
bash -c 'set -euo pipefail; '"$(sed -n '/^trap /p' /get.sh)"'; LOG=/tmp/trapped.log; R=; N=; false' > /tmp/out4.txt 2>&1
has /tmp/out4.txt "stopped unexpectedly" && ok "an unexpected failure says where it stopped" || fail "an unexpected failure is still silent"

echo
[ "$fails" = 0 ] && echo "all checks passed" || echo "$fails check(s) failed"
exit "$fails"
INNER
# The checks run as a script on the container's stdin, so an installer that reads stdin can swallow the
# checks themselves and end this run quietly with a success status. A run that never reached its own
# verdict is a failure, whatever its exit code says.
if ! grep -qE '^(all checks passed|[0-9]+ check\(s\) failed)' "$log"; then
  echo "FAIL  the test never reached its verdict: something ended it early (an installer that reads its input?)"
  exit 1
fi
exit "$rc"
