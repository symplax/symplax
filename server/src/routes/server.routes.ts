import { Router } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { z } from 'zod';
import * as net from 'net';
import * as crypto from 'crypto';
import { Client } from 'ssh2';
import { prisma } from '../lib/prisma';
import { serverLockedFor } from '../middleware/locked-server.middleware';
import { sshAuthConfig } from '../lib/ssh-auth';
import { stripServerSecrets, stripDeploymentSecrets } from '../lib/server-sanitize';
import { authenticate, AuthRequest } from '../middleware/auth';
import { createNotification } from '../lib/notify';
import { agentScript } from '../lib/agent-template';
import { encrypt, decrypt } from '../lib/encryption';
import { audit } from '../lib/audit';
import { encrypt as encryptSecret, decrypt as decryptSecret } from '../services/encryption.service';
import { generateSshKeyPair } from '../lib/ssh-utils';
import { getIO } from '../lib/socket';
import { sendEmail } from '../lib/email';
import { getSecurityOTPTemplate } from '../templates/email-templates';
import { ConversionService } from '../services/conversion.service';
import { checkPlanLimit } from '../middleware/premium.middleware';
import { meetsMinimumVersion } from '../lib/marketplace-catalog';
import { waitForServerAction } from '../lib/server-actions';
import { assertServerNotLocked } from '../middleware/locked-server.middleware';
import { requireMultiFactor } from '../middleware/security.middleware';
import { cacheGet, cacheSet, cacheDelPattern } from '../lib/cache';
import { getDockerStatsCache, invalidateDockerStatsCache } from '../lib/docker-stats-cache';
import { serverAccessFilter, serverWhereForUser, serverWhereForDeveloper, serverWhereForAdmin, serverAccessOr, teamRoleOf } from '../lib/team-access';
import { NOISE_ACTION_TYPES } from '../lib/action-types';
import { isSymplaxOwnContainer } from '../lib/own-containers';
import { cloud } from '../cloud';
import { RECOVERY_ACTIVE_STATUSES } from '../lib/recovery-states';

const router = Router();

type DiscoveryService = {
  id: string;
  source: 'docker' | 'pm2' | 'systemd';
  category: string;
  name: string;
  status: string;
  manageable: boolean;
  metadata?: Record<string, any>;
};

/**
 * Mark containers that are Symplax's own leftovers.
 *
 * A container Symplax built runs an image named `<registry>/app-<deploymentId>`.
 * If that deployment no longer exists, the container outlived the app it was
 * built for: the row was deleted and the cleanup never reached the server. They
 * were being offered as "external apps", which reads as something the user set
 * up themselves and quietly turns a bug into a feature.
 *
 * One query for the whole list, whatever its length.
 */
async function markOrphanedContainers(services: DiscoveryService[]): Promise<DiscoveryService[]> {
  const byId = new Map<string, string>();
  for (const svc of services) {
    const image: string | undefined = svc.metadata?.image;
    const match = image?.match(/\/app-([a-z0-9]+)(?::|$)/i);
    if (match?.[1]) byId.set(svc.id, match[1]);
  }
  if (byId.size === 0) return services;

  const ids = [...new Set(byId.values())];
  const alive = new Set(
    (await prisma.deployment.findMany({ where: { id: { in: ids } }, select: { id: true } })).map(
      (d) => d.id
    )
  );

  return services.map((svc) => {
    const deploymentId = byId.get(svc.id);
    if (!deploymentId || alive.has(deploymentId)) return svc;
    return {
      ...svc,
      metadata: { ...(svc.metadata ?? {}), orphanedFromDeploymentId: deploymentId },
    };
  });
}

function discoveryServices(result: unknown): DiscoveryService[] {
  const services = (result as any)?.services;
  if (!Array.isArray(services)) return [];
  return (services as DiscoveryService[]).filter(
    (s: any) => !(s?.source === 'docker' && isSymplaxOwnContainer(String(s.name ?? ''), s.metadata?.image)),
  );
}

/**
 * Discovery reads Docker, PM2 and systemd in one action, which only exists from
 * 2.1.33. Older agents return nothing rather than failing, so the UI needs to
 * tell the difference between "nothing is running here" and "this agent cannot
 * look yet".
 *
 * Uses the same comparison the marketplace and image-deploy routes use rather
 * than a second implementation of dotted-version compare.
 */
const DISCOVERY_MIN_AGENT_VERSION = '2.1.33';
/** Cleanup that leaves stopped apps and databases alone. */
const SAFE_PRUNE_MIN_AGENT_VERSION = '2.1.50';

function agentSupportsDiscovery(version?: string | null): boolean {
  return meetsMinimumVersion(version, DISCOVERY_MIN_AGENT_VERSION);
}

// Same shape as vps.routes.ts's vpsLimiter - this triggers a real Contabo
// rescue-mode action and two hard reboots of a live server, so it needs the
// same abuse guard.
const recoveryLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: AuthRequest) => req.user?.userId || ipKeyGenerator(req.ip || 'unknown'),
  message: { error: 'Too many recovery attempts. Please try again in an hour.' },
});

/** Check if a user can access a specific server (owns it or is a team member). */
async function canAccessServer(serverId: string, userId: string): Promise<boolean> {
  const server = await prisma.server.findUnique({
    where: { id: serverId },
    select: { userId: true, teamId: true },
  });
  if (!server) return false;
  // Yours only if it is a personal server. One in a team is the team's, whoever connected it.
  if (!server.teamId) return server.userId === userId;
  const team = await prisma.team.findUnique({ where: { id: server.teamId } });
  if (team?.ownerId === userId) return true;
  return !!(await prisma.teamMember.findUnique({
    where: { teamId_userId: { teamId: server.teamId, userId } },
  }));
}

/** Same as canAccessServer but also checks the user has at least ADMIN role in the team. */
async function canManageServer(serverId: string, userId: string): Promise<boolean> {
  const server = await prisma.server.findUnique({
    where: { id: serverId },
    select: { userId: true, teamId: true },
  });
  if (!server) return false;
  if (!server.teamId) return server.userId === userId; // personal owner = full access
  const team = await prisma.team.findUnique({ where: { id: server.teamId } });
  if (team?.ownerId === userId) return true;
  const member = await prisma.teamMember.findUnique({
    where: { teamId_userId: { teamId: server.teamId, userId } },
  });
  return member?.role === 'ADMIN';
}

router.use(authenticate);

const isValidHostname = (value: string) =>
  /^[a-zA-Z0-9][a-zA-Z0-9-]{0,61}[a-zA-Z0-9]?(\.[a-zA-Z0-9][a-zA-Z0-9-]{0,61}[a-zA-Z0-9]?)*$/.test(
    value
  );

const hostSchema = z
  .string()
  .min(1)
  .refine((val) => {
    const ipCheck = z.string().ip().safeParse(val).success;
    return ipCheck || isValidHostname(val);
  }, 'Invalid IP address or hostname');


const createServerSchema = z.object({
  name: z.string().min(1),
  ipAddress: hostSchema,
  port: z.number().optional().default(22),
  username: z.string().optional().default('root'),
  authMethod: z.enum(['ssh-key', 'password']).optional(),
  password: z.string().optional(),
  privateKey: z.string().optional(),
  sshKeyId: z.string().optional(),
});

const testConnectionSchema = z.object({
  ipAddress: hostSchema,
  port: z.number().optional().default(22),
  username: z.string().optional().default('root'),
  authMethod: z.enum(['ssh-key', 'password']).default('ssh-key'),
  password: z.string().optional(),
  privateKey: z.string().optional(),
  sshKeyId: z.string().optional(),
});

const logsRequestSchema = z.object({
  type: z.enum(['nginx', 'syslog', 'pm2', 'docker']),
  // Restrict to Docker's own name charset - defense-in-depth against command injection
  // (the agent also runs docker logs via argv, not a shell).
  container: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/, 'Invalid container name').optional(),
  tail: z.coerce.number().int().min(10).max(10000).optional().default(500),
});

const restartRequestSchema = z.object({
  target: z.enum(['nginx', 'pm2', 'docker', 'server']),
});

const allowedLogTypes = new Set(['nginx', 'syslog', 'pm2', 'docker']);
const allowedRestartTargets = new Set(['nginx', 'pm2', 'docker', 'server']);

const testTcpConnection = (host: string, port: number, timeoutMs = 10000) =>
  new Promise<void>((resolve, reject) => {
    const socket = net.connect({ host, port });
    const onError = (err: Error) => {
      socket.destroy();
      reject(err);
    };
    const onTimeout = () => {
      socket.destroy();
      reject(new Error('Connection timed out'));
    };
    socket.setTimeout(timeoutMs);
    socket.once('error', onError);
    socket.once('timeout', onTimeout);
    socket.once('connect', () => {
      socket.end();
      resolve();
    });
  });

// checkPrivileged mirrors the root-or-sudo check installAgentOnServer runs
// before provisioning, but here, before the user ever reaches the confirm
// screen. Without this, a non-privileged login passes this test fine (it's
// a completely valid SSH login) and the user only finds out provisioning
// needs root/sudo after filling out the rest of the form and clicking
// through to step 2 - confirmed live as a real, confusing customer
// experience.
const testSshConnection = (
  host: string,
  port: number,
  username: string,
  password?: string,
  privateKey?: string,
  connectionTimeout = 10000,
  readyTimeout = 10000,
  checkPrivileged = false
) =>
  new Promise<void>((resolve, reject) => {
    const conn = new Client();
    const timer = setTimeout(() => {
      conn.end();
      reject(new Error('SSH connection timed out'));
    }, connectionTimeout);

    const config: any = {
      host,
      port,
      username,
      readyTimeout,
    };

    const auth = sshAuthConfig({ privateKey, password });
    if (!auth) {
      clearTimeout(timer);
      reject(new Error('Either password or privateKey must be provided'));
      return;
    }
    Object.assign(config, auth);

    conn
      .on('ready', () => {
        clearTimeout(timer);
        if (!checkPrivileged) {
          conn.end();
          resolve();
          return;
        }
        checkRootOrSudo(conn)
          .then(() => {
            conn.end();
            resolve();
          })
          .catch((err) => {
            conn.end();
            reject(err);
          });
      })
      .on('error', (err) => {
        clearTimeout(timer);
        conn.end();
        reject(err);
      })
      .connect(config);
  });

// Bounds every remote command to a hard ceiling - confirmed via two separate
// real stuck installs that an SSH exec/SFTP channel's completion event can
// simply never fire even though the remote side finished (SFTP's 'close' and
// 'finish' both failed to fire in successive incidents; see the SFTP write
// below, now switched away from stream events entirely for that reason).
// Without this, a single unreliable event leaves the whole provisioning flow
// hanging forever with no escape hatch - installAgentOnServer's own retry
// loop can't help if the promise it's awaiting never settles. 3 minutes is
// generous for the slowest real step (apt-get install python3 on a cold VM)
// while still bounded enough for the retry loop to actually get a turn.
const SSH_COMMAND_TIMEOUT_MS = 3 * 60 * 1000;

// sudoMode execs "sudo -n bash" and streams `command` over its stdin instead
// of interpolating it into the exec string. The scripts run through here are
// multi-line (heredocs, loops, already-escaped nested quotes for interpolated
// content) - a plain "sudo " string prefix would only elevate the first line,
// since sudo with no further args just runs and exits. Piping via stdin
// elevates the whole script with zero extra escaping.
const execSshCommand = (conn: Client, command: string, sudoMode = false) =>
  new Promise<string>((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`Command timed out after ${SSH_COMMAND_TIMEOUT_MS / 1000}s.\nOutput so far: ${stdout}`));
    }, SSH_COMMAND_TIMEOUT_MS);
    conn.exec(sudoMode ? 'sudo -n bash' : command, (err, stream) => {
      if (err) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        return reject(err);
      }
      stream
        .on('close', (code: number | null) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          // Handle possible connection drop

          const isActuallyFinished = stdout.toLowerCase().includes('complete!') || stdout.toLowerCase().includes('success');

          if (code !== 0 && (code !== null || !isActuallyFinished)) {
            return reject(new Error(`Command failed with code ${code}.\nOutput: ${stdout}\nError: ${stderr || 'No error output'}`));
          }
          resolve(stdout);
        })
        .on('data', (data: Buffer) => {
          stdout += data.toString();
        })
        .stderr.on('data', (data: Buffer) => {
          stderr += data.toString();
        });
      if (sudoMode) {
        stream.end(command);
      }
    });
  });

