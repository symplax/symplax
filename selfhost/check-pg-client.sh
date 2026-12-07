#!/usr/bin/env bash
# Checks the one thing in the API image that cannot be tested without building it: that the layer which
# installs pg_dump 16 (Symplax's own backups need it, because Debian's client is older than the Postgres 16
# an install runs) really works, on the same base image. It takes that layer's lines straight from
# server/Dockerfile, so the check cannot drift from the real thing, and builds only them: about a minute,
# where the whole image takes tens of minutes.
#
#   bash selfhost/check-pg-client.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT

python3 - "$here/../server/Dockerfile" > "$tmp/Dockerfile" <<'PY'
import re, sys
lines = open(sys.argv[1]).read().split('\n')
base = [l.split()[1] for l in lines if l.startswith('FROM ')][-1]
out, take = [f'FROM {base}'], False
for l in lines:
    if l.startswith('RUN') and 'postgresql-client-16' in ''.join(lines[lines.index(l):lines.index(l) + 8]):
        take = True
    if take:
        out.append(l)
        if not l.rstrip().endswith('\\'):
            break
if len(out) < 3:
    sys.exit('could not find the pg_dump 16 layer in server/Dockerfile')
print('\n'.join(out))
PY

docker build -q -t symplax-pg-client-check "$tmp" >/dev/null
version="$(docker run --rm symplax-pg-client-check /usr/lib/postgresql/16/bin/pg_dump --version)"
echo "$version"
case "$version" in *"(PostgreSQL) 16."*) echo "ok: the image carries pg_dump 16" ;; *) echo "FAIL: expected pg_dump 16, got: $version"; exit 1 ;; esac
