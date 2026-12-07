'use client';

import { useState, useEffect, useCallback } from 'react';
import { getFrameworkStyle } from '@/lib/framework-icon';
import {
  Activity,
  Rocket,
  Clock,
  CheckCircle2,
  XCircle,
  Loader2,
  RefreshCw,
  Search,
  Terminal,
  GitBranch,
  RotateCcw,
  Trash2,
  Play,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Icon } from '@iconify/react';
import { apiCall } from '@/lib/api';
import { showToast } from '@/lib/toast-utils';
import { useAuth } from '@/context/AuthContext';
import { useSocket } from '@/context/SocketContext';
import { useWorkspace } from '@/context/WorkspaceContext';
import { Buddy } from '@/components/mascot';

interface ActivityActor {
  id: string;
  name: string;
  email: string;
  avatar?: string;
}

interface ActivityItem {
  id: string;
  type: 'server_action' | 'deployment' | 'execution';
  action: string;
  status: string;
  timestamp: string;
  server: { id: string; name: string; os?: string };
  actor: ActivityActor | null;
  metadata: any;
}

interface ActivityStats {
  date: string;
  servers: number;
  deployments: number;
}

type FilterType = 'all' | 'server_action' | 'deployment';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function getStatusConfig(status: string) {
  const s = status.toLowerCase();
  if (['completed', 'success', 'deployed'].includes(s))
    return { icon: <CheckCircle2 className="h-3.5 w-3.5" />, className: 'bg-emerald-500/10 text-emerald-500 border-emerald-500/20' };
  if (['failed', 'error'].includes(s))
    return { icon: <XCircle className="h-3.5 w-3.5" />, className: 'bg-red-500/10 text-red-500 border-red-500/20' };
  if (['pending', 'running', 'in_progress', 'queued'].includes(s))
    return { icon: <Loader2 className="h-3.5 w-3.5 animate-spin" />, className: 'bg-amber-500/10 text-amber-500 border-amber-500/20' };
  return { icon: <Clock className="h-3.5 w-3.5" />, className: 'bg-muted text-muted-foreground border-border' };
}