const ROOT_OR_SUDO_ERROR =
  'Symplax needs root or passwordless sudo access. Please connect as root, or ensure your user has passwordless sudo configured (NOPASSWD in sudoers).';

// Root or passwordless sudo (NOPASSWD in sudoers) both work - sudo that
// prompts for a password can't be automated here without also collecting
// and storing that password, so it stays unsupported.
const checkRootOrSudo = async (conn: Client): Promise<{ isRoot: boolean; useSudo: boolean }> => {
  const uid = (await execSshCommand(conn, 'id -u 2>/dev/null || echo 1')).trim();
  if (uid === '0') return { isRoot: true, useSudo: false };

  const sudoUid = (await execSshCommand(conn, 'sudo -n id -u 2>/dev/null || echo 1')).trim();
  if (sudoUid === '0') return { isRoot: false, useSudo: true };

  throw new Error(ROOT_OR_SUDO_ERROR);
};

export const installAgentOnServer = async (params: {
  host: string;
  port: number;
  username: string;
  password?: string;
  privateKey?: string;
  serverId: string;
  // Provisioned (Contabo/Hetzner) servers only - never set for BYO, whose
  // own SSH config is theirs to manage. Ubuntu cloud images default sshd to
  // `PermitRootLogin prohibit-password`, which rejects root password logins
  // outright regardless of whether the password itself is correct - silently
  // breaking the setup screen's promise that the customer's chosen root
  // password works for direct SSH access. Confirmed via a real provisioned
  // server: chpasswd succeeded (password change date was current), password
  // SSH still failed, sshd -T showed `permitrootlogin prohibit-password`.
  enablePasswordRootLogin?: boolean;
}) => {
  const server = await (prisma.server as any).findUnique({
    where: { id: params.serverId },
    include: { 
      user: { 
        include: { 
          sshKeys: { 
            where: { isManaged: true } 
          } 
        } 
      } 
    }
  });

  if (!server) throw new Error('Server not found');

  // Check for managed account key
  let managedKey = (server as any).user.sshKeys[0];

  // Generate key if missing
  if (!managedKey && params.password) {
    console.log(`[AccountKey] No managed key found for user ${server.userId}. Generating...`);
    const { publicKey, privateKey } = generateSshKeyPair();
    managedKey = await (prisma.sshKey as any).create({
      data: {
        name: 'Symplax Default Key',
        publicKey,
        privateKey: encrypt(privateKey),
        isManaged: true,
        userId: server.userId,
      }
    });
  }

  // A unique per-server secret. Generated here, written to the database only
  // once the agent is actually running with it. See the commit below.
  //
  // This used to be persisted immediately, three dozen lines before the SSH
  // connection was even attempted. When the connection then failed, the
  // database held the new secret and the server kept the old one, so the
  // agent authenticated with a secret nothing recognised and every request it
  // made returned 401 for ever. The server went dark while being perfectly
  // healthy, and the only route back in was the SSH that had just failed.
  //
  // One customer's server was bricked this way: their own sshd hardening
  // (AllowUsers, no root) blocked the push, the rotation landed anyway, and
  // the box sat unreachable for six hours with its agent looping on
  // "Unauthorized agent: invalid signature".
  const { randomBytes: _rb } = await import('crypto');
  const perServerSecret = _rb(32).toString('hex');

  const agentApiUrl = process.env.AGENT_API_URL || 'http://localhost:3001/api';
  const envFile = `SYMPLAX_API_URL=${agentApiUrl}\nSYMPLAX_SERVER_ID=${params.serverId}\nSYMPLAX_AGENT_SECRET=${perServerSecret}\nSYMPLAX_METRICS_INTERVAL=1\n`;

  const serviceFile = `[Unit]\nDescription=Symplax Metrics Agent\nAfter=network.target\n\n[Service]\nType=simple\nEnvironmentFile=/opt/symplax-agent/agent.env\nExecStart=/usr/bin/python3 /opt/symplax-agent/metrics_agent.py\nRestart=always\nRestartSec=5\n\n[Install]\nWantedBy=multi-user.target\n`;

  // Drop-in file, not a sed edit of the main config - idempotent across
  // re-runs (agent updates re-run this same script) and takes priority since
  // sshd_config's Include for this directory is placed before the
  // commented-out (inert) default further down the main file.
  const passwordRootLoginScript = params.enablePasswordRootLogin
    ? `
echo "Enabling password-based root SSH login..."
if [ -d /etc/ssh/sshd_config.d ]; then
  printf 'PermitRootLogin yes\\nPasswordAuthentication yes\\n' > /etc/ssh/sshd_config.d/99-symplax-root-password.conf
else
  sed -i 's/^#\\?PermitRootLogin.*/PermitRootLogin yes/' /etc/ssh/sshd_config
  sed -i 's/^#\\?PasswordAuthentication.*/PasswordAuthentication yes/' /etc/ssh/sshd_config
fi
systemctl reload sshd 2>/dev/null || systemctl reload ssh 2>/dev/null || service ssh reload 2>/dev/null || true
`
    : '';

  const conn = await new Promise<Client>((resolve, reject) => {
    const c = new Client();
    const timer = setTimeout(() => {
      c.end();
      reject(new Error('SSH connection timed out'));
    }, 40000);
    const config: any = {
      host: params.host,
      port: params.port,
      username: params.username,
      readyTimeout: 30000,
    };

    // Offer every credential we hold, not the first one.
    //
    // This was an if/else-if chain, so a server with a stored password was
    // never offered its key. A customer who disables password authentication
    // (one line of ordinary hardening, and the default on plenty of images)
    // then becomes permanently unreachable while Symplax is holding a key
    // that works perfectly: the push fails with "All configured
    // authentication methods failed", which reads like the credentials are
    // wrong rather than like the right one was never tried.
    //
    // The order is set explicitly, and that matters more than it looks.
    //
    // ssh2 builds its default order as ['none', 'password', 'publickey'] -
    // password FIRST whenever one is configured. So offering both meant every
    // connection tried a stored password that is often stale, sshd logged
    // "Failed password for root", and only then did the key succeed. The
    // connection worked, so nothing looked wrong, while each one wrote an
    // authentication failure into the customer's auth log.
    //
    // fail2ban counts exactly those lines. Five Symplax connections to a
    // server whose stored password has drifted is enough for the server's own
    // hardening to ban the control plane, which is the lockout this change set
    // already had to repair once by hand.
    //
    // Trying the key first costs nothing when it works and changes nothing
    // when it does not: password is still attempted, just second.
    const auth = sshAuthConfig({
      privateKey: params.privateKey || (managedKey?.privateKey ? decrypt(managedKey.privateKey) : null),
      password: params.password,
    });
    if (!auth) {
      clearTimeout(timer);
      reject(new Error('No authentication method available. Please provide a password or SSH key.'));
      return;
    }
    Object.assign(config, auth);

    c.on('ready', () => {
      clearTimeout(timer);
      resolve(c);
    })
      .on('error', (err) => {
        clearTimeout(timer);
        c.end();
        reject(err);
      })
      .connect(config);
  });

  try {
    const isPasswordAuth = !!params.password && !params.privateKey;
    const effectivePrivateKey = params.privateKey || (managedKey?.privateKey ? decrypt(managedKey.privateKey) : undefined);

    // ── Root-or-sudo pre-check ──
    // Provisioning installs packages, writes /etc/systemd, and configures the firewall,
    // all of which require root (directly, or via passwordless sudo). Fail fast with a
    // clear message instead of letting the bootstrap die on a cascade of permission
    // errors that are hard to diagnose.
    const { useSudo } = await checkRootOrSudo(conn);

    // ── Optimized Single Payload Bootstrap ──
    const bootstrapScript = `
set -e
echo "Starting Symplax optimized bootstrap..."

wait_for_apt() {
  echo "Checking for apt locks..."
  if command -v fuser >/dev/null 2>&1; then
    while fuser /var/lib/dpkg/lock-frontend >/dev/null 2>&1 || fuser /var/lib/apt/lists/lock >/dev/null 2>&1 || fuser /var/lib/dpkg/lock >/dev/null 2>&1; do
      echo "Waiting for other apt process to finish..."
      sleep 2
    done
  else
    echo "fuser not found, skipping specific lock check..."
  fi
}

# Install Python3 if missing (cross-distro)
if ! command -v python3 >/dev/null 2>&1; then
  echo "Python3 missing, installing..."
  if command -v apt-get >/dev/null 2>&1; then
    wait_for_apt
    apt-get update -y && apt-get install -y python3
  elif command -v dnf >/dev/null 2>&1; then
    dnf install -y python3
  elif command -v yum >/dev/null 2>&1; then
    yum install -y python3
  fi
else
  echo "Python3 already installed."
fi

# Cleanup and setup
echo "Cleaning up old agent if exists..."
systemctl stop symplax-agent 2>/dev/null || true
# Kill running agent
pgrep -f 'python3.*/opt/symplax-agent/metrics_agent.py' | grep -v $$ | xargs -r kill 2>/dev/null || true
mkdir -p /opt/symplax-agent

# Agent file will be written via SFTP after this script runs
echo "Bootstrap script complete — agent file will be deployed separately..."

echo "Configuring environment..."
printf '%s' '${envFile.replace(/'/g, "'\\''")}' > /opt/symplax-agent/agent.env
chmod 600 /opt/symplax-agent/agent.env   # holds SYMPLAX_AGENT_SECRET - keep it root-only
printf '%s' '${serviceFile.replace(/'/g, "'\\''")}' > /etc/systemd/system/symplax-agent.service

# Origin cert for *.symplax.app on 443. Cloudflare proxies the subdomains and
# terminates the public TLS with its own auto-renewed cert; in "Full" mode it only
# needs *a* cert on the origin (it doesn't validate it), so we generate a local
# self-signed one. This means the real wildcard private key is never shipped to
# user servers, and there is nothing to renew here (10-year self-signed).
echo "Generating origin TLS certificate..."
mkdir -p /etc/nginx/ssl/symplax.app
if [ ! -s /etc/nginx/ssl/symplax.app/fullchain.pem ]; then
  openssl req -x509 -nodes -newkey rsa:2048 -days 3650 \
    -keyout /etc/nginx/ssl/symplax.app/privkey.pem \
    -out /etc/nginx/ssl/symplax.app/fullchain.pem \
    -subj "/CN=*.symplax.app" >/dev/null 2>&1
  chmod 600 /etc/nginx/ssl/symplax.app/privkey.pem
fi
${passwordRootLoginScript}
# Start service
echo "Starting agent service..."
systemctl daemon-reload
systemctl enable symplax-agent
systemctl restart symplax-agent

echo "Bootstrap complete!"
exit 0
`;

    await execSshCommand(conn, bootstrapScript, useSudo);

    // The bootstrap script above creates /opt/symplax-agent while running as
    // root (directly, or elevated via sudo), so it's root-owned. SFTP has no
    // sudo equivalent - it always writes with the authenticated user's own
    // filesystem permissions - so a non-root sudo user's write below would
    // otherwise fail with a plain permission denied. Chown it to the
    // connecting user first; a no-op when that user already is root.
    await execSshCommand(conn, `chown '${params.username.replace(/'/g, "'\\''")}' /opt/symplax-agent`, useSudo);

    // Write agent script via SFTP - avoids shell ARG_MAX limits for large scripts.
    // Uses sftp.writeFile, not createWriteStream - confirmed via two separate
    // real stuck installs that the write stream's completion events ('close',
    // then 'finish' after the first fix) are not reliably emitted by this
    // ssh2 version even once the data is fully written and the file is
    // correctly on disk, hanging this promise - and the whole provisioning
    // flow - forever. writeFile is a plain callback through the low-level
    // SFTP open/write/close protocol calls, with no stream lifecycle involved.
    await new Promise<void>((resolve, reject) => {
      conn.sftp((err, sftp) => {
        if (err) return reject(err);
        sftp.writeFile('/opt/symplax-agent/metrics_agent.py', agentScript, { mode: 0o755, encoding: 'utf8' }, (writeErr) => {
          if (writeErr) return reject(writeErr);
          resolve();
        });
      });
    });

    // Restart AFTER the file lands, which is the only point at which the new
    // code exists on disk.
    //
    // The bootstrap script above already ran `systemctl restart`, but it runs
    // before this upload, so it brings the service back on the *previous*
    // agent.py and nothing ever restarts it again. A first install survives
    // that by accident - the unit is Restart=always/RestartSec=5, so systemd
    // keeps retrying a service that has no file yet until this upload appears -
    // but an update does not: the old file is present, the service starts
    // cleanly on old code, and there is nothing left to retry.
    //
    // The visible symptom was having to run the update twice, because the
    // second run's pre-upload restart is what finally picked up the first
    // run's file. Every agent was therefore one version behind what the
    // dashboard reported, and "update all" looked like it did nothing at all.
    await execSshCommand(conn, 'systemctl daemon-reload; systemctl restart symplax-agent', useSudo);

    // The secret is committed only now, with the new agent.env on disk and the
    // service restarted against it. Anything that threw above left the
    // database holding the previous secret, which is the one the server is
    // still running, so a failed install now leaves a working agent instead of
    // a silently locked-out one.
    await prisma.server.update({
      where: { id: params.serverId },
      data: { agentSecret: encryptSecret(perServerSecret) },
    });

    // Inject SSH key
    if (isPasswordAuth && managedKey) {
      try {
        console.log(`[KeyInjection] Injecting account key into server ${params.serverId}...`);

        const injectKeyScript = `
mkdir -p ~/.ssh
chmod 700 ~/.ssh
touch ~/.ssh/authorized_keys
chmod 600 ~/.ssh/authorized_keys
# Append if missing
grep -qxF '${managedKey.publicKey}' ~/.ssh/authorized_keys 2>/dev/null || echo '${managedKey.publicKey}' >> ~/.ssh/authorized_keys
echo "SSH key injected successfully."
`;
        await execSshCommand(conn, injectKeyScript);
        
        // Update server record
        await prisma.server.update({
          where: { id: params.serverId },
          data: {
            publicKey: managedKey.publicKey,
            // Store private key for access
            privateKey: managedKey.privateKey, 
          }
        });
        
        console.log(`[KeyInjection] Account key installed on ${params.host}`);
      } catch (keyErr) {
        console.error('[KeyInjection] Key injection failed (non-fatal):', keyErr);
      }
    }

    // Trigger setup
    try {
      await prisma.serverAction.create({
        data: {
          serverId: params.serverId,
          type: 'server_setup_core',
          // Pass the SSH port so the firewall step never locks out a custom port.
          payload: { sshPort: params.port },
          status: 'pending',
          performedBy: server.userId,
        },
      });
    } catch (e) {
      console.error('Failed to trigger initial setup:', e);
    }
  } finally {
    conn.end();
  }
};

