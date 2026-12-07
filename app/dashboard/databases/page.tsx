'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import Link from 'next/link';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { Buddy } from '@/components/mascot';
import { motion } from 'framer-motion';
import {
  Plus,
  Database,
  Copy,
  Check,
  Trash2,
  RefreshCw,
  Loader2,
  ChevronLeft,
  ChevronRight,
  AlertTriangle,
  Search,
} from 'lucide-react';
import { Icon } from '@iconify/react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { DbVersionField } from '@/components/databases/DbVersionField';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import MetricCard from '@/components/dashboard/MetricCard';
import { StatusDot } from '@/components/ui/StatusDot';

import { apiCall } from '@/lib/api';
import { showToast } from '@/lib/toast-utils';
import { useSocket } from '@/context/SocketContext';
import { usePlanGate } from '@/hooks/usePlanGate';
import { UpgradeModal } from '@/components/ui/UpgradeModal';
import { useWorkspace } from '@/context/WorkspaceContext';
import { getOsIcon } from '@/lib/os-icon';

// ── Types ─────────────────────────────────────────────────────────────────────
interface DbServer {
  id: string;
  name: string;
  ipAddress: string;
  status: string;
  os?: string;
}
interface Database {
  id: string;
  name: string;
  engine: string;
  version: string;
  status: string;
  port: number;
  databaseName: string | null;
  containerName: string;
  createdAt: string;
  server: DbServer;
  username?: string;
  password?: string;
  connectionString?: string;
}
interface Deployment {
  id: string;
  name: string;
  serverId: string;
}

// ── Engine config ─────────────────────────────────────────────────────────────
const ENGINES = [
  {
    id: 'POSTGRES',
    name: 'PostgreSQL',
    version: '15',
    icon: 'logos:postgresql',
    description: 'Advanced open-source relational database',
    bg: 'bg-blue-500/10',
    border: 'border-blue-500/30',
    color: 'text-blue-500',
  },
  {
    id: 'REDIS',
    name: 'Redis',
    version: '7',
    icon: 'logos:redis',
    description: 'In-memory data structure store & cache',
    bg: 'bg-red-500/10',
    border: 'border-red-500/30',
    color: 'text-red-500',
  },
  {
    id: 'MYSQL',
    name: 'MySQL',
    version: '8.4',
    icon: 'logos:mysql-icon',
    description: 'Popular open-source relational database',
    bg: 'bg-sky-600/10',
    border: 'border-sky-600/30',
    color: 'text-sky-600',
  },
  {
    id: 'MARIADB',
    name: 'MariaDB',
    version: '11',
    icon: 'logos:mariadb-icon',
    description: 'MySQL-compatible relational database',
    bg: 'bg-rose-600/10',
    border: 'border-rose-600/30',
    color: 'text-rose-600',
  },
  {
    id: 'VALKEY',
    name: 'Valkey',
    version: '8',
    icon: 'selfhst:valkey',
    description: 'Redis-compatible key-value store',
    bg: 'bg-violet-500/10',
    border: 'border-violet-500/30',
    color: 'text-violet-500',
  },
  {
    id: 'CLICKHOUSE',
    name: 'ClickHouse',
    version: '24',
    icon: 'simple-icons:clickhouse',
    description: 'High-performance columnar database',
    bg: 'bg-yellow-400/10',
    border: 'border-yellow-400/30',
    color: 'text-yellow-500',
  },
  {
    id: 'MONGODB',
    name: 'MongoDB',
    version: '7',
    icon: 'logos:mongodb-icon',
    description: 'Document database for modern applications',
    bg: 'bg-green-500/10',
    border: 'border-green-500/30',
    color: 'text-green-600',
  },
];
const ENGINE_MAP = Object.fromEntries(ENGINES.map((e) => [e.id, e]));

function renderEngineIcon(engine: (typeof ENGINES)[number]) {
  return <Icon icon={engine.icon} className="h-4 w-4 shrink-0" />;
}

const STATUS_CONFIG: Record<string, { label: string; dot: string; text: string }> = {
  provisioning: {
    label: 'Provisioning',
    dot: 'bg-amber-400 animate-pulse',
    text: 'text-amber-500',
  },
  running: { label: 'Running', dot: 'bg-emerald-500', text: 'text-emerald-500' },
  stopped: { label: 'Stopped', dot: 'bg-zinc-400', text: 'text-zinc-400' },
  error: { label: 'Error', dot: 'bg-red-500', text: 'text-red-500' },
};

