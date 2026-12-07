import { prisma } from '../lib/prisma';
import { getIO } from '../lib/socket';
import { createNotification } from '../lib/notify';
import { getUserNotifPrefs } from '../lib/user-prefs';
import { sendEmail } from '../lib/email';
import { getServerOfflineTemplate, getServerOnlineTemplate, getDeploymentFailedTemplate } from '../templates/email-templates';
import { awsService } from './aws.service';
import { DeploymentEventEmitter } from './deployment.events';
import { RECOVERY_ACTIVE_STATUSES } from '../lib/recovery-states';

// PAYG pause/resume/deprovision statuses live on VpsInstance, not Server -
// same suppression reasoning as RECOVERY_ACTIVE_STATUSES above, just a
// different model. A server going offline because its wallet ran dry is
// expected and already told to the customer via the pause notification;
// piling a "Server Offline" incident alarm on top of that would be a false
// alarm, not new information.
const PAUSED_FAMILY_STATUSES = ['pausing', 'paused', 'resuming', 'deprovisioning'];

export class WatchdogService {
  private static interval: NodeJS.Timeout | null = null;
  private static ONLINE_TIMEOUT = 90 * 1000;
  private static RESTART_TIMEOUT = 120 * 1000;
  private static CHECK_INTERVAL = 60 * 1000;

  // Build phase timeout: 15 minutes (PREPARING or BUILDING)
  private static BUILD_TIMEOUT_MS = 15 * 60 * 1000;
  // Deploy phase timeout: 10 minutes (DELIVERING - waiting for VPS agent)
  private static DEPLOY_TIMEOUT_MS = 10 * 60 * 1000;
  // Agent unreachable threshold: 2 minutes since last metric ping
  private static AGENT_UNREACHABLE_MS = 2 * 60 * 1000;
  // Generic serverAction timeout - logs/restarts/backups/etc. normally finish in
  // seconds; 15 min covers the slowest legitimate case (large database backups)
  // while still catching actions abandoned because the agent went offline mid-run.
  private static STALE_ACTION_MS = 15 * 60 * 1000;

  // Cooldown maps - prevent notification spam
  private static offlineNotifiedAt = new Map<string, number>();
  private static OFFLINE_NOTIFY_COOLDOWN = 60 * 60 * 1000;
  private static stuckNotifiedAt = new Map<string, number>();

  static init() {
    if (this.interval) return;
    console.log('🛰️ Watchdog Service initialized');
    this.interval = setInterval(() => this.tick(), this.CHECK_INTERVAL);
  }

  private static async tick() {
    await Promise.all([
      this.auditServers(),
      this.auditStuckDeployments(),
      this.auditAgentHealth(),
      this.auditStaleActions(),
    ]);
  }

