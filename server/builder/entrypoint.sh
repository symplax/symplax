#!/bin/bash
# Symplax Fargate Build Entrypoint
# Runs inside the Fargate container. Streams logs to the Symplax API in real
# time, then signals success or failure via POST /builds/complete.
set -euo pipefail

# ── Required env vars (injected by ECS RunTask overrides) ────────────────────
REPO_URL="${REPO_URL}"
BRANCH="${BRANCH:-main}"
COMMIT_SHA="${COMMIT_SHA:-HEAD}"
ECR_IMAGE_URI="${ECR_IMAGE_URI}"
DEPLOYMENT_ID="${DEPLOYMENT_ID}"
EXECUTION_ID="${EXECUTION_ID}"
SYMPLAX_API_URL="${SYMPLAX_API_URL}"
BUILD_TOKEN="${BUILD_TOKEN}"
ROOT_PATH="${ROOT_PATH:-.}"
GITHUB_TOKEN="${GITHUB_TOKEN:-}"
AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-us-east-1}"

WORKSPACE="/workspace"
mkdir -p "$WORKSPACE"

# ── Pure-bash JSON string escaper ─────────────────────────────────────────────
# Kaniko's multi-stage builds extract the final base image (e.g. alpine:3.19)
# onto the runner filesystem, nuking /usr/bin tools like jq, python3, etc.
# We use only shell builtins + whichever of curl/wget survives.
json_escape() {
  local s="$1"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  s="${s//$'\n'/\\n}"
  s="${s//$'\r'/\\r}"
  s="${s//$'\t'/\\t}"
  printf '%s' "$s"
}

# ── HTTP POST via bundled curl ───────────────────────────────────────────────
# On a successful build Kaniko rewrites / to the built image, wiping /usr/lib
# (libcurl.so.4) and /lib64 (the dynamic linker) that curl needs. The curl binary,
# its libs, and the linker are all bundled under /kaniko/ (preserved by Kaniko),
# so we invoke curl through the preserved linker, works before AND after the
# filesystem rewrite. This is what lets the post-build log/complete calls succeed.
sympost() {
  /kaniko/postlibs/ld-linux-x86-64.so.2 --library-path /kaniko/postlibs \
    /kaniko/symplax-post "$@"
}

http_post() {
  local url="$1"
  local body="$2"
  sympost \
    -sf -X POST \
    -H "Content-Type: application/json" \
    -H "x-build-token: ${BUILD_TOKEN}" \
    --insecure \
    --max-time 10 \
    -d "$body" \
    "$url" >/dev/null 2>&1
}

# ── Log helper, POSTs each line to the Symplax API for real-time streaming ──
log() {
  local msg="$1"
  local level="${2:-info}"
  echo "[$(date -u +%H:%M:%S)] $msg"
  local payload
  payload="{\"deploymentId\":\"$(json_escape "$DEPLOYMENT_ID")\",\"executionId\":\"$(json_escape "$EXECUTION_ID")\",\"message\":\"$(json_escape "$msg")\",\"level\":\"$(json_escape "$level")\"}"
  http_post "${SYMPLAX_API_URL}/api/builds/log" "$payload" || true
}

# ── Signal build completion to the API ───────────────────────────────────────
complete() {
  local success="$1"
  local error_msg="${2:-}"
  local volumes="${3:-}"
  local detected_port="${4:-0}"
  local detected_start="${5:-}"
  local detected_build="${6:-}"
  local success_bool="false"
  [ "$success" = "true" ] && success_bool="true"
  local payload
  payload="{\"deploymentId\":\"$(json_escape "$DEPLOYMENT_ID")\",\"executionId\":\"$(json_escape "$EXECUTION_ID")\",\"imageUri\":\"$(json_escape "$ECR_IMAGE_URI")\",\"success\":${success_bool},\"errorMessage\":\"$(json_escape "$error_msg")\",\"volumes\":\"$(json_escape "$volumes")\",\"detectedPort\":${detected_port},\"detectedStartCommand\":\"$(json_escape "$detected_start")\",\"detectedBuildCommand\":\"$(json_escape "$detected_build")\"}"

  # Completion is critical (logs are best-effort, this isn't). Retry with a longer
  # timeout so a transient blip / slow handler / DNS hiccup after the build can't
  # strand a successful build. On persistent failure, print the real curl result
  # (http code + rc) to stderr → CloudWatch, so the cause is diagnosable.
  local attempt rc code
  for attempt in 1 2 3 4 5 6; do
    code=$(sympost -s -o /dev/null -w "%{http_code}" -X POST \
      -H "Content-Type: application/json" -H "x-build-token: ${BUILD_TOKEN}" \
      --insecure --max-time 30 -d "$payload" \
      "${SYMPLAX_API_URL}/api/builds/complete" 2>/kaniko/post.err)
    rc=$?
    [ "$rc" -eq 0 ] && [ "${code#2}" != "$code" ] && return 0
    echo "[diag] completion attempt ${attempt} failed: rc=${rc} http=${code} err=$(tr '\n' ' ' </kaniko/post.err 2>/dev/null) host=${SYMPLAX_API_URL}" >&2
    sleep 3
  done
  echo "[warn] could not signal completion after 6 attempts" >&2
}

