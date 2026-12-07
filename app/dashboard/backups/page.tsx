'use client';

import { useEffect, useState, useMemo, useCallback } from 'react';
import {
  Archive,
  Download,
  HardDrive,
  MoreHorizontal,
  RefreshCw,
  Search,
  Trash2,
  AlertCircle,
  CheckCircle2,
  Loader2,
  RotateCcw,
  LayoutGrid,
  List,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { Icon } from '@iconify/react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import MetricCard from '@/components/dashboard/MetricCard';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { showToast } from '@/lib/toast-utils';
import { apiCall, apiHref } from '@/lib/api';
import { useSocket } from '@/context/SocketContext';
import { useWorkspace } from '@/context/WorkspaceContext';
import { usePlanGate } from '@/hooks/usePlanGate';
import { UpgradeModal } from '@/components/ui/UpgradeModal';
import { Buddy } from '@/components/mascot';
import { getFrameworkStyle } from '@/lib/framework-icon';
import { marketplaceStyleFor } from '@/lib/marketplace-apps';

/**
 * Icon for a backup row.
 *
 * A marketplace app has no framework and no repository, so framework detection
 * can only return null and the row fell back to the first letter of the app's
 * name while every git app beside it showed a real logo. Its catalog entry is
 * the identity, exactly as on its card and detail page.
 */
function backupIcon(backup: {
  framework?: string | null;
  appName?: string;
  gitUrl?: string | null;
  marketplaceApp?: string | null;
}): { icon: string | null; bgFill: string; tint: string } {
  const mkt = marketplaceStyleFor(backup.marketplaceApp);
  const fw = getFrameworkStyle(backup.framework, backup.appName, backup.gitUrl);
  return {
    icon: mkt?.icon ?? fw.icon,
    bgFill: mkt?.bgFill ?? fw.bgFill,
    tint: mkt?.color ?? '',
  };
}

// ── Types ─────────────────────────────────────────────────────────────────────

interface AppBackup {
  kind: 'app';
  id: string;
  deploymentId: string;
  serverId: string;
  bucketName: string;
  s3Key: string;
  size: string | null;
  status: 'pending' | 'completed' | 'failed';
  createdAt: string;
  expiresAt: string | null;
  note: string | null;
  isAutomatic: boolean;
  appName: string;
  framework: string | null;
  /** Catalog key when the app was installed from the marketplace. */
  marketplaceApp?: string | null;
  gitUrl: string | null;
  server: { id: string; name: string; os?: string };
}

interface DbBackup {
  kind: 'db';
  id: string;
  databaseId: string;
  serverId: string;
  bucketName: string;
  s3Key: string;
  size: string | null;
  status: 'pending' | 'completed' | 'failed';
  createdAt: string;
  expiresAt: string | null;
  note: string | null;
  isAutomatic: boolean;
  databaseName: string;
  engine: string;
  server: { id: string; name: string; os?: string } | null;
}

type UnifiedBackup = AppBackup | DbBackup;

// ── Helpers ───────────────────────────────────────────────────────────────────


function getEngineIcon(engine: string): string {
  switch (engine.toUpperCase()) {
    case 'POSTGRES':   return 'logos:postgresql';
    case 'MYSQL':      return 'logos:mysql-icon';
    case 'MONGODB':    return 'logos:mongodb-icon';
    case 'REDIS':      return 'logos:redis';
    case 'MARIADB':    return 'logos:mariadb-icon';
    case 'VALKEY':     return 'selfhst:valkey';
    case 'RABBITMQ':   return 'logos:rabbitmq-icon';
    case 'CLICKHOUSE': return 'simple-icons:clickhouse';
    default:           return 'tabler:database';
  }
}

function getEngineBg(engine: string): string {
  switch (engine.toUpperCase()) {
    case 'POSTGRES':   return 'bg-blue-500/10 border-blue-500/30';
    case 'MYSQL':      return 'bg-sky-600/10 border-sky-600/30';
    case 'MONGODB':    return 'bg-green-500/10 border-green-500/30';
    case 'REDIS':      return 'bg-red-500/10 border-red-500/30';
    case 'MARIADB':    return 'bg-rose-600/10 border-rose-600/30';
    case 'VALKEY':     return 'bg-violet-500/10 border-violet-500/30';
    case 'RABBITMQ':   return 'bg-orange-500/10 border-orange-500/30';
    case 'CLICKHOUSE': return 'bg-yellow-400/10 border-yellow-400/30';
    default:           return 'bg-muted/50 border-border';
  }
}

function formatBytes(bytes: string | null): string {
  if (!bytes) return '—';
  const num = parseInt(bytes, 10);
  if (!num) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(num) / Math.log(k));
  return parseFloat((num / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

function formatRelativeTime(dateStr: string): string {
  const diff = Date.now() - new Date(dateStr).getTime();
  const s = Math.floor(diff / 1000);
  if (s < 60) return 'Just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d ago`;
  return new Date(dateStr).toLocaleDateString();
}

function formatDate(dateStr: string): string {
  return new Date(dateStr).toLocaleString(undefined, {
    month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

const STATUS_CONFIG = {
  completed: { label: 'Completed', dot: 'bg-emerald-500', badge: 'bg-emerald-500/10 text-emerald-500 border-emerald-500/20' },
  pending:   { label: 'In Progress', dot: 'bg-amber-500 animate-pulse', badge: 'bg-amber-500/10 text-amber-500 border-amber-500/20' },
  failed:    { label: 'Failed', dot: 'bg-red-500', badge: 'bg-red-500/10 text-red-500 border-red-500/20' },
} as const;

// ── Sub-components ────────────────────────────────────────────────────────────

function BackupAvatar({ backup }: { backup: UnifiedBackup }) {
  if (backup.kind === 'db') {
    return (
      <div className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border ${getEngineBg(backup.engine)}`}>
        <Icon icon={getEngineIcon(backup.engine)} className="h-6 w-6" />
      </div>
    );
  }
  // App backup - framework icon matching AppCard behaviour
  const { icon, bgFill, tint } = backupIcon(backup);
  return (
    <div className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${bgFill} shadow-sm`}>
      {icon
        ? <Icon icon={icon} className={`h-6 w-6 ${tint}`} />
        : <span className="text-lg font-bold text-white">{backup.appName.charAt(0).toUpperCase()}</span>
      }
    </div>
  );
}

function BackupListRow({
  backup, onDownload, onRestore, onDelete, downloadingId,
}: {
  backup: UnifiedBackup;
  onDownload: (b: UnifiedBackup) => void;
  onRestore: (b: UnifiedBackup) => void;
  onDelete: (b: UnifiedBackup) => void;
  downloadingId: string | null;
}) {
  const status = STATUS_CONFIG[backup.status] ?? STATUS_CONFIG.failed;
  const name = backup.kind === 'app' ? backup.appName : backup.databaseName;
  const href = backup.kind === 'app'
    ? `/dashboard/apps/${backup.deploymentId}`
    : `/dashboard/databases/${backup.databaseId}`;

  if (backup.status === 'pending') {
    return (
      // px-4 py-3 and bg-card, copied from the completed row below rather
      // than p-4/bg-card-80: this placeholder is replaced in place the moment
      // the backup finishes, so any padding difference makes every row below it
      // jump down the page as backups complete one by one.
      //
      // No animate-pulse on the container either. Skeleton already pulses, so
      // the two ran out of phase and the border throbbed against its contents.
      <div className="rounded-xl border border-border bg-card px-4 py-3">
        <div className="flex items-center gap-3 sm:gap-4">
          <Skeleton className="h-10 w-10 rounded-lg shrink-0" />
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className="h-3.5 w-32 sm:w-48" />
            <Skeleton className="h-3 w-24 sm:w-32" />
          </div>
          <Skeleton className="hidden h-5 w-16 rounded-md sm:block" />
          <Skeleton className="hidden h-5 w-12 rounded-md md:block" />
          <Skeleton className="h-10 w-10 rounded-lg sm:h-8 sm:w-24" />
        </div>
      </div>
    );
  }

  return (
    <div className="group flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 transition-all hover:border-primary/20 hover:bg-card sm:gap-4">

      {/* Archive icon */}
      {backup.kind === 'db' ? (
        <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${getEngineBg(backup.engine)}`}>
          <Icon icon={getEngineIcon(backup.engine)} className="h-4 w-4" />
        </div>
      ) : (() => {
        const { icon, bgFill, tint } = backupIcon(backup);
        return (
          <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${bgFill}`}>
            {icon
              ? <Icon icon={icon} className={`h-4 w-4 ${tint}`} />
              : <span className="text-sm font-bold text-white">{backup.appName.charAt(0).toUpperCase()}</span>
            }
          </div>
        );
      })()}

      {/* Source: name + kind */}
      <div className="min-w-0 flex-1 sm:w-44 sm:flex-none sm:shrink-0">
        <Link href={href} className="block truncate text-sm font-medium text-foreground hover:text-primary transition-colors">
          {name}
        </Link>
        <div className="flex items-center gap-1.5 mt-0.5">
          <span className="text-[10px] text-muted-foreground/60 uppercase tracking-wide">
            {backup.kind === 'db' ? backup.engine : 'App'}
          </span>
          {backup.isAutomatic && (
            <span className="rounded bg-muted/60 px-1 py-px text-[10px] text-muted-foreground/70 uppercase">Auto</span>
          )}
        </div>
      </div>

      {/* Timestamp */}
      <div className="hidden sm:flex items-center gap-1.5 min-w-0 flex-1">
        <span className="text-sm text-foreground font-mono">{formatDate(backup.createdAt)}</span>
        <span className="text-[11px] text-muted-foreground/50">· {formatRelativeTime(backup.createdAt)}</span>
      </div>

      {/* Size */}
      <div className="hidden md:flex items-center gap-1.5 w-24 shrink-0">
        <HardDrive className="h-3.5 w-3.5 text-muted-foreground/40 shrink-0" />
        <span className="font-mono text-sm text-muted-foreground">{formatBytes(backup.size)}</span>
      </div>


      {/* Status */}
      <TooltipProvider delayDuration={100}>
        <Tooltip>
          <TooltipTrigger asChild>
            <div className={`h-2 w-2 rounded-full shrink-0 cursor-default ${status.dot}`} />
          </TooltipTrigger>
          <TooltipContent side="top" className="text-xs">{status.label}</TooltipContent>
        </Tooltip>
      </TooltipProvider>

      {/* Actions */}
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        <Button
          variant="ghost"
          size="icon"
          className="h-10 w-10 rounded-xl text-muted-foreground hover:bg-muted hover:text-foreground sm:h-8 sm:w-8 sm:rounded-lg"
          onClick={() => onDownload(backup)}
          disabled={backup.status !== 'completed' || downloadingId === backup.id}
          title="Download"
        >
          {downloadingId === backup.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="h-10 w-10 rounded-xl text-muted-foreground hover:bg-muted hover:text-foreground sm:h-8 sm:w-8 sm:rounded-lg">
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => onRestore(backup)} disabled={backup.status !== 'completed'}>
              <RotateCcw className="mr-2 h-4 w-4" /> Restore
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => onDelete(backup)} className="text-red-600 focus:text-red-600">
              <Trash2 className="mr-2 h-4 w-4" /> Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

function BackupGridCard({
  backup, onDownload, onRestore, onDelete, downloadingId,
}: {
  backup: UnifiedBackup;
  onDownload: (b: UnifiedBackup) => void;
  onRestore: (b: UnifiedBackup) => void;
  onDelete: (b: UnifiedBackup) => void;
  downloadingId: string | null;
}) {
  const status = STATUS_CONFIG[backup.status] ?? STATUS_CONFIG.failed;
  const name = backup.kind === 'app' ? backup.appName : backup.databaseName;
  const href = backup.kind === 'app'
    ? `/dashboard/apps/${backup.deploymentId}`
    : `/dashboard/databases/${backup.databaseId}`;
  const kindLabel = backup.kind === 'db' ? backup.engine : (backup.framework || 'App');

  if (backup.status === 'pending') {
    return (
      // p-4 and mb-3, matching the completed card rather than p-5/mb-4, so a
      // grid tile does not resize the row it sits in the moment its backup
      // finishes. Sections mirror the real card: header, a bordered detail
      // strip, a meta line, then the footer actions.
      <div className="flex flex-col rounded-2xl border border-border bg-card p-4">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Skeleton className="h-8 w-8 rounded-lg" />
            <div className="space-y-1.5">
              <Skeleton className="h-4 w-28" />
              <Skeleton className="h-2.5 w-20" />
            </div>
          </div>
          <Skeleton className="h-5 w-20 rounded-md" />
        </div>
        <Skeleton className="mb-3 h-11 w-full rounded-lg" />
        <div className="mb-3 flex items-center gap-3">
          <Skeleton className="h-3 w-16" />
          <Skeleton className="h-3 w-20" />
        </div>
        <div className="mt-auto flex items-center gap-2">
          <Skeleton className="h-8 flex-1 rounded-lg" />
          <Skeleton className="h-8 w-8 shrink-0 rounded-lg" />
        </div>
      </div>
    );
  }

  return (
    <div className="group relative flex flex-col overflow-hidden rounded-2xl border border-border bg-card p-4 shadow-sm transition-all hover:border-primary/30 hover:bg-card hover:shadow-md">

      {/* Header: icon + status */}
      <div className="mb-3 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          {backup.kind === 'db' ? (
            <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${getEngineBg(backup.engine)}`}>
              <Icon icon={getEngineIcon(backup.engine)} className="h-4 w-4" />
            </div>
          ) : (() => {
            const { icon, bgFill, tint } = backupIcon(backup);
            return (
              <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${bgFill}`}>
                {icon
                  ? <Icon icon={icon} className={`h-4 w-4 ${tint}`} />
                  : <span className="text-sm font-bold text-white">{backup.appName.charAt(0).toUpperCase()}</span>
                }
              </div>
            );
          })()}
          <div>
            <Link href={href} className="block text-xs font-semibold text-foreground hover:text-primary transition-colors truncate max-w-[120px]">
              {name}
            </Link>
            <div className="flex items-center gap-1 mt-px">
              <span className="text-[10px] text-muted-foreground/50 uppercase tracking-wide">
                {backup.kind === 'db' ? backup.engine : 'App'}
              </span>
              {backup.isAutomatic && (
                <span className="rounded bg-muted/60 px-1 py-px text-[10px] text-muted-foreground/60 uppercase">Auto</span>
              )}
            </div>
          </div>
        </div>
        <TooltipProvider delayDuration={100}>
          <Tooltip>
            <TooltipTrigger asChild>
              <div className={`h-2 w-2 rounded-full shrink-0 cursor-default ${status.dot}`} />
            </TooltipTrigger>
            <TooltipContent side="top" className="text-xs">{status.label}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </div>

      {/* Timestamp - hero */}
      <div className="mb-3 rounded-lg border border-border/40 bg-muted/20 px-3 py-2.5">
        <p className="font-mono text-sm font-medium text-foreground">{formatDate(backup.createdAt)} <span className="text-[11px] text-muted-foreground/50 font-sans font-normal">· {formatRelativeTime(backup.createdAt)}</span></p>
      </div>

      {/* Stats row */}
      <div className="mb-3 flex items-center gap-3 text-xs text-muted-foreground">
        <div className="flex items-center gap-1.5">
          <HardDrive className="h-3 w-3 text-muted-foreground/40" />
          <span className="font-mono">{formatBytes(backup.size)}</span>
        </div>
      </div>

      {/* Actions */}
      <div className="flex items-center gap-2 mt-auto">
        <Button variant="outline" className="h-11 flex-1 rounded-xl text-xs text-muted-foreground hover:bg-muted hover:text-foreground sm:h-8 sm:rounded-lg"
          onClick={() => onDownload(backup)}
          disabled={backup.status !== 'completed' || downloadingId === backup.id}
        >
          {downloadingId === backup.id ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Download className="mr-1.5 h-3.5 w-3.5" />} Download
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="h-11 w-11 rounded-xl border border-border text-muted-foreground hover:bg-muted hover:text-foreground sm:h-8 sm:w-8 sm:rounded-lg">
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => onRestore(backup)} disabled={backup.status !== 'completed'}>
              <RotateCcw className="mr-2 h-4 w-4" /> Restore
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => onDelete(backup)} className="text-red-600 focus:text-red-600">
              <Trash2 className="mr-2 h-4 w-4" /> Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────────