  // ── 1. Server offline detection ───────────────────────────────────────────────
  private static async auditServers() {
    try {
      const now = new Date();
      const staleServers = await prisma.server.findMany({
        where: {
          OR: [
            { status: 'online',      lastSeen: { lt: new Date(now.getTime() - this.ONLINE_TIMEOUT) } },
            { status: 'restarting',  lastSeen: { lt: new Date(now.getTime() - this.RESTART_TIMEOUT) } },
          ],
        },
      });

      if (staleServers.length === 0) return;
      console.log(`[Watchdog] Marking ${staleServers.length} server(s) as offline`);
      const io = getIO();

      // Both of these were per-server queries inside the loop below. The
      // status write is identical for every row so it collapses into one
      // updateMany, and the linked VpsInstance lookups collapse into a single
      // findMany keyed by serverId. This runs on a timer against every stale
      // server at once, so the round-trips added up.
      await prisma.server.updateMany({
        where: { id: { in: staleServers.map((s) => s.id) } },
        data: { status: 'offline' },
      });
      const staleInstances = await prisma.vpsInstance.findMany({
        where: { serverId: { in: staleServers.map((s) => s.id) } },
        select: { serverId: true, status: true },
      });
      const instanceStatusByServerId = new Map(
        staleInstances.map((i) => [i.serverId, i.status])
      );

      for (const server of staleServers) {
        const updatedServer = { ...server, status: 'offline' };

        // A server going offline mid-recovery (rescue boot, the deliberate
        // reboot back to normal) is expected, not an incident - the
        // recovery's own progress screen already tells the customer this.
        // Sending a "Server Offline" alarm on top of that would be a false
        // alarm and confusing next to a screen saying recovery is in
        // progress. The status flip above still happens - that's honest -
        // only the notification/email is suppressed.
        const isRecovering = RECOVERY_ACTIVE_STATUSES.includes((server as any).recoveryStatus);
        // Same suppression, for a server that's offline because payg-billing
        // paused it for non-payment rather than because it's actually broken.
        const linkedVpsStatus = instanceStatusByServerId.get(server.id);
        const isPausedForBilling = linkedVpsStatus ? PAUSED_FAMILY_STATUSES.includes(linkedVpsStatus) : false;
        const lastNotified = this.offlineNotifiedAt.get(server.id) ?? 0;
        if (!isRecovering && !isPausedForBilling && Date.now() - lastNotified > this.OFFLINE_NOTIFY_COOLDOWN) {
          this.offlineNotifiedAt.set(server.id, Date.now());
          // "Unreachable" is wrong, and expensively wrong, when the agent is
          // in fact reaching us every few seconds and being turned away. That
          // reads as a dead machine, so the time goes on reboots and rescue
          // mode while the server sits there healthy. If it was rejected
          // recently, say which of the two it is.
          const authFailedAt = (server as any).agentAuthFailedAt as Date | null;
          const rejectedRecently =
            !!authFailedAt && Date.now() - new Date(authFailedAt).getTime() < this.ONLINE_TIMEOUT * 4;
          await createNotification(server.userId, {
            title: rejectedRecently ? 'Server agent not authorised' : 'Server Offline',
            message: rejectedRecently
              ? `Server "${server.name}" (${server.ipAddress}) is running and reaching Symplax, but its agent key is being rejected, so we cannot read from it. The server itself is fine. Reinstall the agent from the server's page to issue it a new key.`
              : `Server "${server.name}" (${server.ipAddress}) is currently unreachable.`,
            type: 'error',
            category: 'server_health',
          });
          try {
            const prefs = await getUserNotifPrefs(server.userId);
            if (prefs.server) {
              const user = await prisma.user.findUnique({ where: { id: server.userId }, select: { email: true, name: true } });
              if (user?.email) {
                const url = `${process.env.FRONTEND_URL || 'http://localhost:3000'}/dashboard/servers`;
                await sendEmail({ to: user.email, subject: `Server Offline: ${server.name}`, html: getServerOfflineTemplate(user.name, server.name, server.ipAddress, url) });
              }
            }
          } catch (e) { console.error('[Watchdog] offline email failed:', e); }
        }

        io.to(`user-${server.userId}`).emit('server:updated', updatedServer);
        io.to(`server-${server.id}`).emit('server:updated', updatedServer);
      }
    } catch (err) {
      console.error('[Watchdog] auditServers error:', err);
    }
  }

