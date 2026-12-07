'use client';

import { useState, useCallback, useEffect } from 'react';
import { Loader2 } from 'lucide-react';
import { Icon } from '@iconify/react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useServers } from '@/hooks/useServers';
import { StatusDot } from '@/components/ui/StatusDot';

interface Pm2App {
  name: string;
  pmId: number;
  status: string;
  memory: number;
  cpu: number;
  uptime: number;
  port: number | null;
  scriptPath: string;
}

function getPm2Icon(name: string): { icon: string; bg: string; color: string } {
  const n = name.toLowerCase();
  if (n.includes('next'))     return { icon: 'logos:nextjs-icon',   bg: 'bg-zinc-800',       color: 'text-white' };
  if (n.includes('react'))    return { icon: 'logos:react',          bg: 'bg-cyan-500/10',    color: 'text-cyan-500' };
  if (n.includes('laravel'))  return { icon: 'logos:laravel',        bg: 'bg-red-500/10',     color: 'text-red-500' };
  if (n.includes('python') || n.includes('django') || n.includes('flask'))
                              return { icon: 'logos:python',          bg: 'bg-blue-500/10',    color: 'text-blue-500' };
  if (n.includes('go') || n.includes('golang'))
                              return { icon: 'logos:go',              bg: 'bg-cyan-500/10',    color: 'text-cyan-600' };
  if (n.includes('node') || n.includes('api') || n.includes('express') || n.includes('server'))
                              return { icon: 'logos:nodejs-icon',     bg: 'bg-lime-500/10',    color: 'text-lime-600' };
  return                             { icon: 'tabler:terminal-2',     bg: 'bg-amber-500/10',   color: 'text-amber-500' };
}

function formatUptime(seconds: number) {
  if (seconds < 60)    return `${seconds}s`;
  if (seconds < 3600)  return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
  return `${Math.floor(seconds / 86400)}d ${Math.floor((seconds % 86400) / 3600)}h`;
}

function formatMemory(bytes: number) {
  return `${(bytes / 1024 / 1024).toFixed(0)} MB`;
}

