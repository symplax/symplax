'use client';

import { useState, useCallback, useEffect } from 'react';
import { Loader2 } from 'lucide-react';
import { Icon } from '@iconify/react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useServers } from '@/hooks/useServers';
import { useToast } from '@/hooks/use-toast';
import { StatusDot } from '@/components/ui/StatusDot';

interface SystemdService {
  unit: string;
  active: string;
  sub: string;
  description: string;
  execPath: string;
  pid: string;
}

function getServiceIcon(unit: string, execPath: string): { icon: string; bg: string; color: string } {
  const n = (unit + execPath).toLowerCase();
  if (n.includes('nginx'))   return { icon: 'logos:nginx',        bg: 'bg-emerald-500/10', color: 'text-emerald-600' };
  if (n.includes('postgres'))return { icon: 'logos:postgresql',   bg: 'bg-blue-500/10',    color: 'text-blue-600' };
  if (n.includes('mysql'))   return { icon: 'logos:mysql-icon',   bg: 'bg-orange-500/10',  color: 'text-orange-500' };
  if (n.includes('redis'))   return { icon: 'logos:redis',        bg: 'bg-red-500/10',     color: 'text-red-500' };
  if (n.includes('mongo'))   return { icon: 'logos:mongodb-icon', bg: 'bg-green-500/10',   color: 'text-green-600' };
  if (n.includes('node') || n.includes('npm'))
                             return { icon: 'logos:nodejs-icon',  bg: 'bg-lime-500/10',    color: 'text-lime-600' };
  if (n.includes('python') || n.includes('gunicorn') || n.includes('uvicorn'))
                             return { icon: 'logos:python',       bg: 'bg-blue-500/10',    color: 'text-blue-500' };
  if (n.includes('php') || n.includes('fpm'))
                             return { icon: 'logos:php',          bg: 'bg-purple-500/10',  color: 'text-purple-500' };
  if (n.includes('apache') || n.includes('httpd'))
                             return { icon: 'logos:apache',       bg: 'bg-red-500/10',     color: 'text-red-600' };
  if (n.includes('docker') || n.includes('containerd'))
                             return { icon: 'logos:docker-icon',  bg: 'bg-sky-500/10',     color: 'text-sky-500' };
  if (n.includes('pm2'))     return { icon: 'logos:nodejs-icon',  bg: 'bg-lime-500/10',    color: 'text-lime-600' };
  if (n.includes('ufw') || n.includes('fail2ban'))
                             return { icon: 'tabler:shield-check', bg: 'bg-blue-500/10',   color: 'text-blue-500' };
  return                            { icon: 'tabler:settings-cog', bg: 'bg-muted/40',      color: 'text-muted-foreground' };
}

function getStatusStyle(active: string, sub: string) {
  if (sub === 'running') {
    return {
      pill: 'border-emerald-500/20 bg-emerald-500/10',
      dot: 'animate-pulse bg-emerald-500',
      text: 'text-emerald-600 dark:text-emerald-400',
    };
  }
  if (active === 'failed' || sub === 'failed') {
    return {
      pill: 'border-destructive/20 bg-destructive/10',
      dot: 'bg-destructive',
      text: 'text-destructive',
    };
  }
  if (sub === 'exited') {
    return {
      pill: 'border-amber-500/20 bg-amber-500/10',
      dot: 'bg-amber-500',
      text: 'text-amber-600 dark:text-amber-400',
    };
  }
  // dead / inactive / unknown
  return {
    pill: 'border-border/50 bg-muted/40',
    dot: 'bg-muted-foreground/40',
    text: 'text-muted-foreground/80',
  };
}

