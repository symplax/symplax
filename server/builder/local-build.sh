#!/usr/bin/env bash
# The end of a self-hosted build: what CodeBuild does after the shared sections,
# done on the customer's own server instead. Assembled by
# server/src/lib/local-build.ts as: the callbacks and prepare sections of
# buildspec.codebuild.yml, then this. Runs as root under the agent, in an empty
# working directory, with the same environment CodeBuild gets. ECR_IMAGE_URI is
# a local tag (symplax-local/app-<id>:<sha>): the image never leaves the server,
# and no registry is involved.
#
# A build on the server the apps run on must never take those apps down. So it
# checks the memory first, adds swap on a small server, caps the builder's
# memory, and when a build still does not fit it fails on its own with a message
# saying what to change, instead of the kernel killing whatever is biggest.

SX_MIN_MEM_MB=${SX_MIN_MEM_MB:-1500}       # a "2 GB" server reports 1600 to 1990; selfhost/install.sh has the same limit
SX_RESERVE_MB=${SX_RESERVE_MB:-768}        # kept for the apps already running
SX_SWAP_MB=${SX_SWAP_MB:-2048}
SX_BASE_ECR='symplax-base-images'   # what the generator writes when the image tag has no registry (see buildspec.codebuild.yml)

meminfo() { awk -v k="$1:" '$1 == k { print int($2 / 1024) }' /proc/meminfo; }
MEM_TOTAL=$(meminfo MemTotal); MEM_AVAIL=$(meminfo MemAvailable); SWAP_TOTAL=$(meminfo SwapTotal)

if [ "${MEM_TOTAL:-0}" -lt "$SX_MIN_MEM_MB" ]; then
  fail "This server has ${MEM_TOTAL} MB of memory, and building here needs at least 2 GB (4 GB recommended). Use a server with more memory, or deploy a prebuilt Docker image instead."
fi

# Swap on a small server, so a build's peak spills to disk instead of failing.
# Only where there is none and the disk has room; kept across reboots.
if [ "${SWAP_TOTAL:-0}" -eq 0 ] && [ "$MEM_TOTAL" -lt 4000 ] && [ ! -e /swapfile-symplax ]; then
  FREE_DISK_MB=$(df -Pm / | awk 'NR == 2 { print $4 }')
  if [ "${FREE_DISK_MB:-0}" -gt $((SX_SWAP_MB + 3072)) ]; then
    if { fallocate -l "${SX_SWAP_MB}M" /swapfile-symplax 2>/dev/null || dd if=/dev/zero of=/swapfile-symplax bs=1M count="$SX_SWAP_MB" status=none; } \
      && chmod 600 /swapfile-symplax && mkswap /swapfile-symplax >/dev/null && swapon /swapfile-symplax; then
      grep -q '^/swapfile-symplax ' /etc/fstab || echo '/swapfile-symplax none swap sw 0 0' >> /etc/fstab
      SWAP_TOTAL=$SX_SWAP_MB
      log "Added ${SX_SWAP_MB} MB of swap, so a build on this ${MEM_TOTAL} MB server has room"
    else
      rm -f /swapfile-symplax
    fi
  fi
fi

SWAP_FREE=$(meminfo SwapFree)
if [ $(( ${MEM_AVAIL:-0} + ${SWAP_FREE:-0} )) -lt 1024 ]; then
  fail "Only $(( MEM_AVAIL + SWAP_FREE )) MB of memory is free on this server, so a build now would starve the apps already running. Stop something, or use a server with more memory."
fi

# Generated Dockerfiles start from Symplax's copies of the official images, which
# live in Symplax's registry. Here they come from Docker Hub, under the names
# their publishers give them. Laravel's base is Symplax's own, so it is built on
# the server once, from the same recipe, and kept.
python3 -I - "$SX_BASE_ECR" <<'PYEOF'
import re, sys
ecr = sys.argv[1]
special = {
    'java-21-jre-alpine': 'eclipse-temurin:21-jre-alpine',
    'java-21-maven': 'maven:3-eclipse-temurin-21',
}
def official(tag):
    if tag in special:
        return special[tag]
    m = re.match(r'^php-(\d+\.\d+)-laravel$', tag)
    if m:
        return 'symplax-base:php-' + m.group(1) + '-laravel'
    name, _, rest = tag.partition('-')
    return name + ':' + rest
