// Env vars are loaded via `node --env-file=.env` in the dev/start scripts,
// not dotenv.config() here - esbuild/tsx hoists every `import` declaration
// in this file (including ones far below, like `./middleware/auth`) above
// ordinary statements, so no matter where a dotenv.config() call is placed
// in this file's source, it always runs AFTER those already-hoisted imports
// have loaded and crashed on a missing env var (e.g. JWT_SECRET). Loading
// env vars at the process level, before Node even starts executing this
// file, is the only ordering that's actually safe against that hoisting.

// Absorb transient network errors that pg emits as 'error' events on idle
// pool connections (ECONNRESET, EPIPE). Without a listener Node crashes the
// process. Real errors still propagate via query callbacks / Prisma middleware.
process.on('uncaughtException', (err: any) => {
  if (err.code === 'ECONNRESET' || err.code === 'EPIPE') {
    console.warn(`[warn] Swallowed transient ${err.code} on idle pg connection`);
    return;
  }
  console.error('[fatal] Uncaught exception:', err);
  process.exit(1);
});

// Fail fast if ENCRYPTION_KEY is missing - never boot without it
if (!process.env.ENCRYPTION_KEY || process.env.ENCRYPTION_KEY.length !== 64) {
  console.error('FATAL: ENCRYPTION_KEY is missing or invalid. Generate one with: openssl rand -hex 32');
  process.exit(1);
}

import express, { Express, Request, Response } from 'express';
import cors from 'cors';
import compression from 'compression';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { requireEmailVerified } from './middleware/auth';
import authRoutes from './routes/auth.routes';
import serverRoutes from './routes/server.routes';
import deploymentRoutes from './routes/deployment.routes';
import notificationRoutes from './routes/notification.routes';
import agentRoutes from './routes/agent.routes';
import assistantRoutes from './routes/assistant.routes';
import projectRoutes from './routes/project.routes';
import sshKeyRoutes from './routes/ssh_key.routes';
import apiKeyRoutes from './routes/api-key.routes';
import meRoutes from './routes/me.routes';
import cliLoginRoutes from './routes/cli-login.routes';
import activityRoutes from './routes/activity.routes';
import awsRoutes from './routes/aws.routes';
import backupStreamRoutes from './routes/backup-stream.routes';
import instanceGithubRoutes from './routes/instance-github.routes';
import instanceHostRoutes from './routes/instance-host.routes';
import { pingRouter as telemetryPingRoutes } from './routes/telemetry.routes';
import { startTelemetry } from './services/telemetry.service';
import instanceUpdateRoutes from './routes/instance-update.routes';
import { startAgentAutoUpdate } from './services/agent-auto-update.service';
import { startReleaseCheck } from './services/release-notify.service';
import { loadGithubConfig } from './lib/github-config';
import { loadStorageConfig } from './lib/backup-storage-config';
import instanceStorageRoutes from './routes/instance-storage.routes';
import instanceBackupRoutes from './routes/instance-backup.routes';
import { startInstanceBackupScheduler } from './services/instance-backup.service';
import webhookRoutes from './routes/webhook.routes';
import usageRoutes from './routes/usage.routes';
import { cloud } from './cloud';
import { isSelfHosted, instanceInfo } from './lib/instance';
import marketplaceRoutes from './routes/marketplace.routes';
import githubRoutes from './routes/github.routes';
import githubAppRoutes from './routes/github-app.routes';
import backupRoutes from './routes/backup.routes';
import feedbackRoutes from './routes/feedback.routes';
import teamRoutes from './routes/team.routes';
import buildRoutes from './routes/build.routes';
import integrationsRoutes from './routes/integrations.routes';
import digitalOceanRoutes from './routes/digitalocean.routes';
import vercelRoutes from './routes/vercel.routes';
import databaseRoutes from './routes/database.routes';
import cronRoutes from './routes/cron.routes';
import workersRoutes from './routes/workers.routes';
import { errorHandler } from './middleware/errorHandler';
import { requestMetricsMiddleware } from './lib/request-metrics';

const app: Express = express();
const PORT = process.env.PORT || 3001;

// Trust reverse proxy (Railway, Render, Nginx, etc.) so req.ip reflects real client IP via X-Forwarded-For
app.set('trust proxy', 1);