/** Deep cleanup server agent files */
export const uninstallAgentFromServer = async (params: {
  host: string;
  port: number;
  username: string;
  password?: string;
  privateKey?: string;
}) => {
  const conn = await new Promise<Client>((resolve, reject) => {
    const c = new Client();
    const timer = setTimeout(() => {
      c.end();
      reject(new Error('SSH connection timed out'));
    }, 30000);
    const config: any = {
      host: params.host,
      port: params.port,
      username: params.username,
      readyTimeout: 20000,
    };
    const auth = sshAuthConfig({ privateKey: params.privateKey, password: params.password });
    if (!auth) {
      clearTimeout(timer);
      reject(new Error('No auth method'));
      return;
    }
    Object.assign(config, auth);
    c.on('ready', () => {
      clearTimeout(timer);
      resolve(c);
    })
      .on('error', (err) => {
        clearTimeout(timer);
        c.end();
        reject(err);
      })
      .connect(config);
  });

  try {
    console.log(`[Uninstall] Starting cleanup on ${params.host}...`);

    // Deletion is already best-effort - the caller only logs a failure here,
    // it never blocks removing the server from Symplax. So even if the
    // remote user's sudo access has since been revoked, this can't get stuck.
    const { useSudo } = await checkRootOrSudo(conn);

    // Stop agent service
    await execSshCommand(
      conn,
      'systemctl stop symplax-agent 2>/dev/null || true; systemctl disable symplax-agent 2>/dev/null || true',
      useSudo
    );

    // Remove service file
    await execSshCommand(
      conn,
      'rm -f /etc/systemd/system/symplax-agent.service && systemctl daemon-reload',
      useSudo
    );

    // Delete directories
    await execSshCommand(conn, 'rm -rf /opt/symplax-agent /var/www/apps', useSudo);

    console.log(`[Uninstall] Finished cleanup on ${params.host}`);
  } catch (error) {
    console.error(`[Uninstall] Cleanup failed on ${params.host}:`, error);
    throw error;
  } finally {
    conn.end();
  }
};

router.get('/', async (req: AuthRequest, res) => {
  try {
    const userId = req.user!.userId;
    const teamId = (req.headers['x-team-id'] as string) || null;
    const cacheKey = `servers:${userId}:${teamId || 'personal'}`;

    const cached = await cacheGet<any[]>(cacheKey);
    if (cached) return void res.json({ servers: cached });

    const filter = await serverAccessFilter(userId, teamId);
    if (!filter) return void res.status(403).json({ error: 'Access denied' });

    const servers = await prisma.server.findMany({
      where: filter,
      orderBy: { createdAt: 'desc' },
      include: {
        vpsInstance: { select: { billingMode: true, status: true } },
      },
    });

    // The latest metric and latest setup action are fetched per server rather
    // than as nested `take: 1` includes above. Prisma's nested take does NOT
    // use the per-server index once there's more than one parent row: with a
    // single server it can emit a plain ORDER BY ... LIMIT 1, but with two or
    // more it switches to a window-function strategy that scans and sorts the
    // ENTIRE child table. Confirmed by EXPLAIN against real data (206k metric
    // rows, each ~1KB wide because of dockerData): parallel seq scan plus a
    // 67MB external merge sort spilling to disk, which made this endpoint take
    // ~18s on a cache miss - while the equivalent per-server indexed query is
    // 0.09ms. Cost was O(total metric rows), so it degraded as history grew and
    // only showed up once an account had a second server.
    const [latestMetrics, latestSetupActions] = await Promise.all([
      Promise.all(
        servers.map((s) =>
          prisma.serverMetric.findFirst({
            where: { serverId: s.id },
            orderBy: { timestamp: 'desc' },
          })
        )
      ),
      Promise.all(
        servers.map((s) =>
          prisma.serverAction.findFirst({
            where: { serverId: s.id, type: 'server_setup_core' },
            orderBy: { createdAt: 'desc' },
            select: { status: true },
          })
        )
      ),
    ]);

    const serversWithSetup = servers.map((s: any, i: number) => {
      const setupReady = latestSetupActions[i]?.status === 'completed';
      // stripServerSecrets before anything else: `rest` is both the response
      // body and what gets written to the response cache below.
      const { vpsInstance, ...rest } = stripServerSecrets(s) as any;
      // Only surfaced when it's actually meaningful - a monthly-billed or
      // BYO server's vpsInstance.status means something else entirely
      // (provisioning lifecycle), not "paused for non-payment".
      const paygStatus = vpsInstance?.billingMode === 'payg' ? vpsInstance.status : null;
      const metric = latestMetrics[i];
      // Kept as a 1-or-0 element array so the response shape is unchanged
      // from the nested-include version the frontend already reads.
      return { ...rest, metrics: metric ? [metric] : [], setupReady, paygStatus };
    });

    await cacheSet(cacheKey, serversWithSetup, 15);
    res.json({ servers: serversWithSetup });
  } catch (error) {
    console.error('Get servers error:', error);
    res.status(500).json({ error: 'Failed to fetch servers' });
  }
});

// ── GET /activity-heatmap ─────────────────────────────────────────────────────
// MUST be before /:id to avoid Express matching 'activity-heatmap' as an id param

