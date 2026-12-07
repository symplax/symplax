'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Icon } from '@iconify/react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StatusDot } from '@/components/ui/StatusDot';
import { useToast } from '@/hooks/use-toast';
import { apiCall } from '@/lib/api';

type DiscoveryService = {
  id: string;
  source: 'docker' | 'pm2' | 'systemd';
  category: 'docker_app' | 'database' | 'proxy' | 'vpn' | 'process' | 'service';
  name: string;
  status: string;
  manageable: boolean;
  metadata?: { image?: string; ports?: Array<{ container: string; host?: string }>; mountCount?: number; unit?: string; description?: string; scriptPath?: string; cpu?: number; memory?: number; uptime?: number;
    /** Set when this container is a leftover from a Symplax app that was deleted. */
    orphanedFromDeploymentId?: string };
};

type Discovery = { id: string; completedAt: string | null; services: DiscoveryService[] };

const categoryDetails: Record<DiscoveryService['category'], { label: string; icon: string; className: string }> = {
  docker_app: { label: 'Docker app', icon: 'logos:docker-icon', className: 'text-sky-500' },
  database: { label: 'Database', icon: 'tabler:database', className: 'text-blue-500' },
  proxy: { label: 'Proxy service', icon: 'tabler:arrows-exchange', className: 'text-violet-500' },
  vpn: { label: 'VPN service', icon: 'tabler:shield-lock', className: 'text-emerald-500' },
  process: { label: 'PM2 process', icon: 'tabler:terminal-2', className: 'text-amber-500' },
  service: { label: 'System service', icon: 'tabler:settings-cog', className: 'text-muted-foreground' },
};

function formatImage(image?: string) {
  if (!image) return 'Internal Docker image';
  const name = image.split('/').pop() || image;
  return /^app-[a-z0-9]{10,}/i.test(name) ? 'Internal Docker image' : name;
}

