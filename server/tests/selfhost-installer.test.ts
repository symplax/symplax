/**
 * The self-hosted installer: get.sh is what people download, built from
 * selfhost/install.sh, docker-compose.yml and nginx-dashboard.conf by
 * selfhost/make-installer.py. These checks keep the pieces agreeing.
 *
 *     npx tsx tests/selfhost-installer.test.ts
 */
import { readFileSync } from 'fs';
import { execFileSync } from 'child_process';
import { join } from 'path';

const dir = join(__dirname, '..', '..', 'selfhost');
const read = (f: string) => readFileSync(join(dir, f), 'utf8');

let passed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail = '') {
  if (ok) { passed++; console.log(`ok    ${name}`); }
  else { failures.push(name); console.log(`FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

const install = read('install.sh');
const get = read('get.sh');
const compose = read('docker-compose.yml');
const nginx = read('nginx-dashboard.conf');

let expected = install.replace('#@@COMPOSE@@', compose.replace(/\n+$/, '')).replace('#@@NGINX@@', nginx.replace(/\n+$/, ''));
const [shebang, ...rest] = expected.split('\n');
expected = `${shebang}\n# GENERATED from selfhost/install.sh by make-installer.py. Edit those, not this.\n${rest.join('\n')}`;
check('get.sh is up to date (run python3 selfhost/make-installer.py)', get === expected);
check('symplax.com/install.sh is the same file (public/install.sh)', readFileSync(join(dir, '..', 'public', 'install.sh'), 'utf8') === get);

try { execFileSync('bash', ['-n', join(dir, 'get.sh')]); check('get.sh is valid bash', true); }
catch (e: any) { check('get.sh is valid bash', false, String(e.stderr || e.message)); }

check('starts with a shebang, so curl | bash and ./get.sh both work', get.startsWith('#!/usr/bin/env bash\n'));
check('stops at the first error', /\nset -euo pipefail\n/.test(get));

// The secrets it makes are the ones the API refuses to start without, in the shape it wants.
check('makes JWT_SECRET', /\nJWT_SECRET=\$\(openssl rand -hex \d+\)/.test(install));
check('makes a 64-character ENCRYPTION_KEY', /\nENCRYPTION_KEY=\$\(openssl rand -hex 32\)/.test(install));
check('makes the database password compose requires', /\nPOSTGRES_PASSWORD=\$\(openssl rand/.test(install) && compose.includes('${POSTGRES_PASSWORD:?'));
check('never remakes secrets on a re-run', /if \[ ! -f \.env \]; then/.test(install));
check('the API runs in self-hosted mode', /SYMPLAX_MODE: selfhosted/.test(compose));
check('nothing listens beyond this server but nginx', !/ports:\n\s+- "(?!127\.0\.0\.1:)/.test(compose));
check('every address the API needs points at the dashboard',
  ['FRONTEND_URL=https://${DOMAIN}', 'APP_URL=https://${DOMAIN}', 'SYMPLAX_API_URL=https://${DOMAIN}', 'AGENT_API_URL=https://${DOMAIN}/api'].every((l) => install.includes(l)));
check('nginx sends the API, webhooks and live logs to the API', nginx.includes('location /api/') && nginx.includes('location /socket.io/') && /Upgrade \$http_upgrade/.test(nginx));
check('a backup download streams through nginx unbuffered', /location \/api\/[\s\S]*proxy_request_buffering off;[\s\S]*proxy_buffering off;/.test(nginx));

// The OS check, run for real: any Ubuntu from 22.04 and Debian from 12, newer releases included.
const osBlock = install.slice(install.indexOf('OS_MAJOR='), install.indexOf('\n', install.indexOf('[ -z "${OS_OLD:-}" ]')));
const osVerdict = (id: string, version: string) => execFileSync('bash', ['-c',
  `set -euo pipefail; fail(){ echo refused; exit 0; }; ${osBlock}\necho accepted`],
  { env: { PATH: process.env.PATH, ID: id, VERSION_ID: version, PRETTY_NAME: `${id} ${version}` } }).toString().trim();
const osCases: [string, string, string][] = [
  ['ubuntu', '20.04', 'refused'], ['ubuntu', '22.04', 'accepted'], ['ubuntu', '24.04', 'accepted'],
  ['ubuntu', '26.04', 'accepted'], ['ubuntu', '28.10', 'accepted'], ['debian', '11', 'refused'],
  ['debian', '12', 'accepted'], ['debian', '13', 'accepted'], ['fedora', '41', 'refused'],
];
const osWrong = osCases.filter(([id, v, want]) => osVerdict(id, v) !== want).map(([id, v]) => `${id} ${v}`);
check('accepts Ubuntu 22.04+ and Debian 12+, including releases newer than this script', osWrong.length === 0, osWrong.join(', '));
check('an install that is already here skips the size checks, so a full disk can still be updated',
  /UPDATING=""; \[ -f "\$SYMPLAX_DIR\/\.env" \] && UPDATING=1/.test(install)
  && install.includes('[ -n "$UPDATING" ] || [ "$RAM_MB" -ge') && install.includes('[ -n "$UPDATING" ] || [ "$DISK_GB" -ge') && install.includes('[ -z "$UPDATING" ] || break'));
check('finding the SSH port can never end the install: sshd -T failing is tolerated, the config is the fallback, and an unexpected stop says where',
  !/SSH_PORT=\$\(sshd -T[^)]*\)\s*$/m.test(install) && install.includes('{ sshd -T 2>/dev/null || true; }') && install.includes('/etc/ssh/sshd_config.d/*.conf') && /^trap '.*stopped unexpectedly/m.test(install));
check('the installer is also run start to finish in a container (selfhost/dry-run.sh, in CI)', readFileSync(join(dir, 'dry-run.sh'), 'utf8').includes('a fresh install') && readFileSync(join(dir, 'dry-run.sh'), 'utf8').includes('an update'));
check('records the port sshd listens on, for connecting the server', install.includes('SYMPLAX_HOST_SSH_PORT') && install.includes('sshd -T'));
const nextConfig = readFileSync(join(dir, '..', 'next.config.js'), 'utf8');
check('a self-hosted build has no /admin (the company back-office)', /selfHosted[\s\S]*'\/admin', '\/admin\/:path\*'/.test(nextConfig));
check('falls back to the distribution\'s Docker when Docker\'s own installer fails', install.includes('docker.io docker-compose-v2'));

// ── Where the images come from ───────────────────────────────────────────────
const workflow = readFileSync(join(dir, '..', '.github', 'workflows', 'selfhost-images.yml'), 'utf8');
check('the installer defaults to the images at ghcr.io/symplax',
  install.includes('IMAGE_REPO="${SYMPLAX_IMAGE_REPO:-ghcr.io/symplax}"') && /ghcr\.io\/symplax\/symplax-api:latest/.test(compose) && /ghcr\.io\/symplax\/symplax-web:latest/.test(compose));
check('the old place is the fallback, tried only when the new one lacks the version and SYMPLAX_IMAGE_REPO is not set',
  install.includes('OLD_IMAGE_REPO="ghcr.io/lazy-code-x01"')
  && /\[ -z "\$\{SYMPLAX_IMAGE_REPO:-\}" \] && ! docker manifest inspect "\$\{IMAGE_REPO\}\/symplax-api:\$\{SYMPLAX_VERSION\}"/.test(install)
  && install.includes('IMAGE_REPO="$OLD_IMAGE_REPO"'));
check('the fallback is decided before the first image is used (restore pull, .env, compose pull)',
  install.indexOf('IMAGE_REPO="$OLD_IMAGE_REPO"') > 0
  && install.indexOf('IMAGE_REPO="$OLD_IMAGE_REPO"') < install.indexOf('API_IMAGE="${IMAGE_REPO}/symplax-api')
  && install.indexOf('IMAGE_REPO="$OLD_IMAGE_REPO"') < install.indexOf('run docker compose pull'));
check('the image workflow publishes under the account that owns the repository it runs in, not a hard-coded one',
  !/ghcr\.io\/lazy-code-x01/.test(workflow.split('jobs:')[1]) && workflow.includes('GITHUB_REPOSITORY_OWNER,,'));
check('self-hosted images are built without the hosted-only code', workflow.includes('bash selfhost/strip-cloud.sh .')
  && workflow.indexOf('strip-cloud.sh') < workflow.indexOf('docker/build-push-action'));
check('both images link themselves to the public repository', ['server/Dockerfile', 'selfhost/Dockerfile.web'].every((f) =>
  readFileSync(join(dir, '..', f), 'utf8').includes('org.opencontainers.image.source="https://github.com/symplax/symplax"')));

// The installer and the build script both turn away a server that is too small, and a
// "2 GB" plan reports as little as ~1640 MB. If they disagree, an install succeeds and then
// the first build is refused (or the reverse).
const installMin = Number(/\nMIN_RAM_MB=(\d+)/.exec(install)?.[1]);
const buildMin = Number(/SX_MIN_MEM_MB:-(\d+)/.exec(readFileSync(join(dir, '..', 'server', 'builder', 'local-build.sh'), 'utf8'))?.[1]);
check('the installer and the build script have the same memory minimum', installMin > 0 && installMin === buildMin, `installer ${installMin}, build script ${buildMin}`);
check('a "2 GB" server that reports 1640 MB is accepted, a 1 GB one is not', installMin <= 1640 && installMin > 1100, `minimum ${installMin}`);

// The installer arrives on stdin (curl | bash, and the dashboard's own update), and `docker compose exec`
// reads stdin, so one without `</dev/null` swallows the rest of the installer and ends it, silently. That
// stopped an update on a real server. Only the one fed by gunzip is meant to read.
const execLines = install.split('\n').filter((l) => /docker compose exec/.test(l) && !l.trim().startsWith('#'));
check('every docker compose exec has its input closed, so it cannot swallow the installer',
  execLines.length >= 4 && execLines.every((l) => l.includes('</dev/null') || /gunzip[^\n]*\|\s*docker compose exec/.test(l)),
  execLines.filter((l) => !l.includes('</dev/null')).join(' | '));
check('and everything run through run() has an empty input too', /\nrun\(\)\s+\{ "\$@" >>"\$LOG" 2>&1 <\/dev\/null; \}/.test(install));

// Symplax backing itself up: the API needs the settings file and a place for the copies, and a
// pg_dump as new as the Postgres 16 that compose runs (Debian's own is older and refuses it).
const apiDockerfile = readFileSync(join(dir, '..', 'server', 'Dockerfile'), 'utf8');
check('the API can read the settings file and keeps its backups in a volume',
  compose.includes('./.env:/run/symplax/env:ro') && compose.includes('instance_backups:/var/lib/symplax/instance-backups') && /^volumes:[\s\S]*^  instance_backups:/m.test(compose));
check('compose runs Postgres 16, and the API image carries a pg_dump 16 to match', compose.includes('postgres:16-alpine') && apiDockerfile.includes('postgresql-client-16'));
check('the installer backs up before an update and can restore onto a fresh server',
  install.includes('instance-backup.js') && install.includes('SYMPLAX_SKIP_BACKUP') && install.includes('SYMPLAX_RESTORE') && install.includes('instance-restore.js'));

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
