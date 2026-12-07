'use client';

import { useEffect, useState, useRef, useCallback } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { RefreshCw, FileText, FolderSearch, RotateCw } from 'lucide-react';
import { Icon } from '@iconify/react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ServerConsole } from '@/components/server/ServerConsole';
import { useServers } from '@/hooks/useServers';
import { useAuth } from '@/context/AuthContext';
import LockedServerBanner from '@/components/server/LockedServerBanner';
import MetricsCircles from '@/components/server/MetricsCircles';
import ServerInfoCards from '@/components/server/ServerInfoCards';
import LogViewerModal from '@/components/server/LogViewerModal';
import RestartDialog from '@/components/server/RestartDialog';
import AgentVersion from '@/components/server/AgentVersion';
import ProjectList from '@/components/server/ProjectList';
import ServiceDiscovery from '@/components/server/ServiceDiscovery';
import { useSocket } from '@/context/SocketContext';
import { showToast } from '@/lib/toast-utils';
import type { Server, ServerMetric } from '@/lib/api-types';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import ServerAvatar from '@/components/server/ServerAvatar';
import { StatusDot } from '@/components/ui/StatusDot';
import ServerSettings from '@/components/server/ServerSettings';
import ServerDatabasesTab from '@/components/server/ServerDatabasesTab';
import ServerMaintenanceTab from '@/components/server/ServerMaintenanceTab';
import { ServerRecoveryPanel } from '@/components/server/ServerRecoveryPanel';
import { useServerRecovery } from '@/hooks/useServerRecovery';

const getOsIcon = (os?: string): string => {
  if (!os) return 'logos:linux-tux';
  const o = os.toLowerCase();
  if (o.includes('ubuntu')) return 'logos:ubuntu';
  if (o.includes('debian')) return 'logos:debian';
  if (o.includes('centos')) return 'logos:centos-icon';
  if (o.includes('fedora')) return 'logos:fedora';
  if (o.includes('arch')) return 'logos:archlinux';
  if (o.includes('alpine')) return 'simple-icons:alpinelinux';
  if (o.includes('amazon') || o.includes('amzn')) return 'logos:aws';
  if (o.includes('rocky')) return 'simple-icons:rockylinux';
  if (o.includes('almalinux') || o.includes('alma')) return 'simple-icons:almalinux';
  if (o.includes('windows')) return 'logos:microsoft-windows-icon';
  return 'logos:linux-tux';
};

const statusConfig: Record<string, { label: string; dotClass: string; badgeClass: string }> = {
  connecting:   { label: 'Connecting',   dotClass: 'bg-amber-500',         badgeClass: 'text-amber-500 bg-amber-500/10 border-amber-500/20' },
  online:       { label: 'Healthy',      dotClass: 'bg-emerald-500',        badgeClass: 'text-emerald-500 bg-emerald-500/10 border-emerald-500/20' },
  offline:      { label: 'Offline',      dotClass: 'bg-muted-foreground',   badgeClass: 'text-muted-foreground bg-muted/50 border-border' },
  error:        { label: 'Error',        dotClass: 'bg-destructive',        badgeClass: 'text-destructive bg-destructive/10 border-destructive/20' },
  restarting:   { label: 'Restarting',   dotClass: 'bg-amber-500',          badgeClass: 'text-amber-500 bg-amber-500/10 border-amber-500/20' },
  unreachable:  { label: 'Unreachable',  dotClass: 'bg-amber-400',          badgeClass: 'text-amber-500 bg-amber-500/10 border-amber-500/20' },
};

// server.paygStatus is independent of server.status above - see the same
// helper in the servers list page. When set, it overrides StatusDot's
// tooltip label instead of the generic connectivity one.
function paygBadgeFor(paygStatus?: string | null): string | null {
  switch (paygStatus) {
    case 'pausing':
    case 'paused':
      return 'Paused, wallet empty';
    case 'resuming':
      return 'Resuming';
    case 'deprovisioning':
      return 'Being removed';
    default:
      return null;
  }
}

