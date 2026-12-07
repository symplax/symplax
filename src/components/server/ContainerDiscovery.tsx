'use client';

import { useState, useCallback, useEffect } from 'react';

const API_BASE = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api').replace(/\/api\/?$/, '');
import { Loader2 } from 'lucide-react';
import { Icon } from '@iconify/react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { useServers } from '@/hooks/useServers';
import { useToast } from '@/hooks/use-toast';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { StatusDot } from '@/components/ui/StatusDot';
import ConversionModal from './ConversionModal';

interface ContainerDiscoveryProps {
  serverId: string;
}

interface DiscoveredContainer {
  id: string;
  name: string;
  image: string;
  status: string;
  running: boolean;
  restartPolicy: string;
  mounts: { type: string; source: string; destination: string; rw: boolean }[];
  ports: { container: string; host: string }[];
  envKeys: string[];
}

interface AdoptedDeployment {
  id: string;
  name: string;
  status: string;
  externalOrigin: boolean;
  isManaged: boolean;
  originType: string;
  conversionState: string | null;
  adoptionData: any;
}

/* ── Per-container icon/color ── */
const CONTAINER_STYLES: Record<string, { icon: string; color: string; bg: string }> = {
  nginx:    { icon: 'logos:nginx',        color: 'text-emerald-600', bg: 'bg-emerald-500/10' },
  postgres: { icon: 'logos:postgresql',   color: 'text-blue-600',    bg: 'bg-blue-500/10' },
  mysql:    { icon: 'logos:mysql-icon',   color: 'text-orange-500',  bg: 'bg-orange-500/10' },
  redis:    { icon: 'logos:redis',        color: 'text-red-500',     bg: 'bg-red-500/10' },
  mongo:    { icon: 'logos:mongodb-icon', color: 'text-green-600',   bg: 'bg-green-500/10' },
  node:     { icon: 'logos:nodejs-icon',  color: 'text-lime-600',    bg: 'bg-lime-500/10' },
  next:     { icon: 'logos:nextjs-icon',  color: 'text-foreground',  bg: 'bg-zinc-800' },
  react:    { icon: 'logos:react',        color: 'text-cyan-500',    bg: 'bg-cyan-500/10' },
  python:   { icon: 'logos:python',       color: 'text-blue-500',    bg: 'bg-blue-500/10' },
  laravel:  { icon: 'logos:laravel',      color: 'text-red-500',     bg: 'bg-red-500/10' },
};
const DEFAULT_STYLE = { icon: 'logos:docker-icon', color: 'text-sky-500', bg: 'bg-sky-500/10' };

function getContainerStyle(imageOrName: string) {
  const lower = imageOrName.toLowerCase();
  for (const key of Object.keys(CONTAINER_STYLES)) {
    if (lower.includes(key)) return CONTAINER_STYLES[key];
  }
  return DEFAULT_STYLE;
}

function formatImage(image: string): string {
  // Strip ECR / registry prefix, keep just "image:tag"
  const parts = image.split('/');
  const tag = parts[parts.length - 1];
  // If tag looks like a hash-based internal image, hide it
  if (/^app-[a-z0-9]{10,}/.test(tag)) return 'Internal image';
  return tag;
}