function formatUptime(seconds?: number) {
  if (seconds == null) return null;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86400)}d`;
}

export default function ServiceDiscovery({ serverId }: { serverId: string }) {
  const { toast } = useToast();
  const router = useRouter();
  const [discovery, setDiscovery] = useState<Discovery | null>(null);
  const [supported, setSupported] = useState(true);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiCall<{ discovery: Discovery | null; supported: boolean }>(`/servers/${serverId}/discovery`);
      setDiscovery(data.discovery);
      setSupported(data.supported);
      return data;
    } catch {
      toast({ title: 'Could not load discovery', description: 'Please try again.', variant: 'destructive' });
      return null;
    } finally {
      setLoading(false);
    }
  }, [serverId, toast]);

  const startScan = useCallback(async () => {
    setScanning(true);
    try {
      const started = await apiCall<{ actionId: string }>(`/servers/${serverId}/discover`, { method: 'POST' });
      const deadline = Date.now() + 45_000;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        const action = await apiCall<{ action: { status: string } }>(`/servers/${serverId}/actions/${started.actionId}`);
        if (action.action.status === 'completed') {
          await load();
          return;
        }
        if (action.action.status === 'failed') throw new Error('The server could not complete discovery.');
      }
      throw new Error('Discovery is taking longer than expected. Refresh in a moment.');
    } catch (error) {
      toast({ title: 'Discovery could not run', description: error instanceof Error ? error.message : 'Please try again.', variant: 'destructive' });
    } finally {
      setScanning(false);
    }
  }, [load, serverId, toast]);

  /**
   * How old a stored scan may be before opening the tab triggers a fresh one.
   *
   * The endpoint returns the last completed scan, so without this the tab is a
   * snapshot that never changes: containers removed from the server stayed
   * listed, with an Add to Symplax button for something that no longer exists.
   * There is no manual refresh either, that control was removed from the
   * header, so opening the tab has to be the refresh.
   *
   * Two minutes is long enough that clicking between tabs does not rescan
   * repeatedly, and short enough that what is on screen matches the server.
   */
  const STALE_AFTER_MS = 2 * 60 * 1000;

  useEffect(() => {
    load().then((data) => {
      if (!data?.supported) return;
      if (!data.discovery) return startScan();
      const completed = data.discovery.completedAt ? Date.parse(data.discovery.completedAt) : 0;
      // Rescans behind the cached list rather than blanking it, so the tab has
      // something to show while the server is asked again.
      if (!completed || Date.now() - completed > STALE_AFTER_MS) startScan();
    });
  }, [load, startScan]);

  const addToSymplax = async (service: DiscoveryService) => {
    if (!discovery) return;
    setAdding(service.id);
    try {
      const res = await apiCall<{ deployment: { id: string } }>(
        `/servers/${serverId}/adopt-discovery-service`,
        {
          method: 'POST',
          body: JSON.stringify({ discoveryId: discovery.id, serviceId: service.id }),
        }
      );
      // Go to the app that was just created.
      //
      // This used to toast and rescan, leaving the user on the same tab with
      // the row gone and no idea where it went. It said "tracked in Projects",
      // which was wrong as well: an adopted container lands under Apps, on the
      // External Apps tab, and finding it meant knowing that tab existed.
      toast({ title: 'Added to Symplax', description: `${service.name} is now tracked as an app.` });
      if (res?.deployment?.id) {
        router.push(`/dashboard/apps/${res.deployment.id}`);
        return;
      }
      await startScan();
    } catch (error) {
      toast({ title: 'Could not add app', description: error instanceof Error ? error.message : 'Please try again.', variant: 'destructive' });
    } finally {
      setAdding(null);
    }
  };

  const services = discovery?.services || [];
  const available = services.filter((service) => service.manageable);
  const detected = services.filter((service) => !service.manageable);

  const ServiceRow = ({ service }: { service: DiscoveryService }) => {
    const details = categoryDetails[service.category] || categoryDetails.service;
    const running = ['running', 'online', 'active'].includes(service.status);
    const port = service.metadata?.ports?.[0]?.host;
    // A container Symplax built whose app no longer exists is not something the
    // user set up outside Symplax, it is our own leftover, and saying "Internal
    // Docker image" about it hides a cleanup that never finished.
    const orphaned = Boolean(service.metadata?.orphanedFromDeploymentId);
    const secondary = orphaned
      ? 'Left over from a deleted Symplax app, still running'
      : service.source === 'docker'
      ? `${formatImage(service.metadata?.image)}${port ? ` · port ${port}` : ' · no public port detected'}`
      : service.source === 'pm2'
        ? `${service.metadata?.scriptPath?.split('/').pop() || 'Process'}${service.metadata?.uptime != null ? ` · up ${formatUptime(service.metadata.uptime)}` : ''}`
        : service.metadata?.description || service.metadata?.unit || details.label;

    // Source decides what is worth showing: a container's published ports and
    // whether it has mounts, a PM2 process's cpu and memory.
    const pills: string[] = [];
    if (service.source === 'docker') {
      for (const p of service.metadata?.ports?.slice(0, 2) ?? []) {
        pills.push(p.host ? `${p.host}:${p.container}` : p.container);
      }
      const mounts = service.metadata?.mountCount ?? 0;
      if (mounts > 0) pills.push(`${mounts} mount${mounts === 1 ? '' : 's'}`);
    } else if (service.source === 'pm2') {
      if (service.metadata?.cpu != null) pills.push(`${service.metadata.cpu}% cpu`);
      if (service.metadata?.memory) pills.push(`${Math.round(service.metadata.memory / 1024 / 1024)}MB`);
    }
    return (
      <div className="group flex flex-wrap items-center gap-3 rounded-xl border border-border/50 bg-muted/10 p-3 transition-all hover:border-border hover:bg-muted/20 sm:flex-nowrap sm:gap-4 sm:p-4">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-background">
          <Icon icon={details.icon} className={`h-5 w-5 ${details.className}`} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <p className="truncate text-sm font-semibold text-foreground">{service.name}</p>
            {orphaned && (
              <span className="shrink-0 rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-px text-[10px] font-medium text-amber-600 dark:text-amber-400">
                orphaned
              </span>
            )}
          </div>
          <p className={`truncate text-xs ${orphaned ? 'text-amber-600/80 dark:text-amber-400/70' : 'text-muted-foreground/70'}`}>
            {secondary}
          </p>
        </div>

        {/* The facts that decide whether a row is worth adopting: which port it
            answers on and whether it has data mounted. The first version put
            these in the secondary line, where the port was truncated away on
            anything but a wide screen. Hidden below sm, where the name and the
            action matter more than the detail. */}
        <div className="hidden shrink-0 items-center gap-1.5 sm:flex">
          {pills.map((pill) => (
            <span
              key={pill}
              className="rounded-lg border border-border/50 bg-muted/40 px-2 py-1 font-mono text-[10px] text-muted-foreground"
            >
              {pill}
            </span>
          ))}
        </div>

        <div className="ml-[52px] sm:ml-0">
          <StatusDot status={running ? 'online' : 'offline'} label={running ? 'Running' : service.status} />
        </div>
        {service.manageable && (
          <Button size="sm" onClick={() => addToSymplax(service)} disabled={adding === service.id} className="ml-auto h-8 rounded-xl px-3 text-xs font-semibold">
            {adding === service.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Add to Symplax'}
          </Button>
        )}
      </div>
    );
  };

  /**
   * A titled group with an icon and a count, matching the panels this replaced.
   * Plain text headings read as a wall once there are two of them, and the icon
   * is what makes a section identifiable before the words are read.
   */
  const Section = ({
    icon,
    iconClass,
    title,
    hint,
    items,
  }: {
    icon: string;
    iconClass: string;
    title: string;
    hint: string;
    items: DiscoveryService[];
  }) => (
    <section className="space-y-3">
      <div>
        <div className="flex items-center gap-2">
          <Icon icon={icon} className={`h-4 w-4 ${iconClass}`} />
          <span className="text-sm font-semibold text-foreground">{title}</span>
          <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
            {items.length}
          </span>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
      </div>
      <div className="space-y-2">
        {items.map((service) => (
          <ServiceRow key={service.id} service={service} />
        ))}
      </div>
    </section>
  );

  if (loading && !discovery) return <div className="py-12 text-center text-sm text-muted-foreground">Scanning this server for services…</div>;
  if (!supported) return <div className="rounded-xl border border-border bg-muted/20 p-6 text-center"><p className="font-medium">Update the Symplax agent to discover services</p><p className="mt-1 text-sm text-muted-foreground">This server needs agent version 2.1.33 or newer.</p></div>;

  return (
    <div className="space-y-8">
      {available.length > 0 && (
        <Section
          icon="logos:docker-icon"
          iconClass=""
          title="Docker Containers"
          hint="Running Docker apps can be tracked here without changing the container."
          items={available}
        />
      )}

      {detected.length > 0 && (
        <Section
          icon="tabler:radar"
          iconClass="text-muted-foreground"
          title="Detected services"
          hint="These stay managed outside Symplax. We show their status without changing them."
          items={detected}
        />
      )}

      {!services.length && !scanning && <div className="rounded-xl border border-dashed border-border p-10 text-center"><Icon icon="tabler:search" className="mx-auto h-8 w-8 text-muted-foreground/40" /><p className="mt-3 text-sm font-medium">Nothing external found</p><p className="mt-1 text-xs text-muted-foreground">Apps already managed by Symplax are not listed here.</p></div>}
    </div>
  );
}
