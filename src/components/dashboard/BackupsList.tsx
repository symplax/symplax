'use client';

import { useState, useEffect, useCallback } from 'react';
import { Download, Trash2, Plus, RefreshCw, RotateCcw, HardDrive, MoreHorizontal } from 'lucide-react';
import { getOsIcon } from '@/lib/os-icon';
import { Icon } from '@iconify/react';
import { Button } from '@/components/ui/button';
import { showToast } from '@/lib/toast-utils';
import { apiCall, apiHref } from '@/lib/api';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { Skeleton } from '@/components/ui/skeleton';
import Link from 'next/link';
import { Buddy } from '@/components/mascot';
import { getFrameworkStyle } from '@/lib/framework-icon';
import { marketplaceStyleFor } from '@/lib/marketplace-apps';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

interface Backup {
  id: string;
  deploymentId: string;
  bucketName: string;
  s3Key: string;
  size: string | null;
  status: 'pending' | 'completed' | 'failed';
  createdAt: string;
}

interface BackupsListProps {
  deploymentId: string;
  /** Shown on a backup kept on the server's own disk. */
  serverName?: string | null;
  serverOs?: string | null;
  framework?: string | null;
  appName?: string;
  gitUrl?: string | null;
  /**
   * Set when the app also keeps data in a managed database, so a backup of this
   * app is only part of the picture. Comes from the server, which knows the
   * catalog entry.
   */
  managedDatabaseEngine?: 'mysql' | 'postgres' | null;
  /** The database provisioned for this app, so the notice can name and link it. */
  linkedDatabase?: { id: string; name: string; engine: string } | null;
  /** Catalog key when this is a marketplace app, so its rows show its own logo. */
  marketplaceApp?: string | null;
}