// ── Provisioning steps ────────────────────────────────────────────────────────
const PROVISION_STEPS = [
  'Pulling image',
  'Creating container',
  'Initializing database',
  'Running health checks',
  'Ready',
];

function ProvisioningProgress({ status }: { status: string }) {
  const stepIndex = status === 'running' ? PROVISION_STEPS.length : status === 'error' ? -1 : 2;
  return (
    <div className="space-y-2 py-2">
      {PROVISION_STEPS.map((step, i) => {
        const done = i < stepIndex;
        const active = i === stepIndex;
        return (
          <div key={step} className="flex items-center gap-3">
            <div
              className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${done ? 'bg-emerald-500 text-white' : active ? 'border border-amber-500/50 bg-amber-500/20' : 'bg-muted text-muted-foreground'}`}
            >
              {done ? (
                <Check className="h-3 w-3" />
              ) : active ? (
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400" />
              ) : (
                i + 1
              )}
            </div>
            <span
              className={`text-sm ${done ? 'text-foreground' : active ? 'text-amber-500' : 'text-muted-foreground'}`}
            >
              {step}
            </span>
          </div>
        );
      })}
    </div>
  );
}

// ── CopyButton ────────────────────────────────────────────────────────────────
function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={() => {
        navigator.clipboard.writeText(value);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }}
      className="flex items-center gap-1 rounded px-2 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
    >
      {copied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
    </button>
  );
}

// ── DatabaseCard ──────────────────────────────────────────────────────────────
function DatabaseCardGrid({ db, onDelete }: { db: Database; onDelete: (db: Database) => void }) {
  const engine = ENGINE_MAP[db.engine];
  const status = STATUS_CONFIG[db.status] || STATUS_CONFIG.stopped;
  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.98 }}
      animate={{ opacity: 1, scale: 1 }}
      className="group relative flex flex-col overflow-hidden rounded-2xl border border-border bg-card p-5 shadow-sm transition-all hover:border-primary/30 hover:shadow-md"
    >
      {db.status === 'provisioning' && (
        <div className="absolute left-0 right-0 top-0 h-[2px] overflow-hidden rounded-t-2xl">
          <div className="animate-shimmer absolute inset-y-0 left-0 w-1/2 bg-gradient-to-r from-transparent via-amber-400/70 to-transparent" />
        </div>
      )}
      <div className="mb-4 flex items-start justify-between">
        <div
          className={`flex h-11 w-11 items-center justify-center rounded-xl ${engine?.bg || 'bg-muted'}`}
        >
          <Icon icon={engine?.icon || 'tabler:database'} className="h-6 w-6" />
        </div>
        <StatusDot
          status={
            db.status === 'running'
              ? 'deployed'
              : db.status === 'provisioning'
                ? 'deploying'
                : 'failed'
          }
          label={status.label}
        />
      </div>
      <div className="mb-3 flex-1">
        <h3 className="mb-1 truncate font-bold tracking-tight text-foreground transition-colors group-hover:text-primary">
          {db.name}
        </h3>
        <div className="space-y-1">
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Icon
              icon={engine?.icon || 'tabler:database'}
              className="h-3 w-3 shrink-0 opacity-70"
            />
            <span>
              {engine?.name} {db.version}
            </span>
          </div>
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Icon icon={getOsIcon(db.server.os)} className="h-3 w-3 shrink-0 opacity-70" />
            <span className="truncate">{db.server.name}</span>
            <span className="ml-auto shrink-0 rounded border border-border bg-muted/50 px-1.5 py-px font-mono text-[10px]">
              :{db.port}
            </span>
          </div>
        </div>
      </div>
      {/* VPS tag */}
      <div className="mb-3 flex flex-wrap items-center gap-1.5">
        <span className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/50 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
          <Icon icon={getOsIcon(db.server.os)} className="h-3 w-3" />
          {db.server.name}
        </span>
        {db.server.status === 'offline' && (
          <span className="inline-flex items-center gap-1 rounded border border-red-200 bg-red-50 px-1.5 py-px text-[10px] font-medium text-red-500 dark:border-red-800/50 dark:bg-red-950/30 dark:text-red-400">
            <span className="h-1 w-1 rounded-full bg-red-500" />
            offline
          </span>
        )}
        {db.server.status === 'unreachable' && (
          <span className="inline-flex items-center gap-1 rounded border border-amber-200 bg-amber-50 px-1.5 py-px text-[10px] font-medium text-amber-500 dark:border-amber-800/50 dark:bg-amber-950/30 dark:text-amber-400">
            not responding
          </span>
        )}
      </div>
      <div className="flex items-center gap-2">
        <Link href={`/dashboard/databases/${db.id}`} className="flex-1">
          <Button
            size="sm"
            variant="outline"
            className="h-11 w-full rounded-xl text-[11px] font-bold uppercase tracking-widest sm:h-9"
          >
            Manage
          </Button>
        </Link>
        <Button
          size="sm"
          variant="ghost"
          className="h-11 w-11 shrink-0 rounded-xl border border-border text-muted-foreground hover:bg-destructive/10 hover:text-destructive sm:h-9 sm:w-9"
          onClick={() => onDelete(db)}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
      </div>
    </motion.div>
  );
}

function DatabaseCardList({ db, onDelete }: { db: Database; onDelete: (db: Database) => void }) {
  const engine = ENGINE_MAP[db.engine];
  const status = STATUS_CONFIG[db.status] || STATUS_CONFIG.stopped;
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      className="group flex flex-col items-stretch gap-4 rounded-xl border border-border bg-card p-4 shadow-sm transition-all hover:border-primary/30 hover:bg-card hover:shadow-md lg:flex-row lg:items-center lg:gap-6"
    >
      <div className="flex w-full min-w-0 items-center gap-3 lg:flex-1 lg:gap-4">
        <div
          className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${engine?.bg || 'bg-muted'}`}
        >
          <Icon icon={engine?.icon || 'tabler:database'} className="h-6 w-6" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            <h3 className="truncate font-bold text-foreground transition-colors group-hover:text-primary">
              {db.name}
            </h3>
            <StatusDot
              status={
                db.status === 'running'
                  ? 'deployed'
                  : db.status === 'provisioning'
                    ? 'deploying'
                    : 'failed'
              }
              label={status.label}
            />
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1 rounded border border-border/60 bg-muted/50 px-1.5 py-px font-medium">
              <Icon icon={engine?.icon || 'tabler:database'} className="h-3 w-3" />
              {engine?.name} {db.version}
            </span>
            <span className="inline-flex min-w-0 items-center gap-1">
              <Icon icon={getOsIcon(db.server.os)} className="h-3 w-3 shrink-0" />
              <span className="truncate">{db.server.name}</span>
            </span>
            <span className="font-mono">:{db.port}</span>
            {db.server.status === 'offline' && (
              <span className="inline-flex items-center gap-1 rounded border border-red-200 bg-red-50 px-1.5 py-px text-[10px] font-medium text-red-500 dark:border-red-800/50 dark:bg-red-950/30 dark:text-red-400">
                <span className="h-1 w-1 rounded-full bg-red-500" />
                offline
              </span>
            )}
            {db.server.status === 'unreachable' && (
              <span className="inline-flex items-center gap-1 rounded border border-amber-200 bg-amber-50 px-1.5 py-px text-[10px] font-medium text-amber-500 dark:border-amber-800/50 dark:bg-amber-950/30 dark:text-amber-400">
                not responding
              </span>
            )}
          </div>
        </div>
      </div>
      <div className="flex w-full items-center gap-2 lg:w-auto">
        <Link href={`/dashboard/databases/${db.id}`} className="flex-1 lg:flex-none">
          <Button
            size="sm"
            variant="secondary"
            className="h-11 w-full rounded-xl border border-border bg-muted px-4 text-[10px] font-bold uppercase tracking-widest text-foreground shadow-sm hover:bg-muted/80 lg:h-9 lg:w-auto"
          >
            Manage
          </Button>
        </Link>
        <Button
          size="sm"
          variant="ghost"
          className="h-11 w-11 rounded-xl border border-border text-muted-foreground hover:bg-destructive/10 hover:text-destructive lg:h-9 lg:w-9"
          onClick={() => onDelete(db)}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
      </div>
    </motion.div>
  );
}

// ── Skeleton ──────────────────────────────────────────────────────────────────
function DatabaseSkeleton({ view }: { view: 'grid' | 'list' }) {
  if (view === 'list')
    return (
      <div className="space-y-3">
        {[...Array(3)].map((_, i) => (
          <div
            key={i}
            className="flex items-center gap-4 rounded-xl border border-border bg-card p-4"
          >
            <Skeleton className="h-11 w-11 shrink-0 rounded-xl" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-4 w-36" />
              <Skeleton className="h-3 w-52" />
            </div>
            <div className="flex gap-2">
              <Skeleton className="h-9 w-20 rounded-xl" />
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
          className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-5"
        >
          <div className="flex items-start justify-between">
            <Skeleton className="h-11 w-11 rounded-xl" />
            <Skeleton className="h-5 w-20 rounded-lg" />
          </div>
          <div className="space-y-2">
            <Skeleton className="h-5 w-32" />
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-3 w-28" />
          </div>
          <Skeleton className="h-9 w-full rounded-xl" />
        </div>
      ))}
    </div>
  );
}

// ── Main Page ─────────────────────────────────────────────────────────────────
export default function DatabasesPage() {
  const { socket } = useSocket();
  const { activeTeamId } = useWorkspace();
  const teamHeaders = activeTeamId ? { headers: { 'x-team-id': activeTeamId } } : {};
  const { limitData, clearLimit, intercept } = usePlanGate();
  const [databases, setDatabases] = useState<Database[]>([]);
  const [servers, setServers] = useState<DbServer[]>([]);
  const [deployments, setDeployments] = useState<Deployment[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasFetched, setHasFetched] = useState(false);
  const [search, setSearch] = useState('');
  const [view, setView] = useState<'grid' | 'list'>('grid');

  // Create drawer
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [selectedServer, setSelectedServer] = useState<DbServer | null>(null);
  const [selectedEngine, setSelectedEngine] = useState<(typeof ENGINES)[0] | null>(null);
  // Chosen at creation and fixed afterwards.
  const [selectedVersion, setSelectedVersion] = useState<string>('');
  const [dbName, setDbName] = useState('');
  const [injectAppId, setInjectAppId] = useState('');
  const [creating, setCreating] = useState(false);

  // Detail drawer

  // Delete modal
  const [deleteDb, setDeleteDb] = useState<Database | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [deleting, setDeleting] = useState(false);

  const fetchAll = useCallback(async () => {
    try {
      const [dbRes, srvRes, depRes] = await Promise.all([
        apiCall<{ databases: Database[] }>('/databases', teamHeaders),
        apiCall<{ servers: DbServer[] }>('/servers', teamHeaders),
        apiCall<{ deployments: Deployment[] }>('/deployments', teamHeaders),
      ]);
      setDatabases(dbRes.databases);
      setServers(srvRes.servers);
      setDeployments(depRes.deployments);
    } catch {
      /* ignore */
    }
    setLoading(false);
    setHasFetched(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTeamId]);

  // Only show the loading skeleton on the very first load - switching teams
  // keeps the current list visible while it quietly refetches underneath.
  const isFirstLoad = useRef(true);
  useEffect(() => {
    if (isFirstLoad.current) {
      setLoading(true);
      isFirstLoad.current = false;
    }
    fetchAll();
  }, [fetchAll]);

  // Subscribe to all provisioning databases so real-time status updates arrive
  useEffect(() => {
    if (!socket || databases.length === 0) return;
    databases
      .filter((d) => d.status === 'provisioning')
      .forEach((d) => socket.emit('subscribe', `database-${d.id}`));
  }, [socket, databases]);

  useEffect(() => {
    if (!socket) return;
    const handleUpdate = (data: { id: string; status: string }) => {
      setDatabases((prev) =>
        prev.map((d) => (d.id === data.id ? { ...d, status: data.status } : d))
      );
    };
    const handleLog = (data: { databaseId: string; status?: string }) => {
      if (!data.status) return;
      setDatabases((prev) =>
        prev.map((d) => (d.id === data.databaseId ? { ...d, status: data.status! } : d))
      );
    };
    socket.on('database-updated', handleUpdate);
    socket.on('database-log', handleLog);
    return () => {
      socket.off('database-updated', handleUpdate);
      socket.off('database-log', handleLog);
    };
  }, [socket]);

  // Derived stats
  const total = databases.length;
  const running = databases.filter((d) => d.status === 'running').length;
  const stopped = databases.filter((d) => d.status === 'stopped').length;
  const errors = databases.filter((d) => d.status === 'error').length;

  // Filtered list
  const filtered = databases.filter(
    (d) =>
      d.name.toLowerCase().includes(search.toLowerCase()) ||
      d.server.name.toLowerCase().includes(search.toLowerCase())
  );

  const DB_PER_PAGE = 12;
  const [currentPage, setCurrentPage] = useState(1);
  const totalPages = Math.ceil(filtered.length / DB_PER_PAGE);
  const paginatedFiltered = useMemo(() => {
    const start = (currentPage - 1) * DB_PER_PAGE;
    return filtered.slice(start, start + DB_PER_PAGE);
  }, [filtered, currentPage]);

  useEffect(() => {
    setCurrentPage(1);
  }, [search]);

  const openDrawer = () => {
    setStep(1);
    setSelectedServer(null);
    setSelectedEngine(null);
    setSelectedVersion('');
    setDbName('');
    setInjectAppId('');
    setDrawerOpen(true);
  };

  const handleCreate = async () => {
    if (!selectedServer || !selectedEngine || !dbName.trim()) return;
    setCreating(true);
    try {
      const res = await apiCall<{ database: Database }>('/databases', {
        method: 'POST',
        body: JSON.stringify({
          serverId: selectedServer.id,
          engine: selectedEngine.id,
          name: dbName.trim(),
          version: selectedVersion || selectedEngine.version,
        }),
      });
      setDatabases((prev) => [res.database, ...prev]);
      setDrawerOpen(false);
      showToast.success(
        'Provisioning started',
        `${dbName} is being set up on ${selectedServer.name}`
      );
      socket?.emit('subscribe', `database-${res.database.id}`);
      // Auto-inject into selected app if chosen
      if (injectAppId) {
        apiCall(`/databases/${res.database.id}/link-app`, {
          method: 'POST',
          body: JSON.stringify({ deploymentId: injectAppId }),
        })
          .then(() =>
            showToast.success('Injected', 'Connection string will be added once DB is running')
          )
          .catch((err) =>
            showToast.error('Could not connect the app', err instanceof Error ? err.message : 'Connect it from the database page.')
          );
      }
    } catch (err) {
      if (!intercept(err)) {
        const message = err instanceof Error ? err.message : 'Could not provision database';
        showToast.error('Failed', message);
      }
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteDb) return;
    setDeleting(true);
    try {
      await apiCall(`/databases/${deleteDb.id}?deleteData=true`, { method: 'DELETE' });
      setDatabases((prev) => prev.filter((d) => d.id !== deleteDb.id));
      showToast.success('Removed', `${deleteDb.name} has been deleted`);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not remove database';
      showToast.error('Failed', message);
    } finally {
      setDeleting(false);
      setDeleteDb(null);
      setDeleteConfirm('');
    }
  };

  return (
    <div className="space-y-5 duration-500 animate-in fade-in slide-in-from-left-4 fill-mode-both sm:space-y-6">
      {/* ── Header ── */}
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight">Databases</h1>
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

      {/* ── Mobile metrics summary ── */}
      <div className="grid grid-cols-2 overflow-hidden rounded-[1.75rem] border border-border bg-card sm:hidden">
        <div className="relative min-h-32 overflow-hidden border-b border-r border-border p-4">
          <Database className="pointer-events-none absolute -bottom-5 -right-4 h-24 w-24 text-foreground opacity-[0.045]" />
          <div className="relative flex h-full flex-col justify-between gap-4">
            <div className="flex items-start justify-between gap-2">
              <span className="text-sm text-muted-foreground">Databases</span>
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <Database className="h-5 w-5" />
              </span>
            </div>
            {loading && databases.length === 0 ? (
              <Skeleton className="h-9 w-14" />
            ) : (
              <span className="text-3xl font-bold tracking-tight text-foreground">{total}</span>
            )}
          </div>
        </div>

        <div className="relative min-h-32 overflow-hidden border-b border-border p-4">
          <Check className="pointer-events-none absolute -bottom-5 -right-4 h-24 w-24 text-foreground opacity-[0.045]" />
          <div className="relative flex h-full flex-col justify-between gap-4">
            <div className="flex items-start justify-between gap-2">
              <span className="text-sm text-muted-foreground">Running</span>
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <Check className="h-5 w-5" />
              </span>
            </div>
            {loading && databases.length === 0 ? (
              <Skeleton className="h-9 w-14" />
            ) : (
              <span className="text-3xl font-bold tracking-tight text-foreground">{running}</span>
            )}
          </div>
        </div>

        <div className="relative min-h-32 overflow-hidden border-r border-border p-4">
          <Icon
            icon="tabler:player-stop"
            className="pointer-events-none absolute -bottom-5 -right-4 h-24 w-24 text-foreground opacity-[0.045]"
          />
          <div className="relative flex h-full flex-col justify-between gap-4">
            <div className="flex items-start justify-between gap-2">
              <span className="text-sm text-muted-foreground">Stopped</span>
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-500/10 text-amber-500">
                <Icon icon="tabler:player-stop" className="h-5 w-5" />
              </span>
            </div>
            {loading && databases.length === 0 ? (
              <Skeleton className="h-9 w-14" />
            ) : (
              <span className="text-3xl font-bold tracking-tight text-foreground">{stopped}</span>
            )}
          </div>
        </div>

        <div className="relative min-h-32 overflow-hidden p-4">
          <AlertTriangle className="pointer-events-none absolute -bottom-5 -right-4 h-24 w-24 text-foreground opacity-[0.045]" />
          <div className="relative flex h-full flex-col justify-between gap-4">
            <div className="flex items-start justify-between gap-2">
              <span className="text-sm text-muted-foreground">Errors</span>
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-destructive/10 text-destructive">
                <AlertTriangle className="h-5 w-5" />
              </span>
            </div>
            {loading && databases.length === 0 ? (
              <Skeleton className="h-9 w-14" />
            ) : (
              <span className="text-3xl font-bold tracking-tight text-foreground">{errors}</span>
            )}
          </div>
        </div>
      </div>

      {/* ── Desktop metric cards ── */}
      <div className="hidden gap-4 sm:grid sm:grid-cols-2 lg:grid-cols-4">
        {[
          {
            label: 'TOTAL DATABASES',
            value: total,
            icon: 'tabler:database',
            color: 'primary' as const,
            delay: '50ms',
          },
          {
            label: 'RUNNING',
            value: running,
            icon: 'tabler:circle-check',
            color: 'success' as const,
            delay: '100ms',
          },
          {
            label: 'STOPPED',
            value: stopped,
            icon: 'tabler:player-stop',
            color: 'amber' as const,
            delay: '150ms',
          },
          {
            label: 'ERRORS',
            value: errors,
            icon: 'tabler:alert-triangle',
            color: 'destructive' as const,
            delay: '200ms',
          },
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

      {/* ── Controls ── */}
      <div className="flex flex-wrap items-center gap-3 lg:flex-nowrap">
        {/* View toggle */}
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

        {/* Search */}
        <div className="order-1 flex w-full items-center justify-center lg:order-2 lg:flex-1">
          <div className="relative w-full lg:max-w-md">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              placeholder="Search databases or servers…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-11 pl-10 sm:h-9"
            />
          </div>
        </div>

        {/* Add Database */}
        <div className="order-3 ml-auto flex shrink-0 items-center gap-2 lg:justify-end">
          <Button onClick={openDrawer} className="h-11 gap-2 rounded-xl px-4 shadow-sm sm:h-9">
            <Plus className="h-4 w-4" /> Add Database
          </Button>
        </div>
      </div>

      {/* ── Content ── */}
      {!hasFetched || loading ? (
        <DatabaseSkeleton view={view} />
      ) : filtered.length === 0 ? (
        databases.length === 0 ? (
          /* True empty state */
          <div className="flex flex-col items-center justify-center rounded-xl py-4 text-center duration-500 animate-in fade-in slide-in-from-bottom-2">
            <Buddy pose="database" size={160} className="-mb-8" />
            <p className="mx-auto max-w-sm text-sm text-muted-foreground">
              Provision a database directly on one of your connected servers.
            </p>
          </div>
        ) : (
          /* No search results */
          <div className="flex flex-col items-center justify-center rounded-xl py-16 text-center">
            <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-muted/30">
              <Search className="h-6 w-6 text-muted-foreground" />
            </div>
            <h3 className="text-lg font-semibold">No results</h3>
            <p className="mt-1 text-sm text-muted-foreground">
              No databases match your search or filter.
            </p>
          </div>
        )
      ) : view === 'grid' ? (
        <div className="grid gap-4 duration-500 animate-in fade-in slide-in-from-bottom-2 sm:grid-cols-2 lg:grid-cols-3">
          {paginatedFiltered.map((db) => (
            <DatabaseCardGrid key={db.id} db={db} onDelete={setDeleteDb} />
          ))}
        </div>
      ) : (
        <div className="space-y-3 duration-500 animate-in fade-in slide-in-from-bottom-2">
          {paginatedFiltered.map((db) => (
            <DatabaseCardList key={db.id} db={db} onDelete={setDeleteDb} />
          ))}
        </div>
      )}

      {/* ── Pagination ── */}
      {totalPages > 1 && (
        <div className="mt-12 flex flex-col items-center justify-between gap-4 border-t border-border pb-4 pt-8 sm:flex-row">
          <div className="flex flex-col gap-1">
            <p className="text-sm font-medium text-foreground">
              Showing <span className="text-primary">{(currentPage - 1) * DB_PER_PAGE + 1}</span> to{' '}
              <span className="text-primary">
                {Math.min(currentPage * DB_PER_PAGE, filtered.length)}
              </span>{' '}
              of <span className="text-primary">{filtered.length}</span> databases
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
              className="h-10 gap-2 rounded-xl border-border bg-card px-5 shadow-sm transition-colors hover:bg-muted/50"
            >
              <ChevronLeft className="h-4 w-4" /> Previous
            </Button>
            <div className="flex items-center gap-1">
              {[...Array(totalPages)].map((_, i) => {
                const page = i + 1;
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
                      className={`h-10 w-10 rounded-xl text-xs font-bold transition-all ${currentPage === page ? 'scale-105 shadow-lg shadow-primary/20' : 'text-muted-foreground hover:bg-muted'}`}
                    >
                      {page}
                    </Button>
                  );
                } else if (
                  (page === 2 && currentPage > 3) ||
                  (page === totalPages - 1 && currentPage < totalPages - 2)
                ) {
                  return (
                    <span key={page} className="px-2 text-muted-foreground/50">
                      ...
                    </span>
                  );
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
              className="h-10 gap-2 rounded-xl border-border bg-card px-5 shadow-sm transition-colors hover:bg-muted/50"
            >
              Next <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      )}

      {/* ── Create Drawer ── */}
      <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
        <SheetContent className="flex flex-col gap-0 p-0 sm:max-w-[480px]">
          <SheetHeader className="border-b bg-muted/20 p-6">
            <SheetTitle>Add Database</SheetTitle>
            <SheetDescription>
              Choose a server, engine and name to provision your database.
            </SheetDescription>
          </SheetHeader>

          <ScrollArea className="flex-1">
            <div className="space-y-6 p-6">
              {/* 1. Database name */}
              <div className="grid gap-2">
                <Label htmlFor="dbname">Database name</Label>
                <Input
                  id="dbname"
                  placeholder="my-database"
                  autoFocus
                  value={dbName}
                  onChange={(e) =>
                    setDbName(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ''))
                  }
                  className="font-mono"
                />
              </div>

              {/* 2. Server dropdown */}
              <div className="grid gap-2">
                <Label>Server</Label>
                <Select
                  value={selectedServer?.id || ''}
                  onValueChange={(id) =>
                    setSelectedServer(servers.find((s) => s.id === id) || null)
                  }
                >
                  <SelectTrigger className="h-10">
                    {selectedServer ? (
                      <div className="flex items-center gap-2">
                        <Icon
                          icon={getOsIcon(selectedServer.os)}
                          className="h-3.5 w-3.5 shrink-0"
                        />
                        <span className="flex-1 truncate text-left">{selectedServer.name}</span>
                        <span
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${selectedServer.status === 'online' ? 'bg-emerald-500' : 'bg-zinc-400'}`}
                        />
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
                      servers.map((s) => (
                        <SelectItem key={s.id} value={s.id}>
                          <div className="flex items-center gap-2">
                            <Icon icon={getOsIcon(s.os)} className="h-3.5 w-3.5 shrink-0" />
                            <span>{s.name}</span>
                            <span className="font-mono text-[10px] text-muted-foreground">
                              {s.ipAddress}
                            </span>
                            <span
                              className={`ml-1 h-1.5 w-1.5 shrink-0 rounded-full ${s.status === 'online' ? 'bg-emerald-500' : 'bg-zinc-400'}`}
                            />
                          </div>
                        </SelectItem>
                      ))
                    )}
                  </SelectContent>
                </Select>
              </div>

              {/* 3. Engine and version, side by side */}
              <div className="flex items-end gap-3">
              <div className="grid gap-2 min-w-0 flex-1">
                <Label>Engine</Label>
                <Select
                  value={selectedEngine?.id || ''}
                  onValueChange={(id) => {
                    const eng = ENGINES.find((e) => e.id === id) || null;
                    setSelectedEngine(eng);
                    setSelectedVersion(eng?.version || '');
                  }}
                >
                  <SelectTrigger className="h-10">
                    {selectedEngine ? (
                      <div className="flex items-center gap-2">
                        {renderEngineIcon(selectedEngine)}
                        <span>{selectedEngine.name}</span>
                      </div>
                    ) : (
                      <SelectValue placeholder="Select an engine…" />
                    )}
                  </SelectTrigger>
                  <SelectContent>
                    {ENGINES.map((engine) => (
                      <SelectItem key={engine.id} value={engine.id}>
                        <div className="flex items-center gap-2">
                          {renderEngineIcon(engine)}
                          <span>{engine.name}</span>
                        </div>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <DbVersionField
                engineId={selectedEngine?.id}
                value={selectedVersion}
                onChange={setSelectedVersion}
              />
              </div>

              {/* 4. Auto-inject (optional) */}
              <div className="grid gap-2">
                <div className="flex items-center justify-between">
                  <Label>
                    Inject into app{' '}
                    <span className="font-normal text-muted-foreground">(optional)</span>
                  </Label>
                </div>
                <Select value={injectAppId} onValueChange={setInjectAppId}>
                  <SelectTrigger className="h-10">
                    <SelectValue placeholder="Select an app to inject connection string…" />
                  </SelectTrigger>
                  <SelectContent>
                    {deployments.length === 0 ? (
                      <div className="py-4 text-center text-sm text-muted-foreground">
                        No apps deployed yet
                      </div>
                    ) : (
                      deployments.map((d) => (
                        <SelectItem key={d.id} value={d.id}>
                          <span>{d.name}</span>
                        </SelectItem>
                      ))
                    )}
                  </SelectContent>
                </Select>
                {injectAppId && selectedEngine && (
                  <p className="text-[11px] text-muted-foreground">
                    <code className="rounded bg-muted px-1 font-mono">
                      {(selectedEngine.id === 'REDIS' || selectedEngine.id === 'VALKEY') ? 'REDIS_URL' : 'DATABASE_URL'}
                    </code>{' '}
                    will be injected once the database is running.
                  </p>
                )}
              </div>
            </div>
          </ScrollArea>

          <div className="border-t bg-muted/20 p-6">
            <Button
              className="w-full"
              disabled={!selectedServer || !selectedEngine || !dbName.trim() || creating}
              onClick={handleCreate}
            >
              {creating ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Provisioning…
                </>
              ) : (
                'Create Database'
              )}
            </Button>
          </div>
        </SheetContent>
      </Sheet>

      <ConfirmModal
        open={!!deleteDb}
        onOpenChange={(o) => {
          if (!o) {
            setDeleteDb(null);
            setDeleteConfirm('');
          }
        }}
        variant="danger"
        title="Delete Database?"
        description={
          deleteDb ? (
            <>
              This will permanently delete <strong>{deleteDb.name}</strong> and all its data. This
              cannot be undone.
            </>
          ) : (
            ''
          )
        }
        requireTyped={deleteDb?.name}
        confirmText={deleting ? 'Deleting…' : 'Delete Database'}
        loading={deleting}
        onConfirm={handleDelete}
      />
      <UpgradeModal data={limitData} onClose={clearLimit} />
    </div>
  );
}
