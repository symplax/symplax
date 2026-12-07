#!/usr/bin/env bash
# GENERATED from selfhost/install.sh by make-installer.py. Edit those, not this.
# Symplax, self-hosted. One command on a fresh server:
#
#   curl -fsSL https://symplax.com/install.sh | sudo bash
#
# It checks the server, installs Docker, nginx and certbot, makes every secret,
# starts Symplax, gives the dashboard an https address, and prints the link.
# Everything after that happens in the browser.
#
# Symplax is licensed under the GNU Affero General Public License v3.0 (AGPL-3.0):
# https://www.gnu.org/licenses/agpl-3.0.html
#
# Run it again at any time to update: secrets and data are kept, the images
# are pulled fresh and restarted.
#
# To rebuild an install on a new server from one of its own backups (Settings, Storage, Symplax
# backup), run it on that server with the backup file and the recovery key:
#
#   curl -fsSL https://symplax.com/install.sh | SYMPLAX_RESTORE=/root/symplax-backup.symbak \
#     SYMPLAX_RECOVERY_KEY=XXXX-XXXX-... sudo -E bash
#
# Settings, all optional, as environment variables:
#   SYMPLAX_DOMAIN     the dashboard's address (default: symplax.<ip>.sslip.io)
#   SYMPLAX_EMAIL      for Let's Encrypt expiry notices
#   SYMPLAX_VERSION    image tag to install (default: latest)
#   SYMPLAX_DIR        where it lives (default: /opt/symplax)
#   SYMPLAX_RESTORE    a backup file to restore from, onto a fresh server
#   SYMPLAX_RECOVERY_KEY  the key that opens it (asked for if left out)
#   SYMPLAX_SKIP_BACKUP=1  update without backing up first
set -euo pipefail

SYMPLAX_DIR="${SYMPLAX_DIR:-/opt/symplax}"
SYMPLAX_VERSION="${SYMPLAX_VERSION:-latest}"
# The images moved from ghcr.io/lazy-code-x01 to ghcr.io/symplax. Setting SYMPLAX_IMAGE_REPO picks
# any other place and is never overridden; without it, the old place is the fallback below.
OLD_IMAGE_REPO="ghcr.io/lazy-code-x01"
IMAGE_REPO="${SYMPLAX_IMAGE_REPO:-ghcr.io/symplax}"
LOG=/var/log/symplax-install.log
# A "2 GB" server reports anywhere from about 1600 to 1990 MB, depending on the
# provider, because the system reserves some. server/builder/local-build.sh has
# the same limit (SX_MIN_MEM_MB); tests/selfhost-installer.test.ts keeps them equal.
MIN_RAM_MB=1500
MIN_DISK_GB=15

# ── output ──────────────────────────────────────────────────────────────────
if [ -t 1 ]; then
  B=$'\033[1m'; D=$'\033[2m'; G=$'\033[32m'; R=$'\033[31m'; Y=$'\033[33m'; C=$'\033[36m'; N=$'\033[0m'
else
  B=; D=; G=; R=; Y=; C=; N=
fi
step()  { printf "  ${D}…${N} %s" "$1"; }
ok()    { printf "\r  ${G}✓${N} %s\033[K\n" "$1"; }
warn()  { printf "\r  ${Y}!${N} %s\033[K\n" "$1"; }
fail()  {
  printf "\r  ${R}✗${N} %s\033[K\n\n" "$1"
  [ -n "${2:-}" ] && printf "    %s\n\n" "$2"
  printf "    ${D}Full log: %s${N}\n\n" "$LOG"
  exit 1
}
# Nothing run here may read the script: it arrives on stdin (curl | bash, or the dashboard's update), and a
# program that reads stdin, `docker compose exec` above all, swallows the rest of the installer and ends it
# silently. Every command gets an empty stdin.
run()   { "$@" >>"$LOG" 2>&1 </dev/null; }

printf "\n  ${B}Symplax${N} ${D}self-hosted installer${N}\n"
printf "  ${D}Licensed under the GNU AGPL v3.0: https://www.gnu.org/licenses/agpl-3.0.html${N}\n\n"
: >"$LOG"
# Anything that stops this script without a message of its own says where, instead of just ending.
trap 'rc=$?; echo "stopped unexpectedly at line $LINENO (exit $rc)" >>"$LOG"; printf "\r  ${R}✗${N} The installer stopped unexpectedly (line %s, exit %s)\033[K\n\n    Full log: %s\n    Run it again, and if it stops again, send Symplax this line and the log.\n\n" "$LINENO" "$rc" "$LOG"' ERR

