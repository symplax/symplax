# Shared settings for the deploy scripts. Sourced, not run.
#
# Everything is overridable by environment so the scripts can be exercised against a
# throwaway compose project in tests; the defaults are production.
COMPOSE_DIR="${COMPOSE_DIR:-/opt/symplax}"
API_SERVICE="${API_SERVICE:-symplax-api}"
API_CONTAINER="${API_CONTAINER:-symplax-api}"
# The image name docker-compose.yml gives the API: image: ${SYMPLAX_API_IMAGE:-server-symplax-api}
API_IMAGE_REPO="${API_IMAGE_REPO:-server-symplax-api}"
# Run inside the container. Exit 0 means the API is answering.
API_HEALTH_EXEC="${API_HEALTH_EXEC:-node -e \"require('http').get('http://127.0.0.1:3001/health',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))\"}"

short() { printf '%s' "${1#sha256:}" | cut -c1-12; }