export default function BackupsPage() {
  const { activeTeamId } = useWorkspace();
  const { limitData, clearLimit, intercept } = usePlanGate();
  const { socket } = useSocket();

  // Data
  const [appBackups, setAppBackups] = useState<AppBackup[]>([]);
  const [dbBackups, setDbBackups] = useState<DbBackup[]>([]);
  const [appStats, setAppStats] = useState<{ totalBackups: number; totalStorageMB: number; totalStorageGB: string; completedCount: number; failedCount: number } | null>(null);

  // Loading
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);

  // Filters & view
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [kindFilter, setKindFilter] = useState<'all' | 'app' | 'db'>('all');
  const [view, setView] = useState<'list' | 'grid'>('grid');
  const [currentPage, setCurrentPage] = useState(1);

  // Modals
  const [deleteTarget, setDeleteTarget] = useState<UnifiedBackup | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<UnifiedBackup | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  // ── Fetch ──────────────────────────────────────────────────────────────────

  const headers = activeTeamId ? { headers: { 'x-team-id': activeTeamId } } : undefined;

  const fetchAll = useCallback(async (silent = false) => {
    try {
      const [appRes, dbRes] = await Promise.all([
        apiCall<{ success: boolean; backups: any[]; stats: any }>('/backups', headers),
        apiCall<{ success: boolean; backups: any[]; schedules: any[] }>('/backups/db-backups', headers),
      ]);
      if (appRes.success) {
        setAppBackups(appRes.backups.map((b) => ({ ...b, kind: 'app' as const })));
        setAppStats(appRes.stats);
      }
      if (dbRes.success) {
        setDbBackups(dbRes.backups.map((b) => ({ ...b, kind: 'db' as const })));
      }
    } catch (e: any) {
      if (!silent) showToast.error('Error', 'Failed to load backups');
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, [activeTeamId]);

  useEffect(() => {
    fetchAll();
    const interval = setInterval(() => fetchAll(true), 30_000);
    return () => clearInterval(interval);
  }, [activeTeamId]);

  // Real-time app backup updates
  useEffect(() => {
    if (!socket || appBackups.length === 0) return;
    const ids = [...new Set(appBackups.map((b) => b.deploymentId))];
    const handlers: Array<{ event: string; fn: (d: any) => void }> = [];
    ids.forEach((depId) => {
      socket.emit('subscribe', `deployment-${depId}`);
      const event = `backup-update-${depId}`;
      const fn = (updated: any) => setAppBackups((prev) => prev.map((b) => b.id === updated.id ? { ...b, ...updated, kind: 'app' as const } : b));
      socket.on(event, fn);
      handlers.push({ event, fn });
    });
    return () => handlers.forEach(({ event, fn }) => socket.off(event, fn));
  }, [socket, appBackups.length]);

  // Real-time database backup updates - same room/event pattern as the
  // per-database Backups tab, so this page doesn't lag 30s behind on status.
  useEffect(() => {
    if (!socket || dbBackups.length === 0) return;
    const ids = [...new Set(dbBackups.map((b) => b.databaseId))];
    const handlers: Array<{ event: string; fn: (d: any) => void }> = [];
    ids.forEach((databaseId) => {
      socket.emit('subscribe', `db-backups-${databaseId}`);
      const event = `db-backup-update-${databaseId}`;
      const fn = (updated: any) => setDbBackups((prev) => prev.map((b) => b.id === updated.id ? { ...b, ...updated, kind: 'db' as const } : b));
      socket.on(event, fn);
      handlers.push({ event, fn });
    });
    return () => handlers.forEach(({ event, fn }) => socket.off(event, fn));
  }, [socket, dbBackups.length]);

  // ── Derived ────────────────────────────────────────────────────────────────

  const allBackups: UnifiedBackup[] = useMemo(() =>
    [...appBackups, ...dbBackups].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
  [appBackups, dbBackups]);

  const filteredBackups = useMemo(() => {
    return allBackups.filter((b) => {
      if (kindFilter !== 'all' && b.kind !== kindFilter) return false;
      if (statusFilter !== 'all' && b.status !== statusFilter) return false;
      if (searchQuery) {
        const q = searchQuery.toLowerCase();
        const name = b.kind === 'app' ? b.appName : b.databaseName;
        const server = b.server?.name ?? '';
        if (!name.toLowerCase().includes(q) && !server.toLowerCase().includes(q)) return false;
      }
      return true;
    });
  }, [allBackups, kindFilter, statusFilter, searchQuery]);

  const BACKUPS_PER_PAGE = 12;
  const totalPages = Math.ceil(filteredBackups.length / BACKUPS_PER_PAGE);
  const paginatedBackups = useMemo(() => {
    const start = (currentPage - 1) * BACKUPS_PER_PAGE;
    return filteredBackups.slice(start, start + BACKUPS_PER_PAGE);
  }, [filteredBackups, currentPage]);

  useEffect(() => { setCurrentPage(1); }, [searchQuery, statusFilter, kindFilter]);

  // Combined stats
  const totalAll = allBackups.length;
  const totalStorageDisplay = useMemo(() => {
    const appBytes = (appStats?.totalStorageMB ?? 0) * 1024 * 1024;
    const dbBytes  = dbBackups.reduce((sum, b) => sum + (b.size ? parseInt(b.size, 10) : 0), 0);
    const total    = appBytes + dbBytes;
    if (total === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(total) / Math.log(k));
    return parseFloat((total / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  }, [appStats, dbBackups]);
  const completedAll = allBackups.filter((b) => b.status === 'completed').length;
  const failedAll    = allBackups.filter((b) => b.status === 'failed').length;

  // ── Actions ────────────────────────────────────────────────────────────────

  const handleDownload = async (backup: UnifiedBackup) => {
    setDownloadingId(backup.id);
    try {
      const url = backup.kind === 'app'
        ? `/backups/backups/${backup.id}/download`
        : `/databases/${backup.databaseId}/backups/${backup.id}/download`;
      const data = await apiCall<{ success: boolean; url: string }>(url);
      if (data.success) {
        const link = document.createElement('a');
        link.href = apiHref(data.url);
        link.rel = 'noopener';
        document.body.appendChild(link);
        link.click();
        link.remove();
      }
    } catch (e: any) {
      showToast.error('Download Error', e.message || 'Failed to get download link');
    } finally {
      setDownloadingId(null);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!deleteTarget) return;
    try {
      const url = deleteTarget.kind === 'app'
        ? `/backups/backups/${deleteTarget.id}`
        : `/databases/${deleteTarget.databaseId}/backups/${deleteTarget.id}`;
      await apiCall(url, { method: 'DELETE' });
      showToast.success('Deleted', 'Backup removed successfully');
      if (deleteTarget.kind === 'app') {
        setAppBackups((prev) => prev.filter((b) => b.id !== deleteTarget.id));
      } else {
        setDbBackups((prev) => prev.filter((b) => b.id !== deleteTarget.id));
      }
    } catch (e: any) {
      showToast.error('Error', e.message || 'Failed to delete backup');
      throw e;
    } finally {
      setDeleteTarget(null);
    }
  };

  const handleRestoreConfirm = async () => {
    if (!restoreTarget) return;
    setRestoring(true);
    try {
      const url = restoreTarget.kind === 'app'
        ? `/backups/deployments/${restoreTarget.deploymentId}/backups/${restoreTarget.id}/restore`
        : `/databases/${restoreTarget.databaseId}/backups/${restoreTarget.id}/restore`;
      await apiCall(url, { method: 'POST' });
      showToast.success('Restore Started', restoreTarget.kind === 'app'
        ? 'Check the app details page for live progress'
        : 'Check the database page for status');
    } catch (e: any) {
      showToast.error('Restore Failed', e.message || 'Failed to start restore');
    } finally {
      setRestoring(false);
      setRestoreTarget(null);
    }
  };

  // ── Loading state ──────────────────────────────────────────────────────────

  if (isLoading) {
    return (
      <div className="space-y-5 sm:space-y-6">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold tracking-tight text-foreground">Backups</h1>
          </div>
          <Skeleton className="h-10 w-10 shrink-0 rounded-xl sm:h-9 sm:w-9" />
        </div>
        <div className="grid grid-cols-2 overflow-hidden rounded-[1.75rem] border border-border bg-card sm:hidden">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className={`min-h-32 p-4 ${i < 2 ? 'border-b' : ''} ${i % 2 === 0 ? 'border-r' : ''} border-border`}
            >
              <div className="flex h-full flex-col justify-between gap-4">
                <div className="flex items-start justify-between gap-2">
                  <Skeleton className="h-4 w-20" />
                  <Skeleton className="h-9 w-9 rounded-xl" />
                </div>
                <Skeleton className="h-9 w-16" />
              </div>
            </div>
          ))}
        </div>
        <div className="hidden gap-4 sm:grid sm:grid-cols-2 lg:grid-cols-4">
          {[...Array(4)].map((_, i) => <MetricCard key={i} label="" value={0} icon={Archive} loading />)}
        </div>
        <div className="space-y-4">
          {/* Controls row skeleton */}
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center">
            <Skeleton className="h-10 w-20 rounded-xl shrink-0" />
            <Skeleton className="h-10 flex-1 max-w-md rounded-xl" />
            <div className="flex gap-2 ml-auto">
              <Skeleton className="h-10 w-36 rounded-xl" />
              <Skeleton className="h-10 w-36 rounded-xl" />
            </div>
          </div>
          {/* Backup card skeletons, in whichever view is actually about to
              render. This drew list rows unconditionally while `view` defaults
              to 'grid', so the default first load showed four wide rows and
              then replaced them with a three-column grid of taller tiles. */}
          {view === 'list' ? (
            <div className="space-y-2">
              {[...Array(4)].map((_, i) => (
                <div
                  key={i}
                  className="rounded-xl border border-border bg-card px-4 py-3"
                >
                  <div className="flex items-center gap-4">
                    <Skeleton className="h-10 w-10 rounded-lg shrink-0" />
                    <div className="flex-1 space-y-2">
                      <Skeleton className="h-3.5 w-48" />
                      <Skeleton className="h-3 w-32" />
                    </div>
                    <Skeleton className="h-5 w-16 rounded-md" />
                    <Skeleton className="h-5 w-12 rounded-md" />
                    <Skeleton className="h-8 w-24 rounded-lg" />
                    <Skeleton className="h-8 w-8 rounded-lg" />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {[...Array(6)].map((_, i) => (
                <div
                  key={i}
                  className="flex flex-col rounded-2xl border border-border bg-card p-4"
                >
                  <div className="mb-3 flex items-center justify-between">
                    <div className="flex items-center gap-2.5">
                      <Skeleton className="h-8 w-8 rounded-lg" />
                      <div className="space-y-1.5">
                        <Skeleton className="h-4 w-28" />
                        <Skeleton className="h-2.5 w-20" />
                      </div>
                    </div>
                    <Skeleton className="h-5 w-20 rounded-md" />
                  </div>
                  <Skeleton className="mb-3 h-11 w-full rounded-lg" />
                  <div className="mb-3 flex items-center gap-3">
                    <Skeleton className="h-3 w-16" />
                    <Skeleton className="h-3 w-20" />
                  </div>
                  <div className="mt-auto flex items-center gap-2">
                    <Skeleton className="h-8 flex-1 rounded-lg" />
                    <Skeleton className="h-8 w-8 shrink-0 rounded-lg" />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  // ── Restore description ────────────────────────────────────────────────────

  const restoreDescription = (() => {
    if (!restoreTarget) return '';
    const name = restoreTarget.kind === 'app' ? restoreTarget.appName : restoreTarget.databaseName;
    return `This will restore ${name} to the state from ${formatDate(restoreTarget.createdAt)}. The ${restoreTarget.kind === 'app' ? 'application' : 'database'} will be briefly stopped during the restore.`;
  })();

  // ── Render ─────────────────────────────────────────────────────────────────

  return (
    <div className="space-y-5 sm:space-y-6">

      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight text-foreground">Backups</h1>
        </div>
        <Button
          variant="outline"
          size="icon"
          className="h-10 w-10 shrink-0 rounded-xl sm:h-9 sm:w-9"
          title="Refresh"
          onClick={() => { setIsRefreshing(true); fetchAll(true); }}
          disabled={isRefreshing}
        >
          <RefreshCw className={`h-4 w-4 ${isRefreshing ? 'animate-spin' : ''}`} />
        </Button>
      </div>

      {/* Mobile metrics summary */}
      <div className="grid grid-cols-2 overflow-hidden rounded-[1.75rem] border border-border bg-card sm:hidden">
        <div className="relative min-h-32 overflow-hidden border-b border-r border-border p-4">
          <Archive className="pointer-events-none absolute -bottom-5 -right-4 h-24 w-24 text-foreground opacity-[0.045]" />
          <div className="relative flex h-full flex-col justify-between gap-4">
            <div className="flex items-start justify-between gap-2">
              <span className="text-sm text-muted-foreground">Backups</span>
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <Archive className="h-5 w-5" />
              </span>
            </div>
            <span className="text-3xl font-bold tracking-tight text-foreground">{totalAll}</span>
          </div>
        </div>

        <div className="relative min-h-32 overflow-hidden border-b border-border p-4">
          <HardDrive className="pointer-events-none absolute -bottom-5 -right-4 h-24 w-24 text-foreground opacity-[0.045]" />
          <div className="relative flex h-full flex-col justify-between gap-4">
            <div className="flex items-start justify-between gap-2">
              <span className="text-sm text-muted-foreground">Storage</span>
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <HardDrive className="h-5 w-5" />
              </span>
            </div>
            <span className="text-2xl font-bold tracking-tight text-foreground">{totalStorageDisplay}</span>
          </div>
        </div>

        <div className="relative min-h-32 overflow-hidden border-r border-border p-4">
          <CheckCircle2 className="pointer-events-none absolute -bottom-5 -right-4 h-24 w-24 text-foreground opacity-[0.045]" />
          <div className="relative flex h-full flex-col justify-between gap-4">
            <div className="flex items-start justify-between gap-2">
              <span className="text-sm text-muted-foreground">Successful</span>
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <CheckCircle2 className="h-5 w-5" />
              </span>
            </div>
            <span className="text-3xl font-bold tracking-tight text-foreground">{completedAll}</span>
          </div>
        </div>

        <div className="relative min-h-32 overflow-hidden p-4">
          <AlertCircle className="pointer-events-none absolute -bottom-5 -right-4 h-24 w-24 text-foreground opacity-[0.045]" />
          <div className="relative flex h-full flex-col justify-between gap-4">
            <div className="flex items-start justify-between gap-2">
              <span className="text-sm text-muted-foreground">Failed</span>
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-destructive/10 text-destructive">
                <AlertCircle className="h-5 w-5" />
              </span>
            </div>
            <span className="text-3xl font-bold tracking-tight text-foreground">{failedAll}</span>
          </div>
        </div>
      </div>

      {/* Desktop metric cards */}
      <div className="hidden gap-4 sm:grid sm:grid-cols-2 lg:grid-cols-4">
        {[
          { label: 'TOTAL BACKUPS',  value: totalAll,       icon: Archive,       color: undefined,       delay: '50ms'  },
          { label: 'STORAGE USED',   value: totalStorageDisplay,  icon: HardDrive, color: undefined,     delay: '100ms' },
          { label: 'SUCCESSFUL',     value: completedAll,   icon: CheckCircle2,  color: 'success' as const, delay: '150ms' },
          { label: 'FAILED',         value: failedAll,      icon: AlertCircle,   color: 'destructive' as const, delay: '200ms' },
        ].map(({ label, value, icon, color, delay }) => (
          <div key={label} className="duration-500 animate-in fade-in slide-in-from-left-4 fill-mode-both" style={{ animationDelay: delay }}>
            <MetricCard label={label} value={value} icon={icon} color={color} />
          </div>
        ))}
      </div>

      <div className="space-y-4">

        {/* Controls row */}
        <div className="flex flex-wrap items-center gap-3 lg:flex-nowrap">
          {/* View toggle */}
          <div className="order-2 inline-flex shrink-0 items-center rounded-xl border border-border bg-muted/30 p-1 lg:order-1">
            <button onClick={() => setView('list')}
              className={`flex h-9 w-9 items-center justify-center rounded-lg transition-all sm:h-8 sm:w-8 ${view === 'list' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}>
              <List className="h-3.5 w-3.5" />
            </button>
            <button onClick={() => setView('grid')}
              className={`flex h-9 w-9 items-center justify-center rounded-lg transition-all sm:h-8 sm:w-8 ${view === 'grid' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}>
              <LayoutGrid className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Search */}
          <div className="order-1 flex w-full items-center justify-center lg:order-2 lg:flex-1">
            <div className="relative w-full lg:max-w-md">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input placeholder="Search backups…" value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} className="h-11 pl-10 sm:h-9" />
            </div>
          </div>

          {/* Filters */}
          <div className="order-3 ml-auto grid min-w-0 flex-1 grid-cols-2 items-center gap-2 sm:flex-none lg:justify-end">
            <Select value={kindFilter} onValueChange={(v) => setKindFilter(v as 'all' | 'app' | 'db')}>
              <SelectTrigger className="h-11 w-full rounded-xl sm:h-9 sm:w-[120px]"><SelectValue placeholder="Type" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Types</SelectItem>
                <SelectItem value="app">Apps</SelectItem>
                <SelectItem value="db">Databases</SelectItem>
              </SelectContent>
            </Select>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="h-11 w-full rounded-xl sm:h-9 sm:w-[130px]"><SelectValue placeholder="Status" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Status</SelectItem>
                <SelectItem value="completed">Completed</SelectItem>
                <SelectItem value="pending">In Progress</SelectItem>
                <SelectItem value="failed">Failed</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="duration-500 animate-in fade-in slide-in-from-bottom-2">
            {filteredBackups.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-xl py-4 text-center">
                <Buddy pose="backups" size={160} className="-mb-8" />
                <p className="mx-auto max-w-sm text-sm text-muted-foreground">
                  {searchQuery ? `No backups match "${searchQuery}"` : 'No backups yet. Trigger one from an app or database page.'}
                </p>
              </div>
            ) : view === 'list' ? (
              <div className="space-y-1">
                {paginatedBackups.map((b) => (
                  <BackupListRow key={b.id} backup={b} onDownload={handleDownload} onRestore={setRestoreTarget} onDelete={setDeleteTarget} downloadingId={downloadingId} />
                ))}
              </div>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {paginatedBackups.map((b) => (
                  <BackupGridCard key={b.id} backup={b} onDownload={handleDownload} onRestore={setRestoreTarget} onDelete={setDeleteTarget} downloadingId={downloadingId} />
                ))}
              </div>
            )}

            {/* Pagination */}
            {totalPages > 1 && (
              <div className="mt-12 flex flex-col sm:flex-row items-center justify-between gap-4 border-t border-border pt-8 pb-4">
                <div className="flex flex-col gap-1">
                  <p className="text-sm font-medium text-foreground">
                    Showing <span className="text-primary">{(currentPage - 1) * BACKUPS_PER_PAGE + 1}</span> to{' '}
                    <span className="text-primary">{Math.min(currentPage * BACKUPS_PER_PAGE, filteredBackups.length)}</span>{' '}
                    of <span className="text-primary">{filteredBackups.length}</span> backups
                  </p>
                  <div className="flex h-1 w-32 overflow-hidden rounded-full bg-muted">
                    <div className="h-full bg-primary transition-all duration-500" style={{ width: `${(currentPage / totalPages) * 100}%` }} />
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <Button variant="outline" size="sm"
                    onClick={() => { setCurrentPage((p) => Math.max(1, p - 1)); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
                    disabled={currentPage === 1}
                    className="h-10 px-5 gap-2 rounded-xl border-border bg-card hover:bg-muted/50 shadow-sm">
                    <ChevronLeft className="h-4 w-4" /> Previous
                  </Button>
                  <div className="flex items-center gap-1">
                    {[...Array(totalPages)].map((_, i) => {
                      const page = i + 1;
                      if (page === 1 || page === totalPages || (page >= currentPage - 1 && page <= currentPage + 1)) {
                        return (
                          <Button key={page} variant={currentPage === page ? 'default' : 'ghost'} size="icon"
                            onClick={() => { setCurrentPage(page); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
                            className={`h-10 w-10 rounded-xl text-xs font-bold transition-all ${currentPage === page ? 'shadow-lg shadow-primary/20 scale-105' : 'text-muted-foreground hover:bg-muted'}`}>
                            {page}
                          </Button>
                        );
                      } else if ((page === 2 && currentPage > 3) || (page === totalPages - 1 && currentPage < totalPages - 2)) {
                        return <span key={page} className="px-2 text-muted-foreground/50">...</span>;
                      }
                      return null;
                    })}
                  </div>
                  <Button variant="outline" size="sm"
                    onClick={() => { setCurrentPage((p) => Math.min(totalPages, p + 1)); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
                    disabled={currentPage === totalPages}
                    className="h-10 px-5 gap-2 rounded-xl border-border bg-card hover:bg-muted/50 shadow-sm">
                    Next <ChevronRight className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            )}
          </div>
      </div>

      {/* Modals */}
      <ConfirmModal
        open={!!deleteTarget}
        onOpenChange={(o) => { if (!o) setDeleteTarget(null); }}
        onConfirm={handleDeleteConfirm}
        title="Delete Backup"
        description="Are you sure you want to delete this backup? This action cannot be undone."
        confirmText="Delete"
        variant="danger"
      />

      <ConfirmModal
        open={!!restoreTarget}
        onOpenChange={(o) => { if (!o) setRestoreTarget(null); }}
        onConfirm={handleRestoreConfirm}
        title="Restore Backup"
        description={restoreDescription}
        confirmText={restoring ? 'Starting…' : 'Restore'}
        variant="warning"
      />

      <UpgradeModal data={limitData} onClose={clearLimit} />
    </div>
  );
}
