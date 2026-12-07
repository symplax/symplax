'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import {
  CheckCircle,
  AlertTriangle,
  Bell,
  XCircle,
  HardDrive,
  Server,
  Rocket,
  Shield,
  CreditCard,
  Info,
  Trash2,
  Loader2,
  RefreshCw,
  ServerCrash,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { useNotifications } from '@/hooks/useNotifications';
import { useSocket } from '@/context/SocketContext';
import { useAuth } from '@/context/AuthContext';
import { apiCall } from '@/lib/api';
import type { Notification } from '@/lib/api-types';

type FilterType = 'all' | 'unread' | 'error' | 'success' | 'warning' | 'info';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function NotifIcon({ type, category }: { type: Notification['type']; category?: string | null }) {
  const cat = (category ?? '').toLowerCase();
  if (cat.includes('deploy'))                          return <Rocket   className="h-4 w-4 text-purple-500" />;
  if (cat.includes('backup'))                          return <HardDrive className="h-4 w-4 text-emerald-500" />;
  if (cat.includes('security') || cat.includes('auth')) return <Shield  className="h-4 w-4 text-amber-500" />;
  if (cat.includes('billing'))                         return <CreditCard className="h-4 w-4 text-pink-500" />;
  if (cat.includes('server')) {
    if (type === 'error')   return <ServerCrash className="h-4 w-4 text-red-500" />;
    if (type === 'success') return <Server      className="h-4 w-4 text-emerald-500" />;
    return <Server className="h-4 w-4 text-blue-500" />;
  }
  switch (type) {
    case 'success': return <CheckCircle  className="h-4 w-4 text-emerald-500" />;
    case 'warning': return <AlertTriangle className="h-4 w-4 text-amber-500" />;
    case 'error':   return <XCircle      className="h-4 w-4 text-red-500" />;
    default:        return <Info         className="h-4 w-4 text-blue-500" />;
  }
}

function notifBg(type: Notification['type'], category?: string | null) {
  const cat = (category ?? '').toLowerCase();
  if (cat.includes('deploy'))  return 'bg-purple-500/10';
  if (cat.includes('backup'))  return 'bg-emerald-500/10';
  if (cat.includes('billing')) return 'bg-pink-500/10';
  switch (type) {
    case 'success': return 'bg-emerald-500/10';
    case 'warning': return 'bg-amber-500/10';
    case 'error':   return 'bg-red-500/10';
    default:        return 'bg-blue-500/10';
  }
}

function typeBadgeClass(type: Notification['type']) {
  switch (type) {
    case 'success': return 'bg-emerald-500/10 text-emerald-500 border-emerald-500/20';
    case 'warning': return 'bg-amber-500/10 text-amber-500 border-amber-500/20';
    case 'error':   return 'bg-red-500/10 text-red-500 border-red-500/20';
    default:        return 'bg-blue-500/10 text-blue-500 border-blue-500/20';
  }
}

function categoryLabel(cat?: string | null): string {
  if (!cat) return 'General';
  const c = cat.toLowerCase();
  if (c.includes('deploy'))              return 'Deployments';
  if (c.includes('server'))             return 'Servers';
  if (c.includes('backup'))             return 'Backups';
  if (c.includes('billing'))            return 'Billing';
  if (c.includes('security') || c.includes('auth')) return 'Security';
  return cat.charAt(0).toUpperCase() + cat.slice(1);
}

function timeAgo(dateStr: string) {
  const diff = Date.now() - new Date(dateStr).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1)   return 'Just now';
  if (mins < 60)  return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7)   return `${days}d ago`;
  return new Date(dateStr).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

// Collapse consecutive identical notifications (same title + category) into one with a count
interface CollapsedNotification {
  representative: Notification;
  ids: string[];
  count: number;
}

function collapseNotifications(list: Notification[]): CollapsedNotification[] {
  const result: CollapsedNotification[] = [];
  for (const n of list) {
    const last = result[result.length - 1];
    if (
      last &&
      last.representative.title === n.title &&
      last.representative.category === n.category &&
      last.representative.type === n.type
    ) {
      last.ids.push(n.id);
      last.count++;
    } else {
      result.push({ representative: n, ids: [n.id], count: 1 });
    }
  }
  return result;
}

const GROUP_ORDER = ['Servers', 'Deployments', 'Backups', 'Security', 'Billing', 'General'];

