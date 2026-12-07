'use client';

import { useEffect, useState, useMemo } from 'react';
import { Plus, Search, Cpu, HardDrive, Activity, ChevronLeft, ChevronRight, ChevronDown, RefreshCw } from 'lucide-react';
import MetricCard from '@/components/dashboard/MetricCard';
import { Buddy } from '@/components/mascot';
import Link from 'next/link';
import { Icon } from '@iconify/react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useServers } from '@/hooks/useServers';
import { useSocket } from '@/context/SocketContext';
import { useWorkspace } from '@/context/WorkspaceContext';
import { useBilling } from '@/hooks/useBilling';
import { useRouter } from 'next/navigation';
import AddServerSheet from '@/components/server/AddServerSheet';
import ConnectThisServer from '@/components/server/ConnectThisServer';
import ServerAvatar from '@/components/server/ServerAvatar';
import { StatusDot } from '@/components/ui/StatusDot';
import type { Server, ServerMetric } from '@/lib/api-types';
import { useSearchParams } from 'next/navigation';
import { usePlanGate } from '@/hooks/usePlanGate';
import { UpgradeModal } from '@/components/ui/UpgradeModal';
import { useInstance } from '@/hooks/useInstance';
import { useServerPurchases } from '@/cloud';

const statusConfig: Record<
  string,
  { label: string; color: string; dotClass: string; bgClass: string }
> = {
  connecting: {
    label: 'Connecting',
    color: 'text-warning',
    dotClass: 'bg-warning',
    bgClass: 'bg-warning/10',
  },
  online: {
    label: 'Healthy',
    color: 'text-success',
    dotClass: 'bg-success',
    bgClass: 'bg-success/10',
  },
  offline: {
    label: 'Offline',
    color: 'text-muted-foreground',
    dotClass: 'bg-muted-foreground',
    bgClass: 'bg-muted-foreground/10',
  },
  error: {
    label: 'Error',
    color: 'text-destructive',
    dotClass: 'bg-destructive',
    bgClass: 'bg-destructive/10',
  },
  restarting: {
    label: 'Restarting',
    color: 'text-amber-500',
    dotClass: 'bg-amber-500',
    bgClass: 'bg-amber-500/10',
  },
  unreachable: {
    label: 'Unreachable',
    color: 'text-amber-500',
    dotClass: 'bg-amber-400',
    bgClass: 'bg-amber-500/10',
  },
};

// server.paygStatus is independent of server.status above - a PAYG server
// paused for non-payment still reports whatever connectivity status the
// agent last saw (often still 'online' right up until the shutdown actually
// lands), so when it's set it overrides StatusDot's tooltip label instead of
// the generic connectivity one.
const paygBadgeFor = (paygStatus?: string | null): string | null => {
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
};

const getServerSubtitle = (server: Server): string => {
  if (server.lastSeen) {
    const lastSeen = new Date(server.lastSeen);
    const now = new Date();
    const diffMs = now.getTime() - lastSeen.getTime();
    const diffSecs = Math.floor(diffMs / 1000);
    if (diffSecs < 60) return 'Just now';
    const diffMins = Math.floor(diffSecs / 60);
    if (diffMins < 60) return `${diffMins}m ago`;
    const diffHours = Math.floor(diffMins / 60);
    if (diffHours < 24) return `${diffHours}h ago`;
    const diffDays = Math.floor(diffHours / 24);
    return `${diffDays}d ago`;
  }
  return 'Offline';
};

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

