#!/usr/bin/env bash
# Undo a bad deploy of the Symplax API by running the previous release again.
#
#   rollback.sh                    go back to the release before the current one
#   rollback.sh rolled-back-from   undo a rollback, going forward again
#
# No rebuild: the image is already on the box, so this takes as long as a container restart.
#
# Latest is retagged to the release being returned to, not only run once. Anything that
# recreates the container afterwards, such as the documented
# `docker compose up -d --force-recreate symplax-api` after a .env change, starts what
# latest points at, and would otherwise quietly bring the bad release back.
#
# What this does NOT undo: the database. Deploys run prisma db push, which only moves forward.
# If the bad release changed the schema, the older code now runs against the newer schema.
set -eu
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$here/common.sh"

target="${1:-previous}"
case "$target" in
  previous|rolled-back-from) ;;
  *) echo "usage: rollback.sh [previous|rolled-back-from]" >&2; exit 2 ;;
esac

cd "$COMPOSE_DIR"

if ! docker image inspect "$API_IMAGE_REPO:$target" >/dev/null 2>&1; then
  echo "There is no $API_IMAGE_REPO:$target image on this server, so there is nothing to go back to." >&2
  echo "A release is kept from the deploy after this feature was added; the first deploy has no earlier one." >&2
  exit 1
fi

running="$(docker inspect "$API_CONTAINER" --format '{{.Image}}' 2>/dev/null || true)"
target_id="$(docker image inspect "$API_IMAGE_REPO:$target" --format '{{.Id}}')"

if [ "$running" = "$target_id" ]; then
  echo "The API is already running that release ($(short "$target_id")). Nothing to do."
  exit 0
fi

echo "Running now:   $(short "$running")  $(docker image inspect "$running" --format '{{.Created}}' 2>/dev/null || true)"
echo "Going back to: $(short "$target_id")  $(docker image inspect "$target_id" --format '{{.Created}}') ($target)"

# Keep the release being left, so this can be undone, then make the target the one that
# a plain compose up would start.
if [ -n "$running" ]; then
  docker tag "$running" "$API_IMAGE_REPO:rolled-back-from" 2>/dev/null \
    || echo "Warning: the release being left could not be kept, so this rollback cannot be undone with rolled-back-from." >&2
fi
docker tag "$target_id" "$API_IMAGE_REPO:latest"

SYMPLAX_API_IMAGE="$API_IMAGE_REPO:latest" docker compose up -d --no-build --force-recreate "$API_SERVICE"

wait_seconds="${ROLLBACK_WAIT_SECONDS:-90}"
deadline=$((SECONDS + wait_seconds))
until docker exec "$API_CONTAINER" sh -c "$API_HEALTH_EXEC" >/dev/null 2>&1; do
  if [ "$SECONDS" -ge "$deadline" ]; then
    echo "The API did not answer within ${wait_seconds}s after the rollback. Recent log:" >&2
    docker compose logs --tail 30 "$API_SERVICE" >&2 || true
    exit 1
  fi
  sleep 2
done

echo "Rolled back: the API is answering on $(short "$target_id")."
echo "To undo this rollback: rollback.sh rolled-back-from"
echo "The database schema was not rolled back. Deploys use prisma db push, which only moves forward."