app.use(compression());
app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' }, // allow assets from CDN/S3
  contentSecurityPolicy: false, // managed by Next.js on the frontend
}));
app.use(
  cors({
    origin: process.env.FRONTEND_URL || 'http://localhost:3000',
    credentials: true,
  })
);

// Auth rate limiters - applied per-route below
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 20,                   // 20 attempts per window per IP
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts, please try again in 15 minutes.' },
});

const strictLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 5,                    // 5 attempts per hour per IP (password reset, OTP)
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts, please try again in an hour.' },
});
app.use(express.json({
  limit: '50mb',
  verify: (req: any, _res, buf) => { req.rawBody = buf; },
}));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));
app.use(requestMetricsMiddleware);

// What kind of install this is, for the dashboard before anyone logs in:
// whether to show billing, and whether a fresh install needs its admin made.
// A self-hosted install's own GitHub App, made from the dashboard.
app.use('/api/instance/github', instanceGithubRoutes);
app.use('/api/instance/host', instanceHostRoutes);
app.use('/api/instance/update', instanceUpdateRoutes);
app.use('/api/instance/storage', instanceStorageRoutes);
app.use('/api/instance/backup', instanceBackupRoutes);
app.use('/api/telemetry', telemetryPingRoutes);

app.get('/api/instance', async (_req: Request, res: Response) => {
  try {
    res.json(await instanceInfo());
  } catch (err) {
    console.error('[Instance] info failed:', err);
    res.status(500).json({ error: 'Could not read this install' });
  }
});

app.get('/health', (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    service: 'symplax-api',
  });
});