export default function ContainerDiscovery({ serverId }: ContainerDiscoveryProps) {
  const { scanContainers, adoptContainer, getActionStatus } = useServers();
  const { toast } = useToast();
  const [isScanning, setIsScanning] = useState(false);
  const [containers, setContainers] = useState<DiscoveredContainer[]>([]);
  const [adoptingIds, setAdoptingIds] = useState<Set<string>>(new Set());
  const [hasScanned, setHasScanned] = useState(false);
  const [isOpen, setIsOpen] = useState(true);

  const [conversionOpen, setConversionOpen] = useState(false);
  const [convertTarget, setConvertTarget] = useState<{
    deploymentId: string;
    containerName: string;
  } | null>(null);

  const [adoptedDeployments, setAdoptedDeployments] = useState<AdoptedDeployment[]>([]);

  const fetchAdoptedDeployments = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/servers/${serverId}`, { credentials: 'include' });
      if (!res.ok) return;
      const data = await res.json();
      const deployments: any[] = data.server?.deployments || [];
      setAdoptedDeployments(
        deployments.filter((d) => d.externalOrigin && d.originType !== 'converted')
      );
    } catch (err) {
      console.error('Failed to fetch adopted deployments', err);
    }
  }, [serverId]);

  useEffect(() => {
    fetchAdoptedDeployments();
  }, [fetchAdoptedDeployments]);

  const startScan = useCallback(async () => {
    setIsScanning(true);
    setHasScanned(true);
    setContainers([]);

    const res = await scanContainers(serverId);
    if (!res || !res.actionId) {
      toast({
        title: 'Scan failed',
        description: 'Could not trigger container discovery.',
        variant: 'destructive',
      });
      setIsScanning(false);
      return;
    }
    pollAction(res.actionId);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId]);

  const pollAction = useCallback(
    async (actionId: string) => {
      const check = async () => {
        const res = await getActionStatus(serverId, actionId);
        if (res?.action?.status === 'completed') {
          setContainers(res.action.result?.containers || []);
          setIsScanning(false);
          return true;
        }
        if (res?.action?.status === 'failed') {
          toast({
            title: 'Scan failed',
            description: 'The discovery process failed on the VPS.',
            variant: 'destructive',
          });
          setIsScanning(false);
          return true;
        }
        return false;
      };

      const interval = setInterval(async () => {
        const done = await check();
        if (done) clearInterval(interval);
      }, 2000);

      setTimeout(() => {
        clearInterval(interval);
        setIsScanning(false);
      }, 60000);
    },
    [serverId, getActionStatus, toast]
  );

  // Auto-scan on mount
  useEffect(() => {
    startScan();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleAdopt = async (container: DiscoveredContainer) => {
    setAdoptingIds((prev) => new Set(prev).add(container.id));
    const res = await adoptContainer(serverId, container);
    if (res?.success) {
      toast({
        title: 'Adoption successful',
        description: `${container.name} is now tracked in your dashboard.`,
      });
      setContainers((prev) => prev.filter((c) => c.id !== container.id));
      fetchAdoptedDeployments();
    } else {
      toast({
        title: 'Adoption failed',
        description: 'Failed to register the container.',
        variant: 'destructive',
      });
    }
    setAdoptingIds((prev) => {
      const next = new Set(prev);
      next.delete(container.id);
      return next;
    });
  };

  const openConversionModal = (deploymentId: string, containerName: string) => {
    setConvertTarget({ deploymentId, containerName });
    setConversionOpen(true);
  };

  /* ── Skeleton row ── */
  const SkeletonRow = () => (
    <div className="flex items-center justify-between px-4 py-4">
      <div className="flex items-center gap-3">
        <Skeleton className="h-10 w-10 rounded-lg" />
        <div className="space-y-1.5">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-3 w-24" />
        </div>
      </div>
      <div className="flex items-center gap-2">
        <Skeleton className="h-6 w-16 rounded-full" />
        <Skeleton className="h-6 w-12 rounded-full" />
        <Skeleton className="h-6 w-20 rounded-full" />
        <Skeleton className="h-8 w-16 rounded-lg" />
      </div>
    </div>
  );

  // Filter out containers managed by Symplax:
  // - symplax_app_* - deployed apps
  // - symplax_worker_* - their workers
  // - symplax-db-*  - provisioned databases
  // - adopted external containers (matched by adoptionData.id)
  const externalContainers = containers.filter(
    (c) =>
      !c.name.startsWith('symplax_app_') &&
      !c.name.startsWith('symplax_worker_') &&
      !c.name.startsWith('/symplax_worker_') &&
      !c.name.startsWith('symplax-db-') &&
      !c.name.startsWith('/symplax_app_') &&
      !c.name.startsWith('/symplax-db-') &&
      !adoptedDeployments.some((d) => d.adoptionData?.id === c.id)
  );
  const hiddenCount = containers.length - externalContainers.length;

  return (
    <>
      <div className="space-y-2">
        {/* ── Header row ── */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Icon icon="logos:docker-icon" className="h-4 w-4" />
            <span className="text-sm font-semibold text-foreground">Docker Containers</span>
            {hasScanned && externalContainers.length > 0 && (
              <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                {externalContainers.length} unmanaged
              </span>
            )}
          </div>
          <Button
            onClick={startScan}
            disabled={isScanning}
            size="sm"
            variant="ghost"
            className="h-8 w-8 p-0"
          >
            {isScanning ? <Loader2 className="h-4 w-4 animate-spin" /> : <Icon icon="tabler:refresh" className="h-4 w-4" />}
          </Button>
        </div>

        {/* ── Content ── */}
        <div>
          {isScanning ? (
            <div className="divide-y divide-border/60">
              <SkeletonRow />
              <SkeletonRow />
              <SkeletonRow />
            </div>
          ) : containers.length === 0 && hasScanned ? (
            <div className="flex flex-col items-center justify-center py-10 text-center">
              <Icon icon="logos:docker-icon" className="mb-3 h-10 w-10 opacity-20" />
              <p className="text-sm font-medium text-muted-foreground">No unmanaged containers</p>
              <p className="mt-1 text-xs text-muted-foreground/60">All Docker containers on this server are already managed by Symplax.</p>
            </div>
          ) : containers.length > 0 && externalContainers.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-10 text-center">
              <Icon icon="mdi:shield-check" className="mb-3 h-10 w-10 text-muted-foreground/30" />
              <p className="text-sm font-medium text-muted-foreground">All containers are managed</p>
              <p className="mt-1 text-xs text-muted-foreground/60">
                {hiddenCount} container{hiddenCount !== 1 ? 's' : ''} found — all already tracked in your dashboard.
              </p>
            </div>
          ) : externalContainers.length > 0 ? (
            <TooltipProvider>
              <div className="space-y-2">
                    {externalContainers.map((container) => {
                      const style = getContainerStyle(container.image);
                      const imageLabel = formatImage(container.image);
                      return (
                        <div
                          key={container.id}
                          className="group flex items-center gap-4 rounded-xl border border-border/50 bg-muted/10 p-4 transition-all hover:border-border hover:bg-muted/20"
                        >
                          {/* Icon */}
                          <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${style.bg}`}>
                            <Icon icon={style.icon} className={`h-5 w-5 ${style.color}`} />
                          </div>

                          {/* Name + image */}
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-semibold text-foreground">{container.name}</p>
                            <p className="truncate text-xs text-muted-foreground/60">{imageLabel}</p>
                          </div>

                          {/* Status + meta + action */}
                          <div className="flex items-center gap-2">
                            <StatusDot status={container.running ? 'online' : 'offline'} label={container.running ? 'Running' : 'Stopped'} />

                            {container.ports.length > 0 && (
                              <span className="rounded-lg border border-border/50 bg-muted/40 px-2 py-1 font-mono text-[10px] text-muted-foreground">
                                :{container.ports[0].host}
                              </span>
                            )}

                            {container.mounts.length > 0 && (
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <span className="cursor-default rounded-lg border border-border/50 bg-muted/40 px-2 py-1 text-[10px] text-muted-foreground">
                                    {container.mounts.length} vol
                                  </span>
                                </TooltipTrigger>
                                <TooltipContent className="max-w-xs">
                                  <p className="mb-1 text-[10px] font-bold">Mounts:</p>
                                  <ul className="space-y-0.5 text-[10px]">
                                    {container.mounts.map((m, idx) => (
                                      <li key={idx} className="truncate text-muted-foreground">{m.destination}</li>
                                    ))}
                                  </ul>
                                </TooltipContent>
                              </Tooltip>
                            )}

                            <Button
                              size="sm"
                              onClick={() => handleAdopt(container)}
                              disabled={adoptingIds.has(container.id)}
                              className="h-8 rounded-xl px-4 text-xs font-bold uppercase tracking-widest"
                            >
                              {adoptingIds.has(container.id) ? <Loader2 className="h-3 w-3 animate-spin" /> : 'Adopt'}
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
            </TooltipProvider>
          ) : (
            <div className="divide-y divide-border/60">
              <SkeletonRow />
              <SkeletonRow />
              <SkeletonRow />
            </div>
          )}
        </div>

        {/* ── Adopted Containers ── */}
        {adoptedDeployments.length > 0 && (
          <div className="space-y-2 pt-2">
            <div className="flex items-center gap-2">
              <Icon icon="mdi:shield-check" className="h-4 w-4 text-primary" />
              <span className="text-sm font-semibold text-foreground">Adopted Containers</span>
              <Badge variant="secondary" className="text-[10px]">{adoptedDeployments.length}</Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              Tracked but still running externally. Convert to take full control.
            </p>
            <div className="space-y-2">
              {adoptedDeployments.map((dep) => (
                <div key={dep.id}
                  className="group flex items-center gap-4 rounded-xl border border-border/50 bg-muted/10 p-4 transition-all hover:border-border hover:bg-muted/20">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/10">
                    <Icon icon="logos:docker-icon" className="h-5 w-5" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-foreground">{dep.name}</p>
                    <p className="text-xs text-muted-foreground/60">
                      External · {dep.conversionState === 'FAILED' ? 'Last conversion failed' : 'Not managed'}
                    </p>
                  </div>
                  <Button size="sm"
                    onClick={() => openConversionModal(dep.id, dep.adoptionData?.name || dep.name)}
                    className="h-8 gap-1.5 rounded-xl px-3 text-xs font-bold uppercase tracking-widest">
                    <Icon icon="tabler:bolt" className="h-3.5 w-3.5" />
                    Convert
                  </Button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {convertTarget && (
        <ConversionModal
          open={conversionOpen}
          onOpenChange={(open) => {
            setConversionOpen(open);
            if (!open) fetchAdoptedDeployments();
          }}
          serverId={serverId}
          deploymentId={convertTarget.deploymentId}
          containerName={convertTarget.containerName}
        />
      )}
    </>
  );
}