router.get('/activity-heatmap', async (req: AuthRequest, res: any) => {
  const userId = req.user!.userId;
  const teamId = (req.headers['x-team-id'] as string) || null;
  const serverFilter = await serverAccessFilter(userId, teamId);
  if (!serverFilter) return void res.status(403).json({ error: 'Access denied' });

  // Cached because this is by far the most expensive read on the dashboard:
  // three unbounded 364-day scans (one over the whole server_actions table),
  // measured at ~1s, and it runs on every Overview mount. The per-day counts
  // have to be exact, so the row set can't just be capped - and Prisma can't
  // express a date_trunc GROUP BY without raw SQL. A year-long heatmap where
  // the newest bucket is today tolerates minutes of staleness trivially, so
  // caching is the cheap correct lever here rather than a query rewrite.
  const heatmapCacheKey = `heatmap:${userId}:${teamId || 'personal'}`;
  const cachedHeatmap = await cacheGet<any[]>(heatmapCacheKey);
  if (cachedHeatmap) return void res.json({ success: true, data: cachedHeatmap });

  const since = new Date();
  since.setDate(since.getDate() - 364);

  const [actions, executions, cronRuns] = await Promise.all([
    prisma.serverAction.findMany({
      // Same exclusion the activity feed applies. Without it the heatmap was
      // counting agent transport records as user activity: `query_database`
      // and `logs` alone were 96% of the table, so opening the database
      // console a few times lit up a day as heavily as a real deploy did.
      // Correctness fix first, but it also cuts the rows scanned here ~25x.
      where: { server: serverFilter, createdAt: { gte: since }, type: { notIn: NOISE_ACTION_TYPES } },
      select: { createdAt: true, type: true, status: true, server: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
    }),
    (prisma.deploymentExecution as any).findMany({
      where: { deployment: { server: serverFilter }, startedAt: { gte: since } },
      select: { startedAt: true, type: true, status: true, deployment: { select: { name: true } } },
      orderBy: { startedAt: 'desc' },
    }),
    prisma.cronJobRun.findMany({
      where: { cronJob: { userId }, startedAt: { gte: since } },
      select: { startedAt: true, status: true, cronJob: { select: { name: true } } },
      orderBy: { startedAt: 'desc' },
    }),
  ]);

  type DayEvent = { type: string; name: string; status: string };
  const dayMap = new Map<string, DayEvent[]>();

  const addEvent = (date: Date, event: DayEvent) => {
    const key = date.toISOString().slice(0, 10);
    if (!dayMap.has(key)) dayMap.set(key, []);
    dayMap.get(key)!.push(event);
  };

  for (const a of actions) addEvent(a.createdAt, { type: a.type, name: a.server.name, status: a.status });
  for (const e of executions) addEvent(e.startedAt, { type: e.type, name: e.deployment.name, status: e.status.toLowerCase() });
  for (const c of cronRuns) addEvent(c.startedAt, { type: 'cron', name: c.cronJob.name, status: c.status });

  const data: { date: string; count: number; events: DayEvent[] }[] = [];
  for (let i = 364; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const key = d.toISOString().slice(0, 10);
    const events = dayMap.get(key) ?? [];
    data.push({ date: key, count: events.length, events: events.slice(0, 10) });
  }

  await cacheSet(heatmapCacheKey, data, 300);
  return res.json({ success: true, data });
});

// ── GET /metrics-batch - MUST be before /:id ──────────────────────────────
router.get('/metrics-batch', async (req: AuthRequest, res) => {
  try {
    const { ids, timeRange = '24h' } = req.query as { ids?: string; timeRange?: string };
    if (!ids) return res.status(400).json({ error: 'ids required' });

    const serverIds = ids.split(',').filter(Boolean).slice(0, 20);
    if (serverIds.length === 0) return res.json({ metrics: {} });

    const cacheKey = `server-metrics-batch:${serverIds.sort().join(',')}:${timeRange}`;
    const cached = await cacheGet<Record<string, any[]>>(cacheKey);
    if (cached) return void res.json({ metrics: cached });

    const hoursAgo = timeRange === '7d' ? 168 : 24;
    const startTime = new Date(Date.now() - hoursAgo * 60 * 60 * 1000);
    const userId = req.user!.userId;

    const accessible = await prisma.server.findMany({
      where: {
        id: { in: serverIds },
        OR: serverAccessOr(userId),
      },
      select: { id: true },
    });
    const accessibleIds = accessible.map((s) => s.id);

    // Only select what the Overview chart actually reads - dockerData is a
    // per-row JSON blob (full `docker system df` snapshot) that was being
    // fetched and serialized for every one of thousands of rows for nothing.
    const rows = await prisma.serverMetric.findMany({
      where: { serverId: { in: accessibleIds }, timestamp: { gte: startTime } },
      orderBy: { timestamp: 'asc' },
      select: { id: true, serverId: true, timestamp: true, cpuUsage: true, memoryUsage: true, diskUsage: true },
    });

    const grouped: Record<string, any[]> = {};
    for (const id of accessibleIds) grouped[id] = [];
    for (const row of rows) grouped[row.serverId].push(row);

    await cacheSet(cacheKey, grouped, 60);
    res.json({ metrics: grouped });
  } catch (error) {
    console.error('Batch metrics error:', error);
    res.status(500).json({ error: 'Failed to fetch metrics' });
  }
});

router.get('/:id', async (req: AuthRequest, res) => {
  try {
    const server = await prisma.server.findFirst({
      where: serverWhereForUser(req.params.id, req.user!.userId),
      include: {
        metrics: {
          orderBy: { timestamp: 'desc' },
          take: 20,
          // dockerData is a ~1KB `docker system df` JSON snapshot per row, and
          // every consumer only ever reads it off metrics[0] (the newest):
          // see app/dashboard/apps/[id]/page.tsx and
          // app/dashboard/databases/[id]/DatabaseManagePage.tsx, which both do
          // `server.metrics[0].dockerData`. It's re-attached to just that row
          // below, so the other 19 don't ship a blob nobody reads.
          select: {
            id: true,
            serverId: true,
            timestamp: true,
            cpuUsage: true,
            memoryUsage: true,
            diskUsage: true,
            networkIn: true,
            networkOut: true,
            agentVersion: true,
          },
        },
        deployments: {
          select: {
            id: true,
            name: true,
            status: true,
            externalOrigin: true,
            isManaged: true,
            originType: true,
            conversionState: true,
            adoptionData: true,
          },
        },
        vpsInstance: { select: { id: true, provider: true, providerInstanceId: true, status: true, billingMode: true, pausedAt: true, pauseNotifiedAt: true } },
      },
    });

    if (!server) {
      return res.status(404).json({ error: 'Server not found' });
    }

    // Re-attach dockerData to the newest metric only (see the select above).
    // Keyed by that row's own id, so it's an exact primary-key lookup rather
    // than a second "newest row" query that could race with an incoming
    // metric and return a different row than the one in this response.
    const newestMetric = (server as any).metrics?.[0];
    if (newestMetric) {
      const withDocker = await prisma.serverMetric.findUnique({
        where: { id: newestMetric.id },
        select: { dockerData: true },
      });
      newestMetric.dockerData = withDocker?.dockerData ?? null;
    }

    // Only meaningful for a PAYG instance - a monthly-billed or BYO server's
    // vpsInstance.status means something else entirely (provisioning
    // lifecycle), not "paused for non-payment".
    const paygStatus = (server as any).vpsInstance?.billingMode === 'payg' ? (server as any).vpsInstance?.status : null;

    // Recovery is only meaningful for an active provisioned VPS (Contabo for
    // real purchases, Hetzner for admin-test instances today and real
    // Hetzner-provisioned purchases once pay-as-you-go ships) - not shown
    // for BYO servers, which have no VpsInstance at all. Deliberately not
    // gated on the server looking "unreachable": a firewall-only lockout
    // leaves the agent's own outbound metrics channel unaffected, so status
    // can still read online.
    const canRecover =
      cloud.canRecover((server as any).vpsInstance?.provider) &&
      !!(server as any).vpsInstance?.providerInstanceId &&
      (server as any).vpsInstance?.status === 'active' &&
      !RECOVERY_ACTIVE_STATUSES.includes((server as any).recoveryStatus);

    // Lock/downgrade state, by the same rule every write route enforces.
    const { locked: isLocked, downgraded: isPlanDowngraded } = await serverLockedFor(req.user!.userId, server.id);

    // Whether this server came from a Symplax VPS purchase (Hetzner PAYG or
    // Contabo monthly) rather than the customer's own existing box - the
    // Danger Zone needs this distinction: deleting a BYO server just unlinks
    // a dashboard entry, deleting a provisioned one destroys a real, billed
    // VM via cancelVpsInstance (see DELETE /:id below), and the UI copy has
    // to tell the customer the truth about which one they're about to do.
    const isProvisioned = !!(server as any).vpsInstance;

    // The root console is for the owner and admins, so the page only offers it to them.
    const canOpenConsole = await canManageServer(server.id, req.user!.userId);

    // The monthly allowance and what is used, for a server bought through Symplax.
    const traffic = await cloud.trafficFor((server as any).vpsInstance);

    res.json({ server: { ...stripServerSecrets(server), isLocked, isPlanDowngraded, canRecover, paygStatus, isProvisioned, canOpenConsole, traffic } });
  } catch (error) {
    console.error('Get server error:', error);
    res.status(500).json({ error: 'Failed to fetch server' });
  }
});

router.get('/:id/logs', async (req: AuthRequest, res) => {
  try {
    const serverId = req.params.id;
    const { type, container, tail } = logsRequestSchema.parse(req.query);

    if (!allowedLogTypes.has(type)) {
      return res.status(400).json({ success: false, message: 'Invalid log type' });
    }

    if (type === 'docker' && !container) {
      return res.status(400).json({ success: false, message: 'Container name required' });
    }

    const server = await prisma.server.findFirst({
      where: serverWhereForUser(serverId, req.user!.userId),
      select: { id: true },
    });

    if (!server) {
      return res.status(404).json({ success: false, message: 'Server not found' });
    }

    const action = await prisma.serverAction.create({
      data: {
        serverId,
        type: 'logs',
        payload: { type, container: container ?? null, tail: tail ?? 500 },
        status: 'pending',
        performedBy: req.user!.userId,
      },
    });

    return res.json({ success: true, actionId: action.id, status: action.status });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ success: false, message: 'Validation error' });
    }
    console.error('Queue logs error:', error);
    return res.status(500).json({ success: false, message: 'Failed to queue logs' });
  }
});

router.post('/:id/restart', assertServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const serverId = req.params.id;
    const { target } = restartRequestSchema.parse(req.body);

    if (!allowedRestartTargets.has(target)) {
      return res.status(400).json({ success: false, message: 'Invalid restart target' });
    }

    const server = await prisma.server.findFirst({
      where: serverWhereForAdmin(serverId, req.user!.userId),
      select: { id: true, name: true },
    });

    if (!server) {
      return res.status(404).json({ success: false, message: 'Server not found' });
    }

    const action = await prisma.serverAction.create({
      data: {
        serverId,
        type: 'restart',
        payload: { target },
        status: 'pending',
        performedBy: req.user!.userId,
      },
    });

    // Notify user
    createNotification(req.user!.userId, {
      title: 'Restart queued',
      message: `A ${target} restart has been queued for ${server.name}`,
      type: 'info',
      category: 'Servers',
    });

    if (target === 'server') {
      const updatedServer = await prisma.server.update({
        where: { id: serverId },
        data: { status: 'restarting' },
      });

      try {
        const io = getIO();
        io.to(`user-${req.user!.userId}`).emit('server:updated', updatedServer);
        io.to(`server-${serverId}`).emit('server:updated', updatedServer);
      } catch (e) {
        console.error('Socket emit failed:', e);
      }
    }

    return res.json({ success: true, actionId: action.id, status: action.status });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ success: false, message: 'Validation error' });
    }
    console.error('Queue restart error:', error);
    return res.status(500).json({ success: false, message: 'Failed to queue restart' });
  }
});

// Automates Contabo's real Rescue Mode API to restore SSH access to a
// locked-out provisioned server - see vps-recovery.service.ts. Only
// available for Contabo-provisioned VPS instances (BYO servers have no
// VpsInstance at all; Hetzner is admin-test-only today).
router.post('/:id/recover', assertServerNotLocked, recoveryLimiter, async (req: AuthRequest, res) => {
  try {
    const serverId = req.params.id;
    const server = await prisma.server.findFirst({
      where: serverWhereForAdmin(serverId, req.user!.userId),
      select: { id: true },
    });
    if (!server) return res.status(404).json({ error: 'Server not found' });

    const vpsInstance = await prisma.vpsInstance.findFirst({ where: { serverId } });
    if (
      !vpsInstance ||
      !cloud.canRecover(vpsInstance.provider) ||
      !vpsInstance.providerInstanceId ||
      vpsInstance.status !== 'active'
    ) {
      return res.status(400).json({ error: 'Automatic recovery is only available for VPS instances purchased through Symplax.' });
    }

    // Atomic claim, not read-then-write - the only thing that actually
    // prevents two concurrent recovery attempts on the same server.
    const claimed = await prisma.server.updateMany({
      where: {
        id: serverId,
        OR: [{ recoveryStatus: null }, { recoveryStatus: { notIn: [...RECOVERY_ACTIVE_STATUSES] } }],
      },
      data: { recoveryStatus: 'triggering_rescue', recoveryStartedAt: new Date(), recoveryError: null, recoveryLog: [] },
    });
    if (claimed.count === 0) {
      return res.status(409).json({ error: 'A recovery is already in progress for this server.' });
    }

    audit({ userId: req.user!.userId, serverId, action: 'server_recovery_started', status: 'success', ipAddress: req.ip });

    cloud.recoverServer(serverId).catch((error) => {
      console.error(`[Recovery] Unhandled error recovering server ${serverId}:`, error);
    });

    return res.status(202).json({ success: true });
  } catch (error) {
    console.error('Start recovery error:', error);
    return res.status(500).json({ error: 'Failed to start recovery' });
  }
});

router.get('/:id/recovery', async (req: AuthRequest, res) => {
  try {
    const server = await prisma.server.findFirst({
      where: serverWhereForUser(req.params.id, req.user!.userId),
      select: { recoveryStatus: true, recoveryStartedAt: true, recoveryError: true, recoveryLog: true },
    });
    if (!server) return res.status(404).json({ error: 'Server not found' });
    return res.json(server);
  } catch (error) {
    console.error('Get recovery status error:', error);
    return res.status(500).json({ error: 'Failed to fetch recovery status' });
  }
});

router.post('/:id/setup-core', assertServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const serverId = req.params.id;

    const server = await prisma.server.findFirst({
      where: serverWhereForAdmin(serverId, req.user!.userId),
      select: { id: true, name: true },
    });

    if (!server) {
      return res.status(404).json({ success: false, message: 'Server not found' });
    }

    const action = await prisma.serverAction.create({
      data: {
        serverId,
        type: 'server_setup_core',
        payload: {},
        status: 'pending',
        performedBy: req.user!.userId,
      },
    });

    createNotification(req.user!.userId, {
      title: 'Server setup queued',
      message: `Project environment setup (Docker, Nginx, Nixpacks) has been queued for ${server.name}`,
      type: 'info',
      category: 'Servers',
    });

    return res.json({ success: true, actionId: action.id, status: action.status });
  } catch (error) {
    console.error('Queue setup-core error:', error);
    return res.status(500).json({ success: false, message: 'Failed to queue setup' });
  }
});