# ── ECR authentication for Kaniko ────────────────────────────────────────────
setup_ecr_auth() {
  # ECR auth, hidden from user logs
  local registry
  registry=$(echo "${ECR_IMAGE_URI}" | cut -d'/' -f1)
  local token
  token=$(aws ecr get-login-password --region "${AWS_DEFAULT_REGION}")
  local auth
  auth=$(printf 'AWS:%s' "$token" | base64 -w 0)
  mkdir -p /kaniko/.docker
  printf '{"auths":{"%s":{"auth":"%s"}}}' "$registry" "$auth" > /kaniko/.docker/config.json
  echo "ECR auth configured for ${registry}"
}

# ── Auto-generate Dockerfile from language detection ─────────────────────────
# Uses standard Docker Hub base images, fast pull, no Nix overhead.
# Writes Dockerfile to $1 (source directory) and prints the detected language.
generate_dockerfile() {
  local src="$1"
  python3 - "$src" <<'PYEOF'
import json, os, re, sys

src = sys.argv[1]
# Symplax's copies of the official base images sit in the same registry the app image is pushed to, so
# the address comes from there. A build on a customer's own server has a local tag with no registry, so
# it gets the bare name, which local-build.sh rewrites to the official image.
_push_host = os.environ.get('ECR_IMAGE_URI', '').split('/')[0]
ECR = (_push_host + '/symplax-base-images') if '.dkr.ecr.' in _push_host else 'symplax-base-images'

# User-set overrides from the Settings tab (Deployment.startCommand/buildCommand),
# passed through as env vars by aws.service.ts's buildApp(). Empty means "keep
# auto-detection". START_COMMAND is applied universally (any detected language)
# by overriding the final CMD line; BUILD_COMMAND only applies where the
# detector already models a distinct build step (currently just Node.js).
START_COMMAND = os.environ.get('START_COMMAND', '').strip()
BUILD_COMMAND = os.environ.get('BUILD_COMMAND', '').strip()

def write(content, build=None):
    content = content.strip() + '\n'
    if START_COMMAND:
        content = re.sub(r'(?m)^CMD .*$', 'CMD ["sh", "-c", ' + json.dumps(START_COMMAND) + ']', content)
    with open(os.path.join(src, 'Dockerfile'), 'w') as f:
        f.write(content)

    # Report back what actually runs (auto-detected or the override), so the
    # Settings tab can show real values instead of generic placeholder text.
    # start_display is derived generically from whatever CMD line ended up in
    # the Dockerfile, works for every language without per-block changes.
    # build is only ever set by the Node.js block below (the only detector
    # with a distinct build-step concept today); every other block leaves it
    # None, which accurately means "no separate build step for this language".
    start_display = None
    m = re.search(r'(?m)^CMD (\[.*\])\s*$', content)
    if m:
        try:
            parts = json.loads(m.group(1))
            start_display = parts[2] if len(parts) == 3 and parts[0] in ('sh', 'bash') and parts[1] == '-c' else ' '.join(parts)
        except Exception:
            pass
    with open(os.path.join(src, '.symplax-meta.json'), 'w') as f:
        json.dump({'start': start_display, 'build': build}, f)

def exists(*paths):
    return any(os.path.exists(os.path.join(src, p)) for p in paths)

def read_file(path):
    try:
        return open(os.path.join(src, path)).read()
    except:
        return ''

# ── Node.js ──────────────────────────────────────────────────────────────────
if exists('package.json'):
    try:
        pkg = json.loads(read_file('package.json'))
    except:
        pkg = {}

    scripts  = pkg.get('scripts', {})
    deps     = {**pkg.get('dependencies', {}), **pkg.get('devDependencies', {})}
    build    = scripts.get('build', '')

    # Package manager, prefer ci/frozen installs (faster, deterministic)
    if exists('yarn.lock'):
        install   = 'yarn install --frozen-lockfile'
        lock_copy = 'COPY yarn.lock ./'
    elif exists('pnpm-lock.yaml'):
        install   = 'npm install -g pnpm && pnpm install --frozen-lockfile'
        lock_copy = 'COPY pnpm-lock.yaml ./'
    elif exists('package-lock.json'):
        install   = 'npm ci' if build else 'npm ci --omit=dev'
        lock_copy = 'COPY package-lock.json ./'
    else:
        install   = 'npm install'
        lock_copy = ''

    # Framework label
    framework = 'Node.js'
    if 'next'          in deps: framework = 'Next.js'
    elif 'nuxt'        in deps: framework = 'Nuxt'
    elif '@nestjs/core' in deps: framework = 'NestJS'
    elif 'express'     in deps: framework = 'Express'
    elif 'fastify'     in deps: framework = 'Fastify'
    elif 'remix'       in deps or '@remix-run/node' in deps: framework = 'Remix'

    # Use npm run so node_modules/.bin is in PATH
    build_cmd = f'RUN {BUILD_COMMAND}' if BUILD_COMMAND else ('RUN npm run build' if build else '')
    # An entry file, not a command: the default was 'node index.js' and this
    # prepended node again, giving `node node index.js`.
    start_cmd = 'npm run start' if 'start' in scripts else 'node ' + next(
        (f for f in [pkg.get('main'), 'index.js', 'server.js', 'app.js', 'index.mjs',
         'server.mjs', 'serve.mjs', 'src/index.js'] if f and exists(f)), 'index.js')

    write(f"""
FROM {ECR}:node-20-slim
RUN apt-get update && apt-get install -y --no-install-recommends libgcc-s1 libstdc++6 openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json ./
{lock_copy}
RUN {install}
COPY . .
{build_cmd}
EXPOSE 3000
CMD ["sh", "-c", "{start_cmd}"]
""", build=(BUILD_COMMAND or (scripts.get('build') if build else None)))
    print(f'Detected: {framework} — using node:20-slim')
    sys.exit(0)

# ── Python ───────────────────────────────────────────────────────────────────
if exists('requirements.txt', 'pyproject.toml', 'setup.py', 'setup.cfg'):
    reqs = read_file('requirements.txt').lower()

    if exists('manage.py') or 'django' in reqs:
        proj = next((d for d in os.listdir(src)
                     if os.path.exists(os.path.join(src, d, 'wsgi.py'))), None)
        wsgi = f'{proj}.wsgi:application' if proj else None
        # Use PORT env var so runtime -e PORT=X overrides correctly
        cmd  = f'gunicorn {wsgi} --bind 0.0.0.0:${{PORT:-8000}} --workers 2' if wsgi \
               else 'python manage.py runserver 0.0.0.0:${PORT:-8000}'
        framework = 'Django'
    elif 'fastapi' in reqs:
        for candidate in ['main.py', 'app.py', 'server.py', 'api.py']:
            if exists(candidate):
                mod = candidate.replace('.py', '')
                break
        else:
            mod = 'main'
        cmd       = f'uvicorn {mod}:app --host 0.0.0.0 --port ${{PORT:-8000}}'
        framework = 'FastAPI'
    else:
        for candidate in ['app.py', 'main.py', 'server.py', 'run.py', 'application.py']:
            if exists(candidate):
                mod = candidate.replace('.py', '')
                code = read_file(candidate)
                m    = re.search(r'(\w+)\s*=\s*Flask\s*\(', code)
                var  = m.group(1) if m else 'app'
                break
        else:
            mod, var = 'app', 'app'
        cmd       = f'gunicorn {mod}:{var} --bind 0.0.0.0:${{PORT:-8000}} --workers 2'
        framework = 'Flask'

    req_copy    = 'COPY requirements.txt ./' if exists('requirements.txt') else 'COPY pyproject.toml ./'
    req_install = 'RUN pip install --no-cache-dir -r requirements.txt' if exists('requirements.txt') \
                  else 'RUN pip install --no-cache-dir -e .'

    write(f"""
FROM {ECR}:python-3.11-slim
WORKDIR /app
{req_copy}
{req_install}
COPY . .
ENV PORT=8000
EXPOSE 8000
CMD ["sh", "-c", "{cmd}"]
""")
    print(f'Detected: {framework} — using python:3.11-slim')
    sys.exit(0)

# ── Go ────────────────────────────────────────────────────────────────────────
if exists('go.mod'):
    gosum_copy  = 'COPY go.sum ./' if exists('go.sum') else ''
    gosum_tidy  = '' if exists('go.sum') else 'RUN go mod tidy -e || true'

    # ── Detect the port the app actually listens on ───────────────────────────
    import glob as _glob
    go_files = _glob.glob(os.path.join(src, '**/*.go'), recursive=True)
    all_go   = '\n'.join(read_file(f) for f in go_files)

    expose_port  = 8080   # default
    env_port_str = 'ENV PORT=8080'

    # App reads PORT from environment, we control it via ENV
    if 'os.Getenv("PORT")' in all_go or "os.Getenv(`PORT`)" in all_go:
        expose_port  = 8080
        env_port_str = 'ENV PORT=8080'
    else:
        # App hardcodes a port in ListenAndServe / Listen / Addr
        _pm = re.search(
            r'(?:ListenAndServe|ListenAndServeTLS|\.Addr)\s*[\(=]\s*["\x60]:(\d+)',
            all_go
        )
        if _pm:
            expose_port  = int(_pm.group(1))
            env_port_str = ''          # app ignores PORT env, don't set it
        # else: no port found, keep default 8080 + ENV PORT=8080

    write(f"""
FROM {ECR}:golang-1.22-alpine
WORKDIR /app
ENV GONOSUMDB=* GOFLAGS=-mod=mod GOPROXY=off CGO_ENABLED=0 GOOS=linux
COPY . .
RUN go build -o app .
{env_port_str}
EXPOSE {expose_port}
CMD ["./app"]
""")
    print('Detected: Go — using golang:1.22-alpine')
    sys.exit(0)

# ── Ruby ──────────────────────────────────────────────────────────────────────
if exists('Gemfile'):
    gem = read_file('Gemfile').lower()
    if 'rails' in gem:
        cmd       = 'bundle exec rails server -b 0.0.0.0 -p ${PORT:-3000}'
        framework = 'Rails'
    elif exists('config.ru'):
        cmd       = 'bundle exec puma -b tcp://0.0.0.0:${PORT:-3000}'
        framework = 'Ruby (Rack)'
    else:
        entry = next((f for f in ['app.rb', 'main.rb', 'server.rb'] if exists(f)), 'app.rb')
        cmd   = f'bundle exec ruby {entry}'
        framework = 'Ruby'

    write(f"""
FROM {ECR}:ruby-3.2-alpine
WORKDIR /app
RUN apk add --no-cache build-base libffi-dev
COPY Gemfile* ./
RUN bundle install
COPY . .
ENV PORT=3000
EXPOSE 3000
CMD ["sh", "-c", "{cmd}"]
""")
    print(f'Detected: {framework} — using ruby:3.2-slim')
    sys.exit(0)

# ── Java (Maven) ──────────────────────────────────────────────────────────────
if exists('pom.xml'):
    write(f"""
FROM {ECR}:java-21-maven AS builder
WORKDIR /app
COPY pom.xml .
RUN mvn dependency:go-offline -q
COPY src ./src
RUN mvn package -DskipTests -q

FROM {ECR}:java-21-jre-alpine
WORKDIR /app
COPY --from=builder /app/target/*.jar app.jar
EXPOSE 8080
CMD ["java", "-jar", "app.jar"]
""")
    print('Detected: Java (Maven) — using eclipse-temurin:21')
    sys.exit(0)

# ── Java (Gradle) ─────────────────────────────────────────────────────────────
if exists('build.gradle', 'build.gradle.kts'):
    write(f"""
FROM {ECR}:gradle-8-jdk21 AS builder
WORKDIR /app
COPY . .
RUN gradle bootJar --no-daemon -q 2>/dev/null || gradle jar --no-daemon -q

FROM {ECR}:java-21-jre-alpine
WORKDIR /app
COPY --from=builder /app/build/libs/*.jar app.jar
EXPOSE 8080
CMD ["java", "-jar", "app.jar"]
""")
    print('Detected: Java (Gradle) — using eclipse-temurin:21')
    sys.exit(0)

# ── PHP ───────────────────────────────────────────────────────────────────────
if exists('composer.json', 'index.php', 'artisan'):
    if exists('artisan'):
        write(f"""
FROM {ECR}:php-8.2-fpm-alpine
WORKDIR /var/www
RUN apk add --no-cache nginx supervisor && docker-php-ext-install pdo pdo_mysql
COPY --from=composer:latest /usr/bin/composer /usr/bin/composer
COPY composer*.json ./
RUN composer install --no-dev --optimize-autoloader
COPY . .
RUN chown -R www-data:www-data /var/www
EXPOSE 80
CMD ["php", "artisan", "serve", "--host=0.0.0.0", "--port=80"]
""")
        print('Detected: Laravel — using php:8.2-fpm-alpine')
    else:
        write(f"""
FROM {ECR}:php-8.2-apache
WORKDIR /var/www/html
COPY . .
RUN if [ -f composer.json ]; then \
      curl -sS https://getcomposer.org/installer | php -- --install-dir=/usr/local/bin --filename=composer && \
      composer install --no-dev --optimize-autoloader; \
    fi
EXPOSE 80
CMD ["apache2-foreground"]
""")
        print('Detected: PHP — using php:8.2-apache')
    sys.exit(0)

# ── Rust ──────────────────────────────────────────────────────────────────────
if exists('Cargo.toml'):
    cargo    = read_file('Cargo.toml')
    m        = re.search(r'^name\s*=\s*"([^"]+)"', cargo, re.MULTILINE)
    bin_name = m.group(1) if m else 'app'

    # Signal the bash entrypoint to pre-compile before Kaniko runs
    with open('/tmp/RUST_BIN_NAME', 'w') as f:
        f.write(bin_name)

    write(f"""
FROM {ECR}:alpine-3.19
WORKDIR /app
COPY {bin_name} .
EXPOSE 8080
CMD ["./{bin_name}"]
""")
    print(f'Detected: Rust — compiling natively then packaging into alpine')
    sys.exit(0)

# ── Bare script (no manifest) ─────────────────────────────────────────────────
# A single-file script with zero dependencies is still valid, runnable code -
# package.json/requirements.txt are normally how we identify Node/Python, but
# when no manifest of any kind exists, fall back to a conventional entrypoint
# filename, or the sole candidate file if there's exactly one unambiguous one.
_backend_markers = [
    'package.json', 'requirements.txt', 'pyproject.toml', 'setup.py',
    'go.mod', 'Gemfile', 'Cargo.toml', 'pom.xml', 'build.gradle',
    'composer.json', 'artisan',
]
if not any(exists(m) for m in _backend_markers):
    def _find_entry(names, exts):
        entry = next((n for n in names if exists(n)), None)
        if entry:
            return entry
        candidates = [
            f for f in os.listdir(src)
            if f.endswith(exts) and os.path.isfile(os.path.join(src, f))
        ]
        return candidates[0] if len(candidates) == 1 else None

    _node_entry = _find_entry(
        ['index.js', 'server.js', 'app.js', 'main.js', 'index.mjs'],
        ('.js', '.mjs'),
    )
    _py_entry = _find_entry(
        ['main.py', 'app.py', 'server.py'],
        ('.py',),
    ) if not _node_entry else None

    if _node_entry:
        write(f"""
FROM {ECR}:node-20-slim
WORKDIR /app
COPY . .
EXPOSE 3000
CMD ["node", "{_node_entry}"]
""")
        print(f'Detected: Node.js bare script (no package.json) — running {_node_entry} directly')
        sys.exit(0)
    elif _py_entry:
        write(f"""
FROM {ECR}:python-3.11-slim
WORKDIR /app
COPY . .
EXPOSE 8080
CMD ["python3", "{_py_entry}"]
""")
        print(f'Detected: Python bare script (no requirements.txt) — running {_py_entry} directly')
        sys.exit(0)

# ── Static HTML / CSS / JS ────────────────────────────────────────────────────
# Matches repos with only frontend files, no backend manifest of any kind
_has_html = any(
    f.endswith(('.html', '.htm'))
    for f in os.listdir(src)
    if os.path.isfile(os.path.join(src, f))
)
if _has_html and not any(exists(m) for m in _backend_markers):
    write(f"""
FROM {ECR}:python-3.11-slim
WORKDIR /app
COPY . .
EXPOSE 8080
CMD ["sh", "-c", "python3 -m http.server ${{PORT:-8080}} --directory /app"]
""")
    print('Detected: Static HTML — serving with python http.server on port 8080')
    sys.exit(0)

# ── Unknown ───────────────────────────────────────────────────────────────────
print('ERROR: Could not detect language. Please add a Dockerfile to your repository.')
sys.exit(1)
PYEOF
}

