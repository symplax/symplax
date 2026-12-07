'use client';

import React, { useMemo, useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import {
  Globe,
  Cpu,
  Database,
} from 'lucide-react';
import { Icon } from '@iconify/react';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import type { Deployment } from '@/lib/api-types';
import { useSocket } from '@/context/SocketContext';
import { StatusDot } from '@/components/ui/StatusDot';
import { marketplaceStyleFor } from '@/lib/marketplace-apps';
import { getFrameworkStyle } from '@/lib/framework-icon';
import Link from 'next/link';

interface AppCardProps {
  app: Deployment;
  serverName: string;
  serverOs?: string;
  serverStatus?: string | null;
  onDelete?: (id: string) => void;
  onRestart?: (id: string) => void;
  variant?: 'grid' | 'list';
}

// Sparkline points count
const HISTORY_POINTS = 15;

const inferFrameworkLabel = (name?: string, gitUrl?: string): string => {
  const n = name?.toLowerCase() || '';
  const g = gitUrl?.toLowerCase() || '';
  if (n.includes('next') || g.includes('next')) return 'Next.js';
  if (n.includes('node') || g.includes('node')) return 'Node.js';
  if (n.includes('flask') || g.includes('flask')) return 'Flask';
  if (n.includes('django') || g.includes('django')) return 'Django';
  if (n.includes('python') || g.includes('python')) return 'Python';
  if (n.includes('react') || g.includes('react')) return 'React';
  if (n.includes('sinatra') || g.includes('sinatra')) return 'Sinatra';
  if (n.includes('rails') || g.includes('rails')) return 'Rails';
  if (n.includes('ruby') || g.includes('ruby')) return 'Ruby';
  if (n.includes('golang') || g.includes('golang') || n.includes('go-') || g.includes('/go-')) return 'Go';
  if (n.includes('rust') || g.includes('rust')) return 'Rust';
  if (n.includes('laravel') || g.includes('laravel')) return 'Laravel';
  if (n.includes('html') || g.includes('html')) return 'Static';
  return '';
};


const getOsIcon = (os?: string): string => {
  if (!os) return 'logos:linux-tux';
  const o = os.toLowerCase();
  if (o.includes('ubuntu'))  return 'logos:ubuntu';
  if (o.includes('debian'))  return 'logos:debian';
  if (o.includes('centos'))  return 'logos:centos-icon';
  if (o.includes('fedora'))  return 'logos:fedora';
  if (o.includes('arch'))    return 'logos:archlinux';
  if (o.includes('alpine'))  return 'simple-icons:alpinelinux';
  if (o.includes('amazon') || o.includes('amzn')) return 'logos:aws';
  if (o.includes('rocky'))   return 'simple-icons:rockylinux';
  if (o.includes('alma'))    return 'simple-icons:almalinux';
  if (o.includes('windows')) return 'logos:microsoft-windows-icon';
  return 'logos:linux-tux';
};

export default function AppCard({
  app,
  serverName,
  serverOs,
  serverStatus,
  onDelete,
  onRestart,
  variant = 'grid',
}: AppCardProps) {
  const { socket } = useSocket();
  const [liveMetrics, setLiveMetrics] = useState({ cpu: 0, ram: 0, ramTotal: '0MB' });
  const [cpuHistory, setCpuHistory] = useState<{ value: number }[]>(
    Array(HISTORY_POINTS).fill({ value: 0 })
  );
  const [ramHistory, setRamHistory] = useState<{ value: number }[]>(
    Array(HISTORY_POINTS).fill({ value: 0 })
  );
  // A marketplace install has neither `framework` nor `gitUrl`, so
  // getFrameworkConfig can only return its letter-avatar fallback. Its catalog
  // style is the real identity, so it takes precedence.
  const marketplaceKey =
    (app as any).originType === 'marketplace' ? ((app as any).marketplaceApp as string | null) : null;
  const fw = useMemo(() => {
    const mkt = marketplaceStyleFor(marketplaceKey);
    if (mkt) return { icon: mkt.icon, color: mkt.color ?? '', glow: mkt.glow, bgFill: mkt.bgFill };
    // No framework means Symplax has not built this yet, or never will: an
    // adopted container it only ever saw running, or an app in the minutes
    // between being created and its first build finishing. Both used to get a
    // letter avatar, which is the one identity an app definitely does not
    // have, and it changed under you once the build landed.
    //
    // The Docker mark instead, which is true of every app here and is already
    // what discovery and the import preview draw. Only after getFrameworkStyle
    // has had its go, since it can still recognise a language from the repo
    // name before anything has been built.
    const style = getFrameworkStyle(app.framework, app.name, app.gitUrl);
    if (style.icon) return style;
    return { icon: 'logos:docker-icon', color: '', glow: 'bg-sky-400/10', bgFill: 'bg-sky-500/10' };
  }, [marketplaceKey, app.framework, app.name, app.gitUrl, (app as any).adoptionData]);

  // Subscribe to real-time metrics
  useEffect(() => {
    // Join the server's metrics room to get bulk docker stats
    const room = `server-${app.serverId}`;
    const event = `server-metrics-${app.serverId}`;

    if (!socket) return;
    socket.emit('subscribe', room);

    const handleServerMetrics = (data: any) => {
      // Find this specific app's container in the dockerStats array
      // 1. Current managed naming: symplax_app_{id}
      // 2. Legacy managed naming: symplax_{id}
      // 3. Adopted (external) naming: adoptionData.name or originalContainerName
      const possibleNames = [
        `symplax_app_${app.id}`,
        `symplax_${app.id}`,
        app.adoptionData?.name,
        (app as any).originalContainerName, // From prisma schema
        app.name,
      ].filter(Boolean);

      const stats = data.dockerStats?.find(
        (s: any) => possibleNames.includes(s.name) || possibleNames.includes(s.id)
      );

      if (stats) {
        // Parse "0.50%" -> 0.5 and "120MiB / 2048MiB" -> "120MB"
        const cpuValue = parseFloat(stats.cpu?.replace('%', '')) || 0;
        const ramPercValue = parseFloat(stats.memPerc?.replace('%', '')) || 0;
        const ramUsageStr = stats.mem?.split(' / ')[0] || '0MB';

        setLiveMetrics({
          cpu: cpuValue,
          ram: ramPercValue,
          ramTotal: ramUsageStr.replace('MiB', 'MB').replace('GiB', 'GB'),
        });

        // Update history buffers
        setCpuHistory((prev) => [...prev.slice(1), { value: cpuValue }]);
        setRamHistory((prev) => [...prev.slice(1), { value: ramPercValue }]);
      } else if (app.status === 'deployed') {
        // If app is deployed but not in stats, it might have just started
        // Push zeros to show it's "idle/starting" instead of simulated data
        setCpuHistory((prev) => [...prev.slice(1), { value: 0 }]);
        setRamHistory((prev) => [...prev.slice(1), { value: 0 }]);
      }
    };

    socket.on(event, handleServerMetrics);

    return () => {
      socket.emit('unsubscribe', room);
      socket.off(event, handleServerMetrics);
    };
  }, [socket, app.id]);

  const appStatus = app.status?.toLowerCase() ?? 'pending';
  const isActive = ['deploying', 'building', 'preparing', 'rolling_back', 'deleting'].includes(appStatus);

  const statusConfig: Record<string, { label: string; color: string; pulse: boolean }> = {
    pending: { label: 'Pending', color: 'bg-zinc-500', pulse: false },
    deploying: { label: 'Deploying', color: 'bg-amber-500', pulse: true },
    preparing: { label: 'Preparing', color: 'bg-amber-500', pulse: true },
    building: { label: 'Building', color: 'bg-amber-500', pulse: true },
    deployed: { label: 'Running', color: 'bg-emerald-500', pulse: false },
    failed: { label: 'Failed', color: 'bg-red-500', pulse: false },
    rolling_back: { label: 'Rolling Back', color: 'bg-amber-500', pulse: true },
    // The row survives until the server confirms the container is gone, so the
    // card is on screen for those few seconds. Falling through to "Pending"
    // made a removal in progress look like a deploy that had stalled.
    deleting: { label: 'Deleting', color: 'bg-amber-500', pulse: true },
    // Deployed, and not answering. This is its own state rather than a variant
    // of Running because the two are genuinely different and the card used to
    // conflate them: an app that 502s to every visitor showed a green Running
    // dot for twelve hours, which is worse than showing nothing, since it
    // actively tells the owner not to look.
    unreachable: { label: 'Not responding', color: 'bg-red-500', pulse: false },
  };

  // Uptime is measured from outside, against the public URL, so it can
  // disagree with `status` and the disagreement is the useful part. Only
  // applied to a deployed app: mid-deploy and failed states describe
  // themselves better than a stale probe does.
  const isUnreachable = appStatus === 'deployed' && app.uptimeStatus === 'down';
  const config = isUnreachable
    ? statusConfig.unreachable
    : statusConfig[appStatus] || statusConfig.pending;

  const serverDown = serverStatus === 'offline' || serverStatus === 'unreachable';
  const serverDownMsg = serverStatus === 'offline'
    ? `${serverName} is offline`
    : `${serverName} is not responding`;

  const renderActions = (isList: boolean) => (
    <div className={`relative z-40 flex items-center gap-2 ${isList ? 'w-full lg:w-auto' : 'mt-auto pt-4'}`}>
      <Button
        variant="outline"
        className={`${isList ? 'h-11 flex-1 px-3 text-[10px] lg:h-9 lg:flex-none' : 'h-11 flex-1 text-[11px]'} rounded-xl border-border bg-transparent font-bold uppercase tracking-widest text-muted-foreground transition-all hover:bg-muted hover:text-foreground`}
        asChild
      >
        <Link href={`/dashboard/apps/${app.id}`}>Manage</Link>
      </Button>

      <Button
        variant="ghost"
        size="icon"
        className={`${isList ? 'h-11 w-11 lg:h-9 lg:w-9' : 'h-11 w-11'} rounded-xl border border-border bg-transparent text-muted-foreground transition-all hover:bg-destructive/10 hover:text-destructive`}
        onClick={() => onDelete?.(app.id)}
        title="Delete app"
      >
        <Icon icon="tabler:trash" className="h-4 w-4" />
      </Button>
    </div>
  );

  if (variant === 'list') {
    return (
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        className="group relative flex flex-col items-stretch gap-4 rounded-xl border border-border bg-card p-4 shadow-sm transition-all hover:border-primary/30 hover:bg-card hover:shadow-md lg:flex-row lg:items-center lg:gap-6"
      >
        {/* Same stretched link as the grid card. */}
        <Link
          href={`/dashboard/apps/${app.id}`}
          aria-label={`Manage ${app.name}`}
          className="absolute inset-0 z-30 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        />
        <div className="flex w-full min-w-0 items-center gap-3 lg:flex-1 lg:gap-4">
          {/* Avatar , initial only */}
          <div className={`relative flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl sm:h-14 sm:w-14 ${fw.bgFill} shadow-sm transition-transform group-hover:scale-105`}>
            <Icon icon={fw.icon!} className="h-7 w-7 sm:h-8 sm:w-8" />
          </div>

          {/* Info */}
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2 sm:gap-3">
              <h3 className="truncate font-bold uppercase tracking-tight text-foreground transition-colors group-hover:text-primary">
                {app.name}
              </h3>
              <StatusDot status={isUnreachable ? 'failed' : appStatus} label={config.label} />
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground/60">
              {marketplaceKey ? (
                <span className="inline-flex items-center gap-1 rounded border border-border/60 bg-muted/50 px-1.5 py-px text-[10px] font-medium text-muted-foreground">
                  <Icon icon="tabler:building-store" className="h-3 w-3" />
                  {marketplaceKey}
                </span>
              ) : (
                fw.icon && (
                  <span className="inline-flex items-center gap-1 rounded border border-border/60 bg-muted/50 px-1.5 py-px text-[10px] font-medium text-muted-foreground">
                    <Icon icon={fw.icon} className="h-3 w-3" />
                    {app.framework}
                  </span>
                )
              )}
              <div className="flex min-w-0 items-center gap-1.5 font-medium">
                <Icon icon={getOsIcon(serverOs)} className="h-3 w-3 shrink-0" />
                <span className="truncate">{serverName}</span>
                {serverStatus === 'offline' && (
                  <span className="inline-flex items-center gap-1 rounded border border-red-200 dark:border-red-800/50 bg-red-50 dark:bg-red-950/30 px-1.5 py-px text-[10px] font-medium text-red-500 dark:text-red-400">
                    <span className="h-1 w-1 rounded-full bg-red-500" />
                    offline
                  </span>
                )}
                {serverStatus === 'unreachable' && (
                  <span className="inline-flex items-center gap-1 rounded border border-amber-200 dark:border-amber-800/50 bg-amber-50 dark:bg-amber-950/30 px-1.5 py-px text-[10px] font-medium text-amber-500 dark:text-amber-400">
                    not responding
                  </span>
                )}
              </div>
              {app.domain && (
                <div className="flex min-w-0 items-center gap-1.5">
                  <Globe className="h-3 w-3 shrink-0" />
                  <a
                    href={`https://${app.domain}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => e.stopPropagation()}
                    className="relative z-40 max-w-[200px] truncate hover:text-foreground hover:underline"
                  >
                    {app.domain}
                  </a>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Real Metrics View (List) */}
        <div className="hidden items-center gap-8 border-l border-border/50 px-6 lg:flex">
          <div className="flex w-24 flex-col gap-1.5">
            <div className="flex justify-between text-[9px] font-bold uppercase tracking-tighter text-muted-foreground/60">
              <span>CPU</span>
              <span className="text-foreground/80">{Math.round(liveMetrics.cpu)}%</span>
            </div>
            <Progress
              value={liveMetrics.cpu}
              className="h-1 bg-muted/40"
              indicatorClassName="bg-primary/80"
            />
          </div>
          <div className="flex w-24 flex-col gap-1.5">
            <div className="flex justify-between text-[9px] font-bold uppercase tracking-tighter text-muted-foreground/60">
              <span>RAM</span>
              <span className="text-foreground/80">{liveMetrics.ramTotal}</span>
            </div>
            <Progress
              value={liveMetrics.ram}
              className="h-1 bg-muted/40"
              indicatorClassName="bg-indigo-500/80"
            />
          </div>
        </div>

        {/* Actions (List) */}
        {renderActions(true)}
      </motion.div>
    );
  }

  // Grid View (Premium Card Design)
  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.98 }}
      animate={{ opacity: 1, scale: 1 }}
      className="group relative flex flex-col overflow-hidden rounded-2xl border border-border bg-card p-5 pt-6 shadow-sm transition-all hover:border-primary/40 hover:bg-card hover:shadow-md"
    >

      {/* The whole card opens the app.
          A real link rather than an onClick on the container, so cmd-click,
          middle-click and keyboard focus all behave the way they do anywhere
          else. It sits above the card's visual content and below the controls,
          which are raised past it, so buttons and the address still win the
          click. */}
      <Link
        href={`/dashboard/apps/${app.id}`}
        aria-label={`Manage ${app.name}`}
        className="absolute inset-0 z-30 rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      />

      {/* Active state , animated top bar */}
      {isActive && (
        <div className="absolute left-0 right-0 top-0 h-[2px] overflow-hidden rounded-t-2xl z-20">
          <div className="animate-shimmer absolute inset-y-0 left-0 w-1/2 bg-gradient-to-r from-transparent via-amber-400/70 to-transparent" />
        </div>
      )}

      {/* Header: avatar + status badge */}
      <div className="relative z-10 mb-4 flex items-start justify-between">
        <div className={`flex h-12 w-12 items-center justify-center rounded-xl ${fw.bgFill} shadow-sm transition-transform group-hover:scale-105`}>
          <Icon icon={fw.icon!} className="h-7 w-7" />
        </div>

        <StatusDot status={isUnreachable ? 'failed' : appStatus} label={config.label} />
      </div>

      {/* App name + meta.
          No z-index on purpose. position: relative only creates a stacking
          context when it carries a numeric z-index, and with z-10 here the
          address link inside was stuck competing within this block rather than
          against the card's stretched link - so clicking the address opened
          the manage page instead of the site. */}
      <div className="relative mb-4 flex-1">
        <h3 className="mb-2 truncate text-base font-bold tracking-tight text-foreground transition-colors group-hover:text-primary">
          {app.name}
        </h3>
        <div className="space-y-1.5">
          {(marketplaceKey || fw.icon) && (
            <div className="flex items-center gap-1.5">
              <span className="inline-flex items-center gap-1 rounded border border-border/60 bg-muted/50 px-1.5 py-px text-[10px] font-medium text-muted-foreground">
                <Icon
                  icon={marketplaceKey ? 'tabler:building-store' : fw.icon!}
                  className="h-3 w-3"
                />
                {/* inferFrameworkLabel guesses from the name and repo URL, and
                    an adopted container has neither a framework nor a repo, so
                    it left the badge as a bare icon. "docker" is the honest
                    label: a running container is all Symplax knows about it. */}
                {marketplaceKey
                  || app.framework
                  || ((app as any).adoptionData ? 'docker' : inferFrameworkLabel(app.name, app.gitUrl))}
              </span>
            </div>
          )}
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Globe className="h-3 w-3 shrink-0 opacity-50" />
            {app.domain ? (
              <a
                href={`https://${app.domain}`}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                className="relative z-40 truncate hover:text-foreground hover:underline"
              >
                {app.domain}
              </a>
            ) : (
              <span className="truncate">no endpoint</span>
            )}
          </div>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Icon icon={getOsIcon(serverOs)} className="h-3 w-3 shrink-0 opacity-70" />
            <span className="truncate">{serverName}</span>
            {serverStatus === 'offline' && (
              <span className="inline-flex items-center gap-1 rounded border border-red-200 dark:border-red-800/50 bg-red-50 dark:bg-red-950/30 px-1.5 py-px text-[10px] font-medium text-red-500 dark:text-red-400">
                <span className="h-1 w-1 rounded-full bg-red-500" />
                offline
              </span>
            )}
            {serverStatus === 'unreachable' && (
              <span className="inline-flex items-center gap-1 rounded border border-amber-200 dark:border-amber-800/50 bg-amber-50 dark:bg-amber-950/30 px-1.5 py-px text-[10px] font-medium text-amber-500 dark:text-amber-400">
                <span className="h-1 w-1 rounded-full bg-amber-400 animate-pulse" />
                not responding
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Compact metrics row */}
      <div className="relative z-10 mb-4 flex items-center gap-3 rounded-xl border border-border/30 bg-muted/20 px-3 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <Cpu className="h-3 w-3 shrink-0 text-primary/60" />
          <span className="font-mono text-[11px] text-muted-foreground">
            {Math.round(liveMetrics.cpu)}%
          </span>
          <span className="text-[10px] uppercase tracking-wider text-muted-foreground/40">cpu</span>
        </div>
        <div className="h-3 w-px bg-border/50" />
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <Database className="h-3 w-3 shrink-0 text-indigo-400/60" />
          <span className="font-mono text-[11px] text-muted-foreground">
            {liveMetrics.ramTotal}
          </span>
          <span className="text-[10px] uppercase tracking-wider text-muted-foreground/40">ram</span>
        </div>
      </div>

      {/* Actions. z-40 so they stay above the card's stretched link, which
          would otherwise swallow every click on Delete. */}
      <div className="relative z-40 flex items-center gap-2">
        <Button
          variant="outline"
          className="h-9 flex-1 rounded-xl bg-transparent text-[11px] font-bold uppercase tracking-widest hover:bg-muted"
          asChild
        >
          <Link href={`/dashboard/apps/${app.id}`}>Manage</Link>
        </Button>

        <Button
          variant="ghost"
          size="icon"
          className="h-9 w-9 shrink-0 rounded-xl border border-border text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
          onClick={() => onDelete?.(app.id)}
          title="Delete app"
        >
          <Icon icon="tabler:trash" className="h-4 w-4" />
        </Button>
      </div>
    </motion.div>
  );
}