export default function SystemdDiscovery({ serverId }: { serverId: string }) {
  const { scanSystemd, getActionStatus } = useServers();
  const { toast } = useToast();
  const [isScanning, setIsScanning] = useState(false);
  const [services, setServices] = useState<SystemdService[]>([]);
  const [hasScanned, setHasScanned] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isOpen, setIsOpen] = useState(true);

  const pollAction = useCallback(async (actionId: string) => {
    const check = async () => {
      const res = await getActionStatus(serverId, actionId);
      if (res?.action?.status === 'completed') {
        const result = res.action.result;
        setServices(result?.services || []);
        if (result?.error) setError(result.error);
        setIsScanning(false);
        setHasScanned(true);
        return true;
      }
      if (res?.action?.status === 'failed') {
        toast({ title: 'Scan failed', description: 'Could not scan systemd services.', variant: 'destructive' });
        setIsScanning(false);
        setHasScanned(true);
        return true;
      }
      return false;
    };

    const interval = setInterval(async () => {
      const done = await check();
      if (done) clearInterval(interval);
    }, 2000);

    setTimeout(() => { clearInterval(interval); setIsScanning(false); }, 60000);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId]);

  const startScan = useCallback(async () => {
    setIsScanning(true);
    setHasScanned(false);
    setServices([]);
    setError(null);
    const res = await scanSystemd(serverId);
    if (!res?.actionId) {
      toast({ title: 'Scan failed', description: 'Could not trigger systemd discovery.', variant: 'destructive' });
      setIsScanning(false);
      return;
    }
    pollAction(res.actionId);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId]);

  useEffect(() => { startScan();   }, []);

  const SkeletonRow = () => (
    <div className="flex items-center gap-4 rounded-xl border border-border/50 bg-muted/10 p-4">
      <Skeleton className="h-10 w-10 shrink-0 rounded-xl" />
      <div className="flex-1 space-y-1.5">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-3 w-56" />
      </div>
      <Skeleton className="h-6 w-16 rounded-full" />
    </div>
  );

  const runningCount = services.filter(s => s.sub === 'running').length;

  return (
    <div className="space-y-3">
      {/* Header row */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Icon icon="tabler:settings-cog" className="h-4 w-4 text-violet-500" />
          <span className="text-sm font-semibold text-foreground">Systemd Services</span>
          {hasScanned && services.length > 0 && (
            <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
              {services.length} · {runningCount} running
            </span>
          )}
        </div>
        <Button onClick={startScan} disabled={isScanning} size="sm" variant="ghost" className="h-8 w-8 p-0">
          {isScanning ? <Loader2 className="h-4 w-4 animate-spin" /> : <Icon icon="tabler:refresh" className="h-4 w-4" />}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Background services running on this server outside of Symplax. Read-only visibility.
      </p>

      <div>
          {error && (
            <div className="mb-3 rounded-xl border border-destructive/20 bg-destructive/10 p-3 text-xs text-destructive">{error}</div>
          )}

          {/* Scanning skeleton */}
          {isScanning && (
            <div className="space-y-2">
              <SkeletonRow />
              <SkeletonRow />
              <SkeletonRow />
            </div>
          )}

          {/* Empty state */}
          {!isScanning && hasScanned && services.length === 0 && (
            <div className="flex flex-col items-center justify-center py-10 text-center">
              <Icon icon="tabler:settings-cog" className="mb-3 h-10 w-10 text-muted-foreground/30" />
              <p className="text-sm font-medium text-muted-foreground">No external services found</p>
              <p className="mt-1 text-xs text-muted-foreground/60">All detected services are already managed by Symplax.</p>
            </div>
          )}

          {/* Initial skeleton before first scan */}
          {!isScanning && !hasScanned && (
            <div className="space-y-2">
              <SkeletonRow />
              <SkeletonRow />
            </div>
          )}

          {/* Services list */}
          {!isScanning && services.length > 0 && (
            <div className="space-y-2">
              {services.map((svc) => {
                const { icon, bg, color } = getServiceIcon(svc.unit, svc.execPath);
                const status = getStatusStyle(svc.active, svc.sub);
                return (
                  <div
                    key={svc.unit}
                    className="group flex items-center gap-4 rounded-xl border border-border/50 bg-muted/10 p-4 transition-all hover:border-border hover:bg-muted/20"
                  >
                    {/* Icon */}
                    <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${bg}`}>
                      <Icon icon={icon} className={`h-5 w-5 ${color}`} />
                    </div>

                    {/* Info */}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-foreground">{svc.unit}</p>
                      <p className="truncate text-xs text-muted-foreground/60">
                        {svc.description || svc.execPath || 'No description'}
                      </p>
                    </div>

                    {/* Status */}
                    <StatusDot
                      status={svc.sub === 'running' ? 'online' : svc.sub === 'failed' ? 'error' : 'offline'}
                      label={(svc.sub || svc.active).charAt(0).toUpperCase() + (svc.sub || svc.active).slice(1)}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>
    </div>
  );
}