router.post('/:id/update-agent', assertServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const serverId = req.params.id;
    const { password, privateKey } = req.body;

    const server = await (prisma.server as any).findFirst({
      where: serverWhereForAdmin(serverId, req.user!.userId),
    });

    if (!server) {
      return res.status(404).json({ success: false, message: 'Server not found' });
    }

    const authPassword =
      password || ((server as any).password ? decrypt((server as any).password) : undefined);
    const authPrivateKey =
      privateKey || ((server as any).privateKey ? decrypt((server as any).privateKey) : undefined);

    if (!authPassword && !authPrivateKey) {
      return res
        .status(400)
        .json({ success: false, message: 'Password or Private Key required to update agent' });
    }

    installAgentOnServer({
      host: server.ipAddress,
      port: server.port,
      username: server.username,
      // Prefer SSH key, then password
      privateKey: authPrivateKey,
      password: authPrivateKey ? undefined : authPassword,
      serverId: server.id,
    }).catch((error) => {
      console.error('Agent update failed:', error);
    });

    res.json({ success: true, message: 'Agent update queued' });
  } catch (error) {
    console.error('Update agent error:', error);
    res.status(500).json({ success: false, message: 'Failed to queue agent update' });
  }
});

router.get('/:id/actions/:actionId', async (req: AuthRequest, res) => {
  try {
    const serverId = req.params.id;
    const actionId = req.params.actionId;

    const server = await prisma.server.findFirst({
      where: serverWhereForUser(serverId, req.user!.userId),
      select: { id: true },
    });

    if (!server) {
      return res.status(404).json({ success: false, message: 'Server not found' });
    }

    const action = await (prisma as any).serverAction.findFirst({
      where: { id: actionId, serverId },
      include: {
        logs: {
          orderBy: { timestamp: 'asc' },
        },
      },
    });

    if (!action) {
      return res.status(404).json({ success: false, message: 'Action not found' });
    }

    // Filter Symplax containers
    if (action.type === 'server_scan_containers' && action.result?.containers) {
      const allDeployments = await prisma.deployment.findMany({
        where: { serverId },
        select: { id: true, externalOrigin: true, adoptionData: true },
      });

      // Handle adopted containers
      const adoptedIds = new Set(
        allDeployments
          .filter((d: any) => d.externalOrigin)
          .map((d: any) => (d.adoptionData as any)?.id)
          .filter((id: any) => !!id)
      );

      // Handle native deployments
      const managedNames = new Set<string>();
      for (const d of allDeployments) {
        if (!d.externalOrigin) {
          managedNames.add(`symplax_app_${d.id}`);
          managedNames.add(`symplax_app_${d.id}_shadow`);
          managedNames.add(`symplax_app_${d.id}_old`);
        }
      }

      action.result.containers = (action.result.containers as any[]).filter(
        (c) =>
          !adoptedIds.has(c.id) &&
          !managedNames.has(c.name) &&
          !c.name.startsWith('symplax_app_') &&
          !c.name.startsWith('symplax_') &&
          !isSymplaxOwnContainer(c.name, c.image)
      );
    }

    return res.json({
      success: true,
      action: {
        ...action,
        logs: (action.logs as any[]).map((l: any) => ({
          message: l.message,
          level: l.level,
          timestamp: l.timestamp,
        })),
      },
    });
  } catch (error) {
    console.error('Get action status error:', error);
    return res.status(500).json({ success: false, message: 'Failed to fetch action status' });
  }
});

router.post('/test-connection', async (req: AuthRequest, res) => {
  try {
    const data = testConnectionSchema.parse(req.body);

    const connectionTimeout = parseInt(process.env.SSH_CONNECTION_TIMEOUT || '10000', 10);
    const readyTimeout = parseInt(process.env.SSH_READY_TIMEOUT || '10000', 10);

    if (data.authMethod === 'password' && data.password) {
      await testSshConnection(
        data.ipAddress,
        data.port,
        data.username,
        data.password,
        undefined,
        connectionTimeout,
        readyTimeout,
        true
      );

      return res.json({
        success: true,
        method: 'ssh',
        message: 'SSH connection successful',
      });
    }

    // Test SSH connection
    if (data.authMethod === 'ssh-key' && (data.privateKey || data.sshKeyId)) {
      let effectivePrivateKey = data.privateKey;

      if (data.sshKeyId) {
        const dbKey = await (prisma.sshKey as any).findUnique({
          where: { id: data.sshKeyId, userId: req.user!.userId }
        });
        if (!dbKey || !dbKey.privateKey) {
          return res.status(400).json({ error: 'Selected SSH key not found or has no private key' });
        }
        effectivePrivateKey = decrypt(dbKey.privateKey);
      }

      await testSshConnection(
        data.ipAddress,
        data.port,
        data.username,
        undefined,
        effectivePrivateKey,
        connectionTimeout,
        readyTimeout,
        true
      );

      return res.json({
        success: true,
        method: 'ssh',
        message: 'SSH key authentication successful',
      });
    }

    // For SSH key auth without private key, we validate network reachability
    await testTcpConnection(data.ipAddress, data.port, connectionTimeout);

    return res.json({
      success: true,
      method: 'tcp',
      message: 'Server reachable on SSH port',
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation error', details: error.errors });
    }

    const message = error instanceof Error ? error.message : 'Connection test failed';
    console.error('Test connection error:', error);
    return res.status(400).json({ error: message });
  }
});


router.post('/', checkPlanLimit('maxServers'), async (req: AuthRequest, res) => {
  try {
    const data = createServerSchema.parse(req.body);
    const { authMethod, password, privateKey, sshKeyId, ...serverData } = data;

    let effectivePrivateKey = privateKey;
    let fallbackPublicKey = null;

    if (sshKeyId) {
      const dbKey = await (prisma.sshKey as any).findUnique({
        where: { id: sshKeyId, userId: req.user!.userId }
      });
      if (dbKey && dbKey.privateKey) {
        effectivePrivateKey = decrypt(dbKey.privateKey);
        fallbackPublicKey = dbKey.publicKey;
      }
    }

    const teamId = (req.headers['x-team-id'] as string) || null;
    // A server added in a team is the team's, with root on it for whoever the team
    // lets in, so adding one is DEVELOPER and up, as creating an app or a database
    // there is. It was any member: a VIEWER could add a server to the team. Someone
    // outside the team is told so, rather than having the server quietly made personal.
    if (teamId) {
      const role = await teamRoleOf(req.user!.userId, teamId);
      if (!role) return res.status(404).json({ error: 'Team not found' });
      if (role === 'VIEWER') {
        return res.status(403).json({ error: 'Viewers cannot add servers to this team. Ask an owner or admin to change your role.' });
      }
    }
    const resolvedTeamId = teamId;

    const server = await (prisma.server as any).create({
      data: {
        name: serverData.name,
        ipAddress: serverData.ipAddress,
        port: serverData.port,
        username: serverData.username,
        password: password ? encrypt(password) : null,
        privateKey: effectivePrivateKey ? encrypt(effectivePrivateKey) : null,
        publicKey: fallbackPublicKey,
        status: 'connecting',
        user: { connect: { id: req.user!.userId } },
        ...(resolvedTeamId ? { team: { connect: { id: resolvedTeamId } } } : {}),
      },
    });

    // Broadcast update
    try {
      getIO().to(`user-${req.user!.userId}`).emit('server:created', server);
    } catch (e) {
      console.error('Socket emit failed:', e);
    }

    if (authMethod === 'password' && password) {
      try {
        await installAgentOnServer({
          host: server.ipAddress,
          port: server.port,
          username: server.username,
          password,
          serverId: server.id,
        });

        // Notify user about the security upgrade (Check if key was actually injected in DB)
        const updatedServer = await prisma.server.findUnique({ where: { id: server.id } });
        if (updatedServer?.privateKey) {
          createNotification(req.user!.userId, {
            title: 'Server secured with SSH key',
            message: `🔐 ${server.name} has been automatically secured with account-wide SSH key authentication.`,
            type: 'success',
            category: 'Servers',
          });
        }
      } catch (error) {
        console.error('Agent install failed (password):', error);

        await prisma.server.delete({ where: { id: server.id } });
        return res.status(500).json({ 
          error: 'VPS Provisioning failed', 
          details: error instanceof Error ? error.message : 'Unknown error' 
        });
      }
    } else if (authMethod === 'ssh-key' && effectivePrivateKey) {
      try {
        await installAgentOnServer({
          host: server.ipAddress,
          port: server.port,
          username: server.username,
          privateKey: effectivePrivateKey,
          serverId: server.id,
        });
      } catch (error) {
        console.error('Agent install failed (key):', error);

        await prisma.server.delete({ where: { id: server.id } });
        return res.status(500).json({ 
          error: 'VPS Provisioning failed', 
          details: error instanceof Error ? error.message : 'Unknown error' 
        });
      }
    }

    // Fire notification (non-blocking)
    createNotification(req.user!.userId, {
      title: 'Server connected',
      message: `${server.name} (${server.ipAddress}) was successfully added to your dashboard`,
      type: 'success',
      category: 'Servers',
    });

    audit({ userId: req.user!.userId, action: 'server_added', status: 'success', message: `Server "${server.name}" (${server.ipAddress}) connected`, ipAddress: req.ip, serverId: server.id });

    await cacheDelPattern(`servers:${req.user!.userId}:*`);
    res.status(201).json({
      message: 'Server created successfully',
      server,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Validation error', details: error.errors });
    }
    console.error('Create server error:', error);
    res.status(500).json({ error: 'Failed to create server' });
  }
});

// Update server

// Request OTP for password change
router.post('/:id/request-password-otp', async (req: any, res: any) => {
  try {
    const serverId = req.params.id;
    const server = await (prisma.server as any).findFirst({
      where: serverWhereForAdmin(serverId, req.user!.userId),
      include: { user: true },
    });

    if (!server) {
      return res.status(404).json({ error: 'Server not found' });
    }

    // Generate 6-digit OTP
    const otpCode = Math.floor(100000 + Math.random() * 900000).toString();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes


    await (prisma as any).otp.create({
      data: {
        userId: req.user!.userId,
        code: otpCode,
        type: 'vps_password_change',
        targetId: serverId,
        expiresAt,
      },
    });


    const emailHtml = getSecurityOTPTemplate(otpCode, server.user.name, server.name);
    await sendEmail({
      to: server.user.email,
      subject: `[Security] Verify your password change for ${server.name}`,
      html: emailHtml,
    });

    return res.json({ success: true, message: 'OTP sent to your email.' });
  } catch (error) {
    console.error('Failed to request OTP:', error);
    return res.status(500).json({ error: 'Failed to send OTP.' });
  }
});

// Verify OTP for VPS password change
router.post('/:id/verify-password-otp', authenticate, async (req: AuthRequest, res) => {
  try {
    const { code } = req.body;
    const userId = req.user!.userId;
    const serverId = req.params.id;

    if (!code) return res.status(400).json({ error: 'Code is required.' });

    const otp = await (prisma as any).otp.findFirst({
      where: { userId, type: 'vps_password_change', targetId: serverId, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });

    if (!otp || otp.code !== code.replace(/\D/g, '')) {
      return res.status(400).json({ error: 'Invalid or expired code.' });
    }

    await (prisma as any).otp.delete({ where: { id: otp.id } });
    return res.json({ success: true });
  } catch (error) {
    console.error('Failed to verify OTP:', error);
    return res.status(500).json({ error: 'Failed to verify code.' });
  }
});

// Update server
router.patch('/:id', assertServerNotLocked, async (req: any, res: any) => {
  try {
    const { name, password, privateKey, otpCode } = req.body;
    
    // Fetch server with full credentials
    const currentServer = await (prisma.server as any).findFirst({
      where: serverWhereForAdmin(req.params.id, req.user!.userId)
    });

    if (!currentServer) {
      return res.status(404).json({ error: 'Server not found' });
    }

    // ── Live VPS Password Change Logic (Requires OTP) ──
    // Deprecated in favor of POST /:id/change-password for security.
    if (password) {
      return res.status(400).json({ 
        error: 'DEPRECATED_FLOW', 
        message: 'Please use the secure password change flow in settings.' 
      });
    }

    const updateData: any = {};
    if (name) updateData.name = name;
    if (password) updateData.password = encrypt(password);
    if (privateKey) updateData.privateKey = encrypt(privateKey);

    const updatedServer = await prisma.server.update({
      where: { id: req.params.id },
      data: updateData,
    });

    // Broadcast update
    try {
      const io = getIO();
      io.to(`user-${req.user!.userId}`).emit('server:updated', updatedServer);
      io.to(`server-${req.params.id}`).emit('server:updated', updatedServer);
    } catch (e) {
      console.error('Socket emit failed:', e);
    }

    return res.json({ 
      success: true,
      message: 'Server updated successfully', 
      server: updatedServer
    });
    await cacheDelPattern(`servers:${req.user!.userId}:*`);
  } catch (error) {
    console.error('Update server error:', error);
    return res.status(500).json({ error: 'Failed to update server' });
  }
});

/* * * PRODUCTION-GRADE SECURE PASSWORD CHANGE * Requires Active Session + Account Re-auth + Email OTP */
router.post('/:id/change-password', requireMultiFactor, async (req: AuthRequest, res) => {
  const serverId = req.params.id;
  const userId = req.user!.userId;
  const ipAddress = req.ip;

  try {
    const { newPassword } = z.object({ newPassword: z.string().min(8) }).parse(req.body);

    // 1. Rate Limiting Check (3 per hour per server)
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
    const recentChanges = await (prisma as any).auditLog.count({
      where: {
        serverId,
        action: 'password_change',
        createdAt: { gte: oneHourAgo }
      }
    });

    if (recentChanges >= 3) {
      return res.status(429).json({ error: 'Security Rate Limit: Max 3 password changes per hour.' });
    }

    // 2. Fetch Server
    // The account that connected it, and only while it still has admin standing: a
    // server in a team is the team's, so a creator who has since left or been demoted
    // must not be able to change its root password.
    const server = await (prisma.server as any).findFirst({
      where: { ...serverWhereForAdmin(serverId, userId), userId }
    });

    if (!server) return res.status(404).json({ error: 'Server not found' });

    // 3. Connect via SSH with Current Credentials
    const authPassword = server.password ? decrypt(server.password) : undefined;
    const authPrivateKey = server.privateKey ? decrypt(server.privateKey) : undefined;

    if (!authPassword && !authPrivateKey) {
      throw new Error('Current server credentials missing. Cannot authorize remote change.');
    }

    console.log(`[SecurePasswordChange] Starting for ${server.ipAddress}...`);
    
    const conn = await new Promise<Client>((resolve, reject) => {
      const c = new Client();
      const timer = setTimeout(() => { c.end(); reject(new Error('Connection timed out during authorization')); }, 25000);
      const config: any = {
        host: server.ipAddress,
        port: server.port,
        username: server.username,
        readyTimeout: 15000,
      };
      if (authPrivateKey) config.privateKey = authPrivateKey;
      else if (authPassword) config.password = authPassword;
      
      c.on('ready', () => { clearTimeout(timer); resolve(c); })
       .on('error', (err) => { clearTimeout(timer); c.end(); reject(err); })
       .connect(config);
    });

    try {
      // chpasswd writes /etc/shadow directly and requires root even to change
      // your own password (unlike passwd, it has no setuid path for self-changes).
      const { useSudo } = await checkRootOrSudo(conn);

      // Step A: Update on VPS
      // base64 the credential pair so no character in the password (quotes, $, backtick,
      // newline) can break out of the shell command - chpasswd reads the decoded stdin.
      const chpasswdB64 = Buffer.from(`${server.username}:${newPassword}`).toString('base64');
      await execSshCommand(conn, `echo '${chpasswdB64}' | base64 -d | chpasswd`, useSudo);
      console.log(`[SecurePasswordChange] Command sent to ${server.ipAddress}`);

      // Step B: Safety Verification (Wait 2s then attempt new connection)
      await new Promise(r => setTimeout(r, 2000));
      
      const verifyConn = new Client();
      const verificationSuccess = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => { verifyConn.end(); resolve(false); }, 15000);
        verifyConn.on('ready', () => { clearTimeout(timer); verifyConn.end(); resolve(true); })
                  .on('error', (e) => { 
                    console.error('[SecurePasswordChange] Verification failed:', e.message); 
                    clearTimeout(timer); 
                    verifyConn.end(); 
                    resolve(false); 
                  })
                  .connect({
                    host: server.ipAddress,
                    port: server.port,
                    username: server.username,
                    password: newPassword,
                    readyTimeout: 15000
                  });
      });

      if (!verificationSuccess) {
        throw new Error('VPS password was updated, but verification failed. You may have typed it incorrectly or been disconnected.');
      }

      // Step C: Update Database
      await prisma.server.update({
        where: { id: serverId },
        data: { password: encrypt(newPassword) }
      });

      // Step D: Audit Log
      await (prisma as any).auditLog.create({
        data: { 
          userId, 
          serverId, 
          action: 'password_change', 
          status: 'success', 
          ipAddress,
          message: 'Root password successfully changed and verified via MFA'
        }
      });

      // Step E: Clear Session MFA flags to force fresh verification for next sensitive action
      await (prisma as any).verification.deleteMany({ where: { userId } });

      console.log(`[SecurePasswordChange] COMPLETED SUCCESS for ${server.ipAddress}`);
      return res.json({ success: true, message: 'VPS password successfully updated and verified.' });

    } finally {
      conn.end();
    }

  } catch (error: any) {
    console.error('[SecurePasswordChange] ERROR:', error.message);
    

    await (prisma as any).auditLog.create({
      data: { 
        userId, 
        serverId, 
        action: 'password_change', 
        status: 'failed', 
        message: error.message,
        ipAddress 
      }
    });

    return res.status(500).json({ 
      error: 'SECURITY_FAILURE', 
      message: 'Failed to update VPS password safely: ' + error.message,
      details: error.message
    });
  }
});