interface BackupTarget {
  type: string;
  source: string;
  destination: string;
  name: string;
  sizeMB: number;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function formatDate(dateStr: string): string {
  return new Date(dateStr).toLocaleString(undefined, {
    month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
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

function formatBytes(bytes: string | null): string {
  if (!bytes) return '—';
  const num = parseInt(bytes, 10);
  if (!num) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(num) / Math.log(k));
  return parseFloat((num / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

const STATUS_DOT = {
  completed: { dot: 'bg-emerald-500',            label: 'Completed' },
  pending:   { dot: 'bg-amber-500 animate-pulse', label: 'In Progress' },
  failed:    { dot: 'bg-red-500',                 label: 'Failed' },
} as const;

// ── Component ─────────────────────────────────────────────────────────────────

/**
 * Icon and tint per database engine, matching the databases page's own entries
 * so the same engine looks the same wherever it appears.
 *
 * Only the two engines a catalog entry can ask for. The full list lives in
 * ENGINES on the databases page, which ServerDatabasesTab already duplicates -
 * worth extracting to one module if a third consumer appears, but not worth
 * dragging the create-database dropdowns into this change.
 */
const DB_ENGINE_STYLE: Record<string, { icon: string; bg: string }> = {
  MYSQL: { icon: 'logos:mysql-icon', bg: 'bg-sky-600/10' },
  POSTGRES: { icon: 'logos:postgresql', bg: 'bg-blue-500/10' },
};

export function BackupsList({ deploymentId, serverName, serverOs, framework, appName, gitUrl, managedDatabaseEngine, marketplaceApp, linkedDatabase }: BackupsListProps) {
  const [backups, setBackups] = useState<Backup[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingTargets, setIsLoadingTargets] = useState(true);
  const [isCreating, setIsCreating] = useState(false);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [backupToDelete, setBackupToDelete] = useState<string | null>(null);
  const [isRestoreModalOpen, setIsRestoreModalOpen] = useState(false);
  const [backupToRestore, setBackupToRestore] = useState<string | null>(null);
  const [backupTargets, setBackupTargets] = useState<BackupTarget[]>([]);
  const [totalSizeMB, setTotalSizeMB] = useState(0);

  const fetchBackups = async () => {
    try {
      const data = await apiCall<{ success: boolean; backups: Backup[] }>(
        `/backups/deployments/${deploymentId}/backups`
      );
      if (data.success) setBackups(data.backups);
    } catch {
      // silent
    } finally {
      setIsLoading(false);
    }
  };

  const fetchBackupTargets = useCallback(async () => {
    try {
      const data = await apiCall<{ success: boolean; volumes: BackupTarget[]; totalSizeMB: number }>(
        `/backups/deployments/${deploymentId}/backup-targets`
      );
      if (data.success) {
        setBackupTargets(data.volumes || []);
        setTotalSizeMB(data.totalSizeMB || 0);
      }
    } catch {
      // silent
    } finally {
      setIsLoadingTargets(false);
    }
  }, [deploymentId]);

  useEffect(() => {
    fetchBackups();
    fetchBackupTargets();

    const interval = setInterval(() => {
      setBackups((prev) => {
        if (prev.some((b) => b.status === 'pending')) fetchBackups();
        return prev;
      });
    }, 5000);

    return () => clearInterval(interval);
  }, [deploymentId, fetchBackupTargets]);

  const handleCreateBackup = async () => {
    setIsCreating(true);
    try {
      await apiCall(`/backups/deployments/${deploymentId}/backups`, {
        method: 'POST',
        // The server picks where backups are kept.
        body: JSON.stringify({}),
      });
      showToast.success('Backup started', 'Your data is being backed up');
      fetchBackups();
    } catch (error: any) {
      showToast.error('Backup failed', error.message || 'Failed to initiate backup');
    } finally {
      setIsCreating(false);
    }
  };

  const handleDownload = async (backupId: string) => {
    try {
      const data = await apiCall<{ success: boolean; url: string }>(`/backups/backups/${backupId}/download`);
      if (data.success) {
        // Server sets Content-Disposition: attachment on the presigned URL, so a
        // same-tab anchor click triggers a save-as instead of navigating/flashing
        // a new tab the way window.open(url, '_blank') did.
        const link = document.createElement('a');
        link.href = apiHref(data.url);
        link.rel = 'noopener';
        document.body.appendChild(link);
        link.click();
        link.remove();
      }
    } catch (error: any) {
      showToast.error('Download failed', error?.message || 'Could not get download link');
    }
  };

  const confirmDelete = async () => {
    if (!backupToDelete) return;
    setIsDeleting(true);
    try {
      await apiCall(`/backups/backups/${backupToDelete}`, { method: 'DELETE' });
      showToast.success('Backup deleted', 'Removed from storage');
      setBackups((prev) => prev.filter((b) => b.id !== backupToDelete));
      setIsDeleteModalOpen(false);
    } catch {
      showToast.error('Delete failed', 'Could not delete backup');
    } finally {
      setIsDeleting(false);
      setBackupToDelete(null);
    }
  };

  const confirmRestore = async () => {
    if (!backupToRestore) return;
    setIsRestoreModalOpen(false);
    try {
      await apiCall<{ success: boolean; executionId: string }>(
        `/backups/deployments/${deploymentId}/backups/${backupToRestore}/restore`,
        { method: 'POST' }
      );
      showToast.success('Restore started', 'Watch the logs tab for live progress');
    } catch (error: any) {
      showToast.error('Restore failed', error.message || 'Failed to initiate restore');
    } finally {
      setBackupToRestore(null);
    }
  };

  // A marketplace app has no framework or repo for getFrameworkIcon to work
  // from, so it would fall through to the generic archive glyph. Its catalog
  // style is the real identity, same as on its card and detail page.
  const mktStyle = marketplaceStyleFor(marketplaceApp);
  const detected = getFrameworkStyle(framework, appName, gitUrl);
  const fwIcon = mktStyle?.icon ?? detected.icon;
  const bgFill = mktStyle?.bgFill ?? detected.bgFill;
  const iconTint = mktStyle?.color ?? '';
  const completed = backups.filter((b) => b.status === 'completed');
  const totalStorageBytes = completed.reduce((s, b) => s + (b.size ? parseInt(b.size, 10) : 0), 0);
  const lastBackup = backups[0] ?? null;

  return (
    <div className="space-y-5">

      {/* ── Stat strip ── */}
      <div className="grid grid-cols-3 gap-3">
        <div className="rounded-2xl border border-border bg-card p-4">
          <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Total Backups</p>
          {isLoading ? (
            <div className="mt-1.5 h-7 w-10 animate-pulse rounded bg-muted" />
          ) : (
            <p className="mt-1.5 text-2xl font-bold tracking-tight text-foreground">{completed.length}</p>
          )}
        </div>
        <div className="rounded-2xl border border-border bg-card p-4">
          <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Storage Used</p>
          {isLoading ? (
            <div className="mt-1.5 h-7 w-16 animate-pulse rounded bg-muted" />
          ) : (
            <p className="mt-1.5 text-2xl font-bold tracking-tight text-foreground">{formatBytes(String(totalStorageBytes))}</p>
          )}
        </div>
        <div className="rounded-2xl border border-border bg-card p-4">
          <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Last Backup</p>
          {isLoading ? (
            <div className="mt-1.5 h-7 w-20 animate-pulse rounded bg-muted" />
          ) : (
            <p className="mt-1.5 text-2xl font-bold tracking-tight text-foreground truncate">
              {lastBackup ? formatRelativeTime(lastBackup.createdAt) : 'Never'}
            </p>
          )}
        </div>
      </div>

      {/* Neutral, not amber. Nothing here is wrong - the app simply keeps its
          records somewhere else - and amber means "warning" everywhere else in
          this product, so dressing a fact as a problem trains people to ignore
          it. It also cannot ever be resolved, which is exactly the kind of
          permanent banner that becomes invisible.

          Actionable rather than instructive: it used to spend two paragraphs
          telling the reader to go and do something elsewhere, when it could just
          take them there. */}
      {managedDatabaseEngine && (
        <div className="flex items-center gap-3 rounded-xl border border-border bg-muted/30 px-4 py-3">
          {(() => {
            const st =
              DB_ENGINE_STYLE[(linkedDatabase?.engine || '').toUpperCase()] ??
              DB_ENGINE_STYLE[managedDatabaseEngine === 'mysql' ? 'MYSQL' : 'POSTGRES'];
            return (
              <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${st.bg}`}>
                <Icon icon={st.icon} className="h-4 w-4" />
              </div>
            );
          })()}
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium text-foreground">
              Records are stored in{' '}
              {linkedDatabase ? (
                <span className="font-mono">{linkedDatabase.name}</span>
              ) : (
                `a managed ${managedDatabaseEngine === 'mysql' ? 'MySQL' : 'PostgreSQL'}`
              )}
            </p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">
              Backups here cover this app's files. Back the database up too for a
              complete restore.
            </p>
          </div>
          {linkedDatabase && (
            <Button
              asChild
              size="sm"
              variant="outline"
              className="h-8 shrink-0 bg-transparent text-xs hover:bg-muted"
            >
              <Link href={`/dashboard/databases/${linkedDatabase.id}`}>Back up database</Link>
            </Button>
          )}
        </div>
      )}

      {/* ── List header ── */}
      <div className="flex items-center justify-between">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Recent backups</p>
        {(isLoadingTargets || backupTargets.length > 0) && (
          <Button
            size="sm"
            onClick={handleCreateBackup}
            disabled={isCreating || isLoadingTargets}
            className="h-8 gap-1.5 text-xs"
          >
            {/* Spinner only while a backup is actually running. Showing one
                during the volume detection read as "backing up" when it meant
                "still checking whether you can" — disabled is the honest state
                for that, and it resolves in well under a second once cached. */}
            {isCreating ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Plus className="h-3.5 w-3.5" />
            )}
            Back Up Now
          </Button>
        )}
      </div>

      {/* ── List ── */}
      {/* Deliberately not gated on isLoadingTargets. That detection is a live
          round-trip to the agent and takes seconds; the backups themselves are
          already here. Waiting on it meant showing skeletons for data we had. */}
      {isLoading ? (
        <div className="space-y-2">
          {[1, 2, 3].map((i) => (
            <div key={i} className="flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3">
              <Skeleton className="h-9 w-9 shrink-0 rounded-xl" />
              <div className="flex-1 space-y-1.5">
                <Skeleton className="h-3.5 w-44 rounded" />
                <Skeleton className="h-2.5 w-28 rounded" />
              </div>
              <Skeleton className="h-2 w-2 rounded-full shrink-0" />
              <div className="flex items-center gap-1 shrink-0">
                <Skeleton className="h-7 w-7 rounded-lg" />
                <Skeleton className="h-7 w-7 rounded-lg" />
              </div>
            </div>
          ))}
        </div>
      ) : backups.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl py-4 text-center">
          {/* Same mascot the Backups page uses for its empty state, rather than a
              generic archive glyph — an empty tab should look the same wherever
              you meet it. */}
          <Buddy pose="backups" size={160} className="-mb-8" />
          <p className="text-sm font-medium text-foreground">No backups yet</p>
          <p className="mt-1 text-xs text-muted-foreground/60">
            {backupTargets.length === 0
              ? "This app doesn't have any persistent volumes to back up."
              : 'Backups will appear here once a backup runs.'}
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {backups.map((backup) => {
            const sc = STATUS_DOT[backup.status] ?? STATUS_DOT.failed;
            const isPending = backup.status === 'pending';

            if (isPending) {
              return (
                <div key={backup.id} className="flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 animate-pulse">
                  <Skeleton className="h-9 w-9 shrink-0 rounded-xl" />
                  <div className="flex-1 space-y-1.5">
                    <Skeleton className="h-3.5 w-44 rounded" />
                    <Skeleton className="h-2.5 w-28 rounded" />
                  </div>
                  <Skeleton className="h-2 w-2 rounded-full shrink-0" />
                  <div className="flex items-center gap-1 shrink-0">
                    <Skeleton className="h-7 w-7 rounded-lg" />
                    <Skeleton className="h-7 w-7 rounded-lg" />
                  </div>
                </div>
              );
            }

            return (
              <div key={backup.id} className="flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 transition-all hover:border-primary/40 hover:shadow-sm">

                {/* Framework icon */}
                <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${fwIcon ? bgFill : 'border border-border bg-muted/40'}`}>
                  {fwIcon
                    ? <Icon icon={fwIcon} className={`h-4 w-4 ${iconTint}`} />
                    : <Icon icon="tabler:archive" className="h-4 w-4 text-muted-foreground/60" />
                  }
                </div>

                {/* Date + meta */}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-sm font-medium text-foreground">{formatDate(backup.createdAt)}</span>
                  </div>
                  <div className="mt-0.5 flex items-center gap-2.5 text-[11px] text-muted-foreground/60">
                    <span>{formatRelativeTime(backup.createdAt)}</span>
                    {backup.size && backup.status === 'completed' && (
                      <>
                        <span className="opacity-40">·</span>
                        <span className="flex items-center gap-1">
                          <HardDrive className="h-2.5 w-2.5" />
                          {formatBytes(backup.size)}
                        </span>
                      </>
                    )}
                    {backup.bucketName?.startsWith('local:') && (
                      <>
                        <span className="opacity-40">·</span>
                        <span className="flex items-center gap-1" title="Kept on this server's own disk, so it is lost if the server is. Connect storage in Settings to keep copies elsewhere."><Icon icon={getOsIcon(serverOs)} className="h-2.5 w-2.5 shrink-0" />{serverName || 'This server'}</span>
                      </>
                    )}
                  </div>
                </div>

                {/* Status dot */}
                <TooltipProvider delayDuration={100}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <div className={`h-2 w-2 rounded-full shrink-0 cursor-default ${sc.dot}`} />
                    </TooltipTrigger>
                    <TooltipContent side="top" className="text-xs">{sc.label}</TooltipContent>
                  </Tooltip>
                </TooltipProvider>

                {/* Actions */}
                {backup.status === 'completed' && (
                  <div className="flex items-center gap-1 shrink-0">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted"
                      onClick={() => handleDownload(backup.id)}
                      title="Download"
                    >
                      <Download className="h-3.5 w-3.5" />
                    </Button>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon" className="h-8 w-8 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted">
                          <MoreHorizontal className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onClick={() => { setBackupToRestore(backup.id); setIsRestoreModalOpen(true); }}>
                          <RotateCcw className="mr-2 h-4 w-4" /> Restore
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          className="text-red-600 focus:text-red-600"
                          onClick={() => { setBackupToDelete(backup.id); setIsDeleteModalOpen(true); }}
                        >
                          <Trash2 className="mr-2 h-4 w-4" /> Delete
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <ConfirmModal
        open={isDeleteModalOpen}
        onOpenChange={(open) => { if (!isDeleting) setIsDeleteModalOpen(open); }}
        variant="danger"
        title="Delete backup?"
        description="This will permanently remove this backup from storage. This cannot be undone."
        confirmText={isDeleting ? 'Deleting...' : 'Delete Backup'}
        loading={isDeleting}
        onConfirm={confirmDelete}
      />

      <ConfirmModal
        open={isRestoreModalOpen}
        onOpenChange={setIsRestoreModalOpen}
        variant="warning"
        title="Restore from backup?"
        description={
          <>
            This will <strong>overwrite</strong> the app's current data with this backup. The service will restart briefly to apply changes.
          </>
        }
        confirmText="Restore"
        onConfirm={confirmRestore}
      />
    </div>
  );
}