app.use('/api/auth/login', authLimiter);
app.use('/api/auth/register', authLimiter);
app.use('/api/auth/forgot-password', strictLimiter);
app.use('/api/auth/verify-otp', strictLimiter);
app.use('/api/auth/reset-password', strictLimiter);
app.use('/api/auth', authRoutes);
app.use('/api/agent', agentRoutes);
// A backup on a server's own disk, relayed from its agent to the browser.
app.use('/api/backup-stream', backupStreamRoutes);
// Resource-creating routes require a verified email server-side, not just
// client-side - see requireEmailVerified for why that distinction matters.
app.use('/api/servers', requireEmailVerified, serverRoutes);
app.use('/api/projects', requireEmailVerified, projectRoutes);
app.use('/api/backups', requireEmailVerified, backupRoutes);
app.use('/api/billing', usageRoutes);
// Symplax's own billing, server reselling, back office and AWS bill exist only on the hosted
// product. A self-hosted install has none of them, so none of their routes or schedulers.
const HOSTED = !isSelfHosted();
if (HOSTED && !cloud.available) {
  console.error('FATAL: this copy of Symplax has no hosted-only code. Set SYMPLAX_MODE=selfhosted.');
  process.exit(1);
}
if (HOSTED) cloud.mountRoutes(app, requireEmailVerified);
app.use('/api/deployments', requireEmailVerified, deploymentRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/ssh-keys', requireEmailVerified, sshKeyRoutes);
app.use('/api/api-keys', requireEmailVerified, apiKeyRoutes);
app.use('/api/me', meRoutes);
app.use('/api/cli', cliLoginRoutes);
app.use('/api/activity', activityRoutes);
app.use('/api/aws', awsRoutes);
app.use('/api/webhooks', webhookRoutes);
app.use('/api/github', requireEmailVerified, githubRoutes);
app.use('/api/github/app', requireEmailVerified, githubAppRoutes);
app.use('/api/feedback', feedbackRoutes);
app.use('/api/teams', requireEmailVerified, teamRoutes);
app.use('/api/builds', requireEmailVerified, buildRoutes);
app.use('/api/integrations', requireEmailVerified, integrationsRoutes);
app.use('/api/integrations', requireEmailVerified, digitalOceanRoutes);
app.use('/api/integrations', requireEmailVerified, vercelRoutes);
app.use('/api/databases', requireEmailVerified, databaseRoutes);
app.use('/api/marketplace', requireEmailVerified, marketplaceRoutes);
app.use('/api/assistant', requireEmailVerified, assistantRoutes);
app.use('/api', cronRoutes);
app.use('/api', workersRoutes);

app.use((_req: Request, res: Response) => {
  res.status(404).json({ error: 'Route not found' });
});

app.use(errorHandler);

import http from 'http';
import { initSocket } from './lib/socket';
import { WatchdogService } from './services/watchdog.service';
import { startBackupScheduler } from './services/backup.service';
import { startSlowQueryMonitor } from './services/slow-query-monitor.service';
import { startDatabaseBackupCleanup } from './services/database-backup-cleanup.service';
import { startDatabaseBackupScheduler } from './services/database-backup-scheduler.service';
import { startStuckActionSweeper } from './services/stuck-action-sweeper.service';
import { startDatabasePublicAccessScheduler } from './services/database-public-access-scheduler.service';
import { startMetricsRetentionScheduler } from './services/metrics-retention.service';
import { startRegistryDigestScheduler } from './services/registry.service';
import { startUptimeMonitor } from './services/uptime-monitor.service';
import { startSslRetryScheduler } from './services/ssl-retry.service';
import { startHostDiskAlert } from './services/host-disk-alert.service';
import { startWebhookHealthCheck } from './services/webhook-health.service';
import { startApiKeyExpiryReminders } from './services/api-key-expiry.service';
import { initQueues, shutdownQueues } from './lib/queue';

const server = http.createServer(app);

// Prevent keep-alive race: client reuses a connection right as the server
// closes it, causing ECONNABORTED / partial body reads. 65s sits above any
// reasonable proxy/browser idle timeout.
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

initSocket(server);
WatchdogService.init();
startBackupScheduler();
// These three watch the machine and the apps this server knows about. On a
// laptop that is the laptop's disk and apps that only exist in a local
// database, so they only alert from the live server.
const LIVE = process.env.NODE_ENV === 'production';
startSlowQueryMonitor();
startDatabaseBackupCleanup();
startDatabaseBackupScheduler();
startStuckActionSweeper();
if (HOSTED) cloud.startSchedulers({ live: LIVE });
startDatabasePublicAccessScheduler();
startMetricsRetentionScheduler();
startRegistryDigestScheduler();
if (LIVE) startUptimeMonitor();
startSslRetryScheduler();
startInstanceBackupScheduler();
if (LIVE && HOSTED) startHostDiskAlert();
// GitHub hooks of apps in a local database are real customers' hooks: only the live server checks them.
if (LIVE) startWebhookHealthCheck();
startApiKeyExpiryReminders();

// The GitHub App a self-hosted install saved from the dashboard, if any.
void loadGithubConfig();
void loadStorageConfig();

server.listen(PORT, () => {
  console.log(`🚀 Symplax API & Socket.io running on port ${PORT}`);
  console.log(`📍 Environment: ${process.env.NODE_ENV || 'development'}`);
  console.log(`🔗 Frontend: ${process.env.FRONTEND_URL || 'http://localhost:3000'}`);
});

// Started after listen, not before: a slow or missing Redis must not hold up
// the health check the deploy waits on. Anything enqueued meanwhile runs
// in-process, which is exactly what it did before this existed.
// A self-hosted install reports anonymous counts once a day (on by default, see lib/telemetry.ts).
startTelemetry();
// And keeps itself and its agents current (self-hosted only; see the two services).
startReleaseCheck();
startAgentAutoUpdate();

void initQueues().then((ok) => {
  if (ok && HOSTED) cloud.startWorkers();
});

/**
 * Shut down in an order that does not strand work.
 *
 * There was no handler here at all, so a deploy's SIGTERM killed the process
 * outright, and any provision mid-flight simply stopped. Draining first lets
 * a job in flight finish, or be handed back to the queue if it cannot.
 *
 * Stop listening before draining, or a request arriving during the drain
 * enqueues work into a process that is already going away.
 */
let shuttingDown = false;
async function gracefulShutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[shutdown] ${signal} received`);
  server.close();
  try {
    await shutdownQueues();
  } catch (err) {
    console.error('[shutdown] queue drain failed:', err);
  }
  console.log('[shutdown] done');
  process.exit(0);
}

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => void gracefulShutdown(sig));
}