router.delete('/:id', assertServerNotLocked, async (req: AuthRequest, res) => {
  try {
    // Fetch full server details including encrypted credentials
    const serverToClean = await prisma.server.findFirst({
      where: serverWhereForAdmin(req.params.id, req.user!.userId),
    });

    if (!serverToClean) {
      return res.status(404).json({ error: 'Server not found' });
    }

    // --- Best-effort VPS Cleanup ---
    try {
      const password = serverToClean.password ? decrypt(serverToClean.password) : undefined;
      const privateKey = serverToClean.privateKey ? decrypt(serverToClean.privateKey) : undefined;

      // This is non-blocking to ensure the dashboard reflects the deletion quickly
      uninstallAgentFromServer({
        host: serverToClean.ipAddress,
        port: serverToClean.port,
        username: serverToClean.username,
        password,
        privateKey,
      }).catch((err) => {
        console.error(`[Cleanup] Post-delete cleanup failed for ${serverToClean.ipAddress}:`, err);
      });
    } catch (cleanupError) {
      console.error('[Cleanup] Preparation for uninstallation failed:', cleanupError);
    }

    // If this server came from a VPS purchase, deleting it here means the
    // customer wants to be done with it entirely - cancel the recurring
    // charge and deprovision the real VM too. Without this, the server just
    // disappears from the dashboard while it keeps being billed (and the
    // provider keeps running) a VM nobody can see anymore.
    const linkedVpsInstance = await prisma.vpsInstance.findFirst({
      where: { serverId: req.params.id },
      select: { id: true },
    });
    if (linkedVpsInstance) {
      try {
        await cloud.cancelVpsInstance(linkedVpsInstance.id);
      } catch (vpsCleanupError) {
        console.error(`[Cleanup] Failed to cancel VpsInstance ${linkedVpsInstance.id} during server delete:`, vpsCleanupError);
      }
    }

    // Access already verified by serverWhereForAdmin above
    const server = await prisma.server.deleteMany({
      where: { id: req.params.id },
    });

    if (server.count === 0) {
      return res.status(404).json({ error: 'Server not found' });
    }

    if (serverToClean) {
      createNotification(req.user!.userId, {
        title: 'Server removed',
        message: `${serverToClean.name} (${serverToClean.ipAddress}) has been removed from your dashboard`,
        type: 'info',
        category: 'Servers',
      });
    }

    // Broadcast update
    try {
      getIO().to(`user-${req.user!.userId}`).emit('server:deleted', req.params.id);
      getIO().to(`server-${req.params.id}`).emit('server:deleted', req.params.id);
    } catch (e) {
      console.error('Socket emit failed:', e);
    }

    await cacheDelPattern(`servers:${req.user!.userId}:*`);
    audit({ userId: req.user!.userId, action: 'server_deleted', status: 'success', message: `Server "${serverToClean.name}" (${serverToClean.ipAddress}) removed`, ipAddress: req.ip, serverId: req.params.id });

    res.json({ message: 'Server deleted successfully' });
  } catch (error) {
    console.error('Delete server error:', error);
    res.status(500).json({ error: 'Failed to delete server' });
  }
});

// ── Server Explorer: browse directory (whitelisted roots) ───────────────────

const ALLOWED_ROOTS = ['/root', '/home', '/var/www', '/opt', '/srv', '/etc/nginx'];

const browseSchema = z.object({
  path: z
    .string()
    .default('')
    .refine(
      (v) => v === '' || ALLOWED_ROOTS.some((root) => v === root || v.startsWith(root + '/')),
      'Path must be inside an allowed root'
    )
    .refine((v) => !v.includes('..'), 'Path must not contain ..'),
});

router.post('/:id/browse', async (req: AuthRequest, res) => {
  try {
    const { path } = browseSchema.parse(req.body);
    const serverId = req.params.id;

    const server = await prisma.server.findFirst({
      where: serverWhereForAdmin(serverId, req.user!.userId),
      select: { id: true },
    });

    if (!server) {
      return res.status(404).json({ success: false, message: 'Server not found' });
    }

    const action = await prisma.serverAction.create({
      data: {
        serverId,
        type: 'server_list_directory',
        payload: { browsePath: path, allowedRoots: ALLOWED_ROOTS },
        status: 'pending',
        performedBy: req.user!.userId,
      },
    });

    return res.json({ success: true, actionId: action.id });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res
        .status(400)
        .json({ success: false, message: 'Validation error', details: error.errors });
    }
    console.error('Server browse error:', error);
    return res.status(500).json({ success: false, message: 'Failed to queue browse action' });
  }
});

router.post('/:id/browse-file', async (req: AuthRequest, res) => {
  try {
    const { path } = browseSchema.parse(req.body);
    const serverId = req.params.id;

    if (!path) {
      return res
        .status(400)
        .json({ success: false, message: 'path is required for reading a file' });
    }

    const server = await prisma.server.findFirst({
      where: serverWhereForAdmin(serverId, req.user!.userId),
      select: { id: true },
    });

    if (!server) {
      return res.status(404).json({ success: false, message: 'Server not found' });
    }

    const action = await prisma.serverAction.create({
      data: {
        serverId,
        type: 'server_read_file',
        payload: { browsePath: path, allowedRoots: ALLOWED_ROOTS },
        status: 'pending',
        performedBy: req.user!.userId,
      },
    });

    return res.json({ success: true, actionId: action.id });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res
        .status(400)
        .json({ success: false, message: 'Validation error', details: error.errors });
    }
    console.error('Server browse-file error:', error);
    return res.status(500).json({ success: false, message: 'Failed to queue browse-file action' });
  }
});