export default function ServersPage() {
  const { activeTeamId, canManageServers } = useWorkspace();
  const { getServers, loading, error } = useServers(activeTeamId);
  const { socket } = useSocket();
  const [servers, setServers] = useState<Server[]>([]);
  const [hasFetched, setHasFetched] = useState(false);
  const [view, setView] = useState<'list' | 'grid'>('list');
  const [search, setSearch] = useState('');
  const [isAddOpen, setIsAddOpen] = useState(false);
  const router = useRouter();
  const { limitData, clearLimit, openLimit } = usePlanGate();
  const { usage } = useBilling();
  const instance = useInstance();
  const searchParams = useSearchParams();
  // Servers bought through Symplax; does nothing where there are none to buy.
  const purchases = useServerPurchases({ reload: () => loadServers() });
  useEffect(() => {
    if (searchParams.get('add') === 'true') {
      setIsAddOpen(true);
    }
  }, [searchParams]);

  const loadServers = async () => {
    const data = await getServers();
    setServers(data);
  };

  useEffect(() => {
    setHasFetched(false);
    setServers([]);
    loadServers().finally(() => setHasFetched(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTeamId]);

  // Memoize the status string to avoid creating new reference on every render
  const statusString = useMemo(() => {
    return servers.map((s) => s.status).join(',');
  }, [servers]);

  // Smart polling removed in favor of real-time socket events. Only gated on
  // `socket` - gating on servers.length === 0 too meant a user's very first
  // server (BYO or VPS) never registered the server:created listener at all,
  // since it only ran once you already had a server to iterate over.
  useEffect(() => {
    if (!socket) return;

    const listeners = new Map<string, (data: any) => void>();

    // We subscribe to all servers we loaded
    servers.forEach((server) => {
      socket.emit('subscribe', `server-${server.id}`);

      const listener = (newMetric: ServerMetric & { status: string; os?: string }) => {
        setServers((prev) =>
          prev.map((s) => {
            if (s.id === server.id) {
              return {
                ...s,
                status: (newMetric.status || s.status) as Server['status'],
                lastSeen: new Date().toISOString(),
                metrics: [newMetric],
                ...(newMetric.os && !s.os ? { os: newMetric.os } : {}),
              };
            }
            return s;
          })
        );
      };

      listeners.set(server.id, listener);
      socket.on(`server-metrics-${server.id}`, listener);
    });

    const handleServerCreated = (newServer: Server) => {
      setServers((prev) => {
        if (prev.find((s) => s.id === newServer.id)) return prev;
        return [newServer, ...prev];
      });
      // This push arrives the moment agent install *starts* - the 4s status
      // poll below is what's supposed to catch it and hide it via
      // provisioningServerId, but that poll only ticks every 4s, so there was
      // up to a 4s window where the new row was in `servers` with nothing yet
      // filtering it out - it would flash into the list, then vanish once the
      // next poll caught up. Setting it here closes that window to ~0.
      // Harmless when nothing is provisioning: the list only hides it while a
      // purchase is in flight.
      purchases.noteNewServer(newServer.id);
    };

    const handleServerUpdated = (updatedServer: Server) => {
      setServers((prev) =>
        prev.map((s) => (s.id === updatedServer.id ? { ...s, ...updatedServer } : s))
      );
    };

    const handleServerDeleted = (serverId: string) => {
      setServers((prev) => prev.filter((s) => s.id !== serverId));
    };

    socket.on('server:created', handleServerCreated);
    socket.on('server:updated', handleServerUpdated);
    socket.on('server:deleted', handleServerDeleted);

    return () => {
      servers.forEach((server) => {
        const listener = listeners.get(server.id);
        if (listener) {
          socket.off(`server-metrics-${server.id}`, listener);
        }
      });
      socket.off('server:created', handleServerCreated);
      socket.off('server:updated', handleServerUpdated);
      socket.off('server:deleted', handleServerDeleted);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [socket, servers.length]); // Only re-run if the NUMBER of servers changes

  // Hides the server row that belongs to an in-flight VPS purchase - it
  // exists in the DB (and arrives via the server:created socket event) as
  // soon as agent install starts, well before setup actually finishes. The
  // storyboard panel below is the only thing that should represent it until
  // provisioningStatus reaches a terminal state.
  const visibleServers = purchases.hiddenServerId
    ? servers.filter((s) => s.id !== purchases.hiddenServerId)
    : servers;

  const filteredServers = visibleServers.filter(
    (s) => s.name.toLowerCase().includes(search.toLowerCase()) || s.ipAddress.includes(search)
  );

  const SERVERS_PER_PAGE = 10;
  const [currentPage, setCurrentPage] = useState(1);
  const totalPages = Math.ceil(filteredServers.length / SERVERS_PER_PAGE);
  const paginatedServers = useMemo(() => {
    const start = (currentPage - 1) * SERVERS_PER_PAGE;
    return filteredServers.slice(start, start + SERVERS_PER_PAGE);
  }, [filteredServers, currentPage]);

  useEffect(() => { setCurrentPage(1); }, [search]);

  // Real metrics
  const totalServers = visibleServers.length;
  const totalActive = visibleServers.filter((s) => s.status === 'online').length;
  const totalOffline = visibleServers.filter((s) => s.status === 'offline').length;
  const totalErrors = visibleServers.filter((s) => s.status === 'error').length;
  const latestMetrics = visibleServers
    .map((s) => (s.metrics && s.metrics.length > 0 ? s.metrics[0] : null))
    .filter(Boolean) as ServerMetric[];
  const avgCpu = latestMetrics.length
    ? Math.round(latestMetrics.reduce((sum, m) => sum + m.cpuUsage, 0) / latestMetrics.length)
    : null;
  const avgRam = latestMetrics.length
    ? Math.round(latestMetrics.reduce((sum, m) => sum + m.memoryUsage, 0) / latestMetrics.length)
    : null;
  const avgDisk = latestMetrics.length
    ? Math.round(latestMetrics.reduce((sum, m) => sum + m.diskUsage, 0) / latestMetrics.length)
    : null;

  return (
    <>
      <div className="space-y-5 sm:space-y-6">
        {/* Page Header */}
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold tracking-tight text-foreground">Servers</h1>
          </div>
          <Button
            variant="outline"
            size="icon"
            className="h-10 w-10 shrink-0 rounded-xl sm:h-9 sm:w-9"
            onClick={() => getServers()}
            disabled={loading}
            title="Refresh"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>

        {/* Mobile metrics summary */}
        <div className="grid grid-cols-2 overflow-hidden rounded-[1.75rem] border border-border bg-card sm:hidden">
          <div className="relative min-h-32 overflow-hidden border-b border-r border-border p-4">
            <Icon
              icon="tabler:server-2"
              className="pointer-events-none absolute -bottom-5 -right-4 h-24 w-24 text-foreground opacity-[0.045]"
            />
            <div className="relative flex h-full flex-col justify-between gap-4">
              <div className="flex items-start justify-between gap-2">
                <span className="text-sm text-muted-foreground">Servers</span>
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
                  <Icon icon="tabler:server-2" className="h-5 w-5" />
                </span>
              </div>
              {!hasFetched && servers.length === 0 ? (
                <Skeleton className="h-9 w-14" />
              ) : (
                <span className="text-3xl font-bold tracking-tight text-foreground">{totalServers}</span>
              )}
            </div>
          </div>

          <div className="relative min-h-32 overflow-hidden border-b border-border p-4">
            <Cpu className="pointer-events-none absolute -bottom-5 -right-4 h-24 w-24 text-foreground opacity-[0.045]" />
            <div className="relative flex h-full flex-col justify-between gap-4">
              <div className="flex items-start justify-between gap-2">
                <span className="text-sm text-muted-foreground">Avg CPU</span>
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
                  <Cpu className="h-5 w-5" />
                </span>
              </div>
              {!hasFetched && servers.length === 0 ? (
                <Skeleton className="h-9 w-20" />
              ) : (
                <span className="text-3xl font-bold tracking-tight text-foreground">{avgCpu !== null ? `${avgCpu}%` : '0%'}</span>
              )}
            </div>
          </div>

          <div className="relative min-h-32 overflow-hidden border-r border-border p-4">
            <Activity className="pointer-events-none absolute -bottom-5 -right-4 h-24 w-24 text-foreground opacity-[0.045]" />
            <div className="relative flex h-full flex-col justify-between gap-4">
              <div className="flex items-start justify-between gap-2">
                <span className="text-sm text-muted-foreground">Avg RAM</span>
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
                  <Activity className="h-5 w-5" />
                </span>
              </div>
              {!hasFetched && servers.length === 0 ? (
                <Skeleton className="h-9 w-20" />
              ) : (
                <span className="text-3xl font-bold tracking-tight text-foreground">{avgRam !== null ? `${avgRam}%` : '0%'}</span>
              )}
            </div>
          </div>

          <div className="relative min-h-32 overflow-hidden p-4">
            <HardDrive className="pointer-events-none absolute -bottom-5 -right-4 h-24 w-24 text-foreground opacity-[0.045]" />
            <div className="relative flex h-full flex-col justify-between gap-4">
              <div className="flex items-start justify-between gap-2">
                <span className="text-sm text-muted-foreground">Avg Disk</span>
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
                  <HardDrive className="h-5 w-5" />
                </span>
              </div>
              {!hasFetched && servers.length === 0 ? (
                <Skeleton className="h-9 w-20" />
              ) : (
                <span className="text-3xl font-bold tracking-tight text-foreground">{avgDisk !== null ? `${avgDisk}%` : '0%'}</span>
              )}
            </div>
          </div>
        </div>

        {/* Desktop metrics cards */}
        <div className="hidden gap-4 sm:grid sm:grid-cols-2 lg:grid-cols-4">
          <div
            className="duration-500 animate-in fade-in slide-in-from-left-4 fill-mode-both"
            style={{ animationDelay: '50ms' }}
          >
            <MetricCard label="TOTAL SERVERS" value={totalServers} icon="tabler:server-2" loading={!hasFetched && servers.length === 0} />
          </div>

          <div
            className="duration-500 animate-in fade-in slide-in-from-left-4 fill-mode-both"
            style={{ animationDelay: '100ms' }}
          >
            <MetricCard label="AVG CPU" value={avgCpu !== null ? `${avgCpu}%` : '0%'} icon={Cpu} loading={!hasFetched && servers.length === 0} />
          </div>

          <div
            className="duration-500 animate-in fade-in slide-in-from-left-4 fill-mode-both"
            style={{ animationDelay: '150ms' }}
          >
            <MetricCard
              label="AVG RAM"
              value={avgRam !== null ? `${avgRam}%` : '0%'}
              icon={Activity}
              loading={!hasFetched && servers.length === 0}
            />
          </div>

          <div
            className="duration-500 animate-in fade-in slide-in-from-left-4 fill-mode-both"
            style={{ animationDelay: '200ms' }}
          >
            <MetricCard
              label="AVG DISK"
              value={avgDisk !== null ? `${avgDisk}%` : '0%'}
              icon={HardDrive}
              loading={!hasFetched && servers.length === 0}
            />
          </div>
        </div>

        {/* Controls Bar */}
        <div className="flex flex-wrap items-center gap-3 lg:flex-nowrap">
          {/* Left: view toggle */}
          <div className="order-2 flex w-fit items-center gap-1 rounded-xl border border-border bg-muted/30 p-1 lg:order-1">
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setView('list')}
              title="List view"
              className={`h-9 w-9 rounded-lg transition-all sm:h-8 sm:w-8 ${view === 'list' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
            >
              <Icon icon="tabler:layout-list" className="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setView('grid')}
              title="Grid view"
              className={`h-9 w-9 rounded-lg transition-all sm:h-8 sm:w-8 ${view === 'grid' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
            >
              <Icon icon="tabler:layout-grid" className="h-4 w-4" />
            </Button>
          </div>

          {/* Center: search */}
          <div className="order-1 flex w-full items-center justify-center lg:order-2 lg:flex-1">
            <div className="relative w-full lg:max-w-md">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder="Search servers..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="h-11 pl-10 sm:h-9"
              />
            </div>
          </div>

          {/* Right: add button */}
          <div className="order-3 ml-auto flex shrink-0 items-center gap-2 lg:justify-end">
            {canManageServers && (instance.billing ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button className="h-11 gap-1.5 rounded-xl px-4 shadow-sm sm:h-9">
                    <Plus className="h-4 w-4" /> New Server
                    <ChevronDown className="h-3.5 w-3.5 opacity-70" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-64">
                  {/* Buying servers is the hosted product's; a self-hosted install connects its own. */}
                  {instance.billing && (
                    <DropdownMenuItem className="cursor-pointer flex-col items-start gap-0.5 py-2.5" onSelect={() => purchases.buy()}>
                      <span className="text-sm font-medium">Buy a VPS</span>
                      <span className="text-xs text-muted-foreground">Launch a new cloud server</span>
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem className="cursor-pointer flex-col items-start gap-0.5 py-2.5" onSelect={() => setIsAddOpen(true)}>
                    <span className="text-sm font-medium">Connect existing server</span>
                    <span className="text-xs text-muted-foreground">Use a server you already own</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              // Self-hosted has one way to add a server, so a menu of one choice is just a button.
              <Button className="h-11 gap-1.5 rounded-xl px-4 shadow-sm sm:h-9" onClick={() => setIsAddOpen(true)}>
                <Plus className="h-4 w-4" /> Add server
              </Button>
            ))}
          </div>
        </div>

        <ConnectThisServer />

        {error && (
          <div className="rounded-lg border border-destructive/50 bg-destructive/10 p-4">
            <p className="text-sm text-destructive">{error}</p>
          </div>
        )}

        {/* Servers List View */}
        {!hasFetched && servers.length === 0 && view === 'list' && (
          <div className="space-y-3">
            {[...Array(3)].map((_, idx) => (
              <div key={idx} className="flex flex-col items-center gap-4 rounded-xl border border-border bg-card p-4 shadow-sm lg:flex-row lg:gap-6">
                <Skeleton className="h-14 w-14 shrink-0 rounded-2xl" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-4 w-36" />
                  <Skeleton className="h-3 w-24" />
                </div>
                <div className="hidden w-48 space-y-2 lg:block">
                  <Skeleton className="h-3 w-full" />
                  <Skeleton className="h-1 w-full" />
                  <Skeleton className="h-3 w-full" />
                  <Skeleton className="h-1 w-full" />
                </div>
                <div className="flex gap-2">
                  <Skeleton className="h-9 w-20 rounded-xl" />
                  <Skeleton className="h-9 w-9 rounded-xl" />
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Renders whenever there's anything to show, deliberately NOT gated on
            `loading`. Paired with the skeleton block above (which requires
            servers.length === 0), these two conditions are exhaustive, so the
            list area can never end up rendering nothing at all. The previous
            `!loading && hasFetched` gate left a real hole: during any
            background refetch (`loading` true) - or while `hasFetched` was
            still false but socket events had already populated `servers` -
            neither block matched and the whole list vanished, even though the
            stat cards above kept showing the real count because they read
            `visibleServers` directly. A refresh should never blank data the
            page already has; the refresh button's own spinner is the
            in-flight indicator. */}
        {(hasFetched || servers.length > 0) && view === 'list' && (
          <div className="space-y-3">
            {paginatedServers.map((server) => {
              const cfg = statusConfig[server.status] ?? statusConfig.offline;
              const hasMetrics = server.metrics && server.metrics.length > 0 && server.status !== 'offline' && server.status !== 'restarting';
              const m = hasMetrics ? server.metrics![0] : null;
              return (
                <div
                  key={server.id}
                  className="group relative flex flex-col gap-4 rounded-xl border border-border bg-card p-4 shadow-sm transition-all hover:border-primary/30 hover:bg-card hover:shadow-md lg:flex-row lg:items-center lg:gap-6"
                >
                  <div className="flex w-full items-center gap-3 sm:gap-4 lg:w-auto lg:flex-1">
                    {/* Avatar */}
                    <ServerAvatar server={server} className="h-12 w-12 sm:h-14 sm:w-14 shrink-0 rounded-2xl" />

                    {/* Info */}
                    <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-3">
                      <h3 className="truncate font-bold uppercase tracking-tight text-foreground transition-colors group-hover:text-primary">
                        {server.name}
                      </h3>
                      <StatusDot
                        status={server.status}
                        label={paygBadgeFor(server.paygStatus) ?? cfg.label}
                        spinning={server.paygStatus === 'pausing' || server.paygStatus === 'resuming'}
                      />
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground/60">
                      <div className="flex items-center gap-1.5 font-medium">
                        <Icon icon="tabler:server-2" className="h-3 w-3" />
                        <span className="font-mono">{server.ipAddress}</span>
                      </div>
                      {server.os && (
                        <div className="flex items-center gap-1.5">
                          <Icon icon={getOsIcon(server.os)} className="h-3 w-3 shrink-0" />
                          <span>{server.os}</span>
                        </div>
                      )}
                    </div>
                    </div>
                  </div>

                  {/* Metrics */}
                  <div className="hidden items-center gap-8 border-l border-border/50 px-6 lg:flex">
                    {server.status === 'connecting' ? (
                      <div className="flex items-center gap-8">
                        {['CPU', 'RAM', 'Disk'].map((label) => (
                          <div key={label} className="flex w-24 flex-col gap-1.5">
                            <div className="flex justify-between">
                              <span className="text-[9px] font-bold uppercase tracking-tighter text-muted-foreground/60">{label}</span>
                              <Skeleton className="h-2 w-6" />
                            </div>
                            <Skeleton className="h-1 w-full" />
                          </div>
                        ))}
                      </div>
                    ) : m ? (
                      <>
                        <div className="flex w-24 flex-col gap-1.5">
                          <div className="flex justify-between text-[9px] font-bold uppercase tracking-tighter text-muted-foreground/60">
                            <span>CPU</span>
                            <span className="text-foreground/80">{Math.round(m.cpuUsage)}%</span>
                          </div>
                          <Progress value={Math.round(m.cpuUsage)} className="h-1 bg-muted/40" indicatorClassName="bg-primary/80" />
                        </div>
                        <div className="flex w-24 flex-col gap-1.5">
                          <div className="flex justify-between text-[9px] font-bold uppercase tracking-tighter text-muted-foreground/60">
                            <span>RAM</span>
                            <span className="text-foreground/80">{Math.round(m.memoryUsage)}%</span>
                          </div>
                          <Progress value={Math.round(m.memoryUsage)} className="h-1 bg-muted/40" indicatorClassName="bg-indigo-500/80" />
                        </div>
                        <div className="flex w-24 flex-col gap-1.5">
                          <div className="flex justify-between text-[9px] font-bold uppercase tracking-tighter text-muted-foreground/60">
                            <span>Disk</span>
                            <span className="text-foreground/80">{Math.round(m.diskUsage)}%</span>
                          </div>
                          <Progress value={Math.round(m.diskUsage)} className="h-1 bg-muted/40" indicatorClassName="bg-emerald-500/80" />
                        </div>
                      </>
                    ) : (
                      <div className="flex items-center gap-6 text-[10px] uppercase tracking-wider text-muted-foreground/50">
                        <span>{server.cpuCores ? `${server.cpuCores} cores` : '—'}</span>
                        <span>{server.memoryMb ? `${server.memoryMb}MB` : '—'}</span>
                        <span>{server.diskGb ? `${server.diskGb}GB` : '—'}</span>
                      </div>
                    )}
                  </div>

                  {/* Actions */}
                  <div className="flex w-full items-center gap-2 pt-2 sm:pt-0 lg:w-auto">
                    <Button
                      variant="outline"
                      className="h-10 w-full lg:h-9 lg:w-auto px-4 text-[11px] lg:text-[10px] rounded-xl border-border bg-transparent font-bold uppercase tracking-widest text-muted-foreground hover:bg-muted hover:text-foreground shadow-sm"
                      asChild
                    >
                      <Link href={`/dashboard/servers/${server.id}`}>Manage</Link>
                    </Button>
                  </div>
                </div>
              );
            })}

            {purchases.inFlight && (
              <div className="flex min-h-[55vh] items-center justify-center">{purchases.panel}</div>
            )}

            {!purchases.inFlight && purchases.failed && (
              <div className="flex min-h-[55vh] items-center justify-center">{purchases.failedBanner}</div>
            )}

            {filteredServers.length === 0 && !purchases.inFlight && !purchases.failed && (
              <div className="flex flex-col items-center justify-center py-12 text-center">
                <Buddy pose="server" size={130} className="-mb-3" />
                <p className="mx-auto max-w-sm text-sm text-muted-foreground">
                  {search
                    ? `No servers match "${search}"`
                    : 'Connect your first VPS to start managing deployments.'}
                </p>
              </div>
            )}
          </div>
        )}

        {/* Servers Grid View */}
        {!hasFetched && servers.length === 0 && view === 'grid' && (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[...Array(6)].map((_, idx) => (
              <div key={idx} className="relative flex flex-col overflow-hidden rounded-2xl border border-border bg-card p-5 shadow-sm">
                <div className="mb-4 flex items-start justify-between">
                  <Skeleton className="h-12 w-12 rounded-xl" />
                  <Skeleton className="h-6 w-20 rounded-lg" />
                </div>
                <div className="mb-4 space-y-2">
                  <Skeleton className="h-5 w-36" />
                  <Skeleton className="h-3 w-28" />
                  <Skeleton className="h-3 w-24" />
                </div>
                <Skeleton className="mb-4 h-9 w-full rounded-xl" />
                <Skeleton className="h-9 w-full rounded-xl" />
              </div>
            ))}
          </div>
        )}

        {/* Same exhaustive pairing as the list view above - see that comment. */}
        {(hasFetched || servers.length > 0) && view === 'grid' && (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {filteredServers.map((server) => {
              const cfg = statusConfig[server.status] ?? statusConfig.offline;
              const hasMetrics = server.metrics && server.metrics.length > 0 && server.status !== 'offline' && server.status !== 'restarting';
              const m = hasMetrics ? server.metrics![0] : null;
              return (
                <div
                  key={server.id}
                  className="group relative flex flex-col overflow-hidden rounded-2xl border border-border bg-card p-5 shadow-sm transition-all hover:border-primary/40 hover:bg-card hover:shadow-md"
                >

                  {/* Header: avatar + status badge */}
                  <div className="relative z-10 mb-4 flex items-start justify-between">
                    <ServerAvatar server={server} className="h-12 w-12 flex-shrink-0 rounded-xl" />
                    <div className="flex flex-col items-end gap-1">
                      <StatusDot
                        status={server.status}
                        label={paygBadgeFor(server.paygStatus) ?? cfg.label}
                        spinning={server.paygStatus === 'pausing' || server.paygStatus === 'resuming'}
                      />
                    </div>
                  </div>

                  {/* Name + meta */}
                  <div className="relative z-10 mb-4 flex-1">
                    <h3 className="mb-2 truncate text-base font-bold tracking-tight text-foreground transition-colors group-hover:text-primary">
                      {server.name}
                    </h3>
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-2 text-xs text-muted-foreground">
                        <Icon icon={getOsIcon(server.os)} className="h-3 w-3 shrink-0 opacity-60" />
                        <span className="truncate">{server.os || 'OS pending'}</span>
                      </div>
                      <div className="flex items-center gap-2 text-xs text-muted-foreground">
                        <Icon icon="tabler:server-2" className="h-3 w-3 shrink-0 opacity-50" />
                        <span className="font-mono truncate">{server.ipAddress}</span>
                      </div>
                    </div>
                  </div>

                  {/* Compact metrics row */}
                  <div className="relative z-10 mb-4 flex items-center gap-3 rounded-xl border border-border/30 bg-muted/20 px-3 py-2">
                    {server.status === 'connecting' ? (
                      <>
                        <div className="flex min-w-0 flex-1 items-center gap-1.5">
                          <Cpu className="h-3 w-3 shrink-0 text-primary/30" />
                          <Skeleton className="h-3 w-8" />
                          <span className="text-[10px] uppercase tracking-wider text-muted-foreground/40">cpu</span>
                        </div>
                        <div className="h-3 w-px bg-border/50" />
                        <div className="flex min-w-0 flex-1 items-center gap-1.5">
                          <HardDrive className="h-3 w-3 shrink-0 text-indigo-400/30" />
                          <Skeleton className="h-3 w-8" />
                          <span className="text-[10px] uppercase tracking-wider text-muted-foreground/40">ram</span>
                        </div>
                        <div className="h-3 w-px bg-border/50" />
                        <div className="flex min-w-0 flex-1 items-center gap-1.5">
                          <Activity className="h-3 w-3 shrink-0 text-emerald-400/30" />
                          <Skeleton className="h-3 w-8" />
                          <span className="text-[10px] uppercase tracking-wider text-muted-foreground/40">disk</span>
                        </div>
                      </>
                    ) : m ? (
                      <>
                        <div className="flex min-w-0 flex-1 items-center gap-1.5">
                          <Cpu className="h-3 w-3 shrink-0 text-primary/60" />
                          <span className="font-mono text-[11px] text-muted-foreground">{Math.round(m.cpuUsage)}%</span>
                          <span className="text-[10px] uppercase tracking-wider text-muted-foreground/40">cpu</span>
                        </div>
                        <div className="h-3 w-px bg-border/50" />
                        <div className="flex min-w-0 flex-1 items-center gap-1.5">
                          <HardDrive className="h-3 w-3 shrink-0 text-indigo-400/60" />
                          <span className="font-mono text-[11px] text-muted-foreground">{Math.round(m.memoryUsage)}%</span>
                          <span className="text-[10px] uppercase tracking-wider text-muted-foreground/40">ram</span>
                        </div>
                        <div className="h-3 w-px bg-border/50" />
                        <div className="flex min-w-0 flex-1 items-center gap-1.5">
                          <Activity className="h-3 w-3 shrink-0 text-emerald-400/60" />
                          <span className="font-mono text-[11px] text-muted-foreground">{Math.round(m.diskUsage)}%</span>
                          <span className="text-[10px] uppercase tracking-wider text-muted-foreground/40">disk</span>
                        </div>
                      </>
                    ) : (
                      <div className="flex w-full items-center justify-center gap-2 py-0.5 text-[10px] uppercase tracking-wider text-muted-foreground/60">
                        <span>CPU {server.cpuCores ? `${server.cpuCores}c` : '—'}</span>
                        <span className="h-3 w-px bg-border/50" />
                        <span>RAM {server.memoryMb ? `${server.memoryMb}MB` : '—'}</span>
                        <span className="h-3 w-px bg-border/50" />
                        <span>Disk {server.diskGb ? `${server.diskGb}GB` : '—'}</span>
                      </div>
                    )}
                  </div>

                  {/* Actions */}
                  <div className="relative z-10">
                    <Button
                      variant="outline"
                      className="h-9 w-full rounded-xl bg-transparent text-[11px] font-bold uppercase tracking-widest hover:bg-muted"
                      asChild
                    >
                      <Link href={`/dashboard/servers/${server.id}`}>Manage</Link>
                    </Button>
                  </div>
                </div>
              );
            })}

            {purchases.inFlight && (
              <div className="col-span-full flex min-h-[55vh] items-center justify-center">{purchases.panel}</div>
            )}

            {!purchases.inFlight && purchases.failed && (
              <div className="col-span-full flex min-h-[55vh] items-center justify-center">{purchases.failedBanner}</div>
            )}

            {filteredServers.length === 0 && !purchases.inFlight && !purchases.failed && (
              <div className="col-span-full flex flex-col items-center justify-center rounded-2xl py-16 text-center">
                <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-muted/30">
                  <Icon icon="tabler:server-2" className="h-6 w-6 text-muted-foreground" />
                </div>
                <div className="space-y-1">
                  <h3 className="text-lg font-semibold text-foreground">No servers found</h3>
                  <p className="mx-auto max-w-sm text-sm text-muted-foreground">
                    {search
                      ? `No servers match "${search}"`
                      : 'Connect your first VPS to start managing deployments.'}
                  </p>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ── Pagination ── */}
        {totalPages > 1 && (
          <div className="mt-12 flex flex-col sm:flex-row items-center justify-between gap-4 border-t border-border pt-8 pb-4">
            <div className="flex flex-col gap-1">
              <p className="text-sm font-medium text-foreground">
                Showing <span className="text-primary">{(currentPage - 1) * SERVERS_PER_PAGE + 1}</span> to{' '}
                <span className="text-primary">{Math.min(currentPage * SERVERS_PER_PAGE, filteredServers.length)}</span>{' '}
                of <span className="text-primary">{filteredServers.length}</span> servers
              </p>
              <div className="flex h-1 w-32 overflow-hidden rounded-full bg-muted">
                <div className="h-full bg-primary transition-all duration-500" style={{ width: `${(currentPage / totalPages) * 100}%` }} />
              </div>
            </div>
            <div className="flex items-center gap-3">
              <Button
                variant="outline" size="sm"
                onClick={() => { setCurrentPage((p) => Math.max(1, p - 1)); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
                disabled={currentPage === 1}
                className="h-10 px-5 gap-2 rounded-xl border-border bg-card hover:bg-muted/50 transition-colors shadow-sm"
              >
                <ChevronLeft className="h-4 w-4" /> Previous
              </Button>
              <div className="flex items-center gap-1">
                {[...Array(totalPages)].map((_, i) => {
                  const page = i + 1;
                  if (page === 1 || page === totalPages || (page >= currentPage - 1 && page <= currentPage + 1)) {
                    return (
                      <Button key={page} variant={currentPage === page ? 'default' : 'ghost'} size="icon"
                        onClick={() => { setCurrentPage(page); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
                        className={`h-10 w-10 rounded-xl text-xs font-bold transition-all ${currentPage === page ? 'shadow-lg shadow-primary/20 scale-105' : 'text-muted-foreground hover:bg-muted'}`}
                      >{page}</Button>
                    );
                  } else if ((page === 2 && currentPage > 3) || (page === totalPages - 1 && currentPage < totalPages - 2)) {
                    return <span key={page} className="px-2 text-muted-foreground/50">...</span>;
                  }
                  return null;
                })}
              </div>
              <Button
                variant="outline" size="sm"
                onClick={() => { setCurrentPage((p) => Math.min(totalPages, p + 1)); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
                disabled={currentPage === totalPages}
                className="h-10 px-5 gap-2 rounded-xl border-border bg-card hover:bg-muted/50 transition-colors shadow-sm"
              >
                Next <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          </div>
        )}
      </div>
      <AddServerSheet
        open={isAddOpen}
        onOpenChange={setIsAddOpen}
        onSuccess={loadServers}
        onPlanLimit={openLimit}
        teamId={activeTeamId}
      />
      <UpgradeModal data={limitData} onClose={clearLimit} />
    </>
  );
}