export default function ServerManagePage() {
  const params = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const defaultTab = searchParams?.get('tab') || 'overview';
  const { getServer, deleteServer } = useServers();
  const { user } = useAuth();
  const { socket } = useSocket();
  const [server, setServer] = useState<Server | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [maintenanceRefreshSignal, setMaintenanceRefreshSignal] = useState(0);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [showLogs, setShowLogs] = useState(false);
  const [showRestart, setShowRestart] = useState(false);
  const [showRecoverConfirm, setShowRecoverConfirm] = useState(false);
  const isMountedRef = useRef(true);
  const { starting: startingRecovery, startRecovery, fetchRecoveryStatus } = useServerRecovery();

  const serverId = Array.isArray(params?.id) ? params.id[0] : params?.id;

  const loadServer = async (showRefresh = false) => {
    if (!serverId || !isMountedRef.current) return;
    if (showRefresh) setIsRefreshing(true);
    setLoading(true);
    setError(null);
    const data = await getServer(serverId);
    if (!data) {
      setError('Server not found.');
      if (showRefresh) setIsRefreshing(false);
      setLoading(false);
      return;
    }
    setServer(data);
    if (showRefresh) {
      setTimeout(() => setIsRefreshing(false), 500);
    }
    setLoading(false);
  };

  useEffect(() => {
    isMountedRef.current = true;
    loadServer();
    return () => {
      isMountedRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId]);


  const watchdogTimerRef = useRef<NodeJS.Timeout | null>(null);
  
  const resetWatchdog = useCallback(() => {
    if (watchdogTimerRef.current) {
      clearTimeout(watchdogTimerRef.current);
    }
    
    // If agent doesn't send metrics for 10s, assume offline
    watchdogTimerRef.current = setTimeout(() => {
      setServer((prev) => {
        if (!prev || prev.status === 'offline') return prev;
        return { ...prev, status: 'offline' };
      });
    }, 10000); // 10 seconds timeout
  }, []);

  useEffect(() => {
    if (!socket || !serverId) return;
    const room = `server-${serverId}`;
    socket.emit('subscribe', room);

    // Initial watchdog start
    resetWatchdog();

    const handleMetricsUpdate = (newMetric: ServerMetric & { status: string; os?: string }) => {
      resetWatchdog();
      setServer((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          status: (newMetric.status || prev.status) as Server['status'],
          lastSeen: new Date().toISOString(),
          metrics: [newMetric],
          ...(newMetric.os && !prev.os ? { os: newMetric.os } : {}),
        };
      });
    };
    socket.on(`server-metrics-${serverId}`, handleMetricsUpdate);

    const handleServerUpdate = (updatedServer: Server) => {
      if (updatedServer.id === serverId) {
        setServer(updatedServer);
      }
    };

    socket.on('server:updated', handleServerUpdate);

    // Immediate offline signal if socket connection drops
    const handleDisconnect = () => {
      setServer((prev) => {
        if (!prev || prev.status === 'offline') return prev;
        return { ...prev, status: 'offline' };
      });
    };

    socket.on('disconnect', handleDisconnect);

    return () => {
      if (watchdogTimerRef.current) clearTimeout(watchdogTimerRef.current);
      socket.off(`server-metrics-${serverId}`, handleMetricsUpdate);
      socket.off('server:updated', handleServerUpdate);
      socket.off('disconnect', handleDisconnect);
    };
     
  }, [socket, serverId, resetWatchdog]);

  const requestDelete = () => setIsDeleteModalOpen(true);

  const confirmDelete = async () => {
    if (!serverId) return;
    const success = await deleteServer(serverId);
    if (success) router.push('/dashboard/servers');
  };

  const isRecoveryNonTerminal = (status?: string | null) =>
    !!status && status !== 'succeeded' && status !== 'failed';

  // Polls while a recovery is in flight, patching just the recovery fields
  // in place rather than re-fetching the whole server (matches the pattern
  // servers/page.tsx uses for VPS provisioning progress).
  useEffect(() => {
    if (!serverId || !isRecoveryNonTerminal(server?.recoveryStatus)) return;
    let cancelled = false;
    const poll = () =>
      fetchRecoveryStatus(serverId).then((status) => {
        if (cancelled) return;
        setServer((prev) => (prev ? { ...prev, ...status } as Server : prev));
        if (status.recoveryStatus === 'succeeded') {
          loadServer(true);
          const lastDetail = status.recoveryLog?.[status.recoveryLog.length - 1]?.detail || '';
          if (lastDetail.includes('already reachable')) {
            showToast.success('Nothing to fix', 'Your server was already reachable — no changes were made.');
          } else {
            showToast.success('Server access restored', 'Recovery finished successfully.');
          }
        }
      });
    poll();
    const interval = setInterval(poll, 4000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId, server?.recoveryStatus, fetchRecoveryStatus]);

  const confirmRecover = async () => {
    if (!serverId) return;
    setShowRecoverConfirm(false);
    const ok = await startRecovery(serverId);
    if (ok) {
      setServer((prev) => (prev ? { ...prev, recoveryStatus: 'triggering_rescue', recoveryError: null } : prev));
    } else {
      showToast.error('Error', 'Could not start recovery. Please try again.');
    }
  };

  if (loading && !server) {
    return (
      <div className="space-y-6">
        {/* Header */}
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-4">
            <Skeleton className="h-14 w-14 shrink-0 rounded-xl" />
            <div className="space-y-2">
              <div className="flex items-center gap-3">
                <Skeleton className="h-7 w-48" />
                <Skeleton className="h-5 w-16 rounded-full" />
              </div>
              <Skeleton className="h-4 w-36" />
            </div>
          </div>
          <Skeleton className="h-8 w-8 rounded-lg" />
        </div>
        {/* Tabs bar */}
        <div className="rounded-2xl border border-border bg-card p-1.5">
          <div className="flex items-center gap-1 rounded-xl bg-muted/50 p-1">
            {[76, 68, 80, 68].map((w, i) => (
              <Skeleton key={i} className="h-8 rounded-lg" style={{ width: w }} />
            ))}
          </div>
        </div>
        {/* Content */}
        <div className="grid gap-6 lg:grid-cols-2">
          <Skeleton className="h-64 rounded-xl" />
          <Skeleton className="h-64 rounded-xl" />
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="space-y-4">
        <p className="text-sm text-destructive">{error}</p>
        <Button asChild variant="outline">
          <Link href="/dashboard/servers">Back to servers</Link>
        </Button>
      </div>
    );
  }

  if (!server) return null;

  const statusConf = statusConfig[server.status] ?? statusConfig.offline;
  // While a recovery is running (or just failed), the page shows only the
  // recovery panel - the tabs/toolbar underneath would just be noise (and
  // most of that content can't do anything useful on a server mid-reboot).
  const isRecoveryActive = isRecoveryNonTerminal(server.recoveryStatus) || server.recoveryStatus === 'failed';

  return (
    <div className="flex h-full flex-col">
      {server.isLocked && (
        <div className="mb-4">
          <LockedServerBanner />
        </div>
      )}

      {/* ── Page Header ── */}
      <div className="mb-4 flex flex-shrink-0 items-start justify-between gap-3 sm:mb-6">
        <div className="flex min-w-0 flex-1 items-center gap-3 sm:gap-4">
          <ServerAvatar server={server} className="h-10 w-10 sm:h-14 sm:w-14 shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 sm:gap-3">
              <h1 className="truncate text-xl sm:text-2xl font-bold tracking-tight text-foreground">{server.name}</h1>
              <StatusDot
                status={server.status}
                label={paygBadgeFor(server.paygStatus) ?? statusConf.label}
                spinning={server.paygStatus === 'pausing' || server.paygStatus === 'resuming'}
                className="mt-1"
              />
            </div>
            <div className="mt-1 flex min-w-0 flex-col gap-1 text-xs text-muted-foreground sm:flex-row sm:items-center sm:gap-3 sm:text-sm">
              <span className="truncate font-mono">{server.ipAddress}</span>
              {server.os && (
                <>
                  <span className="hidden text-border sm:inline">·</span>
                  <span className="flex min-w-0 items-center gap-1">
                    <Icon icon={getOsIcon(server.os)} className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{server.os}</span>
                  </span>
                </>
              )}
              {(server as any).agentVersion && (
                <>
                  <span className="hidden text-border sm:inline">·</span>
                  <AgentVersion serverId={server.id} version={(server as any).agentVersion} onUpdated={() => loadServer(true)} />
                </>
              )}
            </div>
          </div>
        </div>

        {/* Icon-only Refresh */}
        <Button
          variant="ghost"
          size="icon"
          onClick={() => { loadServer(true); setMaintenanceRefreshSignal(n => n + 1); }}
          disabled={isRefreshing}
          className="mt-0 h-10 w-10 shrink-0 text-muted-foreground hover:text-foreground sm:mt-1 sm:h-8 sm:w-8"
          title="Refresh"
        >
          <RefreshCw className={`h-4 w-4 ${isRefreshing ? 'animate-spin' : ''}`} />
        </Button>
      </div>

      {isRecoveryActive && (
        <div className="mb-6">
          <ServerRecoveryPanel
            recoveryStatus={server.recoveryStatus ?? null}
            recoveryError={server.recoveryError}
            onRetry={() => setShowRecoverConfirm(true)}
            retrying={startingRecovery}
          />
        </div>
      )}

      {/* ── Combined Tabs + Actions Toolbar Row ── */}
      {!isRecoveryActive && (
      <Tabs defaultValue={defaultTab} className="flex min-h-0 flex-1 flex-col">
        <div className="mb-4 flex-shrink-0 rounded-2xl border border-border bg-card p-1.5 shadow-sm sm:mb-6">
          <div className="flex flex-col gap-2 xl:flex-row xl:items-center xl:justify-between">
            {/* Segmented tabs on the left */}
            <div className="w-full xl:w-auto">
              <TabsList className="grid h-auto w-full grid-cols-4 items-center gap-0.5 rounded-xl bg-muted/50 p-1 xl:inline-flex xl:w-max">
                {[
                  { value: 'overview',     label: 'Overview' },
                  { value: 'databases',    label: 'Databases' },
                  { value: 'projects',     label: 'Projects' },
                  { value: 'containers',   label: 'Discovery' },
                  { value: 'console',      label: 'Console' },
                  { value: 'maintenance',  label: 'Maintenance' },
                  { value: 'settings',     label: 'Settings' },
                  // The root console is for the owner and admins. Withheld, not disabled:
                  // a tab a member can see but never use reads as broken.
                ].filter((tab) => tab.value !== 'console' || (server as any).canOpenConsole !== false).map((tab) => (
                  <TabsTrigger
                    key={tab.value}
                    value={tab.value}
                    className="min-w-0 rounded-lg px-1.5 py-2 text-[11px] font-medium text-muted-foreground transition-all duration-150 hover:text-foreground data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-sm sm:px-3 sm:text-sm xl:px-4 xl:py-1.5"
                  >
                    {tab.label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </div>

            {/* Action buttons on the right */}
            <div className="grid w-full grid-cols-[44px_44px_1fr] items-center gap-1.5 sm:flex sm:w-auto">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="outline" size="icon" onClick={() => setShowLogs(true)} className="h-11 w-11 shrink-0 sm:h-9 sm:w-9">
                    <FileText className="h-4 w-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>View Logs</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="outline" size="icon" asChild className="h-11 w-11 shrink-0 sm:h-9 sm:w-9">
                    <Link href={`/dashboard/servers/${server.id}/files`}>
                      <FolderSearch className="h-4 w-4" />
                    </Link>
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Server Explorer</TooltipContent>
              </Tooltip>
              <Button
                size="sm"
                onClick={() => setShowRestart(true)}
                disabled={server.status !== 'online'}
                className="h-11 flex-1 shrink-0 bg-foreground text-background hover:bg-foreground/90 disabled:opacity-40 sm:h-9 sm:flex-none"
              >
                <RotateCw className="mr-1.5 h-4 w-4" />
                <span className="text-xs sm:text-sm">Restart</span>
              </Button>
            </div>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto pb-6 [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden">
          <TabsContent value="overview" className="mt-0 space-y-6">
            <div className="flex flex-col gap-4 sm:gap-6 md:flex-row md:items-start">
              {server.metrics && server.metrics.length > 0 ? (
                <div className="w-full md:w-[280px] flex-shrink-0">
                  <MetricsCircles
                    metrics={server.metrics}
                    cpuCores={server.cpuCores}
                    status={server.status}
                  />
                </div>
              ) : (
                <div className="glass-card flex md:w-[280px] flex-shrink-0 min-h-[300px] flex-col items-center justify-center p-6 text-muted-foreground">
                  <Icon icon="tabler:server-2" className="mb-3 h-8 w-8 opacity-30" />
                  <p className="text-sm">No metrics available yet</p>
                  <p className="mt-1 text-xs opacity-60">The agent is still warming up</p>
                </div>
              )}
              <div className="flex-1 min-w-0">
                <ServerInfoCards server={server} />
              </div>
            </div>
          </TabsContent>

          <TabsContent value="databases" className="mt-0">
            <ServerDatabasesTab serverId={serverId!} serverIp={server.ipAddress} serverOs={server.os} />
          </TabsContent>

          <TabsContent value="projects" className="mt-0 space-y-6">
            {serverId && <ProjectList serverId={serverId} />}
          </TabsContent>

          <TabsContent value="containers" className="mt-0 space-y-6">
            {serverId && <ServiceDiscovery serverId={serverId} />}
          </TabsContent>

          {(server as any).canOpenConsole !== false && (
          <TabsContent value="console" className="mt-0">
            {serverId && (
              <ServerConsole
                serverId={serverId}
                serverName={server.name}
                serverOnline={server.status === 'online'}
              />
            )}
          </TabsContent>
          )}

          <TabsContent value="maintenance" className="mt-0">
            {serverId && (
              <ServerMaintenanceTab
                serverId={serverId}
                serverStatus={server.status}
                refreshSignal={maintenanceRefreshSignal}
                canRecover={server.canRecover}
                recovering={isRecoveryNonTerminal(server.recoveryStatus)}
                onRecoverClick={() => setShowRecoverConfirm(true)}
              />
            )}
          </TabsContent>

          <TabsContent value="settings" className="mt-0 space-y-6">
            <ServerSettings
              server={server}
              onDelete={requestDelete}
            />
          </TabsContent>
        </div>
      </Tabs>
      )}

      {/* ── Modals ── */}
      {serverId && (
        <>
          <LogViewerModal open={showLogs} onClose={() => setShowLogs(false)} serverId={serverId} />
          <RestartDialog
            open={showRestart}
            onClose={() => setShowRestart(false)}
            serverId={serverId}
            onSuccess={() => {
              loadServer(true);
            }}
          />
        </>
      )}

      <ConfirmModal
        open={isDeleteModalOpen}
        onOpenChange={setIsDeleteModalOpen}
        variant="danger"
        title={server.isProvisioned ? 'Destroy Server' : 'Remove Server'}
        description={
          server.isProvisioned ? (
            <>
              This permanently destroys <strong>{server.name}</strong> — Symplax will deprovision the real VPS and cancel its billing. Everything on it (apps, databases, files) will be gone. This can&apos;t be undone.
            </>
          ) : (
            <>
              This removes <strong>{server.name}</strong> from Symplax — it uninstalls the Symplax agent, cleans up the apps Symplax deployed there, and deletes the server and its history from your dashboard. Your <strong>VPS keeps running</strong> at your provider; Symplax just stops managing it. This can&apos;t be undone.
            </>
          )
        }
        confirmText={server.isProvisioned ? 'Destroy Server' : 'Remove Server'}
        requireTyped={server.name}
        onConfirm={confirmDelete}
      />

      <ConfirmModal
        open={showRecoverConfirm}
        onOpenChange={setShowRecoverConfirm}
        variant="warning"
        title="Recover Access"
        description="Your server will restart twice and be offline for about 10 minutes. Continue?"
        confirmText="Start Recovery"
        onConfirm={confirmRecover}
      />
    </div>
  );
}
