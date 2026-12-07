#!/usr/bin/env bash
# Remove unused images, except the ones a rollback needs.
#
# This replaces `docker image prune -af`, which removed every image no container was
# using, and so deleted the previous release the moment the new one started.
#
# Kept: the API's latest, previous and rolled-back-from tags, and anything a container
# uses, running or stopped. Everything else that is unused goes, as before.
set -eu
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$here/common.sh"

keep="$(
  {
    for tag in latest previous rolled-back-from; do
      docker image inspect "$API_IMAGE_REPO:$tag" --format '{{.Id}}' 2>/dev/null || true
    done
    docker ps -aq | while read -r c; do docker inspect "$c" --format '{{.Image}}' 2>/dev/null || true; done
  } | sort -u
)"

# Which images are candidates for removal: every image, as `docker image prune -a` considered.
# PRUNE_CANDIDATES_CMD narrows that, for tests, which must not touch the rest of a
# developer's images. Production sets nothing.
list_candidates() {
  if [ -n "${PRUNE_CANDIDATES_CMD:-}" ]; then bash -c "$PRUNE_CANDIDATES_CMD"; else docker images -aq --no-trunc; fi
}

removed=0
for id in $(list_candidates | sort -u); do
  if printf '%s\n' "$keep" | grep -qx "$id"; then continue; fi
  if docker image rm -f "$id" >/dev/null 2>&1; then removed=$((removed + 1)); fi
done
echo "Removed $removed unused image(s). Kept the API's latest, previous and rolled-back-from, and anything a container uses."
