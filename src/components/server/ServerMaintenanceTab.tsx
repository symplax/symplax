'use client';

import { useState, useCallback, useEffect } from 'react';
import { RefreshCw, Trash2, HardDrive, Database, Package, Layers, CheckCircle2, Unlock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { showToast } from '@/lib/toast-utils';

interface DockerRow { total: string; active: string; size: string; reclaimable: string; }
interface Stats {
  disk: { size: string; used: string; avail: string; pct: string };
  docker: Record<string, DockerRow>;
  cached?: boolean;
}

function parseBytes(s: string): number {
  if (!s) return 0;
  const n = parseFloat(s);
  const u = s.replace(/[\d.]/g, '').toLowerCase();
  if (u.includes('gb') || u.includes('g')) return n * 1024;
  if (u.includes('mb') || u.includes('m')) return n;
  if (u.includes('kb') || u.includes('k')) return n / 1024;
  return 0;
}

function pctColor(pct: string) {
  const n = parseInt(pct);
  if (n >= 80) return 'bg-red-500';
  if (n >= 60) return 'bg-amber-400';
  return 'bg-emerald-500';
}

const DOCKER_ICONS: Record<string, React.ReactNode> = {
  images:       <Package className="h-4 w-4" />,
  containers:   <Layers className="h-4 w-4" />,
  'local volumes': <Database className="h-4 w-4" />,
  'build cache': <HardDrive className="h-4 w-4" />,
};

interface ServerMaintenanceTabProps {
  serverId: string;
  serverStatus: string;
  refreshSignal?: number;
  canRecover?: boolean;
  recovering?: boolean;
  onRecoverClick?: () => void;
}

export default function ServerMaintenanceTab({ serverId, serverStatus, refreshSignal, canRecover, recovering, onRecoverClick }: ServerMaintenanceTabProps) {
  const [stats, setStats] = useState<Stats | null>(null);
  const [loading, setLoading] = useState(true);
  const [pruning, setPruning] = useState(false);
  const [pruneResult, setPruneResult] = useState<string | null>(null);

  const API_BASE = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api').replace(/\/api\/?$/, '');
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('token')}` };

  const fetchStats = useCallback(async () => {
    setLoading(true);
    setPruneResult(null);
    try {
      const res = await fetch(`${API_BASE}/api/servers/${serverId}/docker-stats`, { method: 'POST', headers });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed');
      setStats(data);
    } catch (err: any) {
      showToast.error('Error', err.message || 'Failed to fetch stats');
    }
    setLoading(false);
  }, [serverId]);

  const handlePrune = async () => {
    setPruning(true);
    setPruneResult(null);
    try {
      const res = await fetch(`${API_BASE}/api/servers/${serverId}/docker-prune`, { method: 'POST', headers });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed');
      setPruneResult(data.message || 'Cleanup complete');
      showToast.success('Done', data.message || 'Docker cleaned up successfully');
      // Refresh stats after prune
      await fetchStats();
    } catch (err: any) {
      showToast.error('Error', err.message || 'Cleanup failed');
    }
    setPruning(false);
  };

  // Calculate reclaimable MB across all docker resources (excluding volumes)
  const totalReclaimableMB = stats ? Object.entries(stats.docker)
    .filter(([k]) => !k.includes('volume'))
    .reduce((sum, [, row]) => sum + parseBytes(row.reclaimable), 0) : 0;

  const hasIssue = totalReclaimableMB > 3072; // > 3GB reclaimable

  const isOffline = serverStatus === 'offline' || serverStatus === 'unreachable';

  useEffect(() => {
    if (!isOffline) fetchStats();
  }, [fetchStats, isOffline, refreshSignal]);

  return (
    <div className="space-y-5">

      {canRecover && (
        <div className="flex items-center justify-between gap-4 rounded-2xl border border-border bg-card p-5">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-muted/50 text-muted-foreground">
              <Unlock className="h-5 w-5" />
            </div>
            <div>
              <p className="text-sm font-semibold text-foreground">Locked out of your server?</p>
              <p className="text-xs text-muted-foreground">
                If a firewall rule or SSH config change locked you out, this automatically fixes it — no terminal needed.
              </p>
            </div>
          </div>
          <Button variant="outline" size="sm" onClick={onRecoverClick} disabled={recovering} className="shrink-0">
            {recovering ? 'Recovering…' : 'Recover Access'}
          </Button>
        </div>
      )}

      {isOffline && (
        <div className="rounded-xl border border-amber-200 dark:border-amber-800/50 bg-amber-50 dark:bg-amber-950/20 px-4 py-3 text-sm text-amber-700 dark:text-amber-400">
          Server is offline. Maintenance data unavailable.
        </div>
      )}

      {/* Alert */}

      {pruneResult && (
        <div className="flex items-center gap-2.5 rounded-xl border border-emerald-200 dark:border-emerald-800/50 bg-emerald-50 dark:bg-emerald-950/20 px-4 py-3">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
          <p className="text-sm text-emerald-700 dark:text-emerald-400">{pruneResult}</p>
        </div>
      )}


      {loading && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            {[...Array(3)].map((_, i) => (
              <div key={i} className="rounded-2xl border border-border bg-card p-5 space-y-3">
                <Skeleton className="h-3 w-24" />
                <Skeleton className="h-8 w-32" />
                <Skeleton className="h-1.5 w-full rounded-full" />
                <Skeleton className="h-3 w-40" />
              </div>
            ))}
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="col-span-2 rounded-2xl border border-border bg-card p-5 space-y-3">
              <Skeleton className="h-4 w-32" />
              {[...Array(4)].map((_, i) => <Skeleton key={i} className="h-8 w-full" />)}
            </div>
            <div className="rounded-2xl border border-border bg-card p-5 space-y-3">
              <Skeleton className="h-9 w-9 rounded-xl" />
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-3 w-full" />
              <Skeleton className="h-3 w-3/4" />
              <Skeleton className="h-9 w-full rounded-lg mt-auto" />
            </div>
          </div>
        </div>
      )}

      {stats && !loading && (
        <>
          {/* Stat cards */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            {/* Root Disk */}
            <div className="rounded-2xl border border-border bg-card p-5">
              <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Root Disk</p>
              <p className="mt-2 text-3xl font-bold tracking-tight text-foreground">{stats.disk.used} <span className="text-lg font-normal text-muted-foreground">/ {stats.disk.size}</span></p>
              <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div className={`h-full rounded-full ${pctColor(stats.disk.pct)}`}
                  style={{ width: stats.disk.pct }} />
              </div>
              <p className="mt-1.5 text-xs text-muted-foreground">{stats.disk.avail} available · {stats.disk.pct} used</p>
            </div>

            {/* Docker Reclaimable */}
            <div className={`rounded-2xl border p-5 ${hasIssue ? 'border-amber-200 dark:border-amber-800/50 bg-amber-50/50 dark:bg-amber-950/10' : 'border-border bg-card'}`}>
              <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Docker Reclaimable</p>
              <p className={`mt-2 text-3xl font-bold tracking-tight ${hasIssue ? 'text-amber-500' : 'text-foreground'}`}>
                {totalReclaimableMB >= 1024 ? `${(totalReclaimableMB / 1024).toFixed(1)} GB` : `${Math.round(totalReclaimableMB)} MB`}
              </p>
              <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div className={`h-full rounded-full ${hasIssue ? 'bg-amber-400' : 'bg-emerald-500'}`}
                  style={{ width: hasIssue ? '70%' : '20%' }} />
              </div>
              <p className="mt-1.5 text-xs text-muted-foreground">Unused Docker resources cleanup can reclaim</p>
            </div>

            {/* Build Cache */}
            <div className="rounded-2xl border border-border bg-card p-5">
              <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Build Cache</p>
              <p className="mt-2 text-3xl font-bold tracking-tight text-foreground">
                {stats.docker['build cache']?.size || stats.docker['build']?.size || '0B'}
              </p>
              <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full bg-blue-500" style={{ width: '100%', opacity: 0.3 }} />
              </div>
              <p className="mt-1.5 text-xs text-muted-foreground">
                {stats.docker['build cache']?.reclaimable || stats.docker['build']?.reclaimable || '0B'} reclaimable
              </p>
            </div>
          </div>

          {/* Docker storage breakdown + cleanup */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {/* Breakdown table */}
            <div className="col-span-2 rounded-2xl border border-border bg-card p-5">
              <div className="mb-4 flex items-center justify-between">
                <p className="text-sm font-semibold text-foreground">Docker Storage</p>
                <div className="flex items-center gap-2">
                  {stats.cached && (
                    <span className="text-[10px] text-muted-foreground">Cached · refreshes every 5 min</span>
                  )}
                  <button onClick={fetchStats} disabled={loading} className="text-muted-foreground hover:text-foreground transition-colors disabled:opacity-40">
                    <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                  </button>
                </div>
              </div>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border">
                    {['Type', 'Total', 'Active', 'Size', 'Reclaimable'].map((h) => (
                      <th key={h} className="pb-2 text-left text-[10px] font-semibold uppercase tracking-widest text-muted-foreground pr-4 last:pr-0">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(stats.docker).map(([key, row]) => (
                    <tr key={key} className="border-b border-border/40 last:border-0">
                      <td className="py-2.5 pr-4">
                        <span className="flex items-center gap-2 capitalize text-foreground font-medium">
                          <span className="text-muted-foreground">{DOCKER_ICONS[key.toLowerCase()] || <HardDrive className="h-4 w-4" />}</span>
                          {key}
                        </span>
                      </td>
                      <td className="py-2.5 pr-4 text-muted-foreground">{row.total}</td>
                      <td className="py-2.5 pr-4 text-muted-foreground">{row.active}</td>
                      <td className="py-2.5 pr-4 font-medium text-foreground">{row.size}</td>
                      <td className="py-2.5 text-emerald-500 font-medium">{row.reclaimable}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Cleanup card */}
            <div className="rounded-2xl border border-border bg-card p-5 flex flex-col">
              <div className="flex items-center gap-2.5 mb-3">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10">
                  <Trash2 className="h-4 w-4 text-primary" />
                </div>
                <div>
                  <p className="text-sm font-semibold text-foreground">Cleanup</p>
                  <p className="text-xs text-muted-foreground">Free space safely</p>
                </div>
              </div>
              <p className="text-xs text-muted-foreground mb-4 flex-1">
                Removes build cache, dangling images, and stopped containers. <strong className="text-foreground">Never touches running apps or volumes.</strong>
              </p>
              <Button onClick={handlePrune} disabled={pruning} className="w-full gap-2">
                {pruning ? 'Cleaning…' : 'Run Cleanup'}
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