  // ── 2. Stuck deployment detector ─────────────────────────────────────────────
  private static async auditStuckDeployments() {
    try {
      const now = Date.now();

      // Find executions stuck in build phase (PREPARING or BUILDING) > 15 min
      const stuckBuilds = await prisma.deploymentExecution.findMany({
        where: {
          status: { in: ['PREPARING', 'BUILDING'] },
          completedAt: null,
          startedAt: { lt: new Date(now - this.BUILD_TIMEOUT_MS) },
        },
        include: {
          deployment: { include: { user: { select: { id: true, email: true, name: true } } } },
        },
      });

      // Find executions stuck in deploy phase (DELIVERING) > 10 min
      const stuckDeploys = await prisma.deploymentExecution.findMany({
        where: {
          status: 'DELIVERING',
          completedAt: null,
          startedAt: { lt: new Date(now - this.DEPLOY_TIMEOUT_MS) },
        },
        include: {
          deployment: { include: { user: { select: { id: true, email: true, name: true } } } },
        },
      });

      const allStuck = [
        ...stuckBuilds.map(e => ({ exec: e, phase: 'BUILDING' as const })),
        ...stuckDeploys.map(e => ({ exec: e, phase: 'DELIVERING' as const })),
      ];

      if (allStuck.length === 0) return;
      console.log(`[Watchdog] Resolving ${allStuck.length} stuck deployment(s)`);

      const io = getIO();

      for (const { exec, phase } of allStuck) {
        // Avoid double-processing
        if (this.stuckNotifiedAt.has(exec.id)) continue;
        this.stuckNotifiedAt.set(exec.id, Date.now());

        const reason = phase === 'BUILDING'
          ? 'Deployment timed out. The build container may have crashed or lost connection. Please try again.'
          : 'Deployment timed out. The server agent may have crashed or lost connection. Please try again.';

        // Stop the in-progress build if we have its id
        if ((exec as any).ecsTaskArn) {
          await awsService.stopBuild((exec as any).ecsTaskArn);
          console.log(`[Watchdog] Stopped build ${(exec as any).ecsTaskArn}`);
        }

        // Mark execution + deployment as failed
        await prisma.deploymentExecution.update({
          where: { id: exec.id },
          data: { status: 'FAILED', completedAt: new Date(), failedPhase: phase } as any,
        });
        await prisma.deployment.update({
          where: { id: exec.deploymentId },
          data: { status: 'failed' },
        });

        // Emit FAILED event + timeout log to frontend
        try {
          const timeoutLog = await prisma.deploymentLog.create({
            data: { executionId: exec.id, level: 'error', message: reason },
          });
          io.to(`execution-${exec.id}`).emit(`execution-log-${exec.id}`, timeoutLog);
          io.to(`deployment-${exec.deploymentId}`).emit(`deployment-log-${exec.deploymentId}`, timeoutLog);

          const { event, log } = await DeploymentEventEmitter.emitProductEvent(exec.id, 'FAILED');
          io.to(`execution-${exec.id}`).emit(`execution-event-${exec.id}`, event);
          io.to(`execution-${exec.id}`).emit(`execution-log-${exec.id}`, log);
          io.to(`deployment-${exec.deploymentId}`).emit(`deployment-event-${exec.deploymentId}`, event);
          io.to(`deployment-${exec.deploymentId}`).emit(`deployment-log-${exec.deploymentId}`, log);

          const userId = exec.deployment?.user?.id;
          if (userId) {
            io.to(`user-${userId}`).emit('deployment-updated', {
              id: exec.deploymentId,
              status: 'failed',
              activeExecutionId: exec.id,
            });
          }
        } catch (e) { console.error('[Watchdog] socket emit failed:', e); }

        // In-app notification
        const userId = exec.deployment?.user?.id;
        const appName = exec.deployment?.name || 'your app';
        if (userId) {
          await createNotification(userId, {
            title: 'Deployment Timed Out',
            message: `Deployment of "${appName}" timed out and was automatically marked as failed.`,
            type: 'error',
            category: 'deployment',
          }).catch(() => {});

          // Email notification
          try {
            const user = exec.deployment?.user;
            if (user?.email) {
              const url = `${process.env.FRONTEND_URL || 'http://localhost:3000'}/dashboard/apps/${exec.deploymentId}`;
              await sendEmail({
                to: user.email,
                subject: `Deployment Failed: ${appName}`,
                html: getDeploymentFailedTemplate(user.name, appName, reason, url),
              });
            }
          } catch (e) { console.error('[Watchdog] deployment failed email error:', e); }
        }
      }
    } catch (err) {
      console.error('[Watchdog] auditStuckDeployments error:', err);
    }
  }