const deploySchema = z.object({
  gitUrl: z.string().url(),
  appId: z.string().min(1),
  // Strict hostname - rejects shell metacharacters (/, ;, $, quotes, spaces) that
  // would otherwise be interpolated into nginx/sed/certbot shell commands on the agent.
  domain: z.union([
    z.string().regex(/^(?=.{1,253}$)([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$/i, 'Invalid domain'),
    z.literal(''),
  ]).optional(),
  appPort: z.number().default(3000),
  envVars: z.record(z.string()).optional(),
});

router.post('/:id/deploy', assertServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const serverId = req.params.id;
    const data = deploySchema.parse(req.body);

    const server = await prisma.server.findFirst({
      where: serverWhereForDeveloper(serverId, req.user!.userId),
    });

    if (!server) {
      return res.status(404).json({ success: false, message: 'Server not found' });
    }

    const action = await prisma.serverAction.create({
      data: {
        serverId,
        type: 'app_deploy',
        payload: data,
        status: 'pending',
        performedBy: req.user!.userId,
      },
    });

    return res.json({ success: true, actionId: action.id });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res
        .status(400)
        .json({ success: false, message: 'Validation error', details: error.errors });
    }
    console.error('App deploy error:', error);
    return res.status(500).json({ success: false, message: 'Failed to queue deployment' });
  }
});


// Get server metrics
router.get('/:id/metrics', async (req: AuthRequest, res) => {
  try {
    const { timeRange = '24h' } = req.query;
    const cacheKey = `server-metrics:${req.params.id}:${timeRange}`;

    const cached = await cacheGet<any[]>(cacheKey);
    if (cached) return void res.json({ metrics: cached });

    const hoursAgo = timeRange === '7d' ? 168 : 24;
    const startTime = new Date(Date.now() - hoursAgo * 60 * 60 * 1000);

    // Single query: auth + existence check combined
    const server = await prisma.server.findFirst({
      where: serverWhereForUser(req.params.id, req.user!.userId),
      select: { id: true },
    });
    if (!server) return res.status(404).json({ error: 'Server not found' });

    const metrics = await prisma.serverMetric.findMany({
      where: { serverId: req.params.id, timestamp: { gte: startTime } },
      orderBy: { timestamp: 'asc' },
    });

    await cacheSet(cacheKey, metrics, 60);
    res.json({ metrics });
  } catch (error) {
    console.error('Get metrics error:', error);
    res.status(500).json({ error: 'Failed to fetch metrics' });
  }
});

// Scan server for existing containers
// ── Unified service discovery ──────────────────────────────────────────────

router.get('/:id/discovery', async (req: AuthRequest, res) => {
  try {
    const server = await prisma.server.findFirst({
      where: serverWhereForUser(req.params.id, req.user!.userId),
      select: { id: true, agentVersion: true },
    });
    if (!server) return res.status(404).json({ error: 'Server not found' });

    const discovery = await prisma.serverAction.findFirst({
      where: { serverId: server.id, type: 'server_discover_services', status: 'completed' },
      orderBy: { completedAt: 'desc' },
      select: { id: true, status: true, result: true, completedAt: true, createdAt: true },
    });

    res.json({
      discovery: discovery
        ? { ...discovery, services: await markOrphanedContainers(discoveryServices(discovery.result)) }
        : null,
      supported: agentSupportsDiscovery(server.agentVersion),
      requiredAgentVersion: DISCOVERY_MIN_AGENT_VERSION,
    });
  } catch (error) {
    console.error('Get service discovery error:', error);
    res.status(500).json({ error: 'Failed to load service discovery' });
  }
});

router.post('/:id/discover', assertServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const server = await prisma.server.findFirst({
      where: serverWhereForDeveloper(req.params.id, req.user!.userId),
      select: { id: true, agentVersion: true },
    });
    if (!server) return res.status(404).json({ error: 'Server not found' });
    if (!agentSupportsDiscovery(server.agentVersion)) {
      return res.status(409).json({
        error: 'Update this server’s agent to 2.1.33 or newer, then run discovery.',
        requiredAgentVersion: DISCOVERY_MIN_AGENT_VERSION,
        currentAgentVersion: server.agentVersion || null,
      });
    }

    const pending = await prisma.serverAction.findFirst({
      where: { serverId: server.id, type: 'server_discover_services', status: 'pending' },
      select: { id: true },
    });
    if (pending) return res.json({ success: true, actionId: pending.id, pending: true });

    const action = await prisma.serverAction.create({
      data: {
        serverId: server.id,
        type: 'server_discover_services',
        payload: {},
        status: 'pending',
        performedBy: req.user!.userId,
      },
    });
    res.json({ success: true, actionId: action.id });
  } catch (error) {
    console.error('Start service discovery error:', error);
    res.status(500).json({ error: 'Failed to start service discovery' });
  }
});

router.post('/:id/scan-containers', assertServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const serverId = req.params.id;
    const server = await prisma.server.findFirst({
      where: serverWhereForDeveloper(serverId, req.user!.userId),
    });

    if (!server) {
      return res.status(404).json({ error: 'Server not found' });
    }

    const action = await prisma.serverAction.create({
      data: {
        serverId,
        type: 'server_scan_containers',
        payload: {},
        status: 'pending',
        performedBy: req.user!.userId,
      },
    });

    res.json({ success: true, actionId: action.id });
  } catch (error) {
    console.error('Scan containers error:', error);
    res.status(500).json({ error: 'Failed to trigger container scan' });
  }
});

// Add a Docker app from a server-produced discovery snapshot. Do not accept
// browser-supplied container metadata: it may be stale or describe a different
// container than the one the agent inspected.
router.post('/:id/adopt-discovery-service', assertServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const parsed = z.object({ discoveryId: z.string().min(1), serviceId: z.string().min(1) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Discovery and service are required' });

    const server = await prisma.server.findFirst({
      where: serverWhereForDeveloper(req.params.id, req.user!.userId),
      select: { id: true },
    });
    if (!server) return res.status(404).json({ error: 'Server not found' });

    const discovery = await prisma.serverAction.findFirst({
      where: { id: parsed.data.discoveryId, serverId: server.id, type: 'server_discover_services', status: 'completed' },
      select: { result: true },
    });
    const service = discoveryServices(discovery?.result).find((item) => item.id === parsed.data.serviceId);
    if (!service || service.source !== 'docker' || !service.manageable) {
      return res.status(400).json({ error: 'Only running Docker applications can be added to Symplax.' });
    }

    const existing = await prisma.deployment.findFirst({
      where: { serverId: server.id, externalOrigin: true, adoptionData: { path: ['id'], equals: service.metadata?.containerId } },
      select: { id: true },
    });
    if (existing) return res.status(409).json({ error: 'This app is already tracked in Symplax.', deploymentId: existing.id });

    const containerPort = service.metadata?.ports?.[0]?.container;
    const port = typeof containerPort === 'string' ? Number.parseInt(containerPort, 10) : undefined;
    const deployment = await (prisma.deployment as any).create({
      data: {
        name: service.name,
        gitUrl: 'external',
        branch: 'main',
        status: 'deployed',
        serverId: server.id,
        userId: req.user!.userId,
        externalOrigin: true,
        originType: 'external',
        isManaged: false,
        adoptionData: {
          id: service.metadata?.containerId,
          name: service.name,
          image: service.metadata?.image,
          ports: service.metadata?.ports || [],
          // Discovery counts mounts but does not carry their paths, so the list
          // stays empty and the count is recorded separately. Writing [] alone
          // meant a container with volumes was described as having none, which
          // the app page then stated as fact.
          mounts: [],
          mountCount: service.metadata?.mountCount ?? null,
          discoveredAt: (discovery?.result as any)?.scannedAt,
        },
        ...(Number.isFinite(port) ? { port } : {}),
        envVars: {},
      },
    });
    res.json({ success: true, deployment: stripDeploymentSecrets(deployment) });
  } catch (error) {
    console.error('Adopt discovered service error:', error);
    res.status(500).json({ error: 'Failed to add service to Symplax' });
  }
});

// Scan systemd services
router.post('/:id/scan-systemd', assertServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const serverId = req.params.id;
    const server = await prisma.server.findFirst({
      where: serverWhereForDeveloper(serverId, req.user!.userId),
    });
    if (!server) return res.status(404).json({ error: 'Server not found' });
    const action = await prisma.serverAction.create({
      data: { serverId, type: 'systemd_scan_services', payload: {}, status: 'pending', performedBy: req.user!.userId },
    });
    res.json({ success: true, actionId: action.id });
  } catch (error) {
    console.error('Scan systemd error:', error);
    res.status(500).json({ error: 'Failed to trigger systemd scan' });
  }
});

// Adopt a discovered container
router.post('/:id/adopt-container', assertServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const serverId = req.params.id;
    const { container } = req.body;

    if (!container || !container.id) {
      return res.status(400).json({ error: 'Container metadata is required' });
    }

    const server = await prisma.server.findFirst({
      where: serverWhereForDeveloper(serverId, req.user!.userId),
    });

    if (!server) {
      return res.status(404).json({ error: 'Server not found' });
    }

    // Create a Deployment record marked as external
    const deployment = await (prisma.deployment as any).create({
      data: {
        name: container.name || `Adopted: ${container.image}`,
        gitUrl: 'external', // Placeholder for adopted apps
        branch: 'main',
        status: 'deployed',
        serverId: serverId,
        userId: req.user!.userId,
        externalOrigin: true,
        originType: 'external',
        isManaged: false,
        adoptionData: container,
        // Map common fields if possible
        port: container.ports?.[0]?.container ? parseInt(container.ports[0].container) : 3000,
        envVars: {}, // We don't have the values, only keys
      },
    });

    res.json({ success: true, deployment: stripDeploymentSecrets(deployment) });
  } catch (error) {
    console.error('Adopt container error:', error);
    res.status(500).json({ error: 'Failed to adopt container' });
  }
});

// ── Managed Conversion Routes ────────────────────────────────────────────

// Preflight check only
router.post('/:id/deployments/:deploymentId/preflight', async (req: AuthRequest, res) => {
  try {
    const server = await prisma.server.findFirst({
      where: serverWhereForDeveloper(req.params.id, req.user!.userId),
      select: { id: true },
    });
    if (!server) return res.status(404).json({ error: 'Server not found' });

    const result = await ConversionService.runPreflight(req.params.id, req.params.deploymentId);
    res.json({ success: true, ...result });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Preflight failed';
    res.status(400).json({ error: message });
  }
});

// Full conversion (Blue-Green)
router.post('/:id/deployments/:deploymentId/convert', assertServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const server = await prisma.server.findFirst({
      where: serverWhereForDeveloper(req.params.id, req.user!.userId),
      select: { id: true },
    });
    if (!server) return res.status(404).json({ error: 'Server not found' });

    const result = await ConversionService.convertToManaged(req.params.id, req.params.deploymentId);
    res.json({ success: true, ...result });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Conversion failed';
    res.status(400).json({ error: message });
  }
});

// Get conversion status
router.get('/:id/deployments/:deploymentId/conversion-status', async (req: AuthRequest, res) => {
  try {
    const canAccess = await canAccessServer(req.params.id, req.user!.userId);
    if (!canAccess) return res.status(404).json({ error: 'Server not found' });

    const deployment = await prisma.deployment.findFirst({
      where: {
        id: req.params.deploymentId,
        serverId: req.params.id,
      },
      select: {
        conversionState: true,
        conversionError: true,
        isConversionLocked: true,
        isManaged: true,
        originType: true,
      },
    });
    if (!deployment) return res.status(404).json({ error: 'Deployment not found' });

    res.json({ success: true, ...deployment });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch conversion status' });
  }
});