export default function Pm2LegacyDiscovery({ serverId }: { serverId: string }) {
  const [scanning, setScanning]   = useState(false);
  const [scanned, setScanned]     = useState(false);
  const [installed, setInstalled] = useState(true);
  const [apps, setApps]           = useState<Pm2App[]>([]);
  const [error, setError]         = useState<string | null>(null);
  const [isOpen, setIsOpen]       = useState(true);
  const { scanPm2 } = useServers();

  const handleScan = useCallback(async () => {
    setScanning(true);
    setError(null);
    try {
      const res = await scanPm2(serverId);
      if (res?.success && res.data) {
        setInstalled(res.data.installed);
        setApps(res.data.apps || []);
        if (res.data.error) setError(res.data.error);
      } else {
        setError('Failed to scan PM2');
      }
      setScanned(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unknown error');
    } finally {
      setScanning(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId]);

  useEffect(() => { handleScan();   }, []);

  const showSkeleton = scanning || (!scanned && !error);

  return (
    <div className="space-y-3">
      {/* Header row */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Icon icon="tabler:terminal-2" className="h-4 w-4 text-amber-500" />
          <span className="text-sm font-semibold text-foreground">PM2 Processes</span>
          {scanned && apps.length > 0 && (
            <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
              {apps.length}
            </span>
          )}
        </div>
        <Button onClick={handleScan} disabled={scanning} size="sm" variant="ghost" className="h-8 w-8 p-0">
          {scanning ? <Loader2 className="h-4 w-4 animate-spin" /> : <Icon icon="tabler:refresh" className="h-4 w-4" />}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Apps managed by PM2 outside of Symplax. Not controlled by Symplax.
      </p>

      <div>
        {error && !apps.length && (
          <div className="mb-3 rounded-xl border border-destructive/20 bg-destructive/10 p-3 text-xs text-destructive">{error}</div>
        )}

        {/* Skeleton */}
        {showSkeleton && (
          <div className="space-y-2">
            {[...Array(2)].map((_, i) => (
              <div key={i} className="flex items-center gap-4 rounded-xl border border-border/50 bg-muted/20 p-4">
                <Skeleton className="h-10 w-10 shrink-0 rounded-xl" />
                <div className="flex-1 space-y-1.5">
                  <Skeleton className="h-4 w-32" />
                  <Skeleton className="h-3 w-20" />
                </div>
                <Skeleton className="h-6 w-16 rounded-full" />
                <Skeleton className="h-3 w-24" />
                <Skeleton className="h-4 w-14" />
              </div>
            ))}
          </div>
        )}

        {/* Not installed */}
        {scanned && !installed && !error && !scanning && (
          <div className="flex flex-col items-center justify-center py-10 text-center">
            <Icon icon="tabler:terminal-2" className="mb-3 h-10 w-10 text-muted-foreground/30" />
            <p className="text-sm font-medium text-muted-foreground">PM2 not detected</p>
            <p className="mt-1 text-xs text-muted-foreground/60">This server is not running PM2 globally.</p>
          </div>
        )}

        {/* No apps */}
        {scanned && installed && apps.length === 0 && !error && !scanning && (
          <div className="flex flex-col items-center justify-center py-10 text-center">
            <Icon icon="tabler:terminal-2" className="mb-3 h-10 w-10 text-muted-foreground/30" />
            <p className="text-sm font-medium text-muted-foreground">No PM2 processes</p>
            <p className="mt-1 text-xs text-muted-foreground/60">PM2 is installed but no apps are running.</p>
          </div>
        )}

        {/* Apps */}
        {apps.length > 0 && !scanning && (
          <div className="space-y-2">
            {apps.map((app) => {
              const { icon, bg, color } = getPm2Icon(app.name);
              const isOnline = app.status === 'online';
              return (
                <div
                  key={app.pmId}
                  className="group flex items-center gap-4 rounded-xl border border-border/50 bg-muted/10 p-4 transition-all hover:border-border hover:bg-muted/20"
                >
                  {/* Icon */}
                  <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${bg}`}>
                    <Icon icon={icon} className={`h-5 w-5 ${color}`} />
                  </div>

                  {/* Name + port */}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-foreground">{app.name}</p>
                    <p className="text-xs text-muted-foreground/60">
                      {app.port ? `port ${app.port}` : 'no port'}
                      {app.scriptPath && <span className="ml-2 font-mono">{app.scriptPath.split('/').pop()}</span>}
                    </p>
                  </div>

                  {/* Status */}
                  <StatusDot
                    status={isOnline ? 'online' : 'offline'}
                    label={app.status.charAt(0).toUpperCase() + app.status.slice(1)}
                  />

                  {/* Metrics */}
                  <div className="flex items-center gap-3 rounded-xl border border-border/30 bg-muted/20 px-3 py-2">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[10px] uppercase tracking-wider text-muted-foreground/50">CPU</span>
                      <span className="font-mono text-[11px] text-foreground">{app.cpu}%</span>
                    </div>
                    <div className="h-3 w-px bg-border/50" />
                    <div className="flex items-center gap-1.5">
                      <span className="text-[10px] uppercase tracking-wider text-muted-foreground/50">RAM</span>
                      <span className="font-mono text-[11px] text-foreground">{formatMemory(app.memory)}</span>
                    </div>
                    <div className="h-3 w-px bg-border/50" />
                    <div className="flex items-center gap-1.5">
                      <span className="text-[10px] uppercase tracking-wider text-muted-foreground/50">UP</span>
                      <span className="font-mono text-[11px] text-foreground">{formatUptime(app.uptime)}</span>
                    </div>
                  </div>
                </div>
              );
            })}
            {error && (
              <p className="pt-2 text-xs text-destructive">{error}</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
