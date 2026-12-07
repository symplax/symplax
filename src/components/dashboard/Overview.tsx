'use client';

import { useEffect, useState, useMemo, useCallback, useRef } from 'react';
import { useAuth } from '@/context/AuthContext';
import {
  Server as ServerIcon,
  Zap,
  Activity,
  FolderOpen,
} from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import MetricCard from './MetricCard';
import { GracePeriodBanner, LowBalanceBanner } from '@/cloud';
import { useInstance } from '@/hooks/useInstance';
import { Buddy } from '@/components/mascot';
import { useServers } from '@/hooks/useServers';
import { useSocket } from '@/context/SocketContext';
import { useWorkspace } from '@/context/WorkspaceContext';
import AddServerSheet from '@/components/server/AddServerSheet';
import ServerAvatar from '@/components/server/ServerAvatar';
import type { Server, ServerMetric } from '@/lib/api-types';
import { apiCall } from '@/lib/api';
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from 'recharts';

export default function Overview() {
  const router = useRouter();
  const instance = useInstance();
  const { user } = useAuth();
  const { activeTeamId, canManageServers } = useWorkspace();
  const { getServers, getMetrics, getMetricsBatch } = useServers(activeTeamId);
  const { socket } = useSocket();
  const [servers, setServers] = useState<Server[]>([]);
  const [projects, setProjects] = useState<unknown[]>([]);
  const [loadingData, setLoadingData] = useState(true);
  const [chartPeriod, setChartPeriod] = useState<'1H' | '24H' | '7D'>('24H');
  const [allMetrics, setAllMetrics] = useState<ServerMetric[]>([]);
  const [metricsLoading, setMetricsLoading] = useState(true);
  const [isAddOpen, setIsAddOpen] = useState(false);
  type HeatDay = { date: string; count: number; events: { type: string; name: string; status: string }[] };
  const [heatmap, setHeatmap] = useState<HeatDay[]>([]);
  const [heatmapTooltip, setHeatmapTooltip] = useState<(HeatDay & { x: number; y: number; rightOffset: number; flip: boolean }) | null>(null);
  const heatmapScrollRef = useRef<HTMLDivElement>(null);
  const isFirstLoad = useRef(true);

  useEffect(() => {
    if (loadingData || !heatmapScrollRef.current) return;
    const frame = requestAnimationFrame(() => {
      const viewport = heatmapScrollRef.current;
      if (viewport) viewport.scrollLeft = viewport.scrollWidth;
    });
    return () => cancelAnimationFrame(frame);
  }, [loadingData, heatmap]);

  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const name = user?.name?.split(' ')[0] || 'there';

  /* ── fetch historical metrics from DB ───────────────── */
  const fetchChartMetrics = useCallback(
    async (serverList: Server[], period: '1H' | '24H' | '7D', silent = false) => {
      if (serverList.length === 0) {
        setAllMetrics([]);
        if (!silent) setMetricsLoading(false);
        return;
      }
      if (!silent) setMetricsLoading(true);
      const timeRange = period === '7D' ? '7d' : '24h';
      const grouped = await getMetricsBatch(serverList.map((s) => s.id), timeRange);
      setAllMetrics(Object.values(grouped).flat());
      if (!silent) setMetricsLoading(false);
    },
    [getMetricsBatch]
  );

  /* ── fetch servers + projects + chart (all together on workspace change) ── */
  useEffect(() => {
    (async () => {
      // Only show skeleton on the very first load - workspace switches keep old data visible
      if (isFirstLoad.current) {
        setLoadingData(true);
        isFirstLoad.current = false;
      }
      // Clear stale chart data immediately so the chart doesn't show wrong workspace
      setAllMetrics([]);

      const serverList = await getServers();
      setServers(serverList);

      // Fetch project count and chart metrics in parallel - single batch call each
      const [projectRes, , heatmapRes] = await Promise.all([
        apiCall<{ count: number }>(`/projects/count-batch?serverIds=${serverList.map((s) => s.id).join(',')}`).catch(() => ({ count: 0 })),
        fetchChartMetrics(serverList, chartPeriod),
        apiCall<{ data: HeatDay[] }>('/servers/activity-heatmap').catch(() => ({ data: [] })),
      ]);
      setProjects(Array.from({ length: projectRes.count }));
      setHeatmap(heatmapRes.data ?? []);
      setLoadingData(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTeamId]);

  // Re-fetch chart only when period changes (not workspace - that's handled above)
  useEffect(() => {
    if (servers.length > 0) {
      fetchChartMetrics(servers, chartPeriod);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chartPeriod]);

  // Auto-refresh servers every 10s
  useEffect(() => {
    const interval = setInterval(async () => {
      const serverList = await getServers();
      setServers(serverList);
    }, 10_000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Auto-refresh chart metrics every 30s (silent - no skeleton flicker)
  useEffect(() => {
    const interval = setInterval(() => {
      if (servers.length > 0) fetchChartMetrics(servers, chartPeriod, true);
    }, 30_000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [servers.length, chartPeriod]);

  // Handle live Server Metrics via WebSocket
  useEffect(() => {
    if (!socket || servers.length === 0) return;

    const listeners = new Map<string, (data: any) => void>();

    // Subscribe to all servers
    servers.forEach((server) => {
      socket.emit('subscribe', `server-${server.id}`);

      const listener = (newMetric: ServerMetric & { status: string; os?: string }) => {
        setServers((prev) =>
          prev.map((s) => {
            if (s.id === server.id) {
              return {
                ...s,
                status: (newMetric.status || s.status) as Server['status'],
                metrics: [newMetric],
                // The agent reports its OS once, in its first report. Without this the
                // card keeps the letter until the page is reloaded.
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

    const handleServerUpdated = (updatedServer: Server) => {
      setServers((prev) =>
        prev.map((s) => (s.id === updatedServer.id ? { ...s, ...updatedServer } : s))
      );
    };

    socket.on('server:updated', handleServerUpdated);

    return () => {
      servers.forEach((server) => {
        const listener = listeners.get(server.id);
        if (listener) {
          socket.off(`server-metrics-${server.id}`, listener);
        }
      });
      socket.off('server:updated', handleServerUpdated);
    };
  }, [socket, servers.length]);

  /* ── computed stats ─────────────────────────────────── */
  const onlineServers = servers.filter((s) => s.status === 'online');
  const uptimePercent =
    servers.length > 0 ? Math.round((onlineServers.length / servers.length) * 100 * 10) / 10 : 0;

  const latestMetrics = servers
    .filter((s) => s.metrics && s.metrics.length > 0)
    .map((s) => s.metrics![0]);

  const avgCpu =
    latestMetrics.length > 0
      ? Math.round(latestMetrics.reduce((sum, m) => sum + m.cpuUsage, 0) / latestMetrics.length)
      : 0;
  const avgMemory =
    latestMetrics.length > 0
      ? Math.round(latestMetrics.reduce((sum, m) => sum + m.memoryUsage, 0) / latestMetrics.length)
      : 0;
  const avgDisk =
    latestMetrics.length > 0
      ? Math.round(latestMetrics.reduce((sum, m) => sum + m.diskUsage, 0) / latestMetrics.length)
      : 0;

  /* ── chart data (from DB-stored metrics) ────────────── */
  const chartData = useMemo(() => {
    if (allMetrics.length === 0) return [];

    const now = Date.now();
    const cutoffs = { '1H': 3_600_000, '24H': 86_400_000, '7D': 604_800_000 };
    const cutoff = now - cutoffs[chartPeriod];

    let filtered = allMetrics.filter((m) => new Date(m.timestamp).getTime() >= cutoff);
    if (filtered.length === 0) filtered = [...allMetrics];

    filtered.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

    // If more than 100 points, sample down for performance
    const maxPoints = 100;
    let sampled = filtered;
    if (filtered.length > maxPoints) {
      const step = Math.ceil(filtered.length / maxPoints);
      sampled = filtered.filter((_, i) => i % step === 0);
    }

    const allSameMinute =
      chartPeriod !== '7D' &&
      sampled.length > 1 &&
      sampled.every(
        (m) =>
          new Date(m.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) ===
          new Date(sampled[0].timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      );

    const spansMultipleDays =
      chartPeriod !== '7D' &&
      sampled.length > 1 &&
      new Date(sampled[0].timestamp).toDateString() !== new Date(sampled[sampled.length - 1].timestamp).toDateString();

    const timeFormat: Intl.DateTimeFormatOptions =
      chartPeriod === '7D'
        ? { month: 'short', day: 'numeric' }
        : allSameMinute
        ? { hour: '2-digit', minute: '2-digit', second: '2-digit' }
        : spansMultipleDays
        ? { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
        : { hour: '2-digit', minute: '2-digit' };

    return sampled.map((m) => ({
      time: new Date(m.timestamp).toLocaleString([], timeFormat),
      cpu: Math.round(m.cpuUsage * 10) / 10,
      memory: Math.round(m.memoryUsage * 10) / 10,
    }));
  }, [allMetrics, chartPeriod]);

  /* ── main UI ────────────────────────────────────────── */
  return (
    <div className="space-y-8">
      {/* Plan and wallet warnings: the hosted product only. */}
      {instance.billing && user && <GracePeriodBanner user={user} />}
      {instance.billing && <LowBalanceBanner />}

      {/* Greeting - Static */}
      <div>
        <h1 className="text-3xl font-bold tracking-tight text-foreground sm:hidden">
          {hour < 12 ? 'Morning' : hour < 18 ? 'Afternoon' : 'Evening'}, <span className="text-primary">{name}</span>
        </h1>
        <h1 className="hidden text-3xl font-bold tracking-tight text-foreground sm:block">
          {greeting}, <span className="text-primary">{name}</span>
        </h1>
        <p className="mt-1.5 hidden text-muted-foreground sm:block">
          Here&apos;s what&apos;s happening with your infrastructure today.
        </p>
      </div>

      {/* ── Stat cards ────────────────────────────────── */}
      <div className="overflow-hidden rounded-3xl border border-border bg-card sm:hidden">
        <div className="grid grid-cols-2">
          {[
            { label: 'Servers', value: servers.length, detail: `${onlineServers.length} online`, icon: ServerIcon },
            { label: 'Projects', value: projects.length, detail: 'Registered apps', icon: FolderOpen },
            { label: 'Uptime', value: `${uptimePercent}%`, detail: 'Servers online', icon: Activity },
            { label: 'Avg CPU', value: `${avgCpu}%`, detail: `Mem ${avgMemory}% · Disk ${avgDisk}%`, icon: Zap },
          ].map((stat, index) => {
            const StatIcon = stat.icon;
            return (
              <div
                key={stat.label}
                className={`relative min-h-36 overflow-hidden p-5 ${index % 2 === 0 ? 'border-r border-border' : ''} ${index < 2 ? 'border-b border-border' : ''}`}
              >
                <StatIcon className="pointer-events-none absolute -bottom-3 -right-2 h-20 w-20 text-foreground opacity-[0.045]" />
                <div className="relative z-10">
                  <p className="text-sm text-muted-foreground">{stat.label}</p>
                  {loadingData ? (
                    <Skeleton className="mt-4 h-8 w-16" />
                  ) : (
                    <p className="mt-3 text-3xl font-semibold tracking-tight text-foreground">{stat.value}</p>
                  )}
                  <p className="mt-3 text-xs leading-5 text-primary">{stat.detail}</p>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="hidden gap-5 sm:grid sm:grid-cols-2 lg:grid-cols-4">
        {loadingData ? (
          <>
            <MetricCard label="Servers" value={0} icon={ServerIcon} loading={true} />
            <MetricCard label="Projects" value={0} icon={FolderOpen} loading={true} />
            <MetricCard label="Uptime" value="0%" icon={Activity} loading={true} />
            <MetricCard label="Avg CPU" value="0%" icon={Zap} loading={true} />
          </>
        ) : (
          <>
            <div
              className="duration-500 animate-in fade-in slide-in-from-left-4 fill-mode-both"
              style={{ animationDelay: '50ms' }}
            >
              <MetricCard
                label="Servers"
                value={servers.length}
                icon={ServerIcon}
                description={`${onlineServers.length} online`}
              />
            </div>
            <div
              className="duration-500 animate-in fade-in slide-in-from-left-4 fill-mode-both"
              style={{ animationDelay: '100ms' }}
            >
              <MetricCard
                label="Projects"
                value={projects.length}
                icon={FolderOpen}
                description="Registered apps"
              />
            </div>
            <div
              className="duration-500 animate-in fade-in slide-in-from-left-4 fill-mode-both"
              style={{ animationDelay: '150ms' }}
            >
              <MetricCard
                label="Uptime"
                value={`${uptimePercent}%`}
                icon={Activity}
                description="Servers online"
              />
            </div>
            <div
              className="duration-500 animate-in fade-in slide-in-from-left-4 fill-mode-both"
              style={{ animationDelay: '200ms' }}
            >
              <MetricCard
                label="Avg CPU"
                value={`${avgCpu}%`}
                icon={Zap}
                description={`Mem ${avgMemory}% · Disk ${avgDisk}%`}
              />
            </div>
          </>
        )}
      </div>

      {/* ── Chart + Active Servers ────────────────────── */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        {/* Resource Usage Over Time */}
        <div className="lg:col-span-2">
          <div className="rounded-2xl border border-border bg-card p-6">
            <div className="mb-6 flex items-start justify-between">
              <div>
                <h2 className="text-base font-semibold text-foreground">
                  Resource Usage Over Time
                </h2>
                <p className="mt-0.5 text-sm text-muted-foreground">
                  Aggregate bandwidth and CPU usage across nodes
                </p>
              </div>
              {/* Period toggle */}
              <div className="flex items-center gap-0.5 rounded-lg bg-muted p-0.5">
                {(['1H', '24H', '7D'] as const).map((p) => (
                  <button
                    key={p}
                    onClick={() => setChartPeriod(p)}
                    className={`rounded-md px-3 py-1.5 text-xs font-medium transition-all ${
                      chartPeriod === p
                        ? 'bg-primary text-primary-foreground shadow-sm'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>

            {loadingData || metricsLoading ? (
              <Skeleton className="h-[240px] w-full rounded-xl" />
            ) : chartData.length === 0 ? (
              <div className="flex h-[240px] flex-col items-center justify-center gap-1 text-center">
                <Buddy pose="magnifying" size={90} className="-mb-1" />
                <p className="text-xs text-muted-foreground">Connect a server to start seeing resource usage.</p>
              </div>
            ) : (
              <ResponsiveContainer width="100%" height={240}>
                <AreaChart data={chartData} margin={{ top: 4, right: 4, left: -10, bottom: 4 }}>
                  <defs>
                    <linearGradient id="cpuGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="hsl(var(--primary))" stopOpacity={0.25} />
                      <stop offset="100%" stopColor="hsl(var(--primary))" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid
                    strokeDasharray="3 3"
                    stroke="hsl(var(--border))"
                    vertical={false}
                  />
                  <XAxis
                    dataKey="time"
                    axisLine={false}
                    tickLine={false}
                    tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }}
                    dy={8}
                    interval="preserveStartEnd"
                    minTickGap={40}
                  />
                  <YAxis
                    axisLine={false}
                    tickLine={false}
                    tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }}
                    domain={[0, 100]}
                    allowDataOverflow={false}
                    tickFormatter={(v) => `${v}%`}
                    width={38}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: 'hsl(var(--card))',
                      border: '1px solid hsl(var(--border))',
                      borderRadius: '10px',
                      fontSize: '12px',
                      boxShadow: '0 4px 12px rgba(0,0,0,0.08)',
                    }}
                    labelStyle={{
                      color: 'hsl(var(--foreground))',
                      fontWeight: 600,
                      marginBottom: 4,
                    }}
                    formatter={(value: number, n: string) => [
                      `${value}%`,
                      n === 'cpu' ? 'CPU' : 'Memory',
                    ]}
                  />
                  <Area
                    type="monotone"
                    dataKey="cpu"
                    stroke="hsl(var(--primary))"
                    strokeWidth={2.5}
                    fill="url(#cpuGradient)"
                    dot={false}
                    activeDot={{ r: 4, strokeWidth: 2, fill: '#fff', stroke: 'hsl(var(--primary))' }}
                    name="cpu"
                    animationDuration={800}
                  />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        {/* Active Servers sidebar */}
        <div>
          <div className="h-full rounded-2xl border border-border bg-card p-6">
            <div className="mb-5 flex items-center justify-between">
              <h2 className="text-base font-semibold text-foreground">Active Servers</h2>
              <Link
                href="/dashboard/servers"
                className="text-xs font-medium text-primary transition-colors hover:text-primary/80"
              >
                View all
              </Link>
            </div>

            {loadingData ? (
              <div className="space-y-5">
                {[...Array(3)].map((_, i) => (
                  <div key={i}>
                    <div className="flex items-start justify-between">
                      <div className="flex items-center gap-3">
                        <Skeleton className="h-9 w-9 shrink-0 rounded-lg" />
                        <div className="space-y-1.5">
                          <Skeleton className="h-4 w-28" />
                          <Skeleton className="h-3 w-20" />
                        </div>
                      </div>
                      <Skeleton className="mt-1.5 h-2 w-2 rounded-full" />
                    </div>
                    <div className="mt-3 pl-12 space-y-1.5">
                      <div className="flex items-center justify-between">
                        <Skeleton className="h-3 w-16" />
                        <Skeleton className="h-3 w-8" />
                      </div>
                      <Skeleton className="h-1.5 w-full rounded-full" />
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="space-y-5">
                {servers.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-24 text-center">
                    <p className="text-xs text-muted-foreground">No active servers</p>
                    {canManageServers && (
                      <button
                        onClick={() => setIsAddOpen(true)}
                        className="mt-2 text-[10px] font-bold uppercase tracking-widest text-primary hover:underline"
                      >
                        Connect now
                      </button>
                    )}
                  </div>
                ) : (
                  servers.slice(0, 4).map((server, idx) => {
                    const isLive = server.status === 'online';
                    const m = server.metrics?.[0];
                    const cpu = (isLive && m) ? m.cpuUsage : 0;
                    return (
                      <div
                        key={server.id}
                        className="duration-500 animate-in fade-in slide-in-from-left-4 fill-mode-both"
                        style={{ animationDelay: `${(idx + 5) * 50}ms` }}
                      >
                        <Link href={`/dashboard/servers/${server.id}`} className="group block">
                          <div className="flex items-start justify-between">
                            <div className="flex items-center gap-3">
                              <ServerAvatar server={server} className="h-9 w-9 shrink-0" />
                              <div className="min-w-0">
                                <p className="truncate text-sm font-medium text-foreground transition-colors group-hover:text-primary">
                                  {server.name}
                                </p>
                                <p className="text-xs text-muted-foreground">{server.ipAddress}</p>
                              </div>
                            </div>
                            <span
                              className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
                                server.status === 'online'
                                  ? 'bg-emerald-500'
                                  : server.status === 'connecting'
                                    ? 'animate-pulse bg-amber-500'
                                    : server.status === 'restarting'
                                      ? 'animate-pulse bg-amber-500'
                                      : 'bg-muted-foreground'
                              }`}
                            />
                          </div>
                          <div className="mt-3 pl-12">
                            <div className="mb-1.5 flex items-center justify-between">
                              <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                                CPU Load
                              </span>
                              <span className="text-xs font-semibold text-foreground">{cpu}%</span>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                              <div
                                className={`h-full rounded-full transition-all duration-500 ${getBarColor(cpu)}`}
                                style={{ width: `${Math.min(cpu, 100)}%` }}
                              />
                            </div>
                          </div>
                        </Link>
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ── Activity ──────────────────────────────────── */}
      <div className="rounded-2xl border border-border bg-card p-4 sm:p-6">
        <div className="mb-5 flex items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-foreground">Heat Map</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {heatmap.reduce((s, d) => s + d.count, 0).toLocaleString()} contributions in the last year
            </p>
          </div>
        </div>

        {loadingData ? (
          <Skeleton className="h-28 w-full rounded-xl" />
        ) : (() => {
          // Build 52-week grid aligned to week start (Sunday)
          const today = new Date();
          today.setHours(0, 0, 0, 0);
          // Find the Sunday that starts the current week
          const startOfWeek = new Date(today);
          startOfWeek.setDate(today.getDate() - today.getDay());
          // Go back 51 more weeks
          const gridStart = new Date(startOfWeek);
          gridStart.setDate(gridStart.getDate() - 51 * 7);

          const dayMap = new Map(heatmap.map((d) => [d.date, d]));
          const WEEKS = 52;

          // Month labels: track which week each month first appears
          const monthLabels: { col: number; label: string }[] = [];
          for (let w = 0; w < WEEKS; w++) {
            const d = new Date(gridStart);
            d.setDate(d.getDate() + w * 7);
            const label = d.toLocaleString('default', { month: 'short' });
            if (w === 0 || label !== monthLabels[monthLabels.length - 1]?.label) {
              monthLabels.push({ col: w, label });
            }
          }

          return (
            <div
              ref={heatmapScrollRef}
              className="w-full overflow-x-auto pb-1 [scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden"
            >
            <div className="relative min-w-[720px] sm:min-w-0">
              <div className="flex w-full gap-0">
                {/* Day labels */}
                <div className="mr-2 flex flex-col gap-[3px] pt-5 shrink-0">
                  {['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map((day, i) => (
                    <div key={day} className={`h-[13px] text-[9px] leading-[13px] text-muted-foreground/40 ${[1,3,5].includes(i) ? '' : 'invisible'}`}>
                      {day}
                    </div>
                  ))}
                </div>

                {/* Grid - fills remaining width */}
                <div className="flex-1 min-w-0">
                  {/* Month labels row */}
                  <div className="relative mb-1 h-4">
                    {monthLabels.map(({ col, label }) => (
                      <span
                        key={col}
                        className="absolute text-[10px] text-muted-foreground/50"
                        style={{ left: `${(col / WEEKS) * 100}%` }}
                      >
                        {label}
                      </span>
                    ))}
                  </div>

                  {/* Weeks - CSS grid stretches to fill */}
                  <div className="grid gap-[3px]" style={{ gridTemplateColumns: `repeat(${WEEKS}, 1fr)` }}>
                    {Array.from({ length: WEEKS }).map((_, w) => (
                      <div key={w} className="flex flex-col gap-[3px]">
                        {Array.from({ length: 7 }).map((_, dow) => {
                          const d = new Date(gridStart);
                          d.setDate(d.getDate() + w * 7 + dow);
                          if (d > today) return <div key={dow} className="aspect-square w-full" />;

                          const key = d.toISOString().slice(0, 10);
                          const day = dayMap.get(key);
                          const count = day?.count ?? 0;

                          const color =
                            count === 0
                              ? 'bg-muted/50 dark:bg-muted/30'
                              : count <= 10
                              ? 'bg-emerald-200 dark:bg-emerald-900'
                              : count <= 50
                              ? 'bg-emerald-400 dark:bg-emerald-700'
                              : 'bg-emerald-500 dark:bg-emerald-500';

                          return (
                            <div
                              key={dow}
                              className={`aspect-square w-full rounded-sm cursor-default transition-opacity hover:opacity-70 ${color}`}
                              onMouseEnter={(e) => {
                                const rect = e.currentTarget.getBoundingClientRect();
                                const parent = e.currentTarget.closest('.relative')!.getBoundingClientRect();
                                const x = rect.left - parent.left;
                                const rightOffset = parent.right - rect.right;
                                const flip = x > parent.width * 0.6;
                                setHeatmapTooltip({ ...(day ?? { date: key, count: 0, events: [] }), x, y: rect.top - parent.top, rightOffset, flip });
                              }}
                              onMouseLeave={() => setHeatmapTooltip(null)}
                            />
                          );
                        })}
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Tooltip */}
              {heatmapTooltip && (
                <div
                  className="pointer-events-none absolute z-20 rounded-lg border border-border bg-popover px-2.5 py-1.5 shadow-md whitespace-nowrap"
                  style={{
                    top: heatmapTooltip.y - 6,
                    transform: 'translateY(-100%)',
                    ...(heatmapTooltip.flip
                      ? { right: heatmapTooltip.rightOffset }
                      : { left: heatmapTooltip.x }),
                  }}
                >
                  <p className="text-[11px] font-semibold text-foreground">
                    {heatmapTooltip.count === 0 ? 'No activity' : `${heatmapTooltip.count} action${heatmapTooltip.count !== 1 ? 's' : ''}`}
                  </p>
                  <p className="text-[10px] text-muted-foreground">
                    {new Date(heatmapTooltip.date + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}
                  </p>
                </div>
              )}

              {/* Legend */}
              <div className="mt-3 flex items-center gap-1.5">
                <span className="text-[10px] text-muted-foreground/50">Less</span>
                {['bg-muted/50 dark:bg-muted/30','bg-emerald-200 dark:bg-emerald-900','bg-emerald-400 dark:bg-emerald-700','bg-emerald-500'].map((c, i) => (
                  <div key={i} className={`h-[11px] w-[11px] rounded-sm ${c}`} />
                ))}
                <span className="text-[10px] text-muted-foreground/50">More</span>
              </div>
            </div>
            </div>
          );
        })()}
      </div>
      <AddServerSheet
        open={isAddOpen}
        onOpenChange={setIsAddOpen}
        onSuccess={() => router.push('/dashboard/servers')}
      />
    </div>
  );
}

const getTimeAgo = (date: Date): string => {
  const now = Date.now();
  const diff = now - date.getTime();
  const minutes = Math.floor(diff / 60_000);
  const hours = Math.floor(diff / 3_600_000);
  const days = Math.floor(diff / 86_400_000);

  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (hours < 24) return `${hours}h ago`;
  if (days < 7) return `${days}d ago`;
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
};

const getBarColor = (value: number): string => {
  if (value >= 90) return 'bg-red-500';
  if (value >= 70) return 'bg-amber-500';
  return 'bg-emerald-500';
};
