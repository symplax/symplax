'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { Icon } from '@iconify/react';
import { motion } from 'framer-motion';
import {
  RefreshCw,
  Search,
  Loader2,
  AlertTriangle,
  Package,
  CheckCircle,
  Server as ServerIcon,
  BookOpen,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Sheet,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import MetricCard from '@/components/dashboard/MetricCard';
import { StatusDot } from '@/components/ui/StatusDot';
import { marketplaceStyleFor } from '@/lib/marketplace-apps';
import { apiCall } from '@/lib/api';
import { showToast } from '@/lib/toast-utils';
import { getOsIcon } from '@/lib/os-icon';

// ── Types ─────────────────────────────────────────────────────────────────────

interface MarketplaceApp {
  key: string;
  name: string;
  tagline: string;
  category: string;
  version: string;
  image: string;
  requiresDatabase: 'mysql' | 'postgres' | null;
  minMemoryMb: number | null;
  adminPath: string | null;
  docsUrl?: string;
}

interface ServerRow {
  id: string;
  name: string;
  os?: string;
  status: string;
  ipAddress: string;
  agentVersion: string | null;
  /** Total RAM the agent reported. Null on a server that has not reported yet. */
  memoryMb?: number | null;
}

// Shared with AppCard: a marketplace app is drawn the same way whether you are
// browsing the catalog or looking at it on the Apps page.
const styleFor = (key: string) => {
  const st = marketplaceStyleFor(key)!;
  return { icon: st.icon, bg: st.bgFill, color: st.color };
};

/**
 * Strip the registry so the reference does not read as a web address.
 * `docker.io/louislam/uptime-kuma:1` looks like a URL and is not one - pasting
 * it into a browser 404s, which is exactly what happened. The short form reads
 * as what it is: an image name and tag.
 */
function shortImage(image: string): string {
  // `library/` is Docker's internal namespace for official images and nobody
  // types it - `docker pull ghost:5` is the real form, and the publisher line
  // already says "Docker Official".
  return image.replace(/^docker\.io\//, '').replace(/^library\//, '');
}

/**
 * The image's actual page on Docker Hub. Official images live under `_/name`,
 * everything else under `r/owner/name`. Verified both forms resolve.
 */
function dockerHubUrl(image: string): string {
  // Built from the full reference, not shortImage's display form, so stripping
  // `library/` for display cannot change where the link points.
  const path = image.replace(/^docker\.io\//, '').split(':')[0];
  const [owner, ...rest] = path.split('/');
  if (rest.length === 0) return `https://hub.docker.com/_/${owner}`;
  return owner === 'library'
    ? `https://hub.docker.com/_/${rest.join('/')}`
    : `https://hub.docker.com/r/${path}`;
}

/**
 * Who publishes the image, from its path. `library` is Docker Hub's namespace
 * for official images, which is worth saying plainly rather than showing.
 */
function publisherOf(image: string): string {
  const parts = image.replace(/^docker\.io\//, '').split('/');
  if (parts.length < 2) return 'Docker Hub';
  return parts[0] === 'library' ? 'Docker Official' : parts[0];
}

const CATEGORY_LABEL: Record<string, string> = {
  automation: 'Automation',
  cms: 'CMS',
  monitoring: 'Monitoring',
  analytics: 'Analytics',
  developer: 'Developer',
  security: 'Security',
};

const labelFor = (c: string) => CATEGORY_LABEL[c] ?? c.charAt(0).toUpperCase() + c.slice(1);

/**
 * What this catalog entry's own installs are currently doing, expressed in the
 * same status vocabulary StatusDot uses everywhere else.
 *
 * A failure wins over a healthy one on purpose: if you have two copies of an app
 * and one is broken, the card should point at the problem rather than reassure
 * you with the green one.
 */
function installState(rows: any[]): { status: string; label: string } | null {
  if (rows.length === 0) return null;
  const failed = rows.filter((d) => d.status === 'failed').length;
  const running = rows.filter((d) => d.status === 'deployed').length;
  const count = `${rows.length} installed`;
  if (failed > 0) return { status: 'failed', label: `${count} · ${failed} failed` };
  if (running === rows.length) return { status: 'deployed', label: `${count} · running` };
  if (running > 0) return { status: 'deploying', label: `${count} · ${running} running` };
  return { status: 'deploying', label: `${count} · starting up` };
}


/** Numeric dotted compare, mirroring meetsMinimumVersion on the server. */
function meetsMinimumVersion(version: string | null, minimum: string): boolean {
  if (!version) return false;
  const a = version.trim().split('.').map((n) => parseInt(n, 10));
  const b = minimum.trim().split('.').map((n) => parseInt(n, 10));
  if (a.some(Number.isNaN)) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return true;
}

// ── Install progress ──────────────────────────────────────────────────────────

type InstallPhase = 'idle' | 'working' | 'done' | 'error';

// ── Skeleton ──────────────────────────────────────────────────────────────────
// A structured stand-in for the real card rather than one filled rectangle at a
// hardcoded height. The old version was `h-[236px]`, a number that was only
// ever right for one breakpoint and one card body: a two-line tagline, a
// database chip or a longer name all change the real height, so the page
// reflowed on load. Building it from the same pieces as the card means it tracks
// those changes instead of needing the magic number re-measured.
//
// Three placeholders, not six: unlike Apps or Databases this list is a fixed
// catalog, so an over-long skeleton would promise more than ever arrives.
function MarketplaceSkeleton({ view }: { view: 'grid' | 'list' }) {
  if (view === 'list')
    return (
      <div className="space-y-2">
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className="flex items-center gap-4 rounded-xl border border-border bg-card p-4"
          >
            <Skeleton className="h-10 w-10 shrink-0 rounded-lg" />
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton className="h-4 w-36" />
              <Skeleton className="h-3 w-52" />
            </div>
            <Skeleton className="hidden h-3 w-40 shrink-0 lg:block" />
            <Skeleton className="h-8 w-20 shrink-0 rounded-lg" />
          </div>
        ))}
      </div>
    );
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {[0, 1, 2].map((i) => (
        <div
          key={i}
          className="flex flex-col overflow-hidden rounded-2xl border border-border bg-card"
        >
          {/* p-5 on the inner wrapper, matching the card: the border sits
              outside the padding there, not on the padded box. */}
          <div className="flex flex-1 flex-col p-5">
            <div className="mb-4 flex items-start justify-between">
              <Skeleton className="h-11 w-11 rounded-xl" />
              <Skeleton className="h-5 w-16 rounded-md" />
            </div>
            <Skeleton className="h-5 w-28" />
            {/* Category and requirement chips */}
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              <Skeleton className="h-5 w-20 rounded-md" />
              <Skeleton className="h-5 w-16 rounded-md" />
            </div>
            {/* The tagline runs to two clamped lines */}
            <div className="mt-3 flex-1 space-y-1.5">
              <Skeleton className="h-3 w-full" />
              <Skeleton className="h-3 w-4/5" />
            </div>
            {/* Image reference line */}
            <Skeleton className="mt-3 h-3 w-44" />
            {/* Install action + docs button */}
            <div className="mt-4 flex items-center gap-2">
              <Skeleton className="h-9 flex-1 rounded-xl" />
              <Skeleton className="h-9 w-9 shrink-0 rounded-xl" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

export default function MarketplacePage() {
  const router = useRouter();

  const [apps, setApps] = useState<MarketplaceApp[] | null>(null);
  const [minAgentVersion, setMinAgentVersion] = useState('0.0.0');
  const [servers, setServers] = useState<ServerRow[]>([]);
  const [loading, setLoading] = useState(true);

  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('all');
  const [view, setView] = useState<'grid' | 'list'>('grid');
  const [installedApps, setInstalledApps] = useState<any[]>([]);

  // Install sheet
  const [selected, setSelected] = useState<MarketplaceApp | null>(null);
  const [serverId, setServerId] = useState('');
  const [appName, setAppName] = useState('');
  const [phase, setPhase] = useState<InstallPhase>('idle');
  const [error, setError] = useState('');

  const fetchAll = useCallback(async () => {
    setLoading(true);
    try {
      const [catalog, serverList, deployments] = await Promise.all([
        apiCall<{ apps: MarketplaceApp[]; minAgentVersion: string }>('/marketplace'),
        apiCall<any>('/servers'),
        // Only for the counters at the top. Failing to load them should not stop
        // the catalog from rendering, hence the swallow.
        apiCall<any>('/deployments').catch(() => null),
      ]);
      setApps(catalog.apps || []);
      setMinAgentVersion(catalog.minAgentVersion || '0.0.0');
      const rows = Array.isArray(serverList) ? serverList : serverList?.servers || [];
      setServers(rows);
      const deps = deployments?.deployments ?? [];
      setInstalledApps(deps.filter((d: any) => d.originType === 'marketplace'));
    } catch {
      showToast.error('Could not load the marketplace', 'Please try again in a moment');
      setApps([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchAll();
  }, [fetchAll]);

  // Only the categories that actually have apps. A fixed tab list would show
  // permanently empty categories, which reads as something being broken.
  const categories = useMemo(() => {
    const present = Array.from(new Set((apps ?? []).map((a) => a.category))).sort();
    return ['all', ...present];
  }, [apps]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (apps ?? []).filter((a) => {
      if (category !== 'all' && a.category !== category) return false;
      if (!q) return true;
      return (
        a.name.toLowerCase().includes(q) ||
        a.tagline.toLowerCase().includes(q) ||
        a.category.toLowerCase().includes(q)
      );
    });
  }, [apps, search, category]);

  const eligibleServers = useMemo(
    () => servers.filter((s) => meetsMinimumVersion(s.agentVersion, minAgentVersion)),
    [servers, minAgentVersion]
  );
  const selectedServer = servers.find((s) => s.id === serverId) || null;

  const installedCount = installedApps.length;
  const runningCount = installedApps.filter((d) => d.status === 'deployed').length;
  const failedCount = installedApps.filter((d) => d.status === 'failed').length;

  const openInstall = (app: MarketplaceApp) => {
    setSelected(app);
    setAppName(app.key);
    setServerId(eligibleServers.length === 1 ? eligibleServers[0].id : '');
    setPhase('idle');
    setError('');
  };

  const closeInstall = (open: boolean) => {
    if (!open && phase !== 'working') setSelected(null);
  };

  const install = async () => {
    if (!selected || !serverId || !appName.trim()) return;
    setPhase('working');
    setError('');

    try {
      const res = await apiCall<{ deploymentId: string }>('/marketplace/install', {
        method: 'POST',
        body: JSON.stringify({ appKey: selected.key, serverId, name: appName.trim() }),
      });

      // Straight to the app's own page rather than polling in here. It already
      // streams the deploy log line by line, shows the live status and carries
      // the logs and metrics tabs - a progress line in this sheet was a worse
      // copy of it, and it trapped the user in a drawer that would not close.
      showToast.success(`Installing ${selected.name}`, 'Watch the progress on its page');
      setSelected(null);
      // ?tab=logs, rather than relying on the detail page inferring it from the
      // deployment status. A fresh install lands on `pending` - and for an app
      // with a managed database it can sit there for minutes while the database
      // provisions - so status alone is a bad signal for "I just started this,
      // show me what is happening".
      router.push(`/dashboard/apps/${res.deploymentId}?tab=logs`);
    } catch (e: any) {
      // Only the request itself can fail here - an agent too old, a concurrent
      // install, a plan limit. Those are worth showing in place, since the user
      // can act on them without leaving.
      setError(e?.message || 'Something went wrong starting the install.');
      setPhase('error');
    }
  };

  // ── Render ──────────────────────────────────────────────────────────────────

  return (
    <div className="space-y-5 duration-500 animate-in fade-in slide-in-from-left-4 fill-mode-both sm:space-y-6">
      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight">Marketplace</h1>
        </div>
        <Button
          variant="outline"
          size="icon"
          className="h-10 w-10 shrink-0 rounded-xl sm:h-9 sm:w-9"
          onClick={fetchAll}
          disabled={loading}
          title="Refresh"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
        </Button>
      </div>

      {/* Mobile metrics summary */}
      <div className="grid grid-cols-2 overflow-hidden rounded-[1.75rem] border border-border bg-card sm:hidden">
        <div className="relative min-h-32 overflow-hidden border-b border-r border-border p-4">
          <Package className="pointer-events-none absolute -bottom-5 -right-4 h-24 w-24 text-foreground opacity-[0.045]" />
          <div className="relative flex h-full flex-col justify-between gap-4">
            <div className="flex items-start justify-between gap-2">
              <span className="text-sm text-muted-foreground">Installed</span>
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <Package className="h-5 w-5" />
              </span>
            </div>
            {loading ? (
              <Skeleton className="h-9 w-14" />
            ) : (
              <span className="text-3xl font-bold tracking-tight text-foreground">{installedCount}</span>
            )}
          </div>
        </div>

        <div className="relative min-h-32 overflow-hidden border-b border-border p-4">
          <CheckCircle className="pointer-events-none absolute -bottom-5 -right-4 h-24 w-24 text-foreground opacity-[0.045]" />
          <div className="relative flex h-full flex-col justify-between gap-4">
            <div className="flex items-start justify-between gap-2">
              <span className="text-sm text-muted-foreground">Running</span>
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <CheckCircle className="h-5 w-5" />
              </span>
            </div>
            {loading ? (
              <Skeleton className="h-9 w-14" />
            ) : (
              <span className="text-3xl font-bold tracking-tight text-foreground">{runningCount}</span>
            )}
          </div>
        </div>

        <div className="relative min-h-32 overflow-hidden border-r border-border p-4">
          <AlertTriangle className="pointer-events-none absolute -bottom-5 -right-4 h-24 w-24 text-foreground opacity-[0.045]" />
          <div className="relative flex h-full flex-col justify-between gap-4">
            <div className="flex items-start justify-between gap-2">
              <span className="text-sm text-muted-foreground">Failed</span>
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-destructive/10 text-destructive">
                <AlertTriangle className="h-5 w-5" />
              </span>
            </div>
            {loading ? (
              <Skeleton className="h-9 w-14" />
            ) : (
              <span className="text-3xl font-bold tracking-tight text-foreground">{failedCount}</span>
            )}
          </div>
        </div>

        <div className="relative min-h-32 overflow-hidden p-4">
          <ServerIcon className="pointer-events-none absolute -bottom-5 -right-4 h-24 w-24 text-foreground opacity-[0.045]" />
          <div className="relative flex h-full flex-col justify-between gap-4">
            <div className="flex items-start justify-between gap-2">
              <span className="text-sm text-muted-foreground">Servers ready</span>
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-500/10 text-amber-500">
                <ServerIcon className="h-5 w-5" />
              </span>
            </div>
            {loading ? (
              <Skeleton className="h-9 w-14" />
            ) : (
              <span className="text-3xl font-bold tracking-tight text-foreground">{eligibleServers.length}</span>
            )}
          </div>
        </div>
      </div>

      {/* Desktop metrics */}
      <div className="hidden gap-4 sm:grid sm:grid-cols-2 lg:grid-cols-4">
        {[
          // Deliberately not a catalog count: 'AVAILABLE' would read 3 forever
          // and the header already says it. Every card here is about the
          // customer's own state, and the same semantic set the apps page uses
          // - inventory, healthy, broken, capacity.
          { label: 'INSTALLED', value: installedCount, icon: Package, color: undefined, delay: '50ms' },
          { label: 'RUNNING', value: runningCount, icon: CheckCircle, color: 'success' as const, delay: '100ms' },
          { label: 'FAILED', value: failedCount, icon: AlertTriangle, color: 'destructive' as const, delay: '150ms' },
          { label: 'SERVERS READY', value: eligibleServers.length, icon: ServerIcon, color: 'amber' as const, delay: '200ms' },
        ].map((m) => (
          <div
            key={m.label}
            className="duration-500 animate-in fade-in slide-in-from-left-4 fill-mode-both"
            style={{ animationDelay: m.delay }}
          >
            <MetricCard
              label={m.label}
              value={m.value}
              icon={m.icon}
              color={m.color}
              loading={loading}
            />
          </div>
        ))}
      </div>

      {/* Controls - view toggle, search, filter: same furniture, same order */}
      <div className="flex flex-wrap items-center gap-3 lg:flex-nowrap">
        <div className="order-2 flex w-fit items-center gap-1 rounded-xl border border-border bg-muted/30 p-1 lg:order-1">
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setView('grid')}
            className={`h-9 w-9 rounded-lg transition-all sm:h-8 sm:w-8 ${view === 'grid' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
          >
            <Icon icon="tabler:layout-grid" className="h-4 w-4" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setView('list')}
            className={`h-9 w-9 rounded-lg transition-all sm:h-8 sm:w-8 ${view === 'list' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
          >
            <Icon icon="tabler:layout-list" className="h-4 w-4" />
          </Button>
        </div>

        <div className="order-1 flex w-full items-center justify-center lg:order-2 lg:flex-1">
          <div className="relative w-full lg:max-w-md">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              placeholder="Search apps by name or category…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-11 pl-10 sm:h-9"
            />
          </div>
        </div>

        {/* A Select rather than a pill per category: the catalog is meant to
            grow, and pills stop fitting long before the grid does. */}
        <div className="order-3 ml-auto flex min-w-0 flex-1 items-center gap-2 sm:flex-none lg:justify-end">
          <Select value={category} onValueChange={setCategory}>
            <SelectTrigger className="h-11 w-full rounded-xl sm:h-9 sm:w-[180px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {categories.map((c) => (
                <SelectItem key={c} value={c}>
                  {c === 'all' ? `All categories (${apps?.length ?? 0})` : labelFor(c)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* Content */}
      {loading ? (
        <MarketplaceSkeleton view={view} />
      ) : visible.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-border py-16 text-center">
          <Icon icon="tabler:package-off" className="h-8 w-8 text-muted-foreground/60" />
          <p className="mt-3 text-sm font-medium">No apps match your search</p>
          <p className="mt-1 text-xs text-muted-foreground">Try a different name or category</p>
        </div>
      ) : view === 'grid' ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {visible.map((app, i) => {
            const st = styleFor(app.key);
            const state = installState(installedApps.filter((d) => d.marketplaceApp === app.key));
            return (
              <motion.div
                key={app.key}
                initial={{ opacity: 0, scale: 0.98 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ delay: i * 0.04 }}
                className="group relative flex flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-sm transition-all hover:border-primary/30 hover:shadow-md"
              >
                <div className="flex flex-1 flex-col p-5">
                  <div className="mb-4 flex items-start justify-between">
                    <div className={`flex h-11 w-11 items-center justify-center rounded-xl ${st.bg}`}>
                      <Icon icon={st.icon} className={`h-6 w-6 ${st.color ?? ''}`} />
                    </div>
                    {state && <StatusDot status={state.status} label={state.label} />}
                  </div>

                  <h3 className="truncate font-bold tracking-tight text-foreground transition-colors group-hover:text-primary">
                    {app.name}
                  </h3>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    by {publisherOf(app.image)}
                  </p>

                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                    {/* Neutral on purpose. Colour in this app means state -
                        emerald running, amber pending, red failed - and a
                        category is not a state. Identity is carried by the brand
                        icon above instead. */}
                    <span className="inline-flex items-center rounded-md border border-border bg-muted/50 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                      {labelFor(app.category)}
                    </span>
                    {app.requiresDatabase && (
                      <span className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/50 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                        <Icon icon="tabler:database" className="h-3 w-3" />
                        {app.requiresDatabase === 'mysql' ? 'MySQL' : 'PostgreSQL'}
                      </span>
                    )}
                  </div>

                  <p className="mt-3 line-clamp-2 flex-1 text-xs leading-relaxed text-muted-foreground">
                    {app.tagline}
                  </p>

                  {/* What actually gets pulled onto the server. Sits here as a
                      metadata line, the same slot the apps card gives its
                      resource readout, so the actions row below stays clean. */}
                  <div className="mt-3 flex min-w-0 items-center gap-1.5">
                    <Icon
                      icon="tabler:brand-docker"
                      className="h-3 w-3 shrink-0 text-sky-400/60"
                    />
                    <a
                      href={dockerHubUrl(app.image)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="truncate font-mono text-[11px] text-muted-foreground transition-colors hover:text-foreground hover:underline"
                      title={`${app.image} on Docker Hub`}
                    >
                      {shortImage(app.image)}
                    </a>
                  </div>

                  {/* Actions - same geometry as the apps card: primary CTA on
                      flex-1, icon button beside it in the slot delete occupies
                      there. */}
                  <div className="relative z-10 mt-4 flex items-center gap-2">
                    {/* Outline, matching AppCard's Manage: this opens the
                        drawer, it does not start anything. The primary submit is
                        the Install inside it.

                        "Install", not "Deploy": Deploy already means the git
                        flow in this product ("Deploy New Application"), and it
                        is the verb the rest of this feature uses - the route is
                        /marketplace/install, the audit action is
                        marketplace_install. */}
                    <Button
                      variant="outline"
                      className="h-11 flex-1 rounded-xl bg-transparent text-[11px] font-bold uppercase tracking-widest hover:bg-muted sm:h-9"
                      onClick={() => openInstall(app)}
                    >
                      Install
                    </Button>
                    {app.docsUrl && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-11 w-11 shrink-0 rounded-xl border border-border text-muted-foreground hover:bg-muted hover:text-foreground sm:h-9 sm:w-9"
                        title="Documentation"
                        asChild
                      >
                        <a href={app.docsUrl} target="_blank" rel="noopener noreferrer">
                          <BookOpen className="h-4 w-4" />
                        </a>
                      </Button>
                    )}
                  </div>
                </div>
              </motion.div>
            );
          })}
        </div>
      ) : (
        <div className="space-y-2">
          {visible.map((app, i) => {
            const st = styleFor(app.key);
            const state = installState(installedApps.filter((d) => d.marketplaceApp === app.key));
            return (
              <motion.div
                key={app.key}
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: i * 0.03 }}
                className="group flex flex-col items-stretch gap-4 rounded-xl border border-border bg-card p-4 shadow-sm transition-all hover:border-primary/30 hover:shadow-md lg:flex-row lg:items-center"
              >
                <div className="flex min-w-0 items-center gap-3 lg:flex-1 lg:gap-4">
                  <div className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${st.bg}`}>
                    <Icon icon={st.icon} className={`h-6 w-6 ${st.color ?? ''}`} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-2">
                      <h3 className="truncate font-semibold transition-colors group-hover:text-primary">
                        {app.name}
                      </h3>
                      <span className="hidden shrink-0 items-center rounded-md border border-border bg-muted/50 px-1.5 py-px text-[10px] font-medium text-muted-foreground sm:inline-flex">
                        {labelFor(app.category)}
                      </span>
                      {state && <StatusDot status={state.status} label={state.label} />}
                    </div>
                    <p className="truncate text-xs text-muted-foreground">{app.tagline}</p>
                  </div>
                </div>
                <a
                  href={dockerHubUrl(app.image)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="hidden shrink-0 font-mono text-[10px] text-muted-foreground/70 transition-colors hover:text-foreground hover:underline lg:block"
                  title={`${app.image} on Docker Hub`}
                >
                  {shortImage(app.image)}
                </a>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-11 w-full shrink-0 cursor-pointer rounded-xl bg-transparent hover:bg-muted lg:h-8 lg:w-auto"
                  onClick={() => openInstall(app)}
                >
                  Install
                </Button>
              </motion.div>
            );
          })}
        </div>
      )}

      {/* Install sheet - same shape as the Add Record sheet on the database
          page: bordered header with a mono subtitle, plain scrolling body, and a
          single full-width action pinned in the footer. */}
      <Sheet open={Boolean(selected)} onOpenChange={closeInstall}>
        <SheetContent side="right" className="flex w-full flex-col sm:max-w-md">
          <SheetHeader className="border-b border-border pb-4">
            <div>
              <SheetTitle className="text-base font-bold tracking-tight">
                Install {selected?.name}
              </SheetTitle>
              <p className="font-mono text-xs text-muted-foreground">{selected?.image}</p>
            </div>
          </SheetHeader>

          <div className="flex-1 overflow-y-auto py-4">
            {(
              <div className="grid gap-4">
                <div className="space-y-1.5">
                  <Label className="flex items-center gap-1.5 text-xs">
                    App name
                    <span className="font-mono text-[10px] text-muted-foreground/60">
                      {appName ? `${appName}.symplax.app` : 'sets the web address'}
                    </span>
                  </Label>
                  <Input
                    autoFocus
                    value={appName}
                    onChange={(e) =>
                      setAppName(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))
                    }
                    className="font-mono text-sm"
                    disabled={phase === 'working'}
                  />
                </div>

                <div className="space-y-1.5">
                  <Label className="text-xs">Server</Label>
                  <Select value={serverId} onValueChange={setServerId} disabled={phase === 'working'}>
                    <SelectTrigger className="h-9 text-sm">
                      {selectedServer ? (
                        <div className="flex items-center gap-2">
                          <Icon
                            icon={getOsIcon(selectedServer.os)}
                            className="h-3.5 w-3.5 shrink-0"
                          />
                          <span className="flex-1 truncate text-left">{selectedServer.name}</span>
                        </div>
                      ) : (
                        <SelectValue placeholder="Select a server…" />
                      )}
                    </SelectTrigger>
                    <SelectContent>
                      {servers.length === 0 ? (
                        <div className="py-4 text-center text-sm text-muted-foreground">
                          No servers connected
                        </div>
                      ) : (
                        servers.map((sv) => {
                          // Both reasons an install would be refused, shown here
                          // rather than after someone commits to a server and
                          // waits. The memory one matters because the server
                          // most likely to be picked is often the busiest one:
                          // it already runs everything, which is exactly why it
                          // has no room left.
                          const agentOk = meetsMinimumVersion(sv.agentVersion, minAgentVersion);
                          const need = selected?.minMemoryMb ?? null;
                          // Only when both numbers are known. A server that has
                          // not reported its memory is allowed through, matching
                          // the server-side guard - refusing over a number we do
                          // not have would be worse than letting someone try.
                          const memoryOk =
                            !need || !sv.memoryMb || sv.memoryMb >= need;
                          const ok = agentOk && memoryOk;
                          return (
                            <SelectItem key={sv.id} value={sv.id} disabled={!ok}>
                              <div className="flex items-center gap-2">
                                <Icon icon={getOsIcon(sv.os)} className="h-3.5 w-3.5 shrink-0" />
                                <span>{sv.name}</span>
                                {ok ? (
                                  <span className="font-mono text-[10px] text-muted-foreground">
                                    {sv.ipAddress}
                                  </span>
                                ) : !agentOk ? (
                                  <span className="text-[10px] font-medium text-amber-500">
                                    Agent update required
                                  </span>
                                ) : (
                                  <span className="text-[10px] font-medium text-amber-500">
                                    Needs {((need ?? 0) / 1024).toFixed(1)}GB, has{' '}
                                    {((sv.memoryMb ?? 0) / 1024).toFixed(1)}GB
                                  </span>
                                )}
                              </div>
                            </SelectItem>
                          );
                        })
                      )}
                    </SelectContent>
                  </Select>
                </div>

                {/* The boxed review block is gone: the only thing a person could
                    not already see is that a database appears too, so that is
                    all this says. */}
                {selected?.requiresDatabase && (
                  <p className="text-xs text-muted-foreground">
                    A managed{' '}
                    {selected.requiresDatabase === 'mysql' ? 'MySQL 8' : 'PostgreSQL 15'} database
                    is provisioned and connected automatically.
                  </p>
                )}

                {servers.length > 0 && eligibleServers.length === 0 && (
                  <p className="text-xs text-amber-500">
                    These servers need an agent update before apps can be installed. You can
                    update an agent from its server page.
                  </p>
                )}

                {phase === 'error' && (
                  <p className="flex items-start gap-1.5 text-xs text-destructive">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    {error}
                  </p>
                )}

              </div>
            )}
          </div>

          <SheetFooter className="border-t border-border pt-4">
            <Button
              className="w-full font-bold"
              onClick={install}
              disabled={!serverId || !appName.trim() || phase === 'working'}
            >
              {phase === 'working' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {phase === 'working' ? 'Starting…' : phase === 'error' ? 'Try again' : 'Install'}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </div>
  );
}
