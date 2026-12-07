#!/bin/sh
# Starts the API. On a self-hosted install it first brings the database up to
# date, so installing and updating need no migration step by hand. Hosted is
# unchanged: its deploy workflow runs `prisma db push` itself.
set -e

if [ "$SYMPLAX_MODE" = "selfhosted" ] && [ "${SYMPLAX_SKIP_DB_PUSH:-}" != "1" ]; then
  echo "[symplax] bringing the database up to date..."
  # Never --accept-data-loss: a change that would drop data stops the start,
  # loudly, instead of quietly deleting anything.
  ./node_modules/.bin/prisma db push --skip-generate
fi

exec "$@"