function getActionLabel(action: string): string {
  const map: Record<string, string> = {
    deploy: 'Deploy', redeploy: 'Redeploy', rollback: 'Rollback',
    stop: 'Stop', remove: 'Remove', restart: 'Restart',
    backup: 'Backup', restore: 'Restore',
    app_backup: 'App Backup', restore_backup: 'Restore Backup',
    detect_backup_targets: 'Detect Volumes', deployment: 'Deployment',
  };
  return map[action] ?? action.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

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

// Same substring-matching convention used in AppCard.tsx/GitHubRepoSelector.tsx -
// prefer the app's actual detected framework icon over a generic rocket for
// deploy-related activity, since we usually know exactly what got deployed.
function getActionIcon(action: string, type: string, framework?: string | null) {
  const isDeployLike = type === 'deployment' || type === 'execution' || action.toLowerCase().includes('deploy');
  const frameworkIcon = isDeployLike ? getFrameworkStyle(framework).icon : null;
  if (frameworkIcon) return <Icon icon={frameworkIcon} className="h-4 w-4" />;

  if (type === 'deployment') return <Rocket className="h-4 w-4 text-blue-500" />;
  if (type === 'execution' && action === 'rollback') return <RotateCcw className="h-4 w-4 text-amber-500" />;
  if (type === 'execution') return <Rocket className="h-4 w-4 text-purple-500" />;
  const a = action.toLowerCase();
  if (a.includes('backup'))  return <Icon icon="tabler:database-export" className="h-4 w-4 text-emerald-500" />;
  if (a.includes('restore')) return <RotateCcw className="h-4 w-4 text-blue-500" />;
  if (a.includes('remove') || a.includes('delete')) return <Trash2 className="h-4 w-4 text-red-500" />;
  if (a.includes('restart')) return <RotateCcw className="h-4 w-4 text-amber-500" />;
  if (a.includes('deploy'))  return <Rocket className="h-4 w-4 text-blue-500" />;
  if (a.includes('stop'))    return <Play className="h-4 w-4 text-muted-foreground" />;
  return <Terminal className="h-4 w-4 text-primary" />;
}

function getActionBg(action: string, type: string, framework?: string | null): string {
  const isDeployLike = type === 'deployment' || type === 'execution' || action.toLowerCase().includes('deploy');
  if (isDeployLike && getFrameworkStyle(framework).icon) return 'bg-muted';

  if (type === 'deployment') return 'bg-blue-500/10';
  if (type === 'execution' && action === 'rollback') return 'bg-amber-500/10';
  if (type === 'execution') return 'bg-purple-500/10';
  const a = action.toLowerCase();
  if (a.includes('backup'))  return 'bg-emerald-500/10';
  if (a.includes('restore')) return 'bg-blue-500/10';
  if (a.includes('remove') || a.includes('delete')) return 'bg-red-500/10';
  if (a.includes('restart')) return 'bg-amber-500/10';
  if (a.includes('deploy'))  return 'bg-blue-500/10';
  return 'bg-primary/10';
}

function getDescription(activity: ActivityItem): string {
  const m = activity.metadata ?? {};
  if (activity.type === 'deployment') {
    const name   = m.name   ?? 'app';
    const branch = m.branch ?? 'main';
    const status = activity.status;
    if (status === 'deployed') return `${name} deployed successfully from ${branch}`;
    if (status === 'failed')   return `${name} deployment failed on ${branch}`;
    if (status === 'queued')   return `${name} queued for deployment on ${branch}`;
    return `${name} — ${status} on ${branch}`;
  }
  if (activity.type === 'execution') {
    const name = m.name ?? 'app';
    const status = activity.status;
    if (activity.action === 'rollback') {
      if (status === 'completed') return `${name} rolled back to previous version`;
      if (status === 'failed')    return `${name} rollback failed`;
      return `${name} rollback in progress`;
    }
    if (status === 'completed') return `${name} redeployed successfully`;
    if (status === 'failed')    return `${name} redeploy failed`;
    return `${name} redeploy in progress`;
  }
  const action = activity.action.toLowerCase();
  const appName = m.payload?.name ?? m.name ?? null;
  if (action.includes('backup') && appName)    return `Backup created for ${appName}`;
  if (action.includes('restore') && appName)   return `Data restored for ${appName}`;
  if (action.includes('remove') && appName)    return `${appName} removed from ${activity.server.name}`;
  if (action.includes('redeploy') && appName)  return `${appName} redeployed on ${activity.server.name}`;
  if (action.includes('deploy') && appName)    return `${appName} deployed on ${activity.server.name}`;
  if (action === 'restart')                    return `Server restarted via control panel`;
  if (action === 'detect_backup_targets')      return `Volume detection run on ${activity.server.name}`;
  return `${getActionLabel(activity.action)} on ${activity.server.name}`;
}

function timeAgo(ts: string) {
  const diff = Date.now() - new Date(ts).getTime();
  const mins  = Math.floor(diff / 60000);
  if (mins < 1)   return 'Just now';
  if (mins < 60)  return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days  = Math.floor(hours / 24);
  if (days < 7)   return `${days}d ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function formatTimestamp(ts: string) {
  return new Date(ts).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

// ─── Page ────────────────────────────────────────────────────────────────────

export default function ActivityPage() {
  const { user } = useAuth();
  const { socket } = useSocket();
  const { activeTeamId } = useWorkspace();
  const [activities, setActivities] = useState<ActivityItem[]>([]);
  const [stats, setStats] = useState<ActivityStats[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState<FilterType>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);

  const fetchActivity = useCallback(async (pageNum = 1, currentFilter: FilterType = 'all', isRefresh = false) => {
    if (pageNum === 1) {
      if (isRefresh) setRefreshing(true); else setLoading(true);
    } else {
      setLoadingMore(true);
    }
    try {
      const typeParam = currentFilter !== 'all' ? `&type=${currentFilter}` : '';
      const teamHeaders = activeTeamId ? { headers: { 'x-team-id': activeTeamId } } : {};
      const res = await apiCall<{ activity: ActivityItem[]; pagination: { hasMore: boolean } }>(
        `/activity?page=${pageNum}&limit=20${typeParam}`,
        teamHeaders
      );
      setActivities((prev) => pageNum === 1 ? res.activity : [...prev, ...res.activity]);
      setHasMore(res.pagination.hasMore);
      setPage(pageNum);
    } catch {
      showToast.error('Error', 'Failed to load activity');
    } finally {
      setLoading(false); setRefreshing(false); setLoadingMore(false);
    }
  }, [activeTeamId]);

  const fetchStats = useCallback(async () => {
    try {
      const teamHeaders = activeTeamId ? { headers: { 'x-team-id': activeTeamId } } : {};
      const res = await apiCall<{ stats: ActivityStats[] }>('/activity/stats', teamHeaders);
      setStats(res.stats);
    } catch {}
  }, [activeTeamId]);

  useEffect(() => {
    fetchActivity(1, filter);
    fetchStats();
  }, [activeTeamId]);

  // Re-fetch when filter changes
  useEffect(() => {
    fetchActivity(1, filter);
  }, [filter]);

  useEffect(() => {
    if (!socket || !user?.id) return;
    socket.emit('subscribe', `user-${user.id}`);
    const refresh = () => { fetchActivity(1, filter, true); fetchStats(); };
    socket.on('deployment-updated', refresh);
    socket.on('notification', refresh);
    return () => { socket.off('deployment-updated', refresh); socket.off('notification', refresh); };
  }, [socket, user?.id, filter]);

  const filtered = activities.filter((a) => {
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      return (
        getDescription(a).toLowerCase().includes(q) ||
        (a.server?.name ?? '').toLowerCase().includes(q) ||
        getActionLabel(a.action).toLowerCase().includes(q) ||
        (a.actor?.name ?? '').toLowerCase().includes(q)
      );
    }
    return true;
  });

  const maxStat = Math.max(...stats.map((s) => s.servers + s.deployments), 1);
  const totalActivity = stats.reduce((acc, s) => acc + s.servers + s.deployments, 0);
  const mostActiveCandidate = stats.length > 0
    ? [...stats].sort((a, b) => (b.servers + b.deployments) - (a.servers + a.deployments))[0]
    : null;
  const mostActive = mostActiveCandidate && (mostActiveCandidate.servers + mostActiveCandidate.deployments) > 0
    ? mostActiveCandidate
    : null;

  const FILTERS: { value: FilterType; label: string }[] = [
    { value: 'all',           label: 'All' },
    { value: 'server_action', label: 'Servers' },
    { value: 'deployment',    label: 'Deployments' },
  ];

  return (
    <div className="space-y-5 sm:space-y-6">
      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight">Activity Feed</h1>
        </div>
        <Button
          variant="outline"
          size="icon"
          className="h-10 w-10 shrink-0 rounded-xl sm:h-9 sm:w-9"
          onClick={() => { fetchActivity(1, filter, true); fetchStats(); }}
          disabled={refreshing || loading}
          title="Refresh"
        >
          <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
        </Button>
      </div>

      {/* Chart + summary */}
      <div className="grid gap-4 md:grid-cols-4">
        <div className="rounded-[1.75rem] border border-border bg-card p-4 md:col-span-3 md:rounded-2xl md:p-5 animate-in fade-in slide-in-from-left-4 duration-500 fill-mode-both" style={{ animationDelay: '50ms' }}>
          <div className="mb-4 space-y-3">
            <div className="flex items-start justify-between gap-4">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <Activity className="h-4 w-4 text-primary" />
                Last 7 days
              </h3>
              <div className="text-right md:hidden">
                <div className="text-2xl font-bold leading-none text-foreground">{totalActivity}</div>
                <p className="mt-1 text-[10px] uppercase tracking-wider text-muted-foreground">actions</p>
              </div>
            </div>
            <div className="flex items-center gap-4">
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <div className="h-2 w-2 rounded-full bg-primary" /> Servers
              </div>
              <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <div className="h-2 w-2 rounded-full bg-purple-500" /> Deployments
              </div>
            </div>
          </div>
          <div className="flex h-28 items-end justify-between gap-1.5 px-2">
            {stats.map((s) => (
              <div key={s.date} className="group relative flex flex-1 flex-col items-center gap-2">
                <div className="flex h-24 w-full flex-col justify-end gap-0.5">
                  <div className="w-full rounded-t-sm bg-purple-500/70 transition-all hover:bg-purple-400" style={{ height: `${(s.deployments / maxStat) * 100}%` }} />
                  <div className="w-full rounded-b-sm bg-primary/70 transition-all hover:bg-primary/50" style={{ height: `${(s.servers / maxStat) * 100}%` }} />
                </div>
                <span className="text-[10px] text-muted-foreground">{new Date(s.date).toLocaleDateString(undefined, { weekday: 'short' })}</span>
                {/* Tooltip */}
                <div className="pointer-events-none absolute bottom-[calc(100%+8px)] left-1/2 z-50 -translate-x-1/2 opacity-0 transition-opacity group-hover:opacity-100">
                  <div className="min-w-[120px] whitespace-nowrap rounded-xl border border-border bg-popover p-2.5 text-[11px] shadow-xl">
                    <p className="mb-1.5 border-b border-border pb-1 font-semibold">{new Date(s.date).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}</p>
                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-4">
                        <span className="text-purple-400">Deployments</span><span className="font-bold">{s.deployments}</span>
                      </div>
                      <div className="flex items-center justify-between gap-4">
                        <span className="text-primary">Server Actions</span><span className="font-bold">{s.servers}</span>
                      </div>
                    </div>
                  </div>
                  <div className="absolute left-1/2 top-full -translate-x-1/2 border-8 border-transparent border-t-popover" />
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="hidden flex-col justify-between rounded-2xl border border-border bg-card p-5 md:flex animate-in fade-in slide-in-from-left-4 duration-500 fill-mode-both" style={{ animationDelay: '100ms' }}>
          <div>
            <p className="text-xs font-medium uppercase tracking-widest text-muted-foreground">Total</p>
            <div className="mt-2 text-4xl font-bold text-foreground">{totalActivity}</div>
            <p className="mt-1 text-xs text-muted-foreground">actions this week</p>
          </div>
          {mostActive && (
            <div className="mt-4 space-y-2 border-t border-border pt-4">
              <p className="text-[10px] uppercase tracking-widest text-muted-foreground">Most active</p>
              <p className="text-sm font-semibold text-foreground">
                {new Date(mostActive.date).toLocaleDateString(undefined, { weekday: 'long' })}
              </p>
              <p className="text-xs text-muted-foreground">{mostActive.servers + mostActive.deployments} actions</p>
            </div>
          )}
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center animate-in fade-in slide-in-from-left-4 duration-500 fill-mode-both" style={{ animationDelay: '150ms' }}>
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input placeholder="Search activity..." className="h-11 pl-9 sm:h-9" value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} />
        </div>
        <div className="inline-flex h-auto w-full items-center gap-0.5 rounded-xl border border-border bg-muted/50 p-1 sm:w-auto">
          {FILTERS.map(({ value, label }) => (
            <button
              key={value}
              onClick={() => setFilter(value)}
              className={`h-10 flex-1 rounded-lg px-3 py-1.5 text-sm font-medium transition-all sm:h-auto sm:flex-none ${
                filter === value ? 'bg-background text-foreground shadow-sm ring-1 ring-border/50' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Timeline */}
      <div className="animate-in fade-in slide-in-from-left-4 duration-500 fill-mode-both" style={{ animationDelay: '200ms' }}>
        {loading ? (
          <div className="space-y-3">
            {[...Array(5)].map((_, i) => (
              <div key={i} className="rounded-xl border border-border bg-card p-4">
                <div className="flex items-start gap-3">
                  <Skeleton className="h-9 w-9 shrink-0 rounded-xl" />
                  <div className="flex-1 space-y-2">
                    <div className="flex items-center gap-2">
                      <Skeleton className="h-4 w-32" />
                      <Skeleton className="h-5 w-16 rounded-full" />
                    </div>
                    <Skeleton className="h-3.5 w-64" />
                    <div className="flex items-center gap-3 mt-0.5">
                      <Skeleton className="h-3 w-20" />
                      <Skeleton className="h-3 w-16" />
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-4 text-center rounded-2xl">
            <Buddy pose="typing" size={160} className="-mb-8" />
            <p className="max-w-[280px] text-sm text-muted-foreground">
              {searchQuery || filter !== 'all'
                ? "No activities match your current filters."
                : 'Activity will appear here as you interact with your servers.'}
            </p>
            {(searchQuery || filter !== 'all') && (
              <Button variant="ghost" size="sm" className="mt-4 text-primary" onClick={() => { setSearchQuery(''); setFilter('all'); }}>
                Clear filters
              </Button>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            {filtered.map((activity, idx) => {
              const status  = getStatusConfig(activity.status);
              const appName = activity.metadata?.name ?? activity.metadata?.payload?.name ?? null;
              const branch  = activity.metadata?.branch ?? null;

              return (
                <div
                  key={activity.id}
                  className="group rounded-xl border border-border bg-card p-4 transition-all hover:border-primary/30 hover:shadow-sm animate-in fade-in slide-in-from-left-4 duration-300 fill-mode-both"
                  style={{ animationDelay: `${idx * 30}ms` }}
                >
                  <div className="flex items-start gap-3">
                    {/* Icon */}
                    <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${getActionBg(activity.action, activity.type, activity.metadata?.framework)}`}>
                      {getActionIcon(activity.action, activity.type, activity.metadata?.framework)}
                    </div>

                    {/* Content */}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 mb-0.5">
                        <span className="text-sm font-semibold text-foreground">{getActionLabel(activity.action)}</span>
                        <Badge variant="outline" className={`text-[10px] p-1 ${status.className}`}>
                          {status.icon}
                        </Badge>
                        {branch && (
                          <span className="flex items-center gap-0.5 text-[10px] text-muted-foreground">
                            <GitBranch className="h-2.5 w-2.5" />{branch}
                          </span>
                        )}
                      </div>
                      <p className="text-sm text-muted-foreground">{getDescription(activity)}</p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground/60 sm:gap-x-3">
                        <span className="flex min-w-0 items-center gap-1">
                          <Icon icon={getOsIcon(activity.server?.os)} className="h-3 w-3 shrink-0" />
                          <span className="truncate">{activity.server?.name ?? 'Unknown server'}</span>
                        </span>
                        <span>·</span>
                        <span title={formatTimestamp(activity.timestamp)}>{timeAgo(activity.timestamp)}</span>
                        {activity.actor && (
                          <>
                            <span>·</span>
                            <span className="flex items-center gap-1">
                              {activity.actor.avatar ? (
                                <img src={activity.actor.avatar} alt="" className="h-3.5 w-3.5 rounded-full" />
                              ) : (
                                <span className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-primary/20 text-[8px] font-bold text-primary">
                                  {activity.actor.name[0]?.toUpperCase()}
                                </span>
                              )}
                              {activity.actor.name}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}

            {hasMore && (
              <div className="flex justify-center pt-2">
                <Button variant="ghost" size="sm" onClick={() => fetchActivity(page + 1, filter)} disabled={loadingMore} className="gap-2 text-muted-foreground hover:text-foreground">
                  {loadingMore ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
                  {loadingMore ? 'Loading...' : 'Load more'}
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