src = open('Dockerfile').read()
out = re.sub(re.escape(ecr) + r':([A-Za-z0-9._-]+)', lambda m: official(m.group(1)), src)
if out != src:
    open('Dockerfile', 'w').write(out)
PYEOF

for v in $(grep -oE 'symplax-base:php-[0-9.]+-laravel' Dockerfile | sort -u | sed -E 's/.*php-([0-9.]+)-laravel/\1/'); do
  if ! docker image inspect "symplax-base:php-$v-laravel" >/dev/null 2>&1; then
    [ -n "${SX_LARAVEL_DOCKERFILE_B64:-}" ] || fail "This Laravel app needs the PHP $v base image, which this Symplax could not provide."
    log "Preparing PHP $v for Laravel on this server (once, then kept)..."
    SX_LV=$(mktemp -d)
    printf '%s' "$SX_LARAVEL_DOCKERFILE_B64" | base64 -d | sed -E 's#^FROM \$\{ECR\}:php-\$\{PHP\}-apache#FROM php:${PHP}-apache#' > "$SX_LV/Dockerfile"
    docker build --pull --build-arg "PHP=$v" -t "symplax-base:php-$v-laravel" "$SX_LV" 2>&1 | build_log_filter
    [ "${PIPESTATUS[0]}" -eq 0 ] || fail "Could not prepare PHP $v for Laravel on this server."
    rm -rf "$SX_LV"
  fi
done

# A builder of its own, capped, so the build is what runs out of memory and not
# an app. The cap leaves SX_RESERVE_MB for what is running, plus the swap.
CAP_MB=$(( MEM_TOTAL - SX_RESERVE_MB )); [ "$CAP_MB" -lt 1024 ] && CAP_MB=1024
CAP_SWAP_MB=$(( CAP_MB + ${SWAP_TOTAL:-0} ))
SX_BUILDER="sx-local-${CAP_MB}"
if ! docker buildx inspect "$SX_BUILDER" >/dev/null 2>&1; then
  docker buildx rm sx-local >/dev/null 2>&1 || true
  docker buildx create --name "$SX_BUILDER" --driver docker-container \
    --driver-opt "memory=${CAP_MB}m" --driver-opt "memory-swap=${CAP_SWAP_MB}m" >/dev/null 2>&1 \
  || docker buildx create --name "$SX_BUILDER" --driver docker-container >/dev/null 2>&1 \
  || fail "Could not start the image builder on this server. Check that Docker is running."
fi

log "Cooking your Docker image on your server..."
set +e
docker buildx build . \
  --builder "$SX_BUILDER" \
  "$@" \
  --tag "$ECR_IMAGE_URI" \
  --label symplax.local=1 \
  --load --progress=plain 2>&1 | build_log_filter
BUILD_RC=${PIPESTATUS[0]}
rm -f "$SX_TMP/sx-build-env"
if [ "$BUILD_RC" -ne 0 ]; then
  # The builder's container is what the kernel stops when the cap is reached.
  if [ "$(docker inspect -f '{{.State.OOMKilled}}' "buildx_buildkit_${SX_BUILDER}0" 2>/dev/null)" = "true" ] || [ "$BUILD_RC" -eq 137 ]; then
    docker start "buildx_buildkit_${SX_BUILDER}0" >/dev/null 2>&1
    fail "The build ran out of memory (it may use ${CAP_MB} MB on this server, so your running apps keep the rest). Use a server with more memory, 4 GB is recommended, or build elsewhere and deploy the image."
  fi
  fail "Docker build failed (exit $BUILD_RC)"
fi

# The builder's cache stays on the server so the next build is quick, within a
# limit, so it never fills the disk the apps write to.
docker buildx prune --builder "$SX_BUILDER" --max-used-space 3gb -f >/dev/null 2>&1 \
  || docker buildx prune --builder "$SX_BUILDER" --keep-storage 3gb -f >/dev/null 2>&1 || true

# This server is the only place an app's earlier versions exist, so the last
# 3 are kept for rollback and older ones go. One still in use stays regardless.
docker image ls "${ECR_IMAGE_URI%:*}" --format '{{.Repository}}:{{.Tag}}' | grep -vxF "$ECR_IMAGE_URI" | tail -n +3 \
  | while read -r old; do docker rmi "$old" >/dev/null 2>&1 || true; done

log "Image ready"
complete true "" "$VOLS" "${PORT:-0}" "$DSTART" "$DBUILD"
exit 0