# ── checks ──────────────────────────────────────────────────────────────────
step "Checking this server"
[ "$(id -u)" = 0 ] || fail "Run it as root" "curl -fsSL https://symplax.com/install.sh | sudo bash"

. /etc/os-release 2>/dev/null || fail "Could not tell which Linux this is"
# Ubuntu 22.04 and anything newer, Debian 12 and anything newer: a new release
# works the day it ships, without a change here.
OS_MAJOR=${VERSION_ID%%.*}
OS_MINOR=${VERSION_ID#*.}; [ "$OS_MINOR" = "$VERSION_ID" ] && OS_MINOR=0
OS_NUM=$(( ${OS_MAJOR:-0} * 100 + 10#${OS_MINOR:-0} ))
case "${ID:-}" in
  ubuntu) [ "$OS_NUM" -ge 2204 ] || OS_OLD=1 ;;
  debian) [ "$OS_NUM" -ge 1200 ] || OS_OLD=1 ;;
  *) fail "${PRETTY_NAME:-This Linux} is not supported" "Symplax installs on Ubuntu 22.04 or newer, or Debian 12 or newer. Start from a fresh server with one of those." ;;
esac
[ -z "${OS_OLD:-}" ] || fail "${PRETTY_NAME} is too old" "Symplax installs on Ubuntu 22.04 or newer, or Debian 12 or newer."


ARCH=$(uname -m)
case "$ARCH" in x86_64|aarch64) ;; *) fail "This processor ($ARCH) is not supported" "Symplax runs on x86_64 or arm64 servers." ;; esac

# An install that is already here is being updated. It has proven it fits, and a nearly full disk is
# exactly when someone needs the update, so the size checks are for a fresh install only.
UPDATING=""; [ -f "$SYMPLAX_DIR/.env" ] && UPDATING=1
# A restore builds this install again from a backup, so it needs a server that has no Symplax yet.
RESTORING=""
if [ -n "${SYMPLAX_RESTORE:-}" ]; then
  [ -z "$UPDATING" ] || fail "This server already has Symplax" "A backup is restored onto a fresh server. To update this one, leave out SYMPLAX_RESTORE."
  [ -f "$SYMPLAX_RESTORE" ] || fail "Could not find the backup file" "$SYMPLAX_RESTORE"
  RESTORING=1
fi

RAM_MB=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
[ -n "$UPDATING" ] || [ "$RAM_MB" -ge "$MIN_RAM_MB" ] || fail "This server has ${RAM_MB} MB of memory; Symplax needs 2 GB" \
  "Symplax itself uses about 350 MB, and building an app on the server peaks around 1 GB more. Use a server with 2 GB or more (4 GB is comfortable)."
RAM_NOTE=""
[ "$RAM_MB" -ge 1800 ] || RAM_NOTE=" (builds will lean on swap here, so they are slower; 4 GB is comfortable)"

DISK_GB=$(df -BG --output=avail / | tail -1 | tr -dc '0-9')
[ -n "$UPDATING" ] || [ "$DISK_GB" -ge "$MIN_DISK_GB" ] || fail "Only ${DISK_GB} GB of disk is free; Symplax needs ${MIN_DISK_GB} GB" "Apps, their images and backups all live on this disk."

for port in 80 443; do
  [ -z "$UPDATING" ] || break
  holder=$(ss -ltnpH "sport = :$port" 2>/dev/null | grep -o 'users:(("[^"]*' | cut -d'"' -f2 | head -1 || true)
  if [ -n "$holder" ] && [ "$holder" != "nginx" ]; then
    fail "Port $port is already used by $holder" "Symplax serves its dashboard and your apps on ports 80 and 443. Start from a fresh server, or stop $holder."
  fi
done
ok "Server: ${PRETTY_NAME}, ${RAM_MB} MB memory${RAM_NOTE}, ${DISK_GB} GB free"

