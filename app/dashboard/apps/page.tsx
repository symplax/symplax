'use client';

import { useEffect, useState, useMemo, useCallback, useRef } from 'react';
import { Buddy } from '@/components/mascot';
import {
  AppWindow,
  Plus,
  Search,
  RefreshCw,
  AlertTriangle,
  CheckCircle,
  ChevronLeft,
  ChevronRight
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useVpsPurchaseModal } from '@/context/VpsPurchaseModalContext';
import { NewDeploymentFlow } from '@/components/deployments/NewDeploymentFlow';
import type { DeploymentSourceKey } from '@/components/deployments/DeploymentSourcePicker';
import { Icon } from '@iconify/react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import MetricCard from '@/components/dashboard/MetricCard';
import AppCard from '@/components/apps/AppCard';


import { useDeployments } from '@/hooks/useDeployments';
import { useServers } from '@/hooks/useServers';
import { useBilling } from '@/hooks/useBilling';
import { useInstance } from '@/hooks/useInstance';
import { useSocket } from '@/context/SocketContext';
import { usePlanGate } from '@/hooks/usePlanGate';
import { UpgradeModal } from '@/components/ui/UpgradeModal';
import type { Deployment, Server } from '@/lib/api-types';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import {
} from '@/components/ui/select';
import { showToast } from '@/lib/toast-utils';
import ConversionModal from '@/components/server/ConversionModal';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useWorkspace } from '@/context/WorkspaceContext';

const statusConfig: Record<
  string,
  { label: string; color: string; dotClass: string; bgClass: string }
> = {
  pending: {
    label: 'Pending',
    color: 'text-warning',
    dotClass: 'bg-warning',
    bgClass: 'bg-warning/10',
  },
  deploying: {
    label: 'Deploying',
    color: 'text-primary',
    dotClass: 'bg-primary animate-pulse',
    bgClass: 'bg-primary/10',
  },
  deployed: {
    label: 'Live',
    color: 'text-success',
    dotClass: 'bg-success',
    bgClass: 'bg-success/10',
  },
  failed: {
    label: 'Failed',
    color: 'text-destructive',
    dotClass: 'bg-destructive',
    bgClass: 'bg-destructive/10',
  },
};

type TabType = 'deployed' | 'adopted';

// ── Skeleton ──────────────────────────────────────────────────────────────────
// Mirrors AppCard's two real shapes rather than approximating one of them. The
// previous version drew a single list-style row in both views, so in grid the
// placeholder was roughly a third of the height of the card that replaced it
// and the whole page jumped when data landed. Same reason the container classes
// are copied verbatim from AppCard: radius, padding and background have to
// match or the swap is visible even when the height is right.
function AppSkeleton({ view }: { view: 'grid' | 'list' }) {
  if (view === 'list')
    return (
      <div className="space-y-3">
        {[...Array(3)].map((_, i) => (
          <div
            key={i}
            className="flex flex-col items-center gap-4 rounded-xl border border-border bg-card p-4 lg:flex-row lg:gap-6"
          >
            <Skeleton className="h-14 w-14 shrink-0 rounded-2xl" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-3 w-56" />
            </div>
            <div className="flex shrink-0 gap-2">
              <Skeleton className="h-9 w-16 rounded-xl" />
              <Skeleton className="h-9 w-9 rounded-xl" />
            </div>
          </div>
        ))}
      </div>
    );
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {[...Array(6)].map((_, i) => (
        <div
          key={i}
          className="flex flex-col rounded-2xl border border-border bg-card p-5 pt-6"
        >
          {/* Header: avatar + status badge */}
          <div className="mb-4 flex items-start justify-between">
            <Skeleton className="h-12 w-12 rounded-xl" />
            <Skeleton className="h-5 w-20 rounded-lg" />
          </div>
          {/* Name, domain, server */}
          <div className="mb-4 flex-1 space-y-2">
            <Skeleton className="h-5 w-32" />
            <Skeleton className="h-3 w-44" />
            <Skeleton className="h-3 w-28" />
          </div>
          {/* The cpu/ram strip, which is a bordered row rather than bare text */}
          <Skeleton className="mb-4 h-9 w-full rounded-xl" />
          {/* Footer: wide action + icon button */}
          <div className="flex items-center gap-2">
            <Skeleton className="h-9 flex-1 rounded-xl" />
            <Skeleton className="h-9 w-9 shrink-0 rounded-xl" />
          </div>
        </div>
      ))}
    </div>
  );
}