# ── Main ─────────────────────────────────────────────────────────────────────
main() {
  log "Setting the stage..."
  setup_ecr_auth

  # Clone repository
  log "Grabbing your latest code..."
  cd "$WORKSPACE"

  if [ -n "$GITHUB_TOKEN" ]; then
    AUTH_URL=$(echo "$REPO_URL" | sed "s|https://github.com/|https://x-access-token:${GITHUB_TOKEN}@github.com/|")
    git clone --depth 1 "$AUTH_URL" . 2>&1 | grep -v "^Cloning into" || true
  else
    git clone --depth 1 "$REPO_URL" . 2>&1 | grep -v "^Cloning into" || true
  fi

  if [ ! -d ".git" ]; then
    complete false "Could not download your code. If the repository is private, give Symplax access (Apps, New app, Adjust GitHub App permissions), then redeploy." ""
    exit 1
  fi

  git checkout "$COMMIT_SHA" 2>/dev/null || git checkout HEAD
  SHORT_SHA=$(git rev-parse --short HEAD 2>/dev/null || echo "unknown")
  log "Cloned at commit $SHORT_SHA"

  # Monorepo: cd into root path if set
  if [ "$ROOT_PATH" != "." ] && [ -n "$ROOT_PATH" ] && [ -d "$ROOT_PATH" ]; then
    cd "$ROOT_PATH"
    log "Using root path: $ROOT_PATH"
  fi

  # Auto-generate package.json for bare Node.js files
  if [ ! -f "package.json" ]; then
    ENTRY=$(ls test-index.js index.js app.js server.js main.js 2>/dev/null | head -n 1 || true)
    if [ -n "$ENTRY" ]; then
      log "No package.json found — generating one for $ENTRY"
      cat > package.json <<JSON
{"name":"app","version":"1.0.0","main":"$ENTRY","scripts":{"start":"node $ENTRY"},"dependencies":{"express":"^4.19.2"}}
JSON
    fi
  fi

  # Normalize Node 18 → 20
  if [ -f "package.json" ]; then
    sed -i 's/"node": *"[>~^]*18[^"]*"/"node": ">=20.0.0"/g' package.json 2>/dev/null || true
  fi
  rm -f bun.lockb 2>/dev/null || true

  # Generate package-lock.json if missing, enables Kaniko layer caching for npm install
  # Cached install layer = saves ~25s on every subsequent build for the same app
  if [ -f "package.json" ] && [ ! -f "package-lock.json" ] && [ ! -f "yarn.lock" ] && [ ! -f "pnpm-lock.yaml" ]; then
    log "Generating package-lock.json for layer cache…"
    npm install --package-lock-only --ignore-scripts 2>/dev/null || true
  fi

  # Auto-generate .dockerignore to keep build context lean
  if [ ! -f ".dockerignore" ]; then
    cat > .dockerignore <<'IGNORE'
.git
.gitignore
node_modules
npm-debug.log*
yarn-debug.log*
yarn-error.log*
.env
.env.*
*.md
.DS_Store
.vscode
.idea
coverage
.nyc_output
dist
build
.next/cache
__pycache__
*.pyc
*.pyo
.pytest_cache
.mypy_cache
target
*.rs.bk
vendor
IGNORE
  fi

  # Determine build strategy
  SOURCE_DIR="$(pwd)"
  DOCKERFILE_PATH=""

  if [ -f "Dockerfile" ]; then
    log "Dockerfile found — building directly..."
    DOCKERFILE_PATH="$SOURCE_DIR/Dockerfile"
    # Rewrite node:*-alpine base images to node:*-slim (Debian glibc).
    # Kaniko on the Fargate amd64 kernel cannot execute Alpine/musl binaries:
    # apk/node abort with "Error loading shared library libapk.so.3.0.0 /
    # libstdc++.so.6" + relocation errors + "exit status 127". This is not the
    # Alpine version, the cache, or --use-new-run (all ruled out via the raw
    # CloudWatch build logs), it is musl-under-Kaniko-amd64. Debian glibc is the
    # supported Kaniko path, so we swap the base and translate the accompanying
    # `apk add` lines to their Debian `apt-get` equivalents.
    python3 - "$DOCKERFILE_PATH" <<'PYEOF'
import sys, re
path = sys.argv[1]
src = open(path).read()

# 1. node:<ver>-alpine[.minor] -> node:<ver>-slim
# Rewrite to the FULL node:<ver> (Debian) base, NOT -slim. Kaniko on amd64
# fails to capture apt-installed files (e.g. openssl/libssl) into the image, so
# on -slim, Prisma can't find libssl at generate time and bakes the wrong
# openssl-1.1.x engine -> runtime "Schema engine error" -> app never starts.
# The full node image already ships openssl/libssl3/libstdc++/libgcc in its
# REGISTRY base layers (which Kaniko always captures), sidestepping that bug.
src, swapped = re.subn(
    r'(FROM\s+\S*?node:[0-9]+(?:\.[0-9]+)*)-alpine[0-9.]*',
    r'\1', src, flags=re.IGNORECASE)

# 2. Only translate apk->apt if we actually moved a stage to Debian.
if swapped:
    PKGMAP = {
        'libstdc++': 'libstdc++6', 'libgcc': 'libgcc-s1',
        'build-base': 'build-essential', 'py3-pip': 'python3-pip',
        'alpine-sdk': 'build-essential', 'musl-dev': 'libc6-dev',
    }
    def conv_apk(m):
        out, skip = [], False
        for tok in m.group('pkgs').split():
            if skip:              # value after --virtual
                skip = False; continue
            if tok == '--virtual':
                skip = True; continue
            if tok.startswith('-') or tok.startswith('.'):
                continue          # apk flags / virtual pkg name
            out.append(PKGMAP.get(tok, tok))
        # Debian slim ships no openssl CLI; Prisma mis-detects libssl and defaults
        # to the wrong engine (runtime failure). Always ensure openssl + CA certs.
        for p in ('openssl', 'ca-certificates'):
            if p not in out:
                out.append(p)
        return ('RUN apt-get update && apt-get install -y --no-install-recommends '
                + ' '.join(out) + ' && rm -rf /var/lib/apt/lists/*')
    src = re.sub(r'RUN\s+apk\s+add\s+(?P<pkgs>[^\n]+)', conv_apk, src, flags=re.IGNORECASE)

open(path, 'w').write(src)
PYEOF
  else
    log "No Dockerfile found — figuring out what you're building..."
    DETECTED=$(generate_dockerfile "$SOURCE_DIR") || {
      complete false "$DETECTED" ""
      exit 1
    }
    log "$DETECTED"
    DOCKERFILE_PATH="$SOURCE_DIR/Dockerfile"
  fi

  # Detect the EXPOSE port from the Dockerfile so the agent uses the right port
  DETECTED_PORT=$(grep -iE '^\s*EXPOSE\s+[0-9]+' "$DOCKERFILE_PATH" 2>/dev/null \
    | head -1 | grep -oE '[0-9]+' | head -1 || echo "0")
  DETECTED_PORT="${DETECTED_PORT:-0}"
  if [ "$DETECTED_PORT" != "0" ]; then
    log "App will be served on port $DETECTED_PORT"
  fi

  # Read back what the auto-detector actually used (or the override, if set)
  #, only exists when we auto-generated the Dockerfile; a user-supplied
  # Dockerfile has no equivalent, since we can't safely infer "the" start/build
  # command from an arbitrary file. Not fatal if this is missing/unreadable.
  DETECTED_START=""
  DETECTED_BUILD=""
  META_PATH="$SOURCE_DIR/.symplax-meta.json"
  if [ -f "$META_PATH" ]; then
    DETECTED_START=$(python3 -c "import json,sys
try:
    d = json.load(open(sys.argv[1]))
    print(d.get('start') or '')
except Exception:
    pass" "$META_PATH" 2>/dev/null || echo "")
    DETECTED_BUILD=$(python3 -c "import json,sys
try:
    d = json.load(open(sys.argv[1]))
    print(d.get('build') or '')
except Exception:
    pass" "$META_PATH" 2>/dev/null || echo "")
    rm -f "$META_PATH"
  fi

  # Detect VOLUME declarations for persistent storage (runs before Kaniko)
  VOLUMES=$(grep -iE '^\s*VOLUME\s+' "$DOCKERFILE_PATH" 2>/dev/null \
    | sed -E 's/^\s*VOLUME\s+//i' \
    | tr -d '[]"' \
    | tr ',' '\n' \
    | grep '^/' \
    | sort -u \
    | tr '\n' ',' \
    | sed 's/,$//' \
    || echo "")

  if [ -n "$VOLUMES" ]; then
    log "Detected persistent volumes: $VOLUMES"
  fi

  # Pre-compile Rust binary natively (avoids Kaniko snapshotting the huge toolchain)
  if [ -f /tmp/RUST_BIN_NAME ]; then
    RUST_BIN=$(cat /tmp/RUST_BIN_NAME)
    log "Compiling Rust binary (${RUST_BIN})..."
    (cd "$SOURCE_DIR" && \
      RUSTFLAGS="-C target-feature=+crt-static" \
      cargo build --release --target x86_64-unknown-linux-musl 2>&1)
    cp "$SOURCE_DIR/target/x86_64-unknown-linux-musl/release/${RUST_BIN}" "$SOURCE_DIR/${RUST_BIN}"
    rm -rf "$SOURCE_DIR/target"
    log "Rust binary compiled — packaging into Alpine image..."
  fi

  # Build and push with Kaniko
  log "Cooking your Docker image..."
  ACCOUNT_ID=$(echo "${ECR_IMAGE_URI}" | cut -d. -f1)
  REGION="${AWS_DEFAULT_REGION}"
  CACHE_REPO="${ACCOUNT_ID}.dkr.ecr.${REGION}.amazonaws.com/symplax-builder-cache"

  # Two Fargate-amd64 gotchas handled here (both root-caused from raw build logs):
  #   1. Kaniko cannot exec Alpine/musl binaries on this kernel (apk/node abort
  #      with libapk.so.3 / libstdc++.so.6 + "exit status 127"). Fixed upstream by
  #      rewriting node:*-alpine bases to node:*-slim (Debian glibc).
  #   2. The build context is a plain dir at /workspace; Kaniko wipes non-base
  #      paths from / between multi-stage stages, deleting it, so stage-2 COPY
  #      fails: "failed to resolve sources: lstat /workspace: no such file".
  #      --ignore-path=/workspace keeps it alive (COPY still reads the context).
  #   3. On a SUCCESSFUL build Kaniko rewrites / to match the final image, wiping
  #      Docker's runtime /etc/resolv.conf (+/etc/hosts). The post-build calls
  #      (log "Image ready" + complete()) then can't resolve the API host, so the
  #      build succeeds but the deploy is never signaled ("could not signal
  #      completion"). Back these up to /kaniko (the one path Kaniko preserves)
  #      and restore them after. --ignore-path is added as extra insurance.
  cp /etc/resolv.conf /kaniko/resolv.conf.bak 2>/dev/null || true
  cp /etc/hosts /kaniko/hosts.bak 2>/dev/null || true

  /kaniko/executor \
    --context "dir://${SOURCE_DIR}" \
    --dockerfile "${DOCKERFILE_PATH}" \
    --destination "${ECR_IMAGE_URI}" \
    --cache=true \
    --cache-repo="${CACHE_REPO}" \
    --cache-ttl=720h \
    --ignore-path=/workspace \
    --ignore-path=/etc/resolv.conf \
    --ignore-path=/etc/hosts \
    --compressed-caching=false \
    --log-format=text \
    --verbosity=warn \
    2>&1 | while IFS= read -r line; do
      # Filter Kaniko internal noise
      if echo "$line" | grep -qE "^(INFO|WARN|time=)"; then
        continue
      fi
      # Filter npm/pip noise
      if echo "$line" | grep -qE "^npm (notice|warn)|npm fund|packages? are looking for funding|New major version of npm"; then
        continue
      fi
      if echo "$line" | grep -qE "^\[notice\]|^WARNING: pip|^DEPRECATION:"; then
        continue
      fi
      # Filter pip download/collect noise, only show final "Successfully installed"
      if echo "$line" | grep -qE "^Collecting |^Downloading |^━+|^ {2,}Downloading |^Installing collected packages:"; then
        continue
      fi
      [ -n "$line" ] && log "$line"
    done

  KANIKO_EXIT=${PIPESTATUS[0]}

  # Restore DNS/hosts that Kaniko may have wiped, so complete() can reach the API.
  cp /kaniko/resolv.conf.bak /etc/resolv.conf 2>/dev/null || true
  cp /kaniko/hosts.bak /etc/hosts 2>/dev/null || true

  if [ "$KANIKO_EXIT" -ne 0 ]; then
    complete false "Docker build failed (exit $KANIKO_EXIT)" ""
    exit 1
  fi

  log "Image ready"
  complete true "" "$VOLUMES" "$DETECTED_PORT" "$DETECTED_START" "$DETECTED_BUILD"
}

# Run main, capture any unhandled failures
main || {
  ERR="Build failed — check logs above for details"
  log "$ERR" "error"
  complete false "$ERR" ""
  exit 1
}