  // ── 3. Agent health monitoring (inferred from ServerMetric last ping) ─────────
  private static async auditAgentHealth() {
    try {
      const now = new Date();
      const threshold = new Date(now.getTime() - this.AGENT_UNREACHABLE_MS);

      // Servers that are marked online but haven't sent a metric in 2 minutes
      const unreachableServers = await prisma.server.findMany({
        where: {
          status: 'online',
          metrics: {
            none: { timestamp: { gte: threshold } },
          },
          // Only check servers that have at least one metric (i.e. agent has run before)
          AND: { metrics: { some: {} } },
        },
      });

      // Servers that are unreachable but have sent a recent metric (agent came back)
      const recoveredServers = await prisma.server.findMany({
        where: {
          status: 'unreachable',
          metrics: { some: { timestamp: { gte: threshold } } },
        },
      });

      const io = getIO();

      // One updateMany per group instead of an awaited update per server:
      // every row in a group is being set to the same status, so N sequential
      // round-trips bought nothing. Sockets are still emitted per server from
      // the rows already in memory, after the write.
      if (unreachableServers.length > 0) {
        await prisma.server.updateMany({
          where: { id: { in: unreachableServers.map((s) => s.id) } },
          data: { status: 'unreachable' },
        });
        for (const server of unreachableServers) {
          io.to(`user-${server.userId}`).emit('server:updated', { ...server, status: 'unreachable' });
          io.to(`server-${server.id}`).emit('server:updated', { ...server, status: 'unreachable' });
          console.log(`[Watchdog] Server ${server.name} marked unreachable (no agent ping in 2m)`);
        }
      }

      if (recoveredServers.length > 0) {
        await prisma.server.updateMany({
          where: { id: { in: recoveredServers.map((s) => s.id) } },
          data: { status: 'online' },
        });
        for (const server of recoveredServers) {
          io.to(`user-${server.userId}`).emit('server:updated', { ...server, status: 'online' });
          io.to(`server-${server.id}`).emit('server:updated', { ...server, status: 'online' });
          console.log(`[Watchdog] Server ${server.name} recovered from unreachable`);
        }
      }
    } catch (err) {
      console.error('[Watchdog] auditAgentHealth error:', err);
    }
  }

  // ── 4. Stale serverAction cleanup - a pending/running action whose agent went
  // offline mid-run (crash, restart, agent update) never gets its completion
  // callback, so it would otherwise sit spinning in the Activity feed forever.
  private static async auditStaleActions() {
    try {
      const threshold = new Date(Date.now() - this.STALE_ACTION_MS);
      const { count } = await prisma.serverAction.updateMany({
        where: {
          status: { in: ['pending', 'running'] },
          createdAt: { lt: threshold },
        },
        data: { status: 'failed', completedAt: new Date() },
      });
      if (count > 0) {
        console.log(`[Watchdog] Marked ${count} stale server action(s) as failed`);
      }
    } catch (err) {
      console.error('[Watchdog] auditStaleActions error:', err);
    }
  }

  // ── Call when a server recovers (from offline, not unreachable) ───────────────
  static serverRecovered(serverId: string, userId: string, serverName: string, ip: string) {
    if (!this.offlineNotifiedAt.has(serverId)) return;
    this.offlineNotifiedAt.delete(serverId);

    createNotification(userId, {
      title: 'Server Online',
      message: `Server "${serverName}" (${ip}) is back online.`,
      type: 'success',
      category: 'server_health',
    }).catch(() => {});

    getUserNotifPrefs(userId).then(async (prefs) => {
      if (!prefs.server) return;
      try {
        const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, name: true } });
        if (user?.email) {
          const url = `${process.env.FRONTEND_URL || 'http://localhost:3000'}/dashboard/servers`;
          await sendEmail({ to: user.email, subject: `Server Online: ${serverName}`, html: getServerOnlineTemplate(user.name, serverName, ip, url) });
        }
      } catch (e) { console.error('[Watchdog] recovery email failed:', e); }
    }).catch(() => {});
  }

  static stop() {
    if (this.interval) { clearInterval(this.interval); this.interval = null; }
  }
}