export default function AppsPage() {
  const router = useRouter();
  const { user } = useAuth();
  const { socket } = useSocket();
  const { activeTeamId, canDeploy } = useWorkspace();
  const {
    getDeployments,
    createDeployment,
    createImageDeployment,
    deleteDeployment,
    getLinkedDatabases,
    restartDeployment,
  } = useDeployments(activeTeamId);
  const { getServers, loading: serversLoading } = useServers(activeTeamId);
  const { openPurchaseModal } = useVpsPurchaseModal();
  const [deployments, setDeployments] = useState<Deployment[]>([]);
  const [servers, setServers] = useState<Server[]>([]);
  const [search, setSearch] = useState('');
  const [view, setView] = useState<'list' | 'grid'>('grid');
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 6;
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const { usage } = useBilling();
  const searchParams = useSearchParams();
  const githubToastHandled = useRef(false);

  useEffect(() => {
    if (searchParams.get('new') === 'true') {
      setIsCreateOpen(true);
    }

    // Landed back here after the GitHub App install/configure redirect -
    // reopen the deploy sheet (which refetches repos on mount via
    // GitHubRepoSelector's own effect) instead of leaving the user stranded
    // on a blank page with no feedback. Guarded by a ref (not just the
    // router.replace below) since React Strict Mode double-invokes this
    // effect in dev, and both invocations can run before the URL actually
    // updates - without the guard, the toast fires twice.
    const githubStatus = searchParams.get('github');
    if (githubStatus && !githubToastHandled.current) {
      githubToastHandled.current = true;
      if (githubStatus === 'error') {
        showToast.error('GitHub connection failed', searchParams.get('message') || 'Something went wrong. Please try again.');
      } else if (githubStatus === 'updated') {
        showToast.success('Repository access updated', 'Your GitHub App permissions were updated.');
      } else {
        showToast.success('GitHub connected', 'You can now import repositories.');
      }
      // Reopen on the repository source: the user just answered that question
      // by installing the GitHub App, so asking it again would be rude.
      setGithubReturnSource('repo');
      setIsCreateOpen(true);
      router.replace('/dashboard/apps', { scroll: false });
    }
  }, [searchParams, router]);

  const { limitData, clearLimit, intercept, openLimit } = usePlanGate();
  const [isDeploying, setIsDeploying] = useState(false);
  const [isManualRefreshing, setIsManualRefreshing] = useState(false);
  const [activeTab, setActiveTab] = useState<TabType>('deployed');
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  // Databases a compose import created for the app being deleted. Offered for
  // removal alongside it, opt-in, because leaving them silently was how an
  // import's containers outlived the app that asked for them.
  const [linkedDbs, setLinkedDbs] = useState<{ id: string; name: string; engine: string }[] | null>([]);
  const [alsoDeleteDbs, setAlsoDeleteDbs] = useState(false);
  const [appToDelete, setAppToDelete] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [hasFetched, setHasFetched] = useState(false);
  // Dedicated flag for the deployments LIST fetch only - deploymentsLoading
  // (from useDeployments) is shared across every operation the hook exposes,
  // including createDeployment. Using it directly made the stat cards shimmer
  // whenever the Deploy button submitted, since it flips the same flag.
  const [listLoading, setListLoading] = useState(false);

  // Conversion modal state
  const [conversionOpen, setConversionOpen] = useState(false);
  const [convertTarget, setConvertTarget] = useState<{
    deploymentId: string;
    serverId: string;
    containerName: string;
  } | null>(null);

  // Defaults to browsing repos - GitHubRepoSelector already handles the
  // not-connected-yet state with its own "Connect GitHub repos" prompt, so
  // there's no reason to gate it behind an existing connection first. Manual
  // URL entry is an escape hatch (non-GitHub repos, or a repo you don't want
  // to grant the App access to), reachable via the toggle link below.
  // Set when the GitHub App redirect brings someone back, so the drawer can
  // reopen on the source they were already using.
  const [githubReturnSource, setGithubReturnSource] = useState<DeploymentSourceKey | null>(null);

  const fetchData = useCallback(async () => {
    const [dData, sData] = await Promise.all([getDeployments(), getServers()]);
    setDeployments(dData);
    setServers(sData);
  }, [getDeployments, getServers]);

  useEffect(() => {
    setHasFetched(false);
    setListLoading(true);
    setDeployments([]);
    setServers([]);
    fetchData().finally(() => {
      setHasFetched(true);
      setListLoading(false);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTeamId]);

  // Real-time deployment updates
  useEffect(() => {
    if (!socket || !user?.id) return;

    const room = `user-${user.id}`;
    socket.emit('subscribe', room);

    const handleDeploymentUpdate = (updated: any) => {
      if (!updated?.id) return;
      setDeployments((prev) => {
        const exists = prev.some((d) => d.id === updated.id);
        if (!exists) {
          // New deployment - need a full refresh to get all fields
          getDeployments().then(setDeployments);
          return prev;
        }
        return prev.map((d) => (d.id === updated.id ? { ...d, ...updated } : d));
      });
    };

    // Removal is its own event: an update cannot express "gone", so without
    // this a deleted app stayed on the page, frozen at whatever status it had,
    // until someone reloaded.
    const handleDeploymentDeleted = ({ id }: { id?: string }) => {
      if (!id) return;
      setDeployments((prev) => prev.filter((d) => d.id !== id));
    };

    socket.on('deployment-updated', handleDeploymentUpdate);
    socket.on('deployment-deleted', handleDeploymentDeleted);

    return () => {
      socket.off('deployment-updated', handleDeploymentUpdate);
      socket.off('deployment-deleted', handleDeploymentDeleted);
    };
  }, [socket, user?.id, getDeployments]);

  // Split apps into deployed and adopted
  const deployedApps = useMemo(
    () => deployments.filter((d) => !d.externalOrigin || d.originType === 'converted'),
    [deployments]
  );

  const adoptedApps = useMemo(
    () => deployments.filter((d) => d.externalOrigin && d.originType !== 'converted'),
    [deployments]
  );

  // "External Apps" are containers that were already running on a server and were brought under
  // Symplax. They are found and adopted from the server's page, so this tab only lists them. On a
  // new self-hosted install there are none, and an empty tab beside Managed Apps just raises a
  // question, so it appears once there is something in it. Hosted keeps it.
  const instance = useInstance();
  const showExternalTab = instance.mode !== 'selfhosted' || adoptedApps.length > 0;
  const effectiveTab: TabType = showExternalTab ? activeTab : 'deployed';

  const activeApps = effectiveTab === 'deployed' ? deployedApps : adoptedApps;

  const filteredApps = useMemo(() => {
    let result = activeApps;
    

    if (search) {
      result = result.filter(
        (d) =>
          d.name.toLowerCase().includes(search.toLowerCase()) ||
          d.domain?.toLowerCase().includes(search.toLowerCase()) ||
          d.gitUrl?.toLowerCase().includes(search.toLowerCase())
      );
    }
    
    return result;
  }, [activeApps, search]);

  const totalPages = Math.ceil(filteredApps.length / itemsPerPage);
  const paginatedApps = useMemo(() => {
    const startIndex = (currentPage - 1) * itemsPerPage;
    return filteredApps.slice(startIndex, startIndex + itemsPerPage);
  }, [filteredApps, currentPage, itemsPerPage]);

  // Reset page when filter changes
  useEffect(() => {
    setCurrentPage(1);
  }, [search, activeTab]);




  const requestDelete = (id: string) => {
    setAppToDelete(id);
    setLinkedDbs([]);
    setAlsoDeleteDbs(false);
    getLinkedDatabases(id).then(setLinkedDbs);
    setIsDeleteModalOpen(true);
  };

  const confirmDelete = async () => {
    if (!appToDelete) return;
    setIsDeleting(true);
    const success = await deleteDeployment(appToDelete, alsoDeleteDbs);
    setIsDeleting(false);
    if (success) {
      setIsDeleteModalOpen(false);
      setAppToDelete(null);
      // Drop the card now, and do not refetch.
      //
      // The server keeps the row as 'deleting' until the container is really
      // gone, which is what stops a failed cleanup orphaning it. That is the
      // right thing for the server and the wrong thing to put on screen: the
      // user has decided, and watching a card sit in a deleting state for ten
      // seconds reads as the app refusing to go. Refetching made it worse by
      // pulling the half-deleted row straight back.
      //
      // If the removal genuinely fails, the stuck-action sweeper marks the row
      // 'error' and it reappears on the next load, which is the one case where
      // seeing it again is useful.
      setDeployments((prev) => prev.filter((d) => d.id !== appToDelete));
      showToast.success('App removed', 'Cleaning up on your server in the background.');
    } else {
      showToast.error('Delete Failed', 'Could not delete the app. Try again.');
    }
  };

  const openConversionModal = (app: Deployment) => {
    setConvertTarget({
      deploymentId: app.id,
      serverId: app.serverId,
      containerName: app.adoptionData?.name || app.name,
    });
    setConversionOpen(true);
  };

  const getServerName   = (serverId: string) => servers.find((s) => s.id === serverId)?.name || serverId.slice(0, 8) + '...';
  const getServerOs     = (serverId: string) => servers.find((s) => s.id === serverId)?.os;
  const getServerStatus = (serverId: string) => servers.find((s) => s.id === serverId)?.status ?? null;


  // Metrics
  const totalApps = deployments.length;
  const liveApps = deployments.filter((d) => d.status === 'deployed').length;
  const failedApps = deployments.filter((d) => d.status === 'failed').length;
  const pendingApps = deployments.filter(
    (d) => d.status === 'deploying' || d.status === 'pending'
  ).length;

  const renderAppContent = (apps: Deployment[]) => {
    if ((!hasFetched || listLoading) && deployments.length === 0 && !isCreateOpen) {
      return (
        <AppSkeleton view={view} />
      );
    }

    if (apps.length === 0 && hasFetched) {
      return (
        <div className="flex flex-col items-center justify-center rounded-xl py-4 text-center">
          <Buddy pose="apps" size={160} className="-mb-8" />
          <p className="mx-auto max-w-sm text-sm text-muted-foreground">
            {search
              ? `No apps match "${search}"`
              : effectiveTab === 'deployed'
                ? 'Deploy your first app on a connected server to get started.'
                : 'No external apps discovered yet. Run a scan from the server page to adopt containers.'}
          </p>
        </div>
      );
    }

    return (
      <div className="space-y-8">
        <div className={view === 'list' ? 'space-y-4' : 'grid gap-6 sm:grid-cols-2 lg:grid-cols-3'}>
          {apps.map((app) => (
            <AppCard
              key={app.id}
              app={app}
              variant={view}
              serverName={getServerName(app.serverId)}
              serverOs={getServerOs(app.serverId)}
              serverStatus={getServerStatus(app.serverId)}
              onDelete={canDeploy ? requestDelete : undefined}
              onRestart={canDeploy ? async (id) => {
                const { success, error } = await restartDeployment(id);
                if (success) {
                  showToast.success('Restarting', 'Container will restart in a few seconds');
                } else {
                  showToast.error('Restart Failed', error || 'Failed to restart app');
                }
              } : undefined}
            />
          ))}
        </div>
      </div>
    );
  };

  const renderContent = () => {
    return (
      <div className="space-y-5 sm:space-y-6">
        {/* Page Header */}
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold tracking-tight text-foreground">Applications</h1>
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="icon"
              className="h-10 w-10 shrink-0 rounded-xl sm:h-9 sm:w-9"
              onClick={async () => { setIsManualRefreshing(true); await fetchData(); setIsManualRefreshing(false); }}
              disabled={isManualRefreshing}
              title="Refresh"
            >
              <RefreshCw className={`h-4 w-4 ${isManualRefreshing ? 'animate-spin' : ''}`} />
            </Button>
          </div>
        </div>

        {/* Mobile metrics summary */}
        <div className="grid grid-cols-2 overflow-hidden rounded-[1.75rem] border border-border bg-card sm:hidden">
          <div className="relative min-h-32 overflow-hidden border-b border-r border-border p-4">
            <AppWindow className="pointer-events-none absolute -bottom-5 -right-4 h-24 w-24 text-foreground opacity-[0.045]" />
            <div className="relative flex h-full flex-col justify-between gap-4">
              <div className="flex items-start justify-between gap-2">
                <span className="text-sm text-muted-foreground">Apps</span>
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
                  <AppWindow className="h-5 w-5" />
                </span>
              </div>
              {listLoading && deployments.length === 0 ? (
                <Skeleton className="h-9 w-14" />
              ) : (
                <span className="text-3xl font-bold tracking-tight text-foreground">{totalApps}</span>
              )}
            </div>
          </div>

          <div className="relative min-h-32 overflow-hidden border-b border-border p-4">
            <CheckCircle className="pointer-events-none absolute -bottom-5 -right-4 h-24 w-24 text-foreground opacity-[0.045]" />
            <div className="relative flex h-full flex-col justify-between gap-4">
              <div className="flex items-start justify-between gap-2">
                <span className="text-sm text-muted-foreground">Live</span>
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
                  <CheckCircle className="h-5 w-5" />
                </span>
              </div>
              {listLoading && deployments.length === 0 ? (
                <Skeleton className="h-9 w-14" />
              ) : (
                <span className="text-3xl font-bold tracking-tight text-foreground">{liveApps}</span>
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
              {listLoading && deployments.length === 0 ? (
                <Skeleton className="h-9 w-14" />
              ) : (
                <span className="text-3xl font-bold tracking-tight text-foreground">{failedApps}</span>
              )}
            </div>
          </div>

          <div className="relative min-h-32 overflow-hidden p-4">
            <RefreshCw className="pointer-events-none absolute -bottom-5 -right-4 h-24 w-24 text-foreground opacity-[0.045]" />
            <div className="relative flex h-full flex-col justify-between gap-4">
              <div className="flex items-start justify-between gap-2">
                <span className="text-sm text-muted-foreground">Pending</span>
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-500/10 text-amber-500">
                  <RefreshCw className="h-5 w-5" />
                </span>
              </div>
              {listLoading && deployments.length === 0 ? (
                <Skeleton className="h-9 w-14" />
              ) : (
                <span className="text-3xl font-bold tracking-tight text-foreground">{pendingApps}</span>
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
            <MetricCard label="TOTAL APPS" value={totalApps} icon={AppWindow} loading={listLoading && deployments.length === 0} />
          </div>

          <div
            className="duration-500 animate-in fade-in slide-in-from-left-4 fill-mode-both"
            style={{ animationDelay: '100ms' }}
          >
            <MetricCard label="LIVE" value={liveApps} icon={CheckCircle} color="success" loading={listLoading && deployments.length === 0} />
          </div>

          <div
            className="duration-500 animate-in fade-in slide-in-from-left-4 fill-mode-both"
            style={{ animationDelay: '150ms' }}
          >
            <MetricCard label="FAILED" value={failedApps} icon={AlertTriangle} color="destructive" loading={listLoading && deployments.length === 0} />
          </div>

          <div
            className="duration-500 animate-in fade-in slide-in-from-left-4 fill-mode-both"
            style={{ animationDelay: '200ms' }}
          >
            <MetricCard label="PENDING" value={pendingApps} icon={RefreshCw} color="amber" loading={listLoading && deployments.length === 0} />
          </div>
        </div>

        {/* Controls Bar */}
        <div className="flex flex-wrap items-center gap-3 lg:flex-nowrap">
          <div className="order-2 flex items-center gap-1 rounded-xl border border-border bg-muted/30 p-1 lg:order-1">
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

          <div className="order-1 flex w-full items-center justify-center lg:order-2 lg:flex-1">
            <div className="relative w-full lg:max-w-md">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder="Search apps..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="h-11 pl-10 sm:h-9"
              />
            </div>
          </div>

          <div className="order-3 ml-auto flex shrink-0 items-center gap-2 lg:justify-end">
            {canDeploy && (
              <Button onClick={() => setIsCreateOpen(true)} className="h-11 rounded-xl px-4 shadow-sm sm:h-9">
                <Plus className="mr-1.5 h-4 w-4" /> Deploy App
              </Button>
            )}
          </div>
        </div>

        {/* Tabs and Content */}
        <Tabs defaultValue={activeTab} onValueChange={(val) => setActiveTab(val as TabType)} className="space-y-5 sm:space-y-6">
          {showExternalTab && (
          <TabsList className="inline-flex h-auto w-full items-center gap-0.5 rounded-xl border border-border bg-muted/50 p-1 shadow-none sm:w-auto">
            <TabsTrigger
              value="deployed"
              className="flex-1 rounded-lg px-4 py-2 text-sm font-medium text-muted-foreground transition-all duration-200 hover:text-foreground data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-sm data-[state=active]:ring-1 data-[state=active]:ring-border/50 sm:flex-none sm:px-6 sm:py-1.5"
            >
              Managed Apps
            </TabsTrigger>
            <TabsTrigger
              value="adopted"
              className="flex-1 rounded-lg px-4 py-2 text-sm font-medium text-muted-foreground transition-all duration-200 hover:text-foreground data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-sm data-[state=active]:ring-1 data-[state=active]:ring-border/50 sm:flex-none sm:px-6 sm:py-1.5"
            >
              External Apps
            </TabsTrigger>
          </TabsList>
          )}

          <div className="duration-500 animate-in fade-in slide-in-from-bottom-2">
            {renderAppContent(paginatedApps)}
          </div>

          {/* ── Pagination ── */}
          {totalPages > 1 && (
            <div className="mt-12 flex flex-col sm:flex-row items-center justify-between gap-4 border-t border-border pt-8 pb-4">
              <div className="flex flex-col gap-1">
                <p className="text-sm font-medium text-foreground">
                  Showing <span className="text-primary">{(currentPage - 1) * itemsPerPage + 1}</span> to{' '}
                  <span className="text-primary">
                    {Math.min(currentPage * itemsPerPage, filteredApps.length)}
                  </span>{' '}
                  of <span className="text-primary">{filteredApps.length}</span> applications
                </p>
                <div className="flex h-1 w-32 overflow-hidden rounded-full bg-muted">
                  <div 
                    className="h-full bg-primary transition-all duration-500" 
                    style={{ width: `${(currentPage / totalPages) * 100}%` }}
                  />
                </div>
              </div>
              
              <div className="flex items-center gap-3">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setCurrentPage((p) => Math.max(1, p - 1));
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  disabled={currentPage === 1}
                  className="h-10 px-5 gap-2 rounded-xl border-border bg-card hover:bg-muted/50 transition-colors shadow-sm"
                >
                  <ChevronLeft className="h-4 w-4" />
                  Previous
                </Button>

                <div className="flex items-center gap-1">
                  {[...Array(totalPages)].map((_, i) => {
                    const page = i + 1;
                    // Show current page, first, last, and neighbors
                    if (
                      page === 1 || 
                      page === totalPages || 
                      (page >= currentPage - 1 && page <= currentPage + 1)
                    ) {
                      return (
                        <Button
                          key={page}
                          variant={currentPage === page ? 'default' : 'ghost'}
                          size="icon"
                          onClick={() => {
                            setCurrentPage(page);
                            window.scrollTo({ top: 0, behavior: 'smooth' });
                          }}
                          className={`h-10 w-10 rounded-xl text-xs font-bold transition-all ${
                            currentPage === page 
                              ? 'shadow-lg shadow-primary/20 scale-105' 
                              : 'text-muted-foreground hover:bg-muted'
                          }`}
                        >
                          {page}
                        </Button>
                      );
                    } else if (
                      (page === 2 && currentPage > 3) || 
                      (page === totalPages - 1 && currentPage < totalPages - 2)
                    ) {
                      return <span key={page} className="px-2 text-muted-foreground/50">...</span>;
                    }
                    return null;
                  })}
                </div>

                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setCurrentPage((p) => Math.min(totalPages, p + 1));
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                  disabled={currentPage === totalPages}
                  className="h-10 px-5 gap-2 rounded-xl border-border bg-card hover:bg-muted/50 transition-colors shadow-sm"
                >
                  Next
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
          )}
        </Tabs>
      </div>
    );
  };

  return (
    <>
      {renderContent()}

      <ConfirmModal
        open={isDeleteModalOpen}
        onOpenChange={(open) => { if (!isDeleting) setIsDeleteModalOpen(open); }}
        variant="danger"
        title="Permanently Delete Application?"
        description={
          <>
            This will stop the container on your VPS and permanently remove{' '}
            <strong>{deployments.find(d => d.id === appToDelete)?.name}</strong> from your
            dashboard. This cannot be undone.
          </>
        }
        requireTyped={deployments.find(d => d.id === appToDelete)?.name}
        confirmText={isDeleting ? 'Deleting...' : 'Delete App'}
        loading={isDeleting}
        onConfirm={confirmDelete}
      >
        {linkedDbs === null ? (
          <p className="rounded-lg border border-amber-500/30 bg-amber-500/[0.07] p-3 text-[11px] leading-relaxed text-amber-800 dark:text-amber-200">
            Could not check whether this app has managed databases. Any it has will keep running
            and stay on your Databases page.
          </p>
        ) : linkedDbs.length > 0 && (
          <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-muted/30 p-3 text-left">
            <input
              type="checkbox"
              checked={alsoDeleteDbs}
              onChange={(e) => setAlsoDeleteDbs(e.target.checked)}
              className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded-[3px] accent-red-500 outline-none focus-visible:ring-2 focus-visible:ring-destructive/50"
            />
            <span className="text-[11px] leading-relaxed text-muted-foreground">
              Also delete {linkedDbs.length === 1 ? 'its database' : `its ${linkedDbs.length} databases`}
              {', '}
              <span className="font-mono text-foreground">
                {/* Deletion matches on id, never on name, so a repeated name is
                    safe. It is not clear, though: "db, db" leaves a person
                    unable to tell which two things they just agreed to erase.
                    The engine is added only where it disambiguates. */}
                {linkedDbs.map((db, _i, all) =>
                  all.filter((o) => o.name === db.name).length > 1
                    ? `${db.name} (${db.engine.toLowerCase()})`
                    : db.name
                ).join(', ')}
              </span>
              {linkedDbs.length === 1
                ? '. The data is erased permanently, and left unchecked it keeps running on your Databases page.'
                : '. The data is erased permanently, and left unchecked they keep running on your Databases page.'}
            </span>
          </label>
        )}
      </ConfirmModal>

      {/* Global Create Sheet */}
      <Sheet open={isCreateOpen} onOpenChange={(open) => !isDeploying && setIsCreateOpen(open)}>
        <SheetContent className="flex flex-col gap-0 p-0 sm:max-w-[600px]">
          <SheetHeader className="shrink-0 border-b bg-muted/20 p-6">
            <SheetTitle>Deploy New Application</SheetTitle>
            <SheetDescription className="sr-only">
              Choose a deployment source, then configure it.
            </SheetDescription>
          </SheetHeader>
          <NewDeploymentFlow
            initialSource={githubReturnSource}
            onBusyChange={setIsDeploying}
            onCreated={() => setIsCreateOpen(false)}
            onCancel={() => setIsCreateOpen(false)}
          />
        </SheetContent>
      </Sheet>

      <ConversionModal
        open={conversionOpen}
        onOpenChange={setConversionOpen}
        deploymentId={convertTarget?.deploymentId || ''}
        serverId={convertTarget?.serverId || ''}
        containerName={convertTarget?.containerName || ''}
      />
      <UpgradeModal data={limitData} onClose={clearLimit} />
    </>
  );
}
