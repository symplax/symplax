#!/usr/bin/env bash
# Keep the release that is running now, so a bad deploy can be undone without a rebuild.
#
#   keep-previous.sh pin       before the build: name the running image so the build cannot take it
#   keep-previous.sh promote   after a successful build: that image becomes :previous
#
# Why two steps. A build that succeeds moves the :latest tag to the new image, and Docker
# (with the containerd image store) then no longer finds the old image by its id, so the
# old release has to be named while :latest still points at it. But :previous must only
# change when the new build succeeded: a failed build leaves the running release running,
# and overwriting :previous with it would throw away the release before it.
#
# Neither step fails the deploy. If a release could not be kept, that is said loudly and the
# deploy goes on, because refusing to ship a fix over a missing safety net is worse.
set -u
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$here/common.sh"

pending="$API_IMAGE_REPO:pending-previous"

case "${1:-}" in
  pin)
    docker image rm "$pending" >/dev/null 2>&1 || true   # never promote a leftover from an earlier run
    running="$(docker inspect "$API_CONTAINER" --format '{{.Image}}' 2>/dev/null || true)"
    if [ -z "$running" ]; then
      echo "No $API_CONTAINER is running, so there is no previous release to keep."
    elif docker tag "$running" "$pending" 2>/dev/null; then
      echo "Pinned the running release ($(short "$running")) until the build is done."
    else
      echo "::warning::Could not pin the running release ($(short "$running")); this deploy will not leave a previous release to roll back to."
    fi
    ;;
  promote)
    if docker image inspect "$pending" >/dev/null 2>&1; then
      id="$(docker image inspect "$pending" --format '{{.Id}}')"
      docker tag "$pending" "$API_IMAGE_REPO:previous"
      docker image rm "$pending" >/dev/null 2>&1 || true
      echo "Kept the replaced release as $API_IMAGE_REPO:previous ($(short "$id"))."
    else
      echo "No previous release to keep (first deploy, or the running release could not be pinned)."
    fi
    ;;
  *) echo "usage: keep-previous.sh pin|promote" >&2; exit 2 ;;
esac