step "Finding this server's public address"
IP=""
for url in https://api.ipify.org https://ifconfig.me/ip https://icanhazip.com; do
  IP=$(curl -4 -fsS --max-time 6 "$url" 2>/dev/null | tr -d '[:space:]' || true)
  [[ "$IP" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] && break
  IP=""
done
[ -n "$IP" ] || fail "Could not find this server's public IPv4 address" "Symplax needs a public IPv4 address so the dashboard and your apps can be reached."
DOMAIN="${SYMPLAX_DOMAIN:-symplax.${IP//./-}.sslip.io}"
ok "Address: ${IP}"

# ── software ────────────────────────────────────────────────────────────────
export DEBIAN_FRONTEND=noninteractive

if [ "$RAM_MB" -lt 3500 ] && ! swapon --show | grep -q .; then
  # A server that reports under 2.5 GB gets 3 GB, so a build has room to spill.
  SWAP_GB=2; [ "$RAM_MB" -ge 2500 ] || SWAP_GB=3
  step "Adding ${SWAP_GB} GB of swap, so a build cannot run the server out of memory"
  if run fallocate -l "${SWAP_GB}G" /swapfile || run dd if=/dev/zero of=/swapfile bs=1M count=$((SWAP_GB * 1024)); then
    chmod 600 /swapfile && run mkswap /swapfile && run swapon /swapfile
    grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
    ok "Swap: ${SWAP_GB} GB"
  else
    warn "Could not add swap; continuing without it"
  fi
fi

step "Installing what Symplax needs (a few minutes)"
run apt-get update -y || fail "apt-get update failed" "Check that this server can reach its package mirrors."
run apt-get install -y ca-certificates curl openssl openssh-client nginx certbot python3-certbot-nginx \
  || fail "Could not install nginx and certbot"
if ! command -v docker >/dev/null 2>&1; then
  # Docker's own packages first. A release newer than Docker's repository
  # knows about makes that fail, so then the distribution's own packages.
  if ! { curl -fsSL https://get.docker.com -o /tmp/get-docker.sh >>"$LOG" 2>&1 && run sh /tmp/get-docker.sh; }; then
    echo "Docker's installer failed; using the distribution's packages" >>"$LOG"
    run apt-get install -y docker.io docker-compose-v2 \
      || run apt-get install -y docker.io docker-compose-plugin \
      || fail "Docker did not install"
  fi
  rm -f /tmp/get-docker.sh
fi
run systemctl enable --now docker nginx || fail "Docker or nginx did not start"
docker compose version >/dev/null 2>&1 || fail "Docker Compose is missing" "Docker installed without its compose plugin."

# Until the new place is known to have this version (or if its images are not readable without
# signing in), use the old one rather than stop. An install that already runs from the old place
# moves to the new one the first time this finds it there.
if [ -z "${SYMPLAX_IMAGE_REPO:-}" ] && ! docker manifest inspect "${IMAGE_REPO}/symplax-api:${SYMPLAX_VERSION}" >/dev/null 2>&1; then
  IMAGE_REPO="$OLD_IMAGE_REPO"
fi
ok "Docker $(docker version --format '{{.Server.Version}}' 2>/dev/null), nginx and certbot"

# ── Symplax ─────────────────────────────────────────────────────────────────
mkdir -p "$SYMPLAX_DIR"
cd "$SYMPLAX_DIR"

if [ -n "$RESTORING" ]; then
  step "Opening the backup"
  RECOVERY="${SYMPLAX_RECOVERY_KEY:-}"
  if [ -z "$RECOVERY" ] && [ -r /dev/tty ]; then printf "\r  ${D}…${N} Recovery key: "; read -r RECOVERY </dev/tty || true; fi
  [ -n "$RECOVERY" ] || fail "A recovery key is needed" "Run it again with SYMPLAX_RECOVERY_KEY=XXXX-XXXX-... in front."
  WORK=$(mktemp -d /tmp/symplax-restore.XXXXXX); chmod 700 "$WORK"
  API_IMAGE="${IMAGE_REPO}/symplax-api:${SYMPLAX_VERSION}"
  run docker pull "$API_IMAGE" || fail "Could not download Symplax" "Check this server can reach ghcr.io."
  # The same code that made the backup opens it, so there is one definition of the format.
  MANIFEST=$(docker run --rm -e SYMPLAX_RECOVERY_KEY="$RECOVERY" -v "$(readlink -f "$SYMPLAX_RESTORE")":/backup.symbak:ro -v "$WORK":/out \
    --entrypoint node "$API_IMAGE" dist/scripts/instance-restore.js /backup.symbak /out 2>"$WORK/err") || fail "The backup did not open" "$(tail -n 1 "$WORK/err")"
  unset RECOVERY
  BACKUP_VERSION=$(printf '%s' "$MANIFEST" | sed -n 's/.*"version":"\([^"]*\)".*/\1/p')
  OLD_URL=$(printf '%s' "$MANIFEST" | sed -n 's/.*"frontendUrl":"\([^"]*\)".*/\1/p')
  NEW_RUNNING=$(docker image inspect "$API_IMAGE" --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null | sed -n 's/^SYMPLAX_VERSION=//p')
  # Never restore into an older Symplax than made the backup: its database could hold things it does not know.
  if [[ "$BACKUP_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && "$NEW_RUNNING" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] \
     && [ "$(printf '%s\n%s\n' "$NEW_RUNNING" "$BACKUP_VERSION" | sort -V | head -n 1)" != "$BACKUP_VERSION" ]; then
    fail "This backup is from a newer Symplax (${BACKUP_VERSION}) than the one being installed (${NEW_RUNNING})" "Run again with SYMPLAX_VERSION=${BACKUP_VERSION} or newer."
  fi
  install -m 600 "$WORK/env" .env
  install -m 600 "$WORK/host_key" host_key
  # A backup from an install that never connected its own server has no key; a new one is made below.
  if [ -s host_key ]; then ssh-keygen -y -f host_key > host_key.pub 2>>"$LOG"; else rm -f host_key host_key.pub; fi
  mv "$WORK/database.sql.gz" restore.sql.gz
  rm -rf "$WORK"
  # A server with a new address gets a new free address; one with its own domain keeps it, and the
  # domain has to be pointed here. The API notices the move (SYMPLAX_MOVED_FROM) and offers to
  # reconnect the servers, which still look for the old address.
  OLD_DOMAIN=${OLD_URL#https://}; OLD_DOMAIN=${OLD_DOMAIN#http://}
  NEW_DOMAIN="${SYMPLAX_DOMAIN:-$OLD_DOMAIN}"
  if [ -z "${SYMPLAX_DOMAIN:-}" ] && [[ "$OLD_DOMAIN" =~ ^symplax\.[0-9]+-[0-9]+-[0-9]+-[0-9]+\.sslip\.io$ ]]; then NEW_DOMAIN="$DOMAIN"; fi
  if [ -n "$OLD_DOMAIN" ] && [ "$NEW_DOMAIN" != "$OLD_DOMAIN" ]; then
    OLD_RE=$(printf '%s' "$OLD_DOMAIN" | sed 's/[.[\*^$/#]/\\&/g')
    sed -i "/^\(FRONTEND_URL\|APP_URL\|SYMPLAX_API_URL\|AGENT_API_URL\)=/ s#${OLD_RE}#${NEW_DOMAIN}#" .env
    grep -q '^SYMPLAX_MOVED_FROM=' .env || echo "SYMPLAX_MOVED_FROM=https://${OLD_DOMAIN}" >>.env
  fi
  sed -i "s#^SYMPLAX_HOST_IP=.*#SYMPLAX_HOST_IP=${IP}#; s#^SYMPLAX_HOST_NAME=.*#SYMPLAX_HOST_NAME=$(hostname -s)#" .env
  ok "Backup opened (made by Symplax ${BACKUP_VERSION:-?})"
fi

step "Writing Symplax's settings"
# Made once and kept: a re-run (an update) must not change any secret, or every
# stored password, session and connected server would stop working.
if [ ! -f .env ]; then
  umask 077
  cat >.env <<ENV
# Written by the Symplax installer on $(date -u +%F). Keep this file safe:
# ENCRYPTION_KEY decrypts every stored password and variable.
POSTGRES_PASSWORD=$(openssl rand -hex 24)
JWT_SECRET=$(openssl rand -hex 48)
ENCRYPTION_KEY=$(openssl rand -hex 32)
AGENT_SECRET=$(openssl rand -hex 32)
FRONTEND_URL=https://${DOMAIN}
APP_URL=https://${DOMAIN}
SYMPLAX_API_URL=https://${DOMAIN}
AGENT_API_URL=https://${DOMAIN}/api
SYMPLAX_API_IMAGE=${IMAGE_REPO}/symplax-api:${SYMPLAX_VERSION}
SYMPLAX_WEB_IMAGE=${IMAGE_REPO}/symplax-web:${SYMPLAX_VERSION}
ENV
  umask 022
  ok "Settings: new secrets made, in ${SYMPLAX_DIR}/.env"
else
  # The image tag is the one thing an update may move.
  sed -i "s#^SYMPLAX_API_IMAGE=.*#SYMPLAX_API_IMAGE=${IMAGE_REPO}/symplax-api:${SYMPLAX_VERSION}#; s#^SYMPLAX_WEB_IMAGE=.*#SYMPLAX_WEB_IMAGE=${IMAGE_REPO}/symplax-web:${SYMPLAX_VERSION}#" .env
  DOMAIN=$(sed -n 's#^FRONTEND_URL=https\?://##p' .env)
  if [ -n "$RESTORING" ]; then ok "Settings: restored from the backup"; else ok "Settings: kept the existing ones (this is an update)"; fi
fi

# "Connect this server" in the dashboard: a key only Symplax's API holds, so it
# can add this server as its first one over SSH, the same way it adds any other.
if [ ! -f host_key ]; then
  ssh-keygen -t ed25519 -N '' -C symplax-install -f host_key >>"$LOG" 2>&1 || fail "Could not make Symplax's SSH key"
  chmod 600 host_key
fi
mkdir -p /root/.ssh && chmod 700 /root/.ssh
touch /root/.ssh/authorized_keys && chmod 600 /root/.ssh/authorized_keys
grep -qF "$(cut -d' ' -f2 host_key.pub)" /root/.ssh/authorized_keys || cat host_key.pub >>/root/.ssh/authorized_keys
grep -q '^SYMPLAX_HOST_IP=' .env || echo "SYMPLAX_HOST_IP=${IP}" >>.env
grep -q '^SYMPLAX_HOST_NAME=' .env || echo "SYMPLAX_HOST_NAME=$(hostname -s)" >>.env
# The port sshd really listens on (22 unless the provider moved it), so connecting the
# server, and the firewall rule it writes, use the right one.
# Never fatal: `sshd -T` fails on many systems (it needs /run/sshd, which exists only while sshd is
# running), and this script stops at the first error, so a failure here used to end the whole install
# with no message. The config files are the fallback, and 22 the default.
SSH_PORT=$( { sshd -T 2>/dev/null || true; } | awk '!p && $1 == "port" {p = $2} END {print p}' ) || SSH_PORT=""
[ -n "$SSH_PORT" ] || SSH_PORT=$(awk '!p && tolower($1) == "port" && $2 ~ /^[0-9]+$/ {p = $2} END {print p}' /etc/ssh/sshd_config /etc/ssh/sshd_config.d/*.conf 2>/dev/null) || SSH_PORT=""
# Only the distribution and its version, e.g. "ubuntu 26.04", for the anonymous usage
# counts (see TELEMETRY.md). SYMPLAX_TELEMETRY=off in the environment of this script turns
# them off for good.
grep -q '^SYMPLAX_HOST_OS=' .env || echo "SYMPLAX_HOST_OS=${ID:-linux} ${VERSION_ID:-}" >>.env
if [ "${SYMPLAX_TELEMETRY:-}" = off ] && ! grep -q '^SYMPLAX_TELEMETRY=' .env; then echo "SYMPLAX_TELEMETRY=off" >>.env; fi
grep -q '^SYMPLAX_HOST_SSH_PORT=' .env || echo "SYMPLAX_HOST_SSH_PORT=${SSH_PORT:-22}" >>.env

cat >docker-compose.yml <<'COMPOSE'
# A self-hosted Symplax: the database, the API and the dashboard.
#
# install.sh writes .env next to this file and starts it. Both services listen
# on 127.0.0.1 only; the server's own nginx (the same one that serves the apps
# deployed here) puts the dashboard on its address with a certificate, and sends
# /api and /socket.io to the API.
name: symplax

services:
  postgres:
    image: postgres:16-alpine
    restart: unless-stopped
    environment:
      POSTGRES_USER: symplax
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?set by install.sh}
      POSTGRES_DB: symplax
    volumes:
      - postgres_data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U symplax -d symplax"]
      interval: 5s
      timeout: 5s
      retries: 20

  api:
    image: ${SYMPLAX_API_IMAGE:-ghcr.io/symplax/symplax-api:latest}
    restart: unless-stopped
    env_file: .env
    environment:
      DATABASE_URL: postgresql://symplax:${POSTGRES_PASSWORD}@postgres:5432/symplax
      SYMPLAX_MODE: selfhosted
      NODE_ENV: production
      PORT: "3001"
    ports:
      - "127.0.0.1:3001:3001"
    volumes:
      # "Connect this server": the key install.sh made for reaching this host.
      - ./host_key:/run/symplax/host_key:ro
      # Read by "Symplax backup": the keys in it are what a new server needs to become this one.
      - ./.env:/run/symplax/env:ro
      # The copies of itself Symplax keeps on this server (the last seven).
      - instance_backups:/var/lib/symplax/instance-backups
    depends_on:
      postgres:
        condition: service_healthy
    stop_grace_period: 40s
    logging:
      driver: json-file
      options: { max-size: "20m", max-file: "5" }

  web:
    image: ${SYMPLAX_WEB_IMAGE:-ghcr.io/symplax/symplax-web:latest}
    restart: unless-stopped
    ports:
      - "127.0.0.1:3000:3000"
    depends_on:
      - api
    logging:
      driver: json-file
      options: { max-size: "10m", max-file: "3" }

volumes:
  postgres_data:
  instance_backups:
COMPOSE

# Before an update touches anything, Symplax backs itself up (if it was turned on). Stops only when
# a backup was due and could not be made; an older Symplax with no backups simply has none to make.
if [ -n "$UPDATING" ] && [ "${SYMPLAX_SKIP_BACKUP:-}" != 1 ] \
   && docker compose exec -T api test -f dist/scripts/instance-backup.js </dev/null >/dev/null 2>&1; then
  step "Backing up Symplax first"
  BACKUP_RC=0
  docker compose exec -T api node dist/scripts/instance-backup.js </dev/null >>"$LOG" 2>&1 || BACKUP_RC=$?
  case "$BACKUP_RC" in
    0) ok "Backed up Symplax" ;;
    3) printf "\r\033[K" ;;
    *) fail "Symplax could not back itself up before updating" "Nothing was changed. See why in ${LOG}. To update anyway: curl -fsSL https://symplax.com/install.sh | SYMPLAX_SKIP_BACKUP=1 sudo -E bash" ;;
  esac
fi

step "Downloading Symplax"
run docker compose pull || fail "Could not download Symplax's images" "Check this server can reach ghcr.io."
ok "Downloaded Symplax ${SYMPLAX_VERSION}"

if [ -n "$RESTORING" ]; then
  step "Restoring the database"
  run docker compose up -d postgres || fail "The database did not start" "See: cd ${SYMPLAX_DIR} && docker compose logs postgres"
  for _ in $(seq 1 60); do docker compose exec -T postgres pg_isready -U symplax -d symplax </dev/null >/dev/null 2>&1 && break; sleep 2; done
  gunzip -c restore.sql.gz | docker compose exec -T postgres psql -U symplax -d symplax -v ON_ERROR_STOP=1 -q >>"$LOG" 2>&1 \
    || fail "The database did not restore" "Nothing else was started. Details: ${LOG}"
  rm -f restore.sql.gz
  ok "Database restored"
fi

step "Starting Symplax"
run docker compose up -d --remove-orphans || fail "Symplax did not start" "See: cd ${SYMPLAX_DIR} && docker compose logs api"
for _ in $(seq 1 90); do
  curl -fsS --max-time 3 http://127.0.0.1:3001/api/instance >/dev/null 2>&1 && break
  sleep 2
done
curl -fsS --max-time 3 http://127.0.0.1:3001/api/instance >/dev/null 2>&1 \
  || fail "Symplax started but its API is not answering" "See: cd ${SYMPLAX_DIR} && docker compose logs api"
ok "Symplax is running"

# ── the dashboard's address ─────────────────────────────────────────────────
step "Putting the dashboard on ${DOMAIN}"
SITE=/etc/nginx/sites-available/symplax-dashboard.conf
if [ ! -f "$SITE" ] || ! grep -q letsencrypt "$SITE"; then
  cat >"$SITE" <<'NGINX'
# The dashboard's site on the server's own nginx, written by install.sh.
# __DOMAIN__ is the dashboard's address; __API__ and __WEB__ are where the two
# containers listen (127.0.0.1:3001 and 127.0.0.1:3000 on an install).
# certbot adds the https block and the http -> https redirect to this file.
server {
    listen 80;
    server_name __DOMAIN__;

    client_max_body_size 100m;

    # The API, the GitHub webhooks and the backup relay. Not buffered, so a
    # backup download streams straight through.
    location /api/ {
        proxy_pass http://__API__;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_request_buffering off;
        proxy_buffering off;
        proxy_read_timeout 900s;
        proxy_send_timeout 900s;
    }

    # Live logs and deploy progress.
    location /socket.io/ {
        proxy_pass http://__API__;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 3600s;
    }

    location / {
        proxy_pass http://__WEB__;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
NGINX
  sed -i "s#__DOMAIN__#${DOMAIN}#g; s#__API__#127.0.0.1:3001#g; s#__WEB__#127.0.0.1:3000#g" "$SITE"
fi
ln -sf "$SITE" /etc/nginx/sites-enabled/symplax-dashboard.conf
rm -f /etc/nginx/sites-enabled/default
run nginx -t || fail "nginx did not accept the dashboard's site"
run systemctl reload nginx
ok "Dashboard site added"

HTTPS=1
if [ ! -f "/etc/letsencrypt/live/${DOMAIN}/fullchain.pem" ]; then
  step "Getting an https certificate"
  if [ -n "${SYMPLAX_EMAIL:-}" ]; then MAIL=(-m "$SYMPLAX_EMAIL"); else MAIL=(--register-unsafely-without-email); fi
  if run certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos --redirect "${MAIL[@]}"; then
    ok "Certificate issued"
  else
    HTTPS=0
    warn "No certificate yet: port 80 may be closed in a firewall. The dashboard works over http for now."
  fi
fi

# ── done ────────────────────────────────────────────────────────────────────
SCHEME=https; [ "$HTTPS" = 1 ] || SCHEME=http
if [ -n "$RESTORING" ]; then
  printf "\n  ${G}${B}Symplax is restored.${N}\n\n"
  printf "    Open  ${C}${B}%s://%s${N}\n" "$SCHEME" "$DOMAIN"
  printf "    and sign in as before. Your accounts, servers and settings are back.\n"
  if grep -q '^SYMPLAX_MOVED_FROM=' .env; then
    printf "    This server has a new address, so open Settings, then Storage, and reconnect your servers.\n"
  fi
  printf "\n"
elif [ -n "$UPDATING" ]; then
  printf "\n  ${G}${B}Symplax is updated.${N}\n\n"
  printf "    Open  ${C}${B}%s://%s${N}\n" "$SCHEME" "$DOMAIN"
  printf "    and sign in as usual. Your account, apps and data are as you left them.\n\n"
else
  printf "\n  ${G}${B}Symplax is ready.${N}\n\n"
  printf "    Open  ${C}${B}%s://%s${N}\n" "$SCHEME" "$DOMAIN"
  printf "    and create your admin account. The first account is the admin,\n"
  printf "    and this server connects itself as your first one.\n\n"
fi
printf "    ${D}Settings: %s/.env   Update: run this installer again${N}\n" "$SYMPLAX_DIR"
if grep -q '^SYMPLAX_TELEMETRY=off' "$SYMPLAX_DIR/.env" 2>/dev/null; then
  printf "    ${D}Anonymous usage counts: off${N}\n\n"
else
  printf "    ${D}Once a day it sends Symplax anonymous counts (version, OS, how many servers and apps),${N}\n"
  printf "    ${D}nothing about you or what you run. To turn this off, add SYMPLAX_TELEMETRY=off to${N}\n"
  printf "    ${D}%s/.env and run: cd %s && docker compose up -d${N}\n\n" "$SYMPLAX_DIR" "$SYMPLAX_DIR"
fi