function groupAndCollapse(list: Notification[]): [string, CollapsedNotification[]][] {
  const grouped: Record<string, Notification[]> = {};
  for (const n of list) {
    const key = categoryLabel(n.category);
    if (!grouped[key]) grouped[key] = [];
    grouped[key].push(n);
  }
  return Object.entries(grouped)
    .sort(([a], [b]) => {
      const ai = GROUP_ORDER.indexOf(a), bi = GROUP_ORDER.indexOf(b);
      return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
    })
    .map(([key, items]) => [key, collapseNotifications(items)]);
}

const FILTERS: { value: FilterType; label: string }[] = [
  { value: 'all',     label: 'All' },
  { value: 'unread',  label: 'Unread' },
  { value: 'error',   label: 'Errors' },
  { value: 'success', label: 'Success' },
  { value: 'warning', label: 'Warnings' },
  { value: 'info',    label: 'Info' },
];

function NotifSkeleton() {
  return (
    <div className="space-y-3">
      {[...Array(4)].map((_, i) => (
        <div key={i} className="rounded-xl border border-border bg-card p-4">
          <div className="flex gap-3">
            <Skeleton className="h-9 w-9 shrink-0 rounded-xl" />
            <div className="flex-1 space-y-2 pt-0.5">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Skeleton className="h-3.5 w-32" />
                  <Skeleton className="h-4 w-14 rounded-full" />
                </div>
                <Skeleton className="h-8 w-8 shrink-0 rounded-lg" />
              </div>
              <Skeleton className="h-3 w-full max-w-xs" />
              <Skeleton className="h-2.5 w-16" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

// ─── Page ────────────────────────────────────────────────────────────────────

export default function NotificationsPage() {
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [filter, setFilter] = useState<FilterType>('all');
  const [initialLoading, setInitialLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const autoMarkedRef = useRef(false);

  const { getNotifications, markAllAsRead, deleteNotification } = useNotifications();
  const { socket } = useSocket();
  const { user } = useAuth();

  const load = useCallback(async (pageNum = 1, append = false) => {
    if (pageNum === 1) setInitialLoading(true); else setLoadingMore(true);
    const res = await getNotifications(pageNum, 20);
    if (!res) {
      setError('Failed to load notifications.');
    } else {
      setNotifications((prev) => append ? [...prev, ...res.notifications] : res.notifications);
      setHasMore(res.pagination.hasMore);
      setPage(pageNum);
      setError(null);
    }
    if (pageNum === 1) setInitialLoading(false); else setLoadingMore(false);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    load(1);
    if (!autoMarkedRef.current) {
      autoMarkedRef.current = true;
      const t = setTimeout(async () => {
        await markAllAsRead();
        setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
      }, 2000);
      return () => clearTimeout(t);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!socket || !user?.id) return;
    socket.emit('subscribe', `user-${user.id}`);

    const onNew     = (n: Notification) => setNotifications((prev) => [n, ...prev]);
    const onRead    = ({ id }: { id: string }) =>
      setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, isRead: true } : n)));
    const onReadAll = () =>
      setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
    const onDeleted = ({ id }: { id: string }) =>
      setNotifications((prev) => prev.filter((n) => n.id !== id));

    socket.on('notification',           onNew);
    socket.on('notification-read',      onRead);
    socket.on('notifications-read-all', onReadAll);
    socket.on('notification-deleted',   onDeleted);
    return () => {
      socket.off('notification',           onNew);
      socket.off('notification-read',      onRead);
      socket.off('notifications-read-all', onReadAll);
      socket.off('notification-deleted',   onDeleted);
    };
  }, [socket, user?.id]);

  const handleDelete = async (id: string) => {
    await deleteNotification(id);
    setNotifications((prev) => prev.filter((n) => n.id !== id));
  };

  const handleDeleteMany = async (ids: string[]) => {
    await Promise.all(ids.map((id) => apiCall(`/notifications/${id}`, { method: 'DELETE' })));
    setNotifications((prev) => prev.filter((n) => !ids.includes(n.id)));
  };

  const handleClearGroup = async (groupItems: CollapsedNotification[]) => {
    const ids = groupItems.flatMap((c) => c.ids);
    await handleDeleteMany(ids);
  };

  const filtered = notifications.filter((n) => {
    if (filter === 'unread')  return !n.isRead;
    if (filter !== 'all')     return n.type === filter;
    return true;
  });

  const unreadCount = notifications.filter((n) => !n.isRead).length;
  const groups = groupAndCollapse(filtered);

  const filterCount = (f: FilterType) => {
    if (f === 'all')    return notifications.length;
    if (f === 'unread') return unreadCount;
    return notifications.filter((n) => n.type === f).length;
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Notifications</h1>
          <p className="text-sm text-muted-foreground">Stay updated with your infrastructure activity.</p>
        </div>
        <Button variant="outline" size="icon" onClick={() => load(1)}>
          <RefreshCw className="h-4 w-4" />
        </Button>
      </div>

      {/* Filter tabs */}
      <div className="overflow-x-auto pb-0.5">
        <div className="inline-flex h-auto items-center rounded-xl bg-muted/50 p-1 gap-0.5 border border-border">
          {FILTERS.map(({ value, label }) => {
            const count = filterCount(value);
            const isActive = filter === value;
            return (
              <button
                key={value}
                onClick={() => setFilter(value)}
                className={`rounded-lg px-4 py-1.5 text-sm font-medium transition-all whitespace-nowrap ${
                  isActive
                    ? 'bg-background text-foreground shadow-sm ring-1 ring-border/50'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {label}
                {count > 0 && (
                  <span className={`ml-1.5 text-xs ${isActive ? 'text-muted-foreground' : 'text-muted-foreground/50'}`}>
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-4">
          <p className="text-sm text-destructive">{error}</p>
        </div>
      )}

      {initialLoading && <NotifSkeleton />}

      {!initialLoading && filtered.length === 0 && !error && (
        <div className="flex flex-col items-center justify-center py-20 text-center">
          <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-muted/50">
            <Bell className="h-7 w-7 text-muted-foreground/40" />
          </div>
          <h2 className="text-base font-semibold">
            {filter === 'unread' ? 'All caught up!' : 'No notifications'}
          </h2>
          <p className="mt-1 max-w-xs text-sm text-muted-foreground">
            {filter === 'unread'
              ? 'You have no unread notifications.'
              : filter === 'all'
              ? 'Notifications will appear here as activity happens on your infrastructure.'
              : `No ${filter} notifications.`}
          </p>
          {filter !== 'all' && (
            <button onClick={() => setFilter('all')} className="mt-4 text-sm font-medium text-primary hover:underline">
              View all
            </button>
          )}
        </div>
      )}

      {!initialLoading && groups.length > 0 && (
        <div className="space-y-8">
          {groups.map(([groupName, items]) => (
            <div key={groupName} className="space-y-3">
              {/* Group header */}
              <div className="flex items-center gap-3">
                <h2 className="text-xs font-semibold uppercase tracking-widest text-muted-foreground shrink-0">{groupName}</h2>
                <div className="flex-1 h-px bg-border" />
                <span className="text-xs text-muted-foreground/60 shrink-0">{items.reduce((s, c) => s + c.count, 0)}</span>
                <button
                  onClick={() => handleClearGroup(items)}
                  className="text-[11px] text-muted-foreground/60 hover:text-destructive transition-colors shrink-0"
                >
                  Clear
                </button>
              </div>

              {items.map((collapsed) => {
                const { representative: n, count, ids } = collapsed;
                return (
                  <div
                    key={n.id}
                    className={`group rounded-xl border bg-card transition-all hover:border-primary/30 hover:shadow-sm ${
                      !n.isRead ? 'border-primary/20 bg-accent/10' : 'border-border'
                    }`}
                  >
                    <div className="flex items-start gap-3 p-4">
                      <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl mt-0.5 ${notifBg(n.type, n.category)}`}>
                        <NotifIcon type={n.type} category={n.category} />
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-2 mb-0.5">
                              <span className="text-sm font-semibold text-foreground">{n.title}</span>
                              {!n.isRead && <span className="h-1.5 w-1.5 rounded-full bg-primary shrink-0 inline-block" />}
                              <Badge variant="outline" className={`text-[10px] px-1.5 py-0 font-medium ${typeBadgeClass(n.type)}`}>
                                {n.type.charAt(0).toUpperCase() + n.type.slice(1)}
                              </Badge>
                              {count > 1 && (
                                <span className="rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
                                  ×{count}
                                </span>
                              )}
                            </div>
                            <p className="text-sm text-muted-foreground leading-relaxed">{n.message}</p>
                            <p className="mt-1.5 text-xs text-muted-foreground/60">{timeAgo(n.createdAt)}</p>
                          </div>

                          <button
                            onClick={() => handleDeleteMany(ids)}
                            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-destructive/10 opacity-0 group-hover:opacity-100"
                            title={count > 1 ? `Delete all ${count}` : 'Delete'}
                          >
                            <Trash2 className="h-3.5 w-3.5 text-destructive/60 group-hover:text-destructive" />
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ))}

          {hasMore && (
            <div className="flex justify-center pt-2">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => load(page + 1, true)}
                disabled={loadingMore}
                className="gap-2 text-muted-foreground hover:text-foreground"
              >
                {loadingMore ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
                {loadingMore ? 'Loading...' : 'Load more'}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