// Reclaim: fast-path for containers already on symplax_net
router.post('/:id/deployments/:deploymentId/reclaim', assertServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const server = await prisma.server.findFirst({
      where: serverWhereForDeveloper(req.params.id, req.user!.userId),
      select: { id: true },
    });
    if (!server) return res.status(404).json({ error: 'Server not found' });

    const result = await ConversionService.reclaimToManaged(req.params.id, req.params.deploymentId);
    res.json({ success: true, ...result });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Reclaim failed';
    res.status(400).json({ error: message });
  }
});

// Trigger agent upgrade (one-click)
router.post('/:id/agent/update', authenticate, async (req: AuthRequest, res) => {
  try {
    const server = await prisma.server.findFirst({
      where: serverWhereForAdmin(req.params.id, req.user!.userId),
    });

    if (!server) {
      return res.status(404).json({ error: 'Server not found' });
    }

    const authPassword = server.password ? decrypt(server.password) : undefined;
    const authPrivateKey = server.privateKey ? decrypt(server.privateKey) : undefined;

    if (!authPrivateKey && !authPassword) {
      return res.status(404).json({ error: 'Server or SSH key not found' });
    }

    const { Client } = require('ssh2');
    const conn = await new Promise<any>((resolve, reject) => {
      const c = new Client();
      const timer = setTimeout(() => {
        c.end();
        reject(new Error('SSH connection timed out'));
      }, 40000);

      c.on('ready', () => {
        clearTimeout(timer);
        resolve(c);
      }).on('error', (err: Error) => {
        clearTimeout(timer);
        c.end();
        reject(err);
      });
      const config: any = {
        host: server.ipAddress,
        port: server.port || 22,
        username: server.username,
        readyTimeout: 30000,
      };

      if (authPassword) config.password = authPassword;
      else if (authPrivateKey) config.privateKey = authPrivateKey;

      c.connect(config);
    });

    try {
      // Re-derived live, same as installAgentOnServer - not trusted from
      // provisioning time, since sudo access could have been revoked since.
      const { useSudo } = await checkRootOrSudo(conn);

      // /opt/symplax-agent should already be owned by the connecting user
      // from provisioning's own chown, but re-asserting it here makes this
      // update self-sufficient rather than depending on that having run
      // first - SFTP has no sudo equivalent, so a root-owned directory
      // would otherwise fail this write with a plain permission denied.
      await execSshCommand(conn, `chown '${server.username.replace(/'/g, "'\\''")}' /opt/symplax-agent`, useSudo);

      // 1. Write agent file via SFTP - avoids shell ARG_MAX limits for large scripts.
      // writeFile, not createWriteStream - see installAgentOnServer's identical write for why.
      await new Promise<void>((resolve, reject) => {
        conn.sftp((err: any, sftp: any) => {
          if (err) return reject(err);
          sftp.writeFile('/opt/symplax-agent/metrics_agent.py', agentScript, { mode: 0o755, encoding: 'utf8' }, (writeErr: Error | undefined) => {
            if (writeErr) return reject(writeErr);
            resolve();
          });
        });
      });

      // 2. Ensure a self-signed origin cert exists for *.symplax.app on 443.
      // Cloudflare proxies the subdomains and terminates the public TLS with its own
      // auto-renewed cert; in "Full" mode it only needs *a* cert on the origin (not a
      // valid one), so the real wildcard key is never shipped here and nothing renews.
      await execSshCommand(conn, `
        mkdir -p /etc/nginx/ssl/symplax.app
        if [ ! -s /etc/nginx/ssl/symplax.app/fullchain.pem ]; then
          openssl req -x509 -nodes -newkey rsa:2048 -days 3650 \\
            -keyout /etc/nginx/ssl/symplax.app/privkey.pem \\
            -out /etc/nginx/ssl/symplax.app/fullchain.pem \\
            -subj "/CN=*.symplax.app" >/dev/null 2>&1
          chmod 600 /etc/nginx/ssl/symplax.app/privkey.pem
        fi
      `, useSudo);

      // 3. Upgrade any existing *.symplax.app HTTP configs to HTTPS
      {
        await execSshCommand(conn, `
          for conf in /etc/nginx/sites-enabled/*.conf; do
            if grep -q 'symplax\\.app' "$conf" 2>/dev/null && ! grep -q 'ssl_certificate' "$conf" 2>/dev/null; then
              domain=$(grep 'server_name' "$conf" | head -1 | awk '{print $2}' | tr -d ';')
              port=$(grep 'proxy_pass' "$conf" | head -1 | grep -oP ':\\K[0-9]+')
              container_ip=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' $(docker ps --filter "label=symplax_domain=$domain" -q 2>/dev/null) 2>/dev/null | grep -E '^[0-9]+[.][0-9]+[.][0-9]+[.][0-9]+$' | head -1)
              [ -z "$container_ip" ] && container_ip="127.0.0.1"
              if [ -n "$domain" ] && [ -n "$port" ]; then
                cat > "$conf" << NGINX
server {
    listen 80;
    server_name $domain;
    return 301 https://\\$host\\$request_uri;
}
server {
    listen 443 ssl;
    server_name $domain;
    ssl_certificate /etc/nginx/ssl/symplax.app/fullchain.pem;
    ssl_certificate_key /etc/nginx/ssl/symplax.app/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    location / {
        proxy_pass http://$container_ip:$port;
        proxy_http_version 1.1;
        proxy_set_header Upgrade \\$http_upgrade;
        proxy_set_header Connection upgrade;
        proxy_set_header Host \\$host;
        proxy_set_header X-Real-IP \\$remote_addr;
        proxy_set_header X-Forwarded-For \\$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \\$scheme;
    }
}
NGINX
              fi
            fi
          done
          nginx -t && nginx -s reload || true
        `, useSudo);
      }

      // 4. Restart the agent service
      await execSshCommand(conn, 'systemctl restart symplax-agent', useSudo);

      res.json({ message: 'Agent updated successfully' });
    } finally {
      conn.end();
    }
  } catch (error) {
    console.error('Agent update error:', error);
    // Same {error, details} shape provisioning uses - without it, a specific,
    // actionable reason (e.g. "needs root or passwordless sudo access") gets
    // hidden behind this generic label the same way it did there before.
    res.status(500).json({
      error: 'Failed to update agent',
      details: error instanceof Error ? error.message : 'Unknown error',
    });
  }
});

// Rotate per-server HMAC agent secret
router.post('/:id/rotate-secret', authenticate, async (req: AuthRequest, res) => {
  try {
    const serverId = req.params.id;
    const userId = req.user!.userId;

    const server = await prisma.server.findFirst({
      where: serverWhereForAdmin(serverId, userId),
      select: { id: true, name: true },
    });

    if (!server) return res.status(404).json({ error: 'Server not found' });

    // Generate a new 32-byte random secret (64-char hex)
    const { randomBytes } = await import('crypto');
    const newSecret = randomBytes(32).toString('hex');

    // Persist encrypted in DB
    await prisma.server.update({
      where: { id: serverId },
      data: { agentSecret: encryptSecret(newSecret) },
    });

    // Push plaintext secret to the VPS agent via a ServerAction so the agent
    // can rewrite its .env file and reload its in-memory secret without SSH
    await prisma.serverAction.create({
      data: {
        serverId,
        type: 'rotate_agent_secret',
        payload: { secret: newSecret },
        status: 'pending',
        performedBy: userId,
      },
    });

    return res.json({ success: true, message: 'Agent secret rotation queued. The agent will pick it up on its next poll.' });
  } catch (error) {
    console.error('Rotate agent secret error:', error);
    return res.status(500).json({ error: 'Failed to rotate agent secret' });
  }
});

// Scan server for PM2 processes (Read-Only)
router.post('/:id/scan-pm2', async (req: AuthRequest, res) => {
  try {
    const serverId = req.params.id;
    const server = await prisma.server.findFirst({
      where: serverWhereForDeveloper(serverId, req.user!.userId),
    });

    if (!server) {
      return res.status(404).json({ error: 'Server not found' });
    }

    const action = await prisma.serverAction.create({
      data: {
        serverId,
        type: 'pm2_scan_readonly',
        payload: {},
        status: 'pending',
        performedBy: req.user!.userId,
      },
    });

    // Poll for completion (up to 30 seconds)
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      const check = await prisma.serverAction.findUnique({
        where: { id: action.id },
      });

      if (check?.status === 'completed') {
        return res.json({ success: true, data: check.result });
      }
      if (check?.status === 'failed') {
        const anyResult = check.result as any;
        return res.status(500).json({ error: anyResult?.error || 'Agent failed to scan PM2' });
      }

      await new Promise((resolve) => setTimeout(resolve, 1000));
    }

    res.status(504).json({ error: 'PM2 scan timed out' });
  } catch (error) {
    console.error('Scan pm2 error:', error);
    res.status(500).json({ error: 'Failed to trigger PM2 scan' });
  }
});

// ── POST /:id/docker-stats - get disk + docker usage (cache-first) ────────────
router.post('/:id/docker-stats', authenticate, async (req: AuthRequest, res) => {
  try {
    const server = await (prisma.server as any).findFirst({
      where: serverWhereForAdmin(req.params.id, req.user!.userId) as any,
    });
    if (!server) return res.status(404).json({ error: 'Server not found' });

    // Serve from heartbeat cache first - agent sends dockerDf every 5 min
    const cached = getDockerStatsCache(server.id);
    if (cached) {
      return res.json({ disk: cached.disk, docker: cached.docker, cached: true });
    }

    // Cache miss: ask the agent live (3–8s round trip)
    const action = await prisma.serverAction.create({
      data: { serverId: server.id, type: 'get_docker_stats', payload: {}, status: 'pending', performedBy: req.user!.userId },
    });

    const result = await waitForServerAction(action.id);
    if (!result.ok) return res.status(500).json({ error: result.error });
    return res.json(result.result);
  } catch (err) {
    res.status(500).json({ error: 'Failed to get Docker stats' });
  }
});

// ── POST /:id/docker-prune - safely prune build cache + dangling images ──────
router.post('/:id/docker-prune', assertServerNotLocked, async (req: AuthRequest, res) => {
  try {
    const server = await (prisma.server as any).findFirst({
      where: serverWhereForAdmin(req.params.id, req.user!.userId) as any,
    });
    if (!server) return res.status(404).json({ error: 'Server not found' });

    // Every container this server's apps and databases use, stopped or not: the
    // agent removes only stopped containers outside this list. Agents before
    // SAFE_PRUNE_MIN_AGENT_VERSION ignore it and remove every stopped container,
    // which leaves a stopped database with nothing to start, so they are refused
    // while one is stopped.
    const [dbs, apps] = await Promise.all([
      prisma.database.findMany({ where: { serverId: server.id }, select: { containerName: true, status: true, name: true } }),
      prisma.deployment.findMany({ where: { serverId: server.id }, select: { id: true, adoptionData: true } }),
    ]);
    const stopped = dbs.filter((d) => d.status !== 'running');
    if (stopped.length && !meetsMinimumVersion(server.agentVersion, SAFE_PRUNE_MIN_AGENT_VERSION)) {
      return res.status(409).json({
        error: `Cleanup would break ${stopped.map((d) => d.name).join(', ')}, which ${stopped.length === 1 ? 'is' : 'are'} stopped. Update the agent from the server's Settings, or start ${stopped.length === 1 ? 'it' : 'them'} first.`,
      });
    }
    const keep = [
      ...dbs.map((d) => d.containerName),
      ...apps.flatMap((a) => [`symplax_app_${a.id}`, (a.adoptionData as any)?.name].filter(Boolean)),
    ];

    const action = await prisma.serverAction.create({
      data: { serverId: server.id, type: 'prune_docker', payload: { keep }, status: 'pending', performedBy: req.user!.userId },
    });

    const result = await waitForServerAction(action.id, 180_000); // 3 min timeout
    if (!result.ok) return res.status(500).json({ error: result.error });
    // Stats are stale after a prune - drop cache so next open gets fresh data
    invalidateDockerStatsCache(server.id);
    return res.json(result.result);
  } catch (err) {
    res.status(500).json({ error: 'Failed to prune Docker' });
  }
});

export default router;
