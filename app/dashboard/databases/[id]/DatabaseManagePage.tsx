'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useParams, useRouter } from 'next/navigation';
import {
  ChevronRight, ChevronLeft, RefreshCw, Play, Table2, Database, ChevronDown, Loader2, Radio, Edit3, Folder, FileText,
  ChevronUp, Copy, Check, AlertTriangle, Search, Plus, Trash2, X, Info, Clock, Hash, List, Layers, ToggleLeft, SlidersHorizontal, Columns3, Eye, EyeOff, ExternalLink, Square,
  HardDrive, Activity, Link2, Code2, Download, RotateCcw, MessageSquare,
  Lock, Unlock, ShieldAlert, ShieldCheck, Shield,
} from 'lucide-react';

import { Icon } from '@iconify/react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import {
  ResizablePanelGroup, ResizablePanel, ResizableHandle,
} from '@/components/ui/resizable';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { ImportDataSheet } from '@/components/databases/ImportDataSheet';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { apiCall, apiHref } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useSocket } from '@/context/SocketContext';
import { showToast } from '@/lib/toast-utils';
import { StatusDot } from '@/components/ui/StatusDot';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import MetricsCircles from '@/components/server/MetricsCircles';
import dynamic from 'next/dynamic';
import { sql as sqlLang, PostgreSQL } from '@codemirror/lang-sql';
import { json as jsonLang } from '@codemirror/lang-json';
import { useTheme } from 'next-themes';
import { getOsIcon } from '@/lib/os-icon';
import { useIsMobile } from '@/hooks/use-mobile';
import { databaseEnvKey } from '@/lib/database-env';

const CodeMirror = dynamic(() => import('@uiw/react-codemirror'), { ssr: false });

function getEngineIcon(engine: string): string {
  switch (engine.toUpperCase()) {
    case 'POSTGRES':  return 'logos:postgresql';
    case 'MYSQL':     return 'logos:mysql-icon';
    case 'MARIADB':   return 'logos:mariadb-icon';
    case 'MONGODB':   return 'logos:mongodb-icon';
    case 'REDIS':     return 'logos:redis';
    case 'VALKEY':    return 'selfhst:valkey';
    case 'CLICKHOUSE': return 'simple-icons:clickhouse';
    default:          return 'tabler:database';
  }
}


// ── Types ─────────────────────────────────────────────────────────────────────
interface AllowedIpEntry { ip: string; label: string | null; }
interface DbInfo {
  /** False for a team VIEWER: they see the database, not the data in it. */
  canOpenData?: boolean;
  id: string; name: string; engine: string; version: string;
  status: string; containerName: string; databaseName: string | null;
  port: number; createdAt: string; updatedAt: string;
  backupSchedule: string | null;
  publicAccess: boolean; publicAccessExpiresAt: string | null;
  server: { id: string; name: string; ipAddress: string; os?: string };
}
interface TableRow { table_name: string; table_schema: string; row_estimate: string; total_size: string; }
interface Column {
  column_name: string; data_type: string; udt_name: string; is_nullable: string;
  column_default: string | null; is_primary_key: string; is_foreign_key: string;
}
interface QueryResult {
  columns: string[]; rows: Record<string, string>[]; rowCount: number;
  commandTag: string | null; durationMs: number;
}
interface RedisKey { key: string; type: string; ttl: number; }

// ── Helpers ───────────────────────────────────────────────────────────────────
// Quick client-side sanity check before hitting the API - the backend's
// net.isIP is the actual source of truth (its error message is shown
// verbatim on failure), this just avoids a round-trip for obvious typos.
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
function isValidIp(value: string): boolean {
  const v4 = value.match(IPV4_RE);
  if (v4) return v4.slice(1).every((octet) => Number(octet) >= 0 && Number(octet) <= 255);
  // Loose IPv6 check: hex groups and colons only, at least one colon.
  return /^[0-9a-fA-F:]+$/.test(value) && value.includes(':');
}

const TYPE_ICONS: Record<string, React.ReactNode> = {
  string: <Hash className="h-3 w-3" />,
  hash:   <Layers className="h-3 w-3" />,
  list:   <List className="h-3 w-3" />,
  set:    <ToggleLeft className="h-3 w-3" />,
  zset:   <Layers className="h-3 w-3" />,
  stream: <ChevronRight className="h-3 w-3" />,
};

const TYPE_COLORS: Record<string, string> = {
  string: 'text-blue-400 bg-blue-500/10',
  hash:   'text-purple-400 bg-purple-500/10',
  list:   'text-amber-400 bg-amber-500/10',
  set:    'text-emerald-400 bg-emerald-500/10',
  zset:   'text-pink-400 bg-pink-500/10',
  stream: 'text-cyan-400 bg-cyan-500/10',
};

function CopyBtn({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button onClick={(e) => { e.stopPropagation(); navigator.clipboard.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 1500); }}
      className="shrink-0 rounded p-0.5 text-muted-foreground opacity-0 transition-all group-hover:opacity-100 hover:text-foreground">
      {copied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
    </button>
  );
}

// ── PostgreSQL table list ─────────────────────────────────────────────────────
const PG_TYPES = ['serial', 'bigserial', 'integer', 'bigint', 'numeric', 'boolean', 'text', 'varchar(255)', 'uuid', 'timestamp with time zone', 'jsonb'];
const MYSQL_TYPES = ['INT', 'BIGINT', 'TINYINT', 'SMALLINT', 'DECIMAL(10,2)', 'FLOAT', 'DOUBLE', 'VARCHAR(255)', 'TEXT', 'LONGTEXT', 'CHAR(36)', 'BOOLEAN', 'DATE', 'DATETIME', 'TIMESTAMP', 'JSON'];

function PgNewTableModal({ dbId, onClose, onCreated }: { dbId: string; onClose: () => void; onCreated: (name: string) => void }) {
  const [tableName, setTableName] = useState('');
  const [columns, setColumns] = useState([
    { name: 'id', type: 'serial', pk: true, notNull: true },
  ]);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const addCol = () => setColumns((c) => [...c, { name: '', type: 'text', pk: false, notNull: false }]);
  const removeCol = (i: number) => setColumns((c) => c.filter((_, idx) => idx !== i));
  const updateCol = (i: number, patch: Partial<typeof columns[0]>) =>
    setColumns((c) => c.map((col, idx) => idx === i ? { ...col, ...patch } : col));
  const setPk = (i: number) => setColumns((c) => c.map((col, idx) => ({ ...col, pk: idx === i })));

  const create = async () => {
    setError(null);
    const name = tableName.trim();
    if (!name) return setError('Table name is required');
    if (columns.some((c) => !c.name.trim())) return setError('All columns must have a name');
    const colDefs = columns.map((c) => {
      let def = `"${c.name.trim()}" ${c.type}`;
      if (c.pk) def += ' PRIMARY KEY';
      else if (c.notNull) def += ' NOT NULL';
      return def;
    }).join(', ');
    const sql = `CREATE TABLE "${name}" (${colDefs})`;
    setCreating(true);
    try {
      const token = typeof window !== 'undefined' ? localStorage.getItem('token') : '';
      const base = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api').replace(/\/api\/?$/, '');
      const res = await fetch(`${base}/api/databases/${dbId}/query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ query: sql, force: true }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to create table');
      onCreated(name);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setCreating(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
      <div className="max-h-[90dvh] w-[calc(100vw-2rem)] overflow-y-auto rounded-xl border border-border bg-background p-4 shadow-xl sm:w-[560px] sm:p-6">
        <h3 className="mb-4 text-sm font-semibold">Create Table</h3>
        <div className="mb-4">
          <label className="mb-1.5 block text-xs font-medium text-muted-foreground">Table name</label>
          <input
            value={tableName} onChange={(e) => setTableName(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && onClose()}
            placeholder="e.g. users"
            autoFocus
            className="w-full rounded-md border border-border bg-muted/30 px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-ring"
          />
        </div>
        <div className="mb-2 flex items-center justify-between">
          <label className="text-xs font-medium text-muted-foreground">Columns</label>
          <button onClick={addCol} className="flex items-center gap-1 text-[11px] text-primary hover:underline">
            <Plus className="h-3 w-3" /> Add column
          </button>
        </div>
        <div className="space-y-2 mb-4">
          {columns.map((col, i) => (
            <div key={i} className="flex items-center gap-2">
              <input
                value={col.name} onChange={(e) => updateCol(i, { name: e.target.value })}
                placeholder="column_name"
                className="flex-1 min-w-0 rounded-md border border-border bg-muted/30 px-2 py-1.5 font-mono text-xs outline-none focus:ring-1 focus:ring-ring"
              />
              <select
                value={col.type} onChange={(e) => updateCol(i, { type: e.target.value })}
                className="rounded-md border border-border bg-muted/30 px-2 py-1.5 text-xs outline-none focus:ring-1 focus:ring-ring"
              >
                {PG_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
              <button title="Primary key" onClick={() => setPk(i)}
                className={cn('flex h-6 w-6 shrink-0 items-center justify-center rounded border text-[10px] font-bold transition-colors', col.pk ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground hover:border-primary/50')}>
                PK
              </button>
              <button title="Not null" onClick={() => updateCol(i, { notNull: !col.notNull })}
                className={cn('flex h-6 w-6 shrink-0 items-center justify-center rounded border text-[9px] font-bold transition-colors', col.notNull ? 'border-amber-500/50 bg-amber-500/10 text-amber-500' : 'border-border text-muted-foreground hover:border-amber-500/50')}>
                NN
              </button>
              {columns.length > 1 && (
                <button onClick={() => removeCol(i)} className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-red-400">
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          ))}
        </div>
        {error && <p className="mb-3 text-xs text-red-400">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={create} disabled={creating}>
            {creating ? <Loader2 className="h-3 w-3 animate-spin" /> : 'Create'}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function PgTableList({
  dbId, selectedTable, onSelect, rowCountAdjust, refreshKey,
}: { dbId: string; selectedTable: string | null; onSelect: (t: TableRow | null) => void; rowCountAdjust?: Record<string, number>; refreshKey?: number }) {
  const [tables, setTables] = useState<TableRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<TableRow | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [newTableOpen, setNewTableOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiCall<{ tables: TableRow[] }>(`/databases/${dbId}/postgres/tables`);
      setTables(res.tables);
      // Re-select if nothing is selected, or the selected table vanished (e.g.
      // dropped from the Console tab) - otherwise the view keeps querying a gone
      // table and shows a raw SQL error instead of a clean empty state.
      const stillExists = selectedTable && res.tables.some((t) => t.table_name === selectedTable);
      if (!stillExists) onSelect(res.tables[0] ?? null);
    } catch { showToast.error('Error', 'Failed to load tables'); }
    setLoading(false);
  }, [dbId, selectedTable, onSelect]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (refreshKey) load(); }, [refreshKey]);

  const filtered = tables.filter((t) =>
    t.table_name.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-11 items-center justify-between border-b border-border px-3">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Tables</span>
        <button onClick={() => setNewTableOpen(true)} title="New Table"
          className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>
      {newTableOpen && (
        <PgNewTableModal
          dbId={dbId}
          onClose={() => setNewTableOpen(false)}
          onCreated={(name) => { setNewTableOpen(false); load(); }}
        />
      )}
      <div className="border-b border-border px-3 py-2">
        <div className="relative">
          <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search…"
            className="w-full rounded-md bg-muted/50 py-2 pl-8 pr-3 text-xs outline-none placeholder:text-muted-foreground/50" />
        </div>
      </div>
      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {loading ? (
          [...Array(5)].map((_, i) => <div key={i} className="h-9 animate-pulse rounded-md bg-muted/40" />)
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 pt-8 text-center">
            <p className="text-xs text-muted-foreground">{search ? 'No tables match' : 'No tables found'}</p>
          </div>
        ) : filtered.map((t) => (
          <div key={t.table_name} className={cn('group flex w-full items-center justify-between rounded-md px-3 py-1.5 transition-colors',
            selectedTable === t.table_name ? 'bg-accent text-accent-foreground' : 'hover:bg-muted/50')}>
            <button onClick={() => onSelect(t)} className="flex min-w-0 flex-1 items-center gap-2 text-left">
              <Icon icon="mdi:table" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate text-xs font-medium">{t.table_name}</span>
            </button>
            <div className="flex shrink-0 items-center gap-1">
              <span className="text-[10px] tabular-nums opacity-50">
                {Math.max(0, Number(t.row_estimate) + (rowCountAdjust?.[t.table_name] ?? 0)).toLocaleString()}
              </span>
              <button onClick={(e) => { e.stopPropagation(); setDeleteTarget(t); }} title="Drop table"
                className="flex h-4 w-4 items-center justify-center rounded opacity-0 transition-opacity group-hover:opacity-100 text-red-400/60 hover:text-red-400">
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* Delete table confirmation */}
      <ConfirmModal
        open={!!deleteTarget}
        onOpenChange={(v) => { if (!v) setDeleteTarget(null); }}
        onConfirm={async () => {
          if (!deleteTarget) return;
          setDeleting(true);
          try {
            const token = typeof window !== 'undefined' ? localStorage.getItem('token') : '';
            const base = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api').replace(/\/api\/?$/, '');
            const res = await fetch(`${base}/api/databases/${dbId}/query`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
              body: JSON.stringify({ query: `DROP TABLE "${deleteTarget.table_schema}"."${deleteTarget.table_name}"`, force: true }),
            });
            if (res.ok) {
              const remaining = tables.filter((t) => t.table_name !== deleteTarget.table_name);
              setTables(remaining);
              // If the deleted table was selected, switch to another one
              if (selectedTable === deleteTarget.table_name) {
                onSelect(remaining.length > 0 ? remaining[0] : null);
              }
            }
            setDeleteTarget(null);
          } catch { /* silent */ }
          setDeleting(false);
        }}
        title={`Drop table "${deleteTarget?.table_name}"?`}
        description="This will permanently delete the table and all its data. This action cannot be undone."
        confirmText={deleting ? 'Dropping…' : 'Drop table'}
        variant="danger"
      />
    </div>
  );
}

// ── PostgreSQL table view ─────────────────────────────────────────────────────
// A yes from the database arrives as the letter t.
const isYes = (value: unknown) => value === true || value === 't' || value === 'true';

function PgTableView({ dbId, table, onRowCountChange }: { dbId: string; table: TableRow; onRowCountChange?: (delta: number) => void }) {
  const [columns, setColumns] = useState<Column[]>([]);
  const [result, setResult] = useState<QueryResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const [sortCol, setSortCol] = useState('');
  const [sortDir, setSortDir] = useState<'ASC' | 'DESC'>('ASC');
  const [danger, setDanger] = useState<{ msg: string; query: string } | null>(null);
  const [queryError, setQueryError] = useState<string | null>(null);

  // Inline row editing
  const [editingRow, setEditingRow] = useState<number | null>(null);
  const [editValues, setEditValues] = useState<Record<string, string>>({});
  const [savingRow, setSavingRow] = useState<number | null>(null);

  // Inline row delete confirm
  const [deleteConfirmRow, setDeleteConfirmRow] = useState<{ index: number; row: Record<string, string> } | null>(null);
  const [deletingRow, setDeletingRow] = useState<number | null>(null);

  // Every column of the primary key: psql answers t, not true.
  const pkCols = columns.filter((c) => isYes(c.is_primary_key)).map((c) => c.column_name);

  // CSV export
  const downloadCSV = () => {
    if (!result) return;
    const cols = result.columns.filter((c) => c !== 'ctid');
    const escape = (v: unknown) => {
      if (v === null || v === undefined) return '';
      const s = String(v);
      return s.includes(',') || s.includes('\n') || s.includes('"') ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const csv = [cols.join(','), ...result.rows.map((row) => cols.map((c) => escape(row[c])).join(','))].join('\n');
    const a = Object.assign(document.createElement('a'), {
      href: URL.createObjectURL(new Blob([csv], { type: 'text/csv' })),
      download: `${table.table_name}.csv`,
    });
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const startEdit = (rowIndex: number, row: Record<string, string>) => {
    setEditingRow(rowIndex);
    setEditValues(Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v === null ? '' : String(v)])));
  };

  const cancelEdit = () => { setEditingRow(null); setEditValues({}); };

  const literal = (value: unknown) => `'${String(value).replace(/'/g, "''")}'`;

  // One row and no other: by its primary key, or else by ctid, its place in the table, which moves when it is updated.
  const rowWhere = (row: Record<string, string>) =>
    pkCols.length && pkCols.every((c) => row[c] !== null && row[c] !== undefined)
      ? pkCols.map((c) => `"${c}" = ${literal(row[c])}`).join(' AND ')
      : `ctid = ${literal(row['ctid'])}`;

  const STALE = 'This row changed since it was loaded, so nothing was done. Refresh and try again.';

  const apiBase = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api').replace(/\/api\/?$/, '');
  const authHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${typeof window !== 'undefined' ? localStorage.getItem('token') : ''}` };

  const saveEdit = async (rowIndex: number, row: Record<string, string>) => {
    // Only what was actually typed over is written, so the other values stay exactly as they are.
    const changed = Object.entries(editValues)
      .filter(([k, v]) => k !== 'ctid' && !pkCols.includes(k) && v !== String(row[k] ?? ''));
    if (!changed.length) { cancelEdit(); return; }
    const setClauses = changed.map(([k, v]) => `"${k}" = ${v === '' ? 'NULL' : literal(v)}`).join(', ');
    setQueryError(null);

    // Exit edit mode immediately with optimistic values
    const optimisticRow = { ...row, ...Object.fromEntries(changed) };
    setResult((prev) => prev ? { ...prev, rows: prev.rows.map((r, i) => i === rowIndex ? optimisticRow : r) } : prev);
    cancelEdit();
    setSavingRow(rowIndex);

    try {
      const res = await fetch(`${apiBase}/api/databases/${dbId}/query`, {
        method: 'POST', headers: authHeaders,
        body: JSON.stringify({ query: `UPDATE "${table.table_schema}"."${table.table_name}" SET ${setClauses} WHERE ${rowWhere(row)} RETURNING ctid, *` }),
      });
      const data = await res.json();
      if (!res.ok) {
        setResult((prev) => prev ? { ...prev, rows: prev.rows.map((r, i) => i === rowIndex ? row : r) } : prev);
        setQueryError(data.error || 'Update failed');
      } else if (data.rows?.length > 0) {
        // The row as the database now has it, at its new place (ctid).
        const serverRow = data.rows[0];
        setResult((prev) => prev ? { ...prev, rows: prev.rows.map((r, i) => i === rowIndex ? serverRow : r) } : prev);
      } else {
        setResult((prev) => prev ? { ...prev, rows: prev.rows.map((r, i) => i === rowIndex ? row : r) } : prev);
        setQueryError(STALE);
      }
    } catch {
      setResult((prev) => prev ? { ...prev, rows: prev.rows.map((r, i) => i === rowIndex ? row : r) } : prev);
      setQueryError('Update failed');
    }
    setSavingRow(null);
  };

  const deleteRow = async (rowIndex: number, row: Record<string, string>) => {
    setDeletingRow(rowIndex);
    setDeleteConfirmRow(null);
    // Optimistic remove
    setResult((prev) => prev ? { ...prev, rows: prev.rows.filter((_, i) => i !== rowIndex), rowCount: Math.max(0, (prev.rowCount ?? 1) - 1) } : prev);
    onRowCountChange?.(-1);
    const putBack = (message: string) => {
      setResult((prev) => prev ? { ...prev, rows: [...prev.rows.slice(0, rowIndex), row, ...prev.rows.slice(rowIndex)], rowCount: (prev.rowCount ?? 0) + 1 } : prev);
      onRowCountChange?.(1);
      setQueryError(message);
    };
    setQueryError(null);
    try {
      const res = await fetch(`${apiBase}/api/databases/${dbId}/query`, {
        method: 'POST', headers: authHeaders,
        body: JSON.stringify({ query: `DELETE FROM "${table.table_schema}"."${table.table_name}" WHERE ${rowWhere(row)} RETURNING 1 AS deleted` }),
      });
      const data = await res.json();
      if (!res.ok) putBack(data.error || 'Delete failed');
      else if (!data.rows?.length) putBack(STALE);
    } catch {
      putBack('Delete failed');
    }
    setDeletingRow(null);
  };

  // Keyboard shortcuts - must be after saveEdit and deleteRow to avoid TDZ error
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (editingRow !== null) { setEditingRow(null); setEditValues({}); }
        if (deleteConfirmRow !== null) setDeleteConfirmRow(null);
      }
      if (e.key === 'Enter' && deleteConfirmRow !== null && deletingRow === null) {
        deleteRow(deleteConfirmRow.index, deleteConfirmRow.row);
      }
      if (e.key === 'Enter' && editingRow !== null && savingRow === null) {
        const row = result?.rows[editingRow];
        if (row) saveEdit(editingRow, row);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [editingRow, deleteConfirmRow, deletingRow, savingRow, result, saveEdit, deleteRow]);

  // Add Record
  const [addOpen, setAddOpen] = useState(false);
  const [addValues, setAddValues] = useState<Record<string, string>>({});
  const [addLoading, setAddLoading] = useState(false);
  const [addSuccess, setAddSuccess] = useState(false);

  // Filters
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filters, setFilters] = useState<{ col: string; op: string; val: string }[]>([]);

  // Columns visibility
  const [colsOpen, setColsOpen] = useState(false);
  const [hiddenCols, setHiddenCols] = useState<Set<string>>(new Set());

  const filterOps: { value: string; label: string }[] = [
    { value: '=',           label: 'equals' },
    { value: '!=',          label: 'not equals' },
    { value: '<',           label: 'less than' },
    { value: '>',           label: 'greater than' },
    { value: '<=',          label: 'less than or equal' },
    { value: '>=',          label: 'greater than or equal' },
    { value: 'LIKE',        label: 'contains' },
    { value: 'IS NULL',     label: 'is empty' },
    { value: 'IS NOT NULL', label: 'is not empty' },
  ];

  const isAutoCol = (col: Column) =>
    col.column_default?.includes('nextval') || col.column_default?.includes('gen_random_uuid');

  const buildFilterClause = () => {
    const active = filters.filter((f) => f.col && (f.op === 'IS NULL' || f.op === 'IS NOT NULL' || f.val));
    if (!active.length) return '';
    return 'WHERE ' + active.map((f) => {
      if (f.op === 'IS NULL' || f.op === 'IS NOT NULL') return `"${f.col}" ${f.op}`;
      const isNum = ['int4', 'int8', 'float4', 'float8', 'numeric'].includes(
        columns.find((c) => c.column_name === f.col)?.udt_name ?? ''
      );
      return isNum ? `"${f.col}" ${f.op} ${f.val}` : `"${f.col}" ${f.op} '${f.val.replace(/'/g, "''")}'`;
    }).join(' AND ');
  };

  const handleAddRecord = async () => {
    const insertableCols = columns.filter((c) => !isAutoCol(c));
    const cols = insertableCols.filter((c) => addValues[c.column_name] !== undefined && addValues[c.column_name] !== '');
    if (!cols.length) return;
    const colNames = cols.map((c) => `"${c.column_name}"`).join(', ');
    const vals = cols.map((c) => {
      const v = addValues[c.column_name];
      const isNum = ['int4', 'int8', 'float4', 'float8', 'numeric', 'bool'].includes(c.udt_name);
      return isNum ? v : `'${v.replace(/'/g, "''")}'`;
    }).join(', ');
    const q = `INSERT INTO "${table.table_schema}"."${table.table_name}" (${colNames}) VALUES (${vals}) RETURNING ctid, *`;
    setAddLoading(true);
    try {
      const res = await fetch(`${apiBase}/api/databases/${dbId}/query`, {
        method: 'POST', headers: authHeaders,
        body: JSON.stringify({ query: q }),
      });
      const data = await res.json();
      if (!res.ok) { setQueryError(data.error || 'Insert failed'); setAddLoading(false); return; }
      // Prepend the returned row - includes auto-generated id, uuid, etc.
      if (data.rows?.length > 0) {
        setResult((prev) => prev
          ? { ...prev, rows: [data.rows[0], ...prev.rows], rowCount: (prev.rowCount ?? 0) + 1 }
          : prev
        );
        onRowCountChange?.(1);
      }
      setAddSuccess(true);
      setAddValues({});
      setTimeout(() => { setAddSuccess(false); setAddOpen(false); }, 800);
    } catch { setQueryError('Insert failed'); }
    setAddLoading(false);
  };

  const buildQuery = useCallback((overrides?: { p?: number; size?: number; col?: string; dir?: string }) => {
    const p = overrides?.p ?? page;
    const size = overrides?.size ?? pageSize;
    const col = overrides?.col ?? sortCol;
    const dir = overrides?.dir ?? sortDir;
    const where = buildFilterClause();
    const order = col ? `ORDER BY "${col}" ${dir}` : '';
    return `SELECT ctid, * FROM "${table.table_schema}"."${table.table_name}" ${where} ${order} LIMIT ${size} OFFSET ${p * size}`;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pageSize, sortCol, sortDir, table, filters]);

  const runQuery = useCallback(async (query: string, force = false) => {
    setLoading(true);
    setDanger(null);
    setQueryError(null);
    try {
      const res = await fetch(`${(process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api').replace(/\/api\/?$/, '')}/api/databases/${dbId}/query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('token')}` },
        body: JSON.stringify({ query, force }),
      });
      const data = await res.json();
      if (res.status === 400 && data.dangerous) {
        setDanger({ msg: data.error, query });
        setLoading(false);
        return;
      }
      if (!res.ok) { setQueryError(data.error || 'Query failed'); setLoading(false); return; }
      setResult(data);
    } catch { setQueryError('Query failed — check your connection.'); }
    setLoading(false);
  }, [dbId]);

  useEffect(() => {
    // Reset all per-table UI state
    setPage(0);
    setFilters([]);
    setSortCol('');
    setSortDir('ASC');
    setHiddenCols(new Set());
    setEditingRow(null);
    setEditValues({});
    setDeleteConfirmRow(null);
    setQueryError(null);
    // Load schema
    apiCall<{ columns: Column[] }>(`/databases/${dbId}/postgres/schema/${table.table_name}`)
      .then((r) => setColumns(r.columns)).catch(() => {});
    // Load data
    runQuery(buildQuery());
  }, [table.table_name]);

  const handleSort = (col: string) => {
    const newDir = sortCol === col && sortDir === 'ASC' ? 'DESC' : 'ASC';
    setSortCol(col);
    setSortDir(newDir);
    const q = buildQuery({ col, dir: newDir, p: 0 });
    setPage(0);
    runQuery(q);
  };

  const handlePageChange = (newPage: number) => {
    setPage(newPage);
    runQuery(buildQuery({ p: newPage }));
  };

  const handlePageSize = (size: number) => {
    setPageSize(size);
    setPage(0);
    runQuery(buildQuery({ size, p: 0 }));
  };

  const colMeta = (name: string) => columns.find((c) => c.column_name === name);

  return (
    <div className="flex h-full flex-col">
      {/* Table header */}
      <div className="flex shrink-0 items-center justify-between border-b border-border px-5 py-3">
        <div>
          <h2 className="font-semibold text-foreground">{table.table_name}</h2>
          <p className="text-[11px] uppercase tracking-widest text-muted-foreground">
            {loading ? 'Loading…' : `${result?.rowCount ?? '~' + Number(table.row_estimate).toLocaleString()} loaded rows`}
          </p>
        </div>
        <Button size="sm" variant="ghost" className="h-7 gap-1.5 px-2 text-xs text-muted-foreground"
          onClick={() => runQuery(buildQuery())} disabled={loading}>
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
        </Button>
      </div>

      {/* Action bar */}
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2">
        <Popover open={filtersOpen} onOpenChange={(v) => { setFiltersOpen(v); if (v && filters.length === 0) setFilters([{ col: '', op: '=', val: '' }]); }}>
          <PopoverTrigger asChild>
            <Button size="sm" variant={filters.filter((f) => f.col).length > 0 ? 'default' : 'outline'} className="h-7 gap-1.5 px-3 text-xs">
              <SlidersHorizontal className="h-3.5 w-3.5" />
              Filters
              {filters.filter((f) => f.col).length > 0 && (
                <span className="rounded-full bg-white/20 px-1.5 text-[10px]">{filters.filter((f) => f.col).length}</span>
              )}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-[calc(100vw-2rem)] p-0 shadow-xl sm:w-[480px]" sideOffset={6}>
            <div className="flex items-center justify-between border-b border-border px-4 py-3">
              <p className="text-sm font-medium">Filter rows</p>
              {filters.length > 0 && (
                <button onClick={() => { setFilters([]); runQuery(buildQuery()); setFiltersOpen(false); }}
                  className="text-xs text-muted-foreground hover:text-destructive transition-colors">
                  Clear all
                </button>
              )}
            </div>
            <div className="space-y-1 px-4 py-3">
              {filters.length === 0 && (
                <p className="py-2 text-center text-xs text-muted-foreground">No filters yet</p>
              )}
              {filters.map((f, i) => (
                <div key={i}>
                  {i > 0 && (
                    <div className="flex items-center gap-2 py-1.5">
                      <div className="h-px flex-1 bg-border/50" />
                      <span className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground/60">and</span>
                      <div className="h-px flex-1 bg-border/50" />
                    </div>
                  )}
                  <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2">
                    <Select value={f.col} onValueChange={(v) => setFilters((prev) => prev.map((x, j) => j === i ? { ...x, col: v } : x))}>
                      <SelectTrigger className="h-7 w-36 border-0 bg-transparent px-0 text-xs font-medium shadow-none focus:ring-0">
                        <SelectValue placeholder="Column…" />
                      </SelectTrigger>
                      <SelectContent>
                        {columns.map((c) => <SelectItem key={c.column_name} value={c.column_name} className="text-xs">{c.column_name}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    <div className="h-4 w-px bg-border" />
                    <Select value={f.op} onValueChange={(v) => setFilters((prev) => prev.map((x, j) => j === i ? { ...x, op: v } : x))}>
                      <SelectTrigger className="h-7 w-36 border-0 bg-transparent px-0 text-xs shadow-none focus:ring-0">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {filterOps.map((op) => <SelectItem key={op.value} value={op.value} className="text-xs">{op.label}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    {f.op !== 'IS NULL' && f.op !== 'IS NOT NULL' && (
                      <>
                        <div className="h-4 w-px bg-border" />
                        <input
                          value={f.val}
                          onChange={(e) => setFilters((prev) => prev.map((x, j) => j === i ? { ...x, val: e.target.value } : x))}
                          onKeyDown={(e) => { if (e.key === 'Enter') { setPage(0); runQuery(buildQuery({ p: 0 })); setFiltersOpen(false); } }}
                          placeholder="Value…"
                          className="min-w-0 flex-1 bg-transparent text-xs placeholder:text-muted-foreground/50 focus:outline-none"
                        />
                      </>
                    )}
                    <button onClick={() => setFilters((prev) => prev.filter((_, j) => j !== i))}
                      className="ml-auto shrink-0 text-muted-foreground/50 hover:text-destructive transition-colors">
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
            <div className="flex items-center justify-between border-t border-border px-4 py-3">
              <button onClick={() => setFilters((prev) => [...prev, { col: '', op: '=', val: '' }])}
                className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors">
                <Plus className="h-3.5 w-3.5" /> Add filter
              </button>
              <Button size="sm" className="h-7 px-4 text-xs" disabled={!filters.some((f) => f.col && (f.op === 'IS NULL' || f.op === 'IS NOT NULL' || f.val))}
                onClick={() => { setPage(0); runQuery(buildQuery({ p: 0 })); setFiltersOpen(false); }}>
                Apply
              </Button>
            </div>
          </PopoverContent>
        </Popover>
        {/* Active filter pills */}
        {filters.filter((f) => f.col && (f.op === 'IS NULL' || f.op === 'IS NOT NULL' || f.val)).map((f, i) => (
          <span key={i} className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-primary/30 bg-primary/5 px-2.5 py-0.5 text-[11px] text-foreground">
            <span className="font-medium">{f.col}</span>
            <span className="text-muted-foreground">{f.op}</span>
            {f.op !== 'IS NULL' && f.op !== 'IS NOT NULL' && <span className="max-w-[80px] truncate font-mono opacity-80">{f.val}</span>}
            <button onClick={() => { const next = filters.filter((_, j) => j !== i); setFilters(next); runQuery(buildQuery()); }}
              className="ml-0.5 text-muted-foreground hover:text-destructive transition-colors">
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}
        <Button size="sm" variant={colsOpen ? 'default' : 'outline'}
          className="h-7 gap-1.5 px-3 text-xs" onClick={() => setColsOpen((v) => !v)}>
          <Columns3 className="h-3.5 w-3.5" /> Columns
          {hiddenCols.size > 0 && <span className="ml-0.5 rounded-full bg-white/20 px-1.5 text-[10px]">{hiddenCols.size} hidden</span>}
        </Button>
        <div className="ml-auto flex items-center gap-2">
          <select value={pageSize} onChange={(e) => handlePageSize(Number(e.target.value))}
            className="h-7 rounded-md border border-border bg-background px-2 text-xs focus:outline-none focus:ring-1 focus:ring-ring">
            {[25, 50, 100, 200].map((s) => <option key={s} value={s}>{s} rows</option>)}
          </select>
          {result && result.rows.length > 0 && (
            <Button size="sm" variant="outline" className="h-7 gap-1.5 px-3 text-xs" onClick={downloadCSV}>
              <Download className="h-3.5 w-3.5" /> Export CSV
            </Button>
          )}
          <Button size="sm" className="h-7 gap-1.5 px-3 text-xs" onClick={() => { setAddValues({}); setAddOpen(true); }}>
            <Plus className="h-3.5 w-3.5" /> Add record
          </Button>
        </div>
      </div>


      {/* Columns visibility panel */}
      {colsOpen && result && (
        <div className="shrink-0 border-b border-border bg-muted/20 px-4 py-3">
          <div className="flex flex-wrap gap-2">
            {result.columns.map((col) => {
              const hidden = hiddenCols.has(col);
              return (
                <button key={col} onClick={() => setHiddenCols((prev) => {
                  const next = new Set(prev);
                  hidden ? next.delete(col) : next.add(col);
                  return next;
                })} className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition-colors ${
                  hidden ? 'border-border bg-muted/20 text-muted-foreground/50' : 'border-primary/30 bg-primary/5 text-foreground'
                }`}>
                  {hidden ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                  {col}
                </button>
              );
            })}
            {hiddenCols.size > 0 && (
              <button onClick={() => setHiddenCols(new Set())}
                className="rounded-lg border border-border px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground">
                Show all
              </button>
            )}
          </div>
        </div>
      )}

      {/* Danger confirmation */}
      {danger && (
        <div className="shrink-0 flex items-center gap-3 border-b border-amber-200 dark:border-amber-800/50 bg-amber-50 dark:bg-amber-950/20 px-4 py-2">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />
          <p className="flex-1 text-xs text-amber-700 dark:text-amber-400">{danger.msg}</p>
          <Button size="sm" variant="destructive" className="h-7 text-xs" onClick={() => runQuery(danger.query, true)}>Confirm</Button>
          <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setDanger(null)}>Cancel</Button>
        </div>
      )}

      {/* Inline query error */}
      {queryError && (
        <div className="shrink-0 flex items-start gap-3 border-b border-red-200 dark:border-red-900/50 bg-red-50 dark:bg-red-950/20 px-4 py-3">
          <AlertTriangle className="h-4 w-4 shrink-0 text-red-500 mt-0.5" />
          <div className="flex-1 min-w-0">
            <p className="text-xs font-semibold text-red-600 dark:text-red-400 mb-0.5">Query error</p>
            <p className="font-mono text-xs text-red-700 dark:text-red-300 break-words whitespace-pre-wrap">{queryError}</p>
          </div>
          <button onClick={() => setQueryError(null)} className="shrink-0 text-red-400 hover:text-red-600 transition-colors">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Table */}
      <div className="flex-1 overflow-auto">
        {loading ? (
          <div className="p-4 space-y-2">
            {[...Array(8)].map((_, i) => <Skeleton key={i} className="h-8 w-full" />)}
          </div>
        ) : result ? (
          result.commandTag ? (
            <div className="flex items-center gap-3 p-6">
              <div className="flex h-8 w-8 items-center justify-center rounded-full bg-emerald-500/10">
                <Check className="h-4 w-4 text-emerald-500" />
              </div>
              <div>
                <p className="text-sm font-medium text-emerald-500">Query executed successfully</p>
                <p className="mt-0.5 font-mono text-xs text-muted-foreground">{result.commandTag} · {result.durationMs}ms</p>
              </div>
            </div>
          ) : result.rows.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-center">
              <Table2 className="mb-3 h-8 w-8 text-muted-foreground/30" />
              <p className="text-sm text-muted-foreground">No rows in this table</p>
            </div>
          ) : (
            <table className="w-full text-xs border-collapse">
              <thead className="sticky top-0 z-10 bg-muted">
                <tr>
                  {result.columns.filter((col) => !hiddenCols.has(col) && col !== 'ctid').map((col) => {
                    const meta = colMeta(col);
                    return (
                      <th key={col} onClick={() => handleSort(col)}
                        className="cursor-pointer border-b border-r border-border px-3 py-2 text-left font-semibold text-muted-foreground hover:bg-accent transition-colors whitespace-nowrap select-none">
                        <div className="flex items-center gap-1.5">
                          {isYes(meta?.is_foreign_key) && (
                            <span title="Foreign Key"><Link2 className="h-3 w-3 text-blue-400" /></span>
                          )}
                          <span>{col}</span>
                          {meta && <span className="text-[10px] font-normal opacity-50">{meta.udt_name}</span>}
                          {meta?.is_nullable === 'YES' && <span className="text-[10px] font-normal text-muted-foreground/50">?</span>}
                          {sortCol === col && (sortDir === 'ASC' ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />)}
                        </div>
                      </th>
                    );
                  })}
                  <th className="border-b border-border px-3 py-2 text-left font-semibold text-muted-foreground whitespace-nowrap w-20">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {result.rows.map((row, i) => {
                  const isEditing = editingRow === i;
                  return (
                    <tr key={i} className={`group border-b border-border/50 transition-colors ${
                      savingRow === i ? 'animate-pulse bg-primary/5' :
                      isEditing ? 'bg-accent/60' : 'hover:bg-accent/40'
                    }`}>
                      {result.columns.filter((col) => !hiddenCols.has(col) && col !== 'ctid').map((col) => (
                        <td key={col} className="border-r border-border/30 px-3 py-1.5 font-mono">
                          {isEditing && !pkCols.includes(col) && col !== 'ctid' ? (
                            colMeta(col)?.udt_name === 'bool' ? (
                              <select value={editValues[col] ?? ''}
                                onChange={(e) => setEditValues(p => ({ ...p, [col]: e.target.value }))}
                                className="rounded border border-border bg-background px-1.5 py-0.5 text-xs font-mono focus:outline-none focus:ring-1 focus:ring-ring">
                                <option value="">— null —</option>
                                <option value="true">true</option>
                                <option value="false">false</option>
                              </select>
                            ) : (
                            <input
                              value={editValues[col] ?? ''}
                              onChange={(e) => setEditValues(p => ({ ...p, [col]: e.target.value }))}
                              onKeyDown={(e) => { if (e.key === 'Enter' && savingRow === null) { const row = result?.rows[editingRow!]; if (row) saveEdit(editingRow!, row); } if (e.key === 'Escape') cancelEdit(); }}
                              className="w-full min-w-[80px] rounded border border-border bg-background px-1.5 py-0.5 text-xs font-mono focus:outline-none focus:ring-1 focus:ring-ring"
                            />
                            )
                          ) : row[col] === null || row[col] === undefined ? (
                            <span className="italic text-muted-foreground/50">null</span>
                          ) : (
                            <span className="flex items-center gap-1">
                              <span className="max-w-[300px] truncate">{String(row[col])}</span>
                              {!isEditing && <CopyBtn value={String(row[col])} />}
                            </span>
                          )}
                        </td>
                      ))}
                      {/* Row actions */}
                      <td className="w-28 border-r-0 px-2 py-1.5">
                        {isEditing ? (
                          <div className="flex items-center gap-1">
                            <button onClick={() => saveEdit(i, row)}
                              disabled={savingRow === i}
                              className="flex items-center gap-1 rounded bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-500 hover:bg-emerald-500/20 transition-colors disabled:opacity-50">
                              {savingRow === i ? <Loader2 className="h-2.5 w-2.5 animate-spin" /> : null} Save
                            </button>
                            <button onClick={cancelEdit}
                              className="rounded bg-muted px-2 py-0.5 text-[10px] font-semibold text-muted-foreground hover:bg-muted/80 transition-colors">
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1">
                            <button onClick={() => startEdit(i, row)} title="Edit row"
                              className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors">
                              <Edit3 className="h-3 w-3" />
                            </button>
                            <button onClick={() => setDeleteConfirmRow({ index: i, row })} title="Delete row"
                              className="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition-colors">
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )
        ) : null}
      </div>

      {/* Pagination */}
      {result && result.rowCount > 0 && !result.commandTag && (
        <div className="shrink-0 flex items-center justify-between border-t border-border px-4 py-2 text-xs text-muted-foreground">
          <span>{result.rowCount} rows · {result.durationMs}ms</span>
          <div className="flex items-center gap-1">
            <Button size="sm" variant="ghost" className="h-6 w-6 p-0 rounded" disabled={page === 0}
              onClick={() => handlePageChange(page - 1)}>
              <ChevronLeft className="h-3 w-3" />
            </Button>
            <span className="px-2">Page {page + 1}</span>
            <Button size="sm" variant="ghost" className="h-6 w-6 p-0 rounded"
              disabled={result.rowCount < pageSize}
              onClick={() => handlePageChange(page + 1)}>
              <ChevronRight className="h-3 w-3" />
            </Button>
          </div>
        </div>
      )}

      {/* Add Record Sheet */}
      <Sheet open={addOpen} onOpenChange={setAddOpen}>
        <SheetContent side="right" className="flex w-full flex-col sm:max-w-md">
          <SheetHeader className="border-b border-border pb-4">
            <div>
              <SheetTitle className="text-base font-bold tracking-tight">Add Record</SheetTitle>
              <p className="text-xs text-muted-foreground font-mono">{table.table_name}</p>
            </div>
          </SheetHeader>
          <div className="flex-1 overflow-y-auto py-4">
            <div className="grid gap-4">
              {columns.filter((c) => !isAutoCol(c)).map((col) => (
                <div key={col.column_name} className="space-y-1.5">
                  <Label className="flex items-center gap-1.5 text-xs">
                    {col.column_name}
                    <span className="font-mono text-[10px] text-muted-foreground/60">{col.udt_name}</span>
                    {col.is_nullable === 'YES' && <span className="text-[10px] text-muted-foreground/40">optional</span>}
                  </Label>
                  {col.udt_name === 'bool' ? (
                    <select value={addValues[col.column_name] ?? ''} onChange={(e) => setAddValues((p) => ({ ...p, [col.column_name]: e.target.value }))}
                      className="h-9 w-full rounded-md border border-border bg-background px-3 text-sm focus:outline-none focus:ring-1 focus:ring-ring">
                      <option value="">— select —</option>
                      <option value="true">true</option>
                      <option value="false">false</option>
                    </select>
                  ) : (
                    <Input
                      placeholder={col.column_default ? `default: ${col.column_default}` : col.is_nullable === 'YES' ? 'null' : ''}
                      value={addValues[col.column_name] ?? ''}
                      onChange={(e) => setAddValues((p) => ({ ...p, [col.column_name]: e.target.value }))}
                      type={['int4', 'int8', 'float4', 'float8', 'numeric'].includes(col.udt_name) ? 'number' : 'text'}
                      className="text-sm"
                    />
                  )}
                </div>
              ))}
            </div>
          </div>
          <SheetFooter className="border-t border-border pt-4">
            <Button className={`w-full font-bold transition-colors ${addSuccess ? 'bg-emerald-600 hover:bg-emerald-600' : 'bg-primary hover:bg-primary/90'}`}
              onClick={handleAddRecord} disabled={addLoading || addSuccess}>
              {addLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {addSuccess ? <><Check className="mr-2 h-4 w-4" /> Record added</> : 'Insert Record'}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      <ConfirmModal
        open={!!deleteConfirmRow}
        onOpenChange={(v) => { if (!v) setDeleteConfirmRow(null); }}
        onConfirm={() => { if (deleteConfirmRow) deleteRow(deleteConfirmRow.index, deleteConfirmRow.row); }}
        title="Delete row?"
        description={pkCols.length && deleteConfirmRow
          ? `Permanently delete the row where ${pkCols.map((c) => `${c} = ${String(deleteConfirmRow.row[c])}`).join(' and ')}. This cannot be undone.`
          : 'Permanently delete this row. This cannot be undone.'}
        confirmText={deletingRow !== null ? 'Deleting…' : 'Delete'}
        variant="danger"
      />
    </div>
  );
}

// ── SQL Console ───────────────────────────────────────────────────────────────
function SQLConsole({ dbId, fullscreen = false, endpoint }: { dbId: string; fullscreen?: boolean; endpoint?: string }) {
  const [open, setOpen] = useState(fullscreen);
  const { resolvedTheme } = useTheme();
  const [sql, setSql] = useState('');
  const [result, setResult] = useState<QueryResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [danger, setDanger] = useState<string | null>(null);
  const [sqlError, setSqlError] = useState<string | null>(null);
  const [selectedHistoryLabel, setSelectedHistoryLabel] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem(`sql-history-${dbId}`) || '[]'); } catch { return []; }
  });
  const [sqlSchema, setSqlSchema] = useState<Record<string, string[]>>({});

  // Build schema map for autocomplete - tables + columns from cached API
  useEffect(() => {
    apiCall<{ tables: TableRow[] }>(`/databases/${dbId}/postgres/tables`)
      .then(async ({ tables }) => {
        const schema: Record<string, string[]> = {};
        await Promise.all(
          tables.map((t) =>
            apiCall<{ columns: Column[] }>(`/databases/${dbId}/postgres/schema/${t.table_name}`)
              .then(({ columns }) => { schema[t.table_name] = columns.map((c) => c.column_name); })
              .catch(() => { schema[t.table_name] = []; })
          )
        );
        setSqlSchema(schema);
      })
      .catch(() => {});
  }, [dbId]);

  const execute = async (force = false) => {
    if (!sql.trim()) return;
    setLoading(true);
    setDanger(null);
    setSqlError(null);
    try {
      const apiPath = endpoint ?? `/databases/${dbId}/query`;
      const res = await fetch(`${(process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api').replace(/\/api\/?$/, '')}/api${apiPath}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('token')}` },
        body: JSON.stringify({ query: sql.trim(), force }),
      });
      const data = await res.json();
      if (res.status === 400 && data.dangerous) { setDanger(data.error); setLoading(false); return; }
      if (!res.ok) { setSqlError(data.error || 'Query failed'); setLoading(false); return; }
      setResult(data);
      setSqlError(null);
      const newHistory = [sql.trim(), ...history.filter((h) => h !== sql.trim())].slice(0, 20);
      setHistory(newHistory);
      localStorage.setItem(`sql-history-${dbId}`, JSON.stringify(newHistory));
    } catch { setSqlError('Query failed — check your connection.'); }
    setLoading(false);
  };

  if (fullscreen) {
    return (
      <div className="flex h-full flex-col bg-background">
        {/* CodeMirror editor fills all available space */}
        <div className="flex-1 overflow-auto [&_.cm-editor]:h-full [&_.cm-editor.cm-focused]:outline-none [&_.cm-scroller]:font-mono [&_.cm-scroller]:text-sm [&_.cm-gutters]:border-r [&_.cm-gutters]:border-border">
          <CodeMirror
            value={sql}
            onChange={(val) => setSql(val)}
            extensions={[sqlLang({ dialect: PostgreSQL, schema: sqlSchema, upperCaseKeywords: true })]}
            theme={resolvedTheme === 'dark' ? 'dark' : 'light'}
            placeholder="SELECT * FROM users LIMIT 10;  -- ⌘↵ to run"
            height="100%"
            style={{ height: '100%' }}
            onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); execute(); } }}
            basicSetup={{
              lineNumbers: true,
              foldGutter: false,
              highlightActiveLine: true,
              bracketMatching: true,
              autocompletion: true,
            }}
          />
        </div>

        {/* Danger */}
        {danger && (
          <div className="flex shrink-0 items-center gap-3 border-t border-amber-800/50 bg-amber-950/20 px-5 py-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />
            <p className="flex-1 text-xs text-amber-400">{danger}</p>
            <Button size="sm" variant="destructive" className="h-7 text-xs" onClick={() => execute(true)}>Confirm</Button>
            <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setDanger(null)}>Cancel</Button>
          </div>
        )}

        {/* Inline SQL error */}
        {sqlError && (
          <div className="shrink-0 flex items-start gap-3 border-t border-red-900/50 bg-red-950/20 px-5 py-3">
            <AlertTriangle className="h-4 w-4 shrink-0 text-red-400 mt-0.5" />
            <div className="flex-1 min-w-0">
              <p className="text-xs font-semibold text-red-400 mb-0.5">Query error</p>
              <p className="font-mono text-xs text-red-300 break-words whitespace-pre-wrap">{sqlError}</p>
            </div>
            <button onClick={() => setSqlError(null)} className="shrink-0 text-red-500 hover:text-red-300 transition-colors">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Results */}
        {result && (
          <div className="max-h-64 shrink-0 overflow-auto border-t border-border">
            {result.commandTag ? (
              <div className="flex items-center gap-3 px-5 py-3">
                <div className="flex h-7 w-7 items-center justify-center rounded-full bg-emerald-500/10 shrink-0">
                  <Check className="h-3.5 w-3.5 text-emerald-500" />
                </div>
                <div>
                  <p className="text-xs font-medium text-emerald-500">Query executed successfully</p>
                  <p className="font-mono text-[11px] text-muted-foreground">{result.commandTag} · {result.durationMs}ms</p>
                </div>
              </div>
            ) : (
              <>
                <div className="border-b border-border px-5 py-1.5 text-[10px] uppercase tracking-widest text-muted-foreground">
                  {result.rowCount} rows · {result.durationMs}ms
                </div>
                <table className="w-full border-collapse">
                  <thead>
                    <tr className="border-b border-border bg-muted/50">
                      {result.columns.map((c) => (
                        <th key={c} className="border-r border-border px-4 py-2 text-left text-[11px] font-semibold text-muted-foreground">{c}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {result.rows.map((row, i) => (
                      <tr key={i} className="border-b border-border/50 hover:bg-accent/30">
                        {result.columns.map((col) => (
                          <td key={col} className="border-r border-border/30 px-4 py-1.5 font-mono text-xs">
                            {row[col] == null ? <span className="italic text-muted-foreground/50">null</span> : String(row[col])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </div>
        )}

        {/* Bottom bar - history + run button */}
        <div className="flex shrink-0 items-center justify-between border-t border-border bg-muted/20 px-4 py-2">
          <span className="text-[11px] text-muted-foreground">⌘↵ to run</span>
          <div className="flex items-center gap-2">
            {history.length > 0 && (
              <Popover open={historyOpen} onOpenChange={setHistoryOpen}>
                <PopoverTrigger asChild>
                  <Button size="sm" variant="outline" className="h-7 max-w-[200px] gap-1.5 px-3 text-[10px]">
                    <Clock className="h-3 w-3 shrink-0" />
                    <span className="truncate">{selectedHistoryLabel ?? 'History'}</span>
                    <ChevronDown className="h-3 w-3 shrink-0 ml-auto opacity-50" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-80 p-0" sideOffset={6}>
                  <div className="border-b border-border px-3 py-2 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">Recent queries</div>
                  <div className="max-h-60 overflow-y-auto py-1">
                    {history.map((h, i) => (
                      <button key={i} onClick={() => { setSql(h); setSelectedHistoryLabel(h.slice(0, 50)); setHistoryOpen(false); }}
                        className="flex w-full items-start gap-2 px-3 py-2 text-left hover:bg-accent transition-colors">
                        <Clock className="h-3 w-3 shrink-0 mt-0.5 text-muted-foreground" />
                        <span className="font-mono text-xs text-foreground line-clamp-2">{h}</span>
                      </button>
                    ))}
                  </div>
                </PopoverContent>
              </Popover>
            )}
            <Button size="sm" disabled={!sql.trim() || loading} onClick={() => execute()}
              className="h-7 gap-1.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs">
              {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
              Run
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="shrink-0 border-t border-border">
      <button onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2 px-4 py-2 text-xs font-medium text-muted-foreground hover:bg-accent transition-colors">
        <Play className="h-3.5 w-3.5" />
        SQL Console
        {open ? <ChevronDown className="ml-auto h-3.5 w-3.5" /> : <ChevronUp className="ml-auto h-3.5 w-3.5" />}
      </button>

      {open && (
        <div className="border-t border-border">
          <div className="relative">
            <textarea
              value={sql}
              onChange={(e) => setSql(e.target.value)}
              onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); execute(); } }}
              placeholder="SELECT * FROM users LIMIT 10;  (Cmd+Enter to run)"
              className="h-32 w-full resize-none border-0 bg-muted/30 p-4 font-mono text-xs text-foreground placeholder:text-muted-foreground/40 focus:outline-none"
              spellCheck={false}
            />
            <div className="absolute bottom-2 right-2 flex items-center gap-2">
              {history.length > 0 && (
                <Popover open={historyOpen} onOpenChange={setHistoryOpen}>
                  <PopoverTrigger asChild>
                    <Button size="sm" variant="outline" className="h-7 max-w-[180px] gap-1.5 px-2.5 text-[10px]">
                      <Clock className="h-3 w-3 shrink-0" />
                      <span className="truncate">{selectedHistoryLabel ?? 'History'}</span>
                      <ChevronDown className="h-3 w-3 shrink-0 ml-auto opacity-50" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent align="end" className="w-80 p-0" sideOffset={6}>
                    <div className="border-b border-border px-3 py-2 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">Recent queries</div>
                    <div className="max-h-60 overflow-y-auto py-1">
                      {history.map((h, i) => (
                        <button key={i} onClick={() => { setSql(h); setSelectedHistoryLabel(h.slice(0, 50)); setHistoryOpen(false); }}
                          className="flex w-full items-start gap-2 px-3 py-2 text-left hover:bg-accent transition-colors">
                          <Clock className="h-3 w-3 shrink-0 mt-0.5 text-muted-foreground" />
                          <span className="font-mono text-xs text-foreground line-clamp-2">{h}</span>
                        </button>
                      ))}
                    </div>
                  </PopoverContent>
                </Popover>
              )}
              <Button size="sm" disabled={!sql.trim() || loading} onClick={() => execute()}
                className="h-7 gap-1.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs">
                {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                Run
              </Button>
            </div>
          </div>

          {danger && (
            <div className="flex items-center gap-3 border-t border-amber-800/50 bg-amber-950/20 px-4 py-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />
              <p className="flex-1 text-xs text-amber-400">{danger}</p>
              <Button size="sm" variant="destructive" className="h-7 text-xs" onClick={() => execute(true)}>Confirm</Button>
              <Button size="sm" variant="ghost" className="h-7 text-xs text-muted-foreground" onClick={() => setDanger(null)}>Cancel</Button>
            </div>
          )}

          {sqlError && (
            <div className="flex items-start gap-3 border-t border-red-900/50 bg-red-950/20 px-4 py-3">
              <AlertTriangle className="h-4 w-4 shrink-0 text-red-400 mt-0.5" />
              <div className="flex-1 min-w-0">
                <p className="text-xs font-semibold text-red-400 mb-0.5">Query error</p>
                <p className="font-mono text-xs text-red-300 break-words whitespace-pre-wrap">{sqlError}</p>
              </div>
              <button onClick={() => setSqlError(null)} className="shrink-0 text-red-500 hover:text-red-300 transition-colors">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {result && (
            <div className="border-t border-border max-h-64 overflow-auto">
              {result.commandTag ? (
                <div className="flex items-center gap-3 px-4 py-3">
                  <div className="flex h-7 w-7 items-center justify-center rounded-full bg-emerald-500/10 shrink-0">
                    <Check className="h-3.5 w-3.5 text-emerald-500" />
                  </div>
                  <div>
                    <p className="text-xs font-medium text-emerald-500">Query executed successfully</p>
                    <p className="font-mono text-[11px] text-muted-foreground">{result.commandTag} · {result.durationMs}ms</p>
                  </div>
                </div>
              ) : (
                <>
                  <div className="flex items-center gap-2 border-b border-border px-4 py-1.5 text-[10px] text-muted-foreground">
                    <span>{result.rowCount} rows · {result.durationMs}ms</span>
                  </div>
                  <table className="w-full text-xs">
                    <thead className="bg-muted/50">
                      <tr>
                        {result.columns.map((c) => (
                          <th key={c} className="border-r border-border px-3 py-1.5 text-left font-semibold text-muted-foreground whitespace-nowrap">{c}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {result.rows.map((row, i) => (
                        <tr key={i} className="border-b border-border/50 hover:bg-accent/30">
                          {result.columns.map((col) => (
                            <td key={col} className="border-r border-border/30 px-3 py-1 font-mono">
                              {row[col] == null ? <span className="italic text-muted-foreground/50">null</span> : String(row[col])}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ── Redis key list ────────────────────────────────────────────────────────────
function RedisKeyList({
  dbId, selectedKey, dbIndex, onSelect, onDbChange, onAddKey, isRestoring,
}: { dbId: string; selectedKey: string | null; dbIndex: number; onSelect: (k: RedisKey) => void; onDbChange: (i: number) => void; onAddKey?: () => void; isRestoring?: boolean }) {
  const [keys, setKeys] = useState<RedisKey[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');

  const load = useCallback(async () => {
    if (isRestoring) return;
    setLoading(true);
    try {
      const res = await apiCall<{ keys: RedisKey[] }>(`/databases/${dbId}/redis/keys?dbIndex=${dbIndex}`);
      setKeys(res.keys);
    } catch { showToast.error('Error', 'Failed to load keys'); }
    setLoading(false);
  }, [dbId, dbIndex, isRestoring]);


  useEffect(() => { load(); }, [load]);

  const filtered = keys.filter((k) => {
    const matchSearch = k.key.toLowerCase().includes(search.toLowerCase());
    const matchType = typeFilter === 'all' || k.type === typeFilter;
    return matchSearch && matchType;
  });

  const types = [...new Set(keys.map((k) => k.type))].filter((t) => t !== 'unknown');

  return (
    <div className="flex h-full flex-col">
      <div className="shrink-0 space-y-2 border-b border-border p-3">
        <div className="flex items-center gap-2">
          <select value={dbIndex} onChange={(e) => onDbChange(Number(e.target.value))}
            className="h-7 flex-1 rounded-md border border-border bg-background px-2 text-xs focus:outline-none focus:ring-1 focus:ring-ring">
            {[...Array(16)].map((_, i) => <option key={i} value={i}>DB {i}</option>)}
          </select>
          <button onClick={load} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border text-muted-foreground hover:bg-accent transition-colors">
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
          <button onClick={onAddKey} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border text-muted-foreground hover:bg-accent transition-colors">
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input placeholder="Search keys…" value={search} onChange={(e) => setSearch(e.target.value)} className="h-8 pl-8 text-xs" />
        </div>
        {types.length > 0 && (
          <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}
            className="h-7 w-full rounded-md border border-border bg-background px-2 text-xs focus:outline-none">
            <option value="all">All types</option>
            {types.map((t) => <option key={t} value={t}>{t.toUpperCase()}</option>)}
          </select>
        )}
      </div>
      <div className="flex-1 overflow-y-auto">
        {loading ? (
          <div className="space-y-1 p-2">
            {[...Array(8)].map((_, i) => <Skeleton key={i} className="h-8 w-full rounded-lg" />)}
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 text-center">
            <Database className="mb-2 h-6 w-6 text-muted-foreground/40" />
            <p className="text-xs text-muted-foreground">{keys.length === 0 ? 'No keys in this database' : 'No matches'}</p>
          </div>
        ) : (
          <div className="p-2 space-y-0.5">
            {filtered.map((k) => (
              <button key={k.key} onClick={() => onSelect(k)}
                className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors ${
                  selectedKey === k.key ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-accent hover:text-foreground'
                }`}>
                <span className={`shrink-0 rounded px-1 py-0.5 text-[10px] font-bold uppercase ${TYPE_COLORS[k.type] || 'text-zinc-400 bg-zinc-500/10'}`}>
                  {k.type.slice(0, 3)}
                </span>
                <span className="flex-1 truncate font-mono text-xs">{k.key}</span>
                {k.ttl > 0 && (
                  <span className="flex shrink-0 items-center gap-0.5 text-[10px] opacity-50">
                    <Clock className="h-2.5 w-2.5" />{k.ttl}s
                  </span>
                )}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="shrink-0 border-t border-border px-3 py-2 text-[10px] text-muted-foreground">
        {filtered.length} key{filtered.length !== 1 ? 's' : ''}
      </div>
    </div>
  );
}

// ── Redis key detail ──────────────────────────────────────────────────────────
function RedisKeyDetail({ dbId, redisKey, dbIndex, onDeleted }: {
  dbId: string; redisKey: RedisKey; dbIndex: number; onDeleted: () => void;
}) {
  const [value, setValue] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [deleting, setDeleting] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [editValue, setEditValue] = useState('');
  const [saving, setSaving] = useState(false);

  const cmd = useCallback(async (command: string[]) => {
    const res = await fetch(`${(process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api').replace(/\/api\/?$/, '')}/api/databases/${dbId}/redis/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('token')}` },
      body: JSON.stringify({ command, dbIndex }),
    });
    return res.json();
  }, [dbId, dbIndex]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      // Fetch based on type
      let rawData: any;
      if (redisKey.type === 'string') rawData = await cmd(['GET', redisKey.key]);
      else if (redisKey.type === 'hash') rawData = await cmd(['HGETALL', redisKey.key]);
      else if (redisKey.type === 'list') rawData = await cmd(['LRANGE', redisKey.key, '0', '-1']);
      else if (redisKey.type === 'set')  rawData = await cmd(['SMEMBERS', redisKey.key]);
      else if (redisKey.type === 'zset') rawData = await cmd(['ZRANGE', redisKey.key, '0', '-1', 'WITHSCORES']);
      else rawData = await cmd(['TYPE', redisKey.key]);

      setValue(rawData?.raw ?? rawData);
      if (redisKey.type === 'string') setEditValue(rawData?.raw ?? '');
    } catch { showToast.error('Error', 'Failed to load key value'); }
    setLoading(false);
  }, [cmd, redisKey]);

  useEffect(() => { load(); }, [load]);

  const handleDelete = async () => {
    setDeleting(true);
    await cmd(['DEL', redisKey.key]);
    showToast.success('Deleted', `Key "${redisKey.key}" removed`);
    onDeleted();
    setDeleting(false);
  };


  const handleSave = async () => {
    setSaving(true);
    await cmd(['SET', redisKey.key, editValue]);
    showToast.success('Saved', 'Value updated');
    load();
    setSaving(false);
  };

  const parseRedisLines = (raw: string) => raw.split('\n').map((l) => l.trim()).filter(Boolean);

  return (
    <div className="flex h-full flex-col overflow-auto">
      <div className="shrink-0 border-b border-border px-4 py-3 space-y-1.5">
        <div className="flex items-center gap-2 min-w-0">
          <span className={`shrink-0 rounded px-2 py-0.5 text-xs font-bold uppercase ${TYPE_COLORS[redisKey.type] || 'text-zinc-400 bg-zinc-500/10'}`}>
            {redisKey.type}
          </span>
          <span className="flex-1 truncate font-mono text-sm font-medium">{redisKey.key}</span>
        </div>
        <div className="flex items-center gap-1">
          {redisKey.ttl > 0 && (
            <span className="flex items-center gap-1 rounded bg-muted/50 px-1.5 py-0.5 text-xs text-muted-foreground">
              <Clock className="h-3 w-3" /> {redisKey.ttl}s TTL
            </span>
          )}
          <div className="flex-1" />
          <CopyBtn value={redisKey.key} />
          <button onClick={load} className="text-muted-foreground hover:text-foreground transition-colors p-1">
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
          <button onClick={() => setDeleteConfirmOpen(true)} disabled={deleting}
            className="text-muted-foreground hover:text-destructive transition-colors p-1">
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-auto p-4">
        {loading ? (
          <div className="space-y-2"><Skeleton className="h-8 w-full" /><Skeleton className="h-32 w-full" /></div>
        ) : (
          <>
            {redisKey.type === 'string' && (
              <div className="space-y-3">
                <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Value</p>
                <textarea value={editValue} onChange={(e) => setEditValue(e.target.value)}
                  className="h-40 w-full resize-y rounded-lg border border-border bg-muted/20 p-3 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-ring" />
                <Button size="sm" className="gap-1.5" onClick={handleSave} disabled={saving}>
                  {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save
                </Button>
              </div>
            )}

            {(redisKey.type === 'hash') && (
              <div className="space-y-2">
                <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-3">Fields</p>
                {(() => {
                  const lines = parseRedisLines(String(value || ''));
                  const pairs: [string, string][] = [];
                  for (let i = 0; i < lines.length - 1; i += 2) pairs.push([lines[i], lines[i + 1]]);
                  return (
                    <table className="w-full text-xs">
                      <thead><tr className="border-b border-border">
                        <th className="pb-2 text-left text-muted-foreground font-medium">Field</th>
                        <th className="pb-2 text-left text-muted-foreground font-medium">Value</th>
                        <th className="pb-2 w-8"></th>
                      </tr></thead>
                      <tbody>
                        {pairs.map(([field, val], i) => (
                          <tr key={i} className="border-b border-border/50 hover:bg-accent/30">
                            <td className="py-2 pr-4 font-mono font-medium">{field}</td>
                            <td className="py-2 font-mono text-muted-foreground">{val}</td>
                            <td className="py-2"><CopyBtn value={val} /></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  );
                })()}
              </div>
            )}

            {(redisKey.type === 'list' || redisKey.type === 'set') && (
              <div className="space-y-2">
                <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-3">
                  {redisKey.type === 'list' ? 'Items' : 'Members'}
                </p>
                {parseRedisLines(String(value || '')).map((item, i) => (
                  <div key={i} className="flex items-center gap-3 rounded-lg border border-border/50 px-3 py-2">
                    {redisKey.type === 'list' && <span className="text-[10px] text-muted-foreground/50 tabular-nums w-4">{i}</span>}
                    <span className="flex-1 font-mono text-sm">{item}</span>
                    <CopyBtn value={item} />
                  </div>
                ))}
              </div>
            )}

            {redisKey.type === 'zset' && (
              <div className="space-y-2">
                <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider mb-3">Members & Scores</p>
                {(() => {
                  const lines = parseRedisLines(String(value || ''));
                  const pairs: [string, string][] = [];
                  for (let i = 0; i < lines.length - 1; i += 2) pairs.push([lines[i], lines[i + 1]]);
                  return pairs.map(([member, score], i) => (
                    <div key={i} className="flex items-center gap-3 rounded-lg border border-border/50 px-3 py-2">
                      <span className="w-12 shrink-0 font-mono text-xs text-muted-foreground">{score}</span>
                      <span className="flex-1 font-mono text-sm">{member}</span>
                      <CopyBtn value={member} />
                    </div>
                  ));
                })()}
              </div>
            )}

            {!['string', 'hash', 'list', 'set', 'zset'].includes(redisKey.type) && (
              <pre className="whitespace-pre-wrap font-mono text-xs text-muted-foreground bg-muted/20 rounded-lg p-4">
                {String(value || '')}
              </pre>
            )}
          </>
        )}
      </div>

      <ConfirmModal
        open={deleteConfirmOpen}
        onOpenChange={setDeleteConfirmOpen}
        title="Delete key"
        description={<>Are you sure you want to delete <span className="font-mono text-xs font-medium text-foreground">{redisKey.key}</span>? This cannot be undone.</>}
        variant="danger"
        confirmText="Delete"
        loading={deleting}
        onConfirm={handleDelete}
      />
    </div>
  );
}

// ── MySQL New Table Modal ─────────────────────────────────────────────────────
function MysqlNewTableModal({ dbId, onClose, onCreated }: { dbId: string; onClose: () => void; onCreated: (name: string) => void }) {
  const [tableName, setTableName] = useState('');
  const [columns, setColumns] = useState([
    { name: 'id', type: 'INT', pk: true, notNull: true, autoInc: true },
  ]);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const addCol = () => setColumns((c) => [...c, { name: '', type: 'VARCHAR(255)', pk: false, notNull: false, autoInc: false }]);
  const removeCol = (i: number) => setColumns((c) => c.filter((_, idx) => idx !== i));
  const updateCol = (i: number, patch: Partial<typeof columns[0]>) =>
    setColumns((c) => c.map((col, idx) => idx === i ? { ...col, ...patch } : col));
  const setPk = (i: number) => setColumns((c) => c.map((col, idx) => ({ ...col, pk: idx === i, autoInc: idx === i ? col.autoInc : false })));

  const create = async () => {
    setError(null);
    const name = tableName.trim();
    if (!name) return setError('Table name is required');
    if (columns.some((c) => !c.name.trim())) return setError('All columns must have a name');
    const colDefs = columns.map((c) => {
      let def = `\`${c.name.trim()}\` ${c.type}`;
      if (c.autoInc) def += ' AUTO_INCREMENT';
      if (c.pk) def += ' PRIMARY KEY';
      else if (c.notNull) def += ' NOT NULL';
      return def;
    }).join(', ');
    const sql = `CREATE TABLE \`${name}\` (${colDefs})`;
    setCreating(true);
    try {
      await apiCall(`/databases/${dbId}/mysql/query`, {
        method: 'POST',
        body: JSON.stringify({ query: sql, force: true }),
      });
      onCreated(name);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setCreating(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
      <div className="max-h-[90dvh] w-[calc(100vw-2rem)] overflow-y-auto rounded-xl border border-border bg-background p-4 shadow-xl sm:w-[580px] sm:p-6">
        <h3 className="mb-4 text-sm font-semibold">Create Table</h3>
        <div className="mb-4">
          <label className="mb-1.5 block text-xs font-medium text-muted-foreground">Table name</label>
          <input
            value={tableName} onChange={(e) => setTableName(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && onClose()}
            placeholder="e.g. users"
            autoFocus
            className="w-full rounded-md border border-border bg-muted/30 px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-ring"
          />
        </div>
        <div className="mb-2 flex items-center justify-between">
          <label className="text-xs font-medium text-muted-foreground">Columns</label>
          <button onClick={addCol} className="flex items-center gap-1 text-[11px] text-primary hover:underline">
            <Plus className="h-3 w-3" /> Add column
          </button>
        </div>
        <div className="space-y-2 mb-4">
          {columns.map((col, i) => (
            <div key={i} className="flex items-center gap-2">
              <input
                value={col.name} onChange={(e) => updateCol(i, { name: e.target.value })}
                placeholder="column_name"
                className="flex-1 min-w-0 rounded-md border border-border bg-muted/30 px-2 py-1.5 font-mono text-xs outline-none focus:ring-1 focus:ring-ring"
              />
              <select
                value={col.type} onChange={(e) => updateCol(i, { type: e.target.value })}
                className="rounded-md border border-border bg-muted/30 px-2 py-1.5 text-xs outline-none focus:ring-1 focus:ring-ring"
              >
                {MYSQL_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
              <button title="Primary key" onClick={() => setPk(i)}
                className={cn('flex h-6 w-6 shrink-0 items-center justify-center rounded border text-[10px] font-bold transition-colors', col.pk ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground hover:border-primary/50')}>
                PK
              </button>
              <button title="Auto increment" onClick={() => updateCol(i, { autoInc: !col.autoInc })}
                className={cn('flex h-6 shrink-0 items-center justify-center rounded border px-1 text-[9px] font-bold transition-colors', col.autoInc ? 'border-sky-500/50 bg-sky-500/10 text-sky-500' : 'border-border text-muted-foreground hover:border-sky-500/50')}>
                AI
              </button>
              <button title="Not null" onClick={() => updateCol(i, { notNull: !col.notNull })}
                className={cn('flex h-6 w-6 shrink-0 items-center justify-center rounded border text-[9px] font-bold transition-colors', col.notNull ? 'border-amber-500/50 bg-amber-500/10 text-amber-500' : 'border-border text-muted-foreground hover:border-amber-500/50')}>
                NN
              </button>
              {columns.length > 1 && (
                <button onClick={() => removeCol(i)} className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-red-400">
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          ))}
        </div>
        {error && <p className="mb-3 text-xs text-red-400">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={create} disabled={creating}>
            {creating ? <Loader2 className="h-3 w-3 animate-spin" /> : 'Create'}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

// ── MySQL Table List ──────────────────────────────────────────────────────────
interface MysqlTable { TABLE_NAME: string; TABLE_ROWS: number | null; DATA_LENGTH: number | null }

function MysqlTableList({ dbId, selectedTable, onSelect }: {
  dbId: string; selectedTable: string | null; onSelect: (t: string | null) => void;
}) {
  const [tables, setTables] = useState<MysqlTable[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [newTableOpen, setNewTableOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiCall<{ tables: MysqlTable[] }>(`/databases/${dbId}/mysql/tables`);
      setTables(res.tables);
      // Re-select if nothing is selected, or the selected table vanished (e.g.
      // dropped from the Console tab) - otherwise the view keeps querying a gone
      // table and shows a raw SQL error instead of a clean empty state.
      const stillExists = selectedTable && res.tables.some((t) => t.TABLE_NAME === selectedTable);
      if (!stillExists) onSelect(res.tables[0]?.TABLE_NAME ?? null);
    } catch {}
    setLoading(false);
  }, [dbId, selectedTable, onSelect]);

  useEffect(() => { load(); }, [load]);

  const filtered = tables.filter((t) => t.TABLE_NAME.toLowerCase().includes(search.toLowerCase()));

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-11 items-center justify-between border-b border-border px-3">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Tables</span>
        <button onClick={() => setNewTableOpen(true)} title="New Table"
          className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>
      {newTableOpen && (
        <MysqlNewTableModal
          dbId={dbId}
          onClose={() => setNewTableOpen(false)}
          onCreated={(name) => { setNewTableOpen(false); load(); onSelect(name); }}
        />
      )}
      <div className="border-b border-border px-3 py-2">
        <div className="relative">
          <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search tables…"
            className="w-full rounded-md bg-muted/50 py-2 pl-8 pr-3 text-xs outline-none placeholder:text-muted-foreground/50" />
        </div>
      </div>
      <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
        {loading ? ([...Array(4)].map((_, i) => <div key={i} className="mb-1 h-8 animate-pulse rounded-md bg-muted/40" />)) :
         filtered.length === 0 ? (<p className="p-4 text-center text-xs text-muted-foreground">No tables found</p>) :
         filtered.map((t) => (
          <div key={t.TABLE_NAME} className={cn('group flex w-full items-center justify-between rounded-md px-3 py-1.5 transition-colors',
            selectedTable === t.TABLE_NAME ? 'bg-accent text-accent-foreground' : 'hover:bg-muted/50')}>
            <button onClick={() => onSelect(t.TABLE_NAME)} className="flex min-w-0 flex-1 items-center gap-2 text-left">
              <Table2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate text-xs font-medium">{t.TABLE_NAME}</span>
            </button>
            <div className="flex shrink-0 items-center gap-1">
              <span className="text-[10px] tabular-nums opacity-50">
                {Number(t.TABLE_ROWS || 0).toLocaleString()}
              </span>
              <button onClick={(e) => { e.stopPropagation(); setDeleteTarget(t.TABLE_NAME); }} title="Drop table"
                className="flex h-4 w-4 items-center justify-center rounded opacity-0 transition-opacity group-hover:opacity-100 text-red-400/60 hover:text-red-400">
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
          </div>
        ))}
      </div>

      <ConfirmModal
        open={!!deleteTarget}
        onOpenChange={(v) => { if (!v) setDeleteTarget(null); }}
        onConfirm={async () => {
          if (!deleteTarget) return;
          setDeleting(true);
          try {
            await apiCall(`/databases/${dbId}/mysql/query`, {
              method: 'POST',
              body: JSON.stringify({ query: `DROP TABLE \`${deleteTarget}\``, force: true }),
            });
            const remaining = tables.filter((t) => t.TABLE_NAME !== deleteTarget);
            setTables(remaining);
            if (selectedTable === deleteTarget) onSelect(remaining.length > 0 ? remaining[0].TABLE_NAME : null);
          } catch {}
          setDeleteTarget(null);
          setDeleting(false);
        }}
        title="Drop table?"
        description={`This will permanently drop the table "${deleteTarget}" and all its data. This cannot be undone.`}
        confirmText={deleting ? 'Dropping…' : 'Drop table'}
        variant="danger"
      />
    </div>
  );
}

// ── MySQL Table View ──────────────────────────────────────────────────────────
interface MysqlColumn { COLUMN_NAME: string; DATA_TYPE: string; COLUMN_TYPE: string; IS_NULLABLE: string; COLUMN_DEFAULT: string | null; COLUMN_KEY: string; EXTRA: string }

function parseEnumValues(columnType: string): string[] {
  const m = columnType?.match(/^enum\((.+)\)$/i);
  if (!m) return [];
  return m[1].split(',').map((v) => v.trim().replace(/^'|'$/g, ''));
}

const MYSQL_NUMERIC = ['int', 'tinyint', 'smallint', 'mediumint', 'bigint', 'float', 'double', 'decimal', 'numeric'];

function MysqlTableView({ dbId, tableName }: { dbId: string; tableName: string }) {
  const [columns, setColumns] = useState<MysqlColumn[]>([]);
  const [rows, setRows] = useState<Record<string, any>[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const [loading, setLoading] = useState(false);
  const [queryError, setQueryError] = useState<string | null>(null);
  const [sortCol, setSortCol] = useState('');
  const [sortDir, setSortDir] = useState<'ASC' | 'DESC'>('ASC');

  // Inline row editing
  const [editingRow, setEditingRow] = useState<number | null>(null);
  const [editValues, setEditValues] = useState<Record<string, string>>({});
  const [savingRow, setSavingRow] = useState<number | null>(null);

  // Delete confirm
  const [deleteConfirmRow, setDeleteConfirmRow] = useState<{ index: number; row: Record<string, any> } | null>(null);
  const [deletingRow, setDeletingRow] = useState<number | null>(null);

  // Add record
  const [addOpen, setAddOpen] = useState(false);
  const [addValues, setAddValues] = useState<Record<string, string>>({});
  const [addLoading, setAddLoading] = useState(false);
  const [addSuccess, setAddSuccess] = useState(false);

  const [lastDurationMs, setLastDurationMs] = useState<number | null>(null);

  // Filters
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filters, setFilters] = useState<{ col: string; op: string; val: string }[]>([]);

  // Column visibility
  const [colsOpen, setColsOpen] = useState(false);
  const [hiddenCols, setHiddenCols] = useState<Set<string>>(new Set());

  const primaryKey = columns.find((c) => c.COLUMN_KEY === 'PRI')?.COLUMN_NAME ?? null;
  const allCols = columns.length > 0 ? columns.map((c) => c.COLUMN_NAME) : (rows[0] ? Object.keys(rows[0]) : []);
  const displayCols = allCols.filter((c) => !hiddenCols.has(c));

  const filterOps = [
    { value: '=',           label: 'equals' },
    { value: '!=',          label: 'not equals' },
    { value: '<',           label: 'less than' },
    { value: '>',           label: 'greater than' },
    { value: '<=',          label: 'less than or equal' },
    { value: '>=',          label: 'greater than or equal' },
    { value: 'LIKE',        label: 'contains' },
    { value: 'IS NULL',     label: 'is empty' },
    { value: 'IS NOT NULL', label: 'is not empty' },
  ];

  const isAutoCol = (col: MysqlColumn) => col.EXTRA?.includes('auto_increment') || col.EXTRA?.includes('DEFAULT_GENERATED');

  const colIsNumeric = (name: string) =>
    MYSQL_NUMERIC.includes(columns.find((c) => c.COLUMN_NAME === name)?.DATA_TYPE?.toLowerCase() ?? '');

  const normalizeMysqlValue = (val: string, dataType: string) => {
    const dt = dataType.toLowerCase();
    if (!val) return val;
    if (dt === 'date') return val.split('T')[0];
    if (dt === 'datetime' || dt === 'timestamp')
      return val.replace('T', ' ').replace(/\.\d+Z?$/, '').replace(/Z$/, '');
    return val;
  };

  const colDataType = (name: string) => columns.find((c) => c.COLUMN_NAME === name)?.DATA_TYPE ?? '';

  const buildFilterClause = (f: { col: string; op: string; val: string }[]) => {
    const active = f.filter((x) => x.col && (x.op === 'IS NULL' || x.op === 'IS NOT NULL' || x.val));
    if (!active.length) return '';
    return 'WHERE ' + active.map((x) => {
      if (x.op === 'IS NULL' || x.op === 'IS NOT NULL') return `\`${x.col}\` ${x.op}`;
      if (x.op === 'LIKE') return `\`${x.col}\` LIKE '%${x.val.replace(/'/g, "\\'")}%'`;
      return colIsNumeric(x.col)
        ? `\`${x.col}\` ${x.op} ${x.val}`
        : `\`${x.col}\` ${x.op} '${x.val.replace(/'/g, "\\'")}'`;
    }).join(' AND ');
  };

  const rowWhere = (row: Record<string, any>) => {
    if (!primaryKey) return null;
    return colIsNumeric(primaryKey)
      ? `\`${primaryKey}\` = ${row[primaryKey]}`
      : `\`${primaryKey}\` = '${String(row[primaryKey]).replace(/'/g, "\\'")}'`;
  };

  const doFetch = async (p: number, size: number, col: string, dir: 'ASC' | 'DESC', where: string) => {
    setLoading(true); setQueryError(null);
    try {
      const order = col ? ` ORDER BY \`${col}\` ${dir}` : '';
      const [dataRes, countRes] = await Promise.all([
        apiCall<{ rows: any[]; durationMs?: number }>(`/databases/${dbId}/mysql/query`, {
          method: 'POST', body: JSON.stringify({ query: `SELECT * FROM \`${tableName}\` ${where}${order} LIMIT ${size} OFFSET ${p * size}` }),
        }),
        apiCall<{ rows: any[] }>(`/databases/${dbId}/mysql/query`, {
          method: 'POST', body: JSON.stringify({ query: `SELECT COUNT(*) as cnt FROM \`${tableName}\` ${where}` }),
        }),
      ]);
      setRows(dataRes.rows);
      setTotal(Number(countRes.rows[0]?.cnt || 0));
      if (dataRes.durationMs != null) setLastDurationMs(dataRes.durationMs);
    } catch (err: any) { setQueryError(err.message || 'Query failed'); }
    finally { setLoading(false); }
  };

  useEffect(() => {
    apiCall<{ columns: MysqlColumn[] }>(`/databases/${dbId}/mysql/schema/${tableName}`)
      .then((r) => setColumns(r.columns)).catch(() => {});
    setPage(0); setFilters([]); setSortCol(''); setHiddenCols(new Set());
    setQueryError(null); setEditingRow(null); setEditValues({}); setDeleteConfirmRow(null);
    doFetch(0, pageSize, '', 'ASC', '');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dbId, tableName]);

  const handleSort = (col: string) => {
    const newDir = sortCol === col && sortDir === 'ASC' ? 'DESC' : 'ASC';
    setSortCol(col); setSortDir(newDir); setPage(0);
    doFetch(0, pageSize, col, newDir, buildFilterClause(filters));
  };

  const handlePageChange = (newPage: number) => {
    setPage(newPage);
    doFetch(newPage, pageSize, sortCol, sortDir, buildFilterClause(filters));
  };

  const handlePageSize = (size: number) => {
    setPageSize(size); setPage(0);
    doFetch(0, size, sortCol, sortDir, buildFilterClause(filters));
  };

  const downloadCSV = () => {
    if (!rows.length || !allCols.length) return;
    const escape = (v: unknown) => {
      if (v === null || v === undefined) return '';
      const s = String(v);
      return s.includes(',') || s.includes('\n') || s.includes('"') ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const csv = [allCols.join(','), ...rows.map((row) => allCols.map((c) => escape(row[c])).join(','))].join('\n');
    const a = Object.assign(document.createElement('a'), {
      href: URL.createObjectURL(new Blob([csv], { type: 'text/csv' })),
      download: `${tableName}.csv`,
    });
    a.click(); URL.revokeObjectURL(a.href);
  };

  const cancelEdit = () => { setEditingRow(null); setEditValues({}); };

  const saveEdit = async (rowIndex: number, row: Record<string, any>) => {
    const where = rowWhere(row);
    if (!where) return;
    const setClauses = Object.entries(editValues)
      .filter(([k]) => k !== primaryKey)
      .map(([k, v]) => {
        if (v === '') return `\`${k}\` = NULL`;
        const normalized = normalizeMysqlValue(v, colDataType(k));
        return colIsNumeric(k) ? `\`${k}\` = ${normalized}` : `\`${k}\` = '${normalized.replace(/'/g, "\\'")}'`;
      })
      .join(', ');
    if (!setClauses) return;

    const optimisticRow = { ...row, ...editValues };
    setRows((prev) => prev.map((r, i) => i === rowIndex ? optimisticRow : r));
    cancelEdit(); setSavingRow(rowIndex);
    try {
      await apiCall(`/databases/${dbId}/mysql/query`, {
        method: 'POST',
        body: JSON.stringify({ query: `UPDATE \`${tableName}\` SET ${setClauses} WHERE ${where}`, force: true }),
      });
    } catch (err: any) {
      setRows((prev) => prev.map((r, i) => i === rowIndex ? row : r));
      setQueryError(err.message || 'Update failed');
    }
    setSavingRow(null);
  };

  const deleteRow = async (rowIndex: number, row: Record<string, any>) => {
    const where = rowWhere(row);
    if (!where) return;
    setDeletingRow(rowIndex); setDeleteConfirmRow(null);
    setRows((prev) => prev.filter((_, i) => i !== rowIndex));
    setTotal((prev) => Math.max(0, prev - 1));
    try {
      await apiCall(`/databases/${dbId}/mysql/query`, {
        method: 'POST',
        body: JSON.stringify({ query: `DELETE FROM \`${tableName}\` WHERE ${where} LIMIT 1`, force: true }),
      });
    } catch (err: any) {
      doFetch(page, pageSize, sortCol, sortDir, buildFilterClause(filters));
      setQueryError(err.message || 'Delete failed');
    }
    setDeletingRow(null);
  };

  const handleAddRecord = async () => {
    const insertableCols = columns.filter((c) => !isAutoCol(c));
    const cols = insertableCols.filter((c) => addValues[c.COLUMN_NAME] !== undefined && addValues[c.COLUMN_NAME] !== '');
    if (!cols.length) return;
    const colNames = cols.map((c) => `\`${c.COLUMN_NAME}\``).join(', ');
    const vals = cols.map((c) => {
      const v = normalizeMysqlValue(addValues[c.COLUMN_NAME], c.DATA_TYPE ?? '');
      return MYSQL_NUMERIC.includes(c.DATA_TYPE?.toLowerCase()) ? v : `'${v.replace(/'/g, "\\'")}'`;
    }).join(', ');
    setAddLoading(true);
    try {
      await apiCall(`/databases/${dbId}/mysql/query`, {
        method: 'POST',
        body: JSON.stringify({ query: `INSERT INTO \`${tableName}\` (${colNames}) VALUES (${vals})`, force: true }),
      });
      doFetch(0, pageSize, sortCol, sortDir, buildFilterClause(filters));
      setAddSuccess(true); setAddValues({});
      setTimeout(() => { setAddSuccess(false); setAddOpen(false); }, 800);
    } catch (err: any) { setQueryError(err.message || 'Insert failed'); }
    setAddLoading(false);
  };

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (editingRow !== null) cancelEdit();
        if (deleteConfirmRow !== null) setDeleteConfirmRow(null);
      }
      if (e.key === 'Enter' && deleteConfirmRow !== null && deletingRow === null) {
        deleteRow(deleteConfirmRow.index, deleteConfirmRow.row);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingRow, deleteConfirmRow, deletingRow]);

  const totalPages = Math.ceil(total / pageSize);
  const activeFilters = filters.filter((f) => f.col && (f.op === 'IS NULL' || f.op === 'IS NOT NULL' || f.val));

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between border-b border-border px-5 py-3">
        <div>
          <h2 className="font-semibold text-foreground">{tableName}</h2>
          <p className="text-[11px] uppercase tracking-widest text-muted-foreground">
            {loading ? 'Loading…' : `${total.toLocaleString()} rows`}
          </p>
        </div>
        <Button size="sm" variant="ghost" className="h-7 gap-1.5 px-2 text-xs text-muted-foreground"
          onClick={() => doFetch(page, pageSize, sortCol, sortDir, buildFilterClause(filters))} disabled={loading}>
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
        </Button>
      </div>

      {/* Action bar */}
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2">
        <Popover open={filtersOpen} onOpenChange={(v) => { setFiltersOpen(v); if (v && filters.length === 0) setFilters([{ col: '', op: '=', val: '' }]); }}>
          <PopoverTrigger asChild>
            <Button size="sm" variant={activeFilters.length > 0 ? 'default' : 'outline'} className="h-7 gap-1.5 px-3 text-xs">
              <SlidersHorizontal className="h-3.5 w-3.5" />
              Filters
              {activeFilters.length > 0 && <span className="rounded-full bg-white/20 px-1.5 text-[10px]">{activeFilters.length}</span>}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-[calc(100vw-2rem)] p-0 shadow-xl sm:w-[480px]" sideOffset={6}>
            <div className="flex items-center justify-between border-b border-border px-4 py-3">
              <p className="text-sm font-medium">Filter rows</p>
              {filters.length > 0 && (
                <button onClick={() => { setFilters([]); doFetch(0, pageSize, sortCol, sortDir, ''); setPage(0); setFiltersOpen(false); }}
                  className="text-xs text-muted-foreground hover:text-destructive transition-colors">Clear all</button>
              )}
            </div>
            <div className="space-y-1 px-4 py-3">
              {filters.length === 0 && <p className="py-2 text-center text-xs text-muted-foreground">No filters yet</p>}
              {filters.map((f, i) => (
                <div key={i}>
                  {i > 0 && (
                    <div className="flex items-center gap-2 py-1.5">
                      <div className="h-px flex-1 bg-border/50" />
                      <span className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground/60">and</span>
                      <div className="h-px flex-1 bg-border/50" />
                    </div>
                  )}
                  <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2">
                    <Select value={f.col} onValueChange={(v) => setFilters((prev) => prev.map((x, j) => j === i ? { ...x, col: v } : x))}>
                      <SelectTrigger className="h-7 w-36 border-0 bg-transparent px-0 text-xs font-medium shadow-none focus:ring-0">
                        <SelectValue placeholder="Column…" />
                      </SelectTrigger>
                      <SelectContent>
                        {columns.map((c) => <SelectItem key={c.COLUMN_NAME} value={c.COLUMN_NAME} className="text-xs">{c.COLUMN_NAME}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    <div className="h-4 w-px bg-border" />
                    <Select value={f.op} onValueChange={(v) => setFilters((prev) => prev.map((x, j) => j === i ? { ...x, op: v } : x))}>
                      <SelectTrigger className="h-7 w-36 border-0 bg-transparent px-0 text-xs shadow-none focus:ring-0">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {filterOps.map((op) => <SelectItem key={op.value} value={op.value} className="text-xs">{op.label}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    {f.op !== 'IS NULL' && f.op !== 'IS NOT NULL' && (
                      <>
                        <div className="h-4 w-px bg-border" />
                        <input value={f.val}
                          onChange={(e) => setFilters((prev) => prev.map((x, j) => j === i ? { ...x, val: e.target.value } : x))}
                          onKeyDown={(e) => { if (e.key === 'Enter') { const cur = filters.map((x, j) => j === i ? { ...x, val: (e.target as HTMLInputElement).value } : x); setPage(0); doFetch(0, pageSize, sortCol, sortDir, buildFilterClause(cur)); setFiltersOpen(false); } }}
                          placeholder="Value…"
                          className="min-w-0 flex-1 bg-transparent text-xs placeholder:text-muted-foreground/50 focus:outline-none"
                        />
                      </>
                    )}
                    <button onClick={() => setFilters((prev) => prev.filter((_, j) => j !== i))}
                      className="ml-auto shrink-0 text-muted-foreground/50 hover:text-destructive transition-colors">
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
            <div className="flex items-center justify-between border-t border-border px-4 py-3">
              <button onClick={() => setFilters((prev) => [...prev, { col: '', op: '=', val: '' }])}
                className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors">
                <Plus className="h-3.5 w-3.5" /> Add filter
              </button>
              <Button size="sm" className="h-7 px-4 text-xs"
                disabled={!filters.some((f) => f.col && (f.op === 'IS NULL' || f.op === 'IS NOT NULL' || f.val))}
                onClick={() => { setPage(0); doFetch(0, pageSize, sortCol, sortDir, buildFilterClause(filters)); setFiltersOpen(false); }}>
                Apply
              </Button>
            </div>
          </PopoverContent>
        </Popover>

        {/* Active filter pills */}
        {activeFilters.map((f, i) => (
          <span key={i} className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-primary/30 bg-primary/5 px-2.5 py-0.5 text-[11px] text-foreground">
            <span className="font-medium">{f.col}</span>
            <span className="text-muted-foreground">{f.op}</span>
            {f.op !== 'IS NULL' && f.op !== 'IS NOT NULL' && <span className="max-w-[80px] truncate font-mono opacity-80">{f.val}</span>}
            <button onClick={() => { const next = filters.filter((_, j) => j !== i); setFilters(next); doFetch(page, pageSize, sortCol, sortDir, buildFilterClause(next)); }}
              className="ml-0.5 text-muted-foreground hover:text-destructive transition-colors">
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}

        <Button size="sm" variant={colsOpen ? 'default' : 'outline'} className="h-7 gap-1.5 px-3 text-xs" onClick={() => setColsOpen((v) => !v)}>
          <Columns3 className="h-3.5 w-3.5" /> Columns
          {hiddenCols.size > 0 && <span className="ml-0.5 rounded-full bg-white/20 px-1.5 text-[10px]">{hiddenCols.size} hidden</span>}
        </Button>

        <div className="ml-auto flex items-center gap-2">
          <select value={pageSize} onChange={(e) => handlePageSize(Number(e.target.value))}
            className="h-7 rounded-md border border-border bg-background px-2 text-xs focus:outline-none focus:ring-1 focus:ring-ring">
            {[25, 50, 100, 200].map((s) => <option key={s} value={s}>{s} rows</option>)}
          </select>
          {rows.length > 0 && (
            <Button size="sm" variant="outline" className="h-7 gap-1.5 px-3 text-xs" onClick={downloadCSV}>
              <Download className="h-3.5 w-3.5" /> Export CSV
            </Button>
          )}
          <Button size="sm" className="h-7 gap-1.5 px-3 text-xs" onClick={() => { setAddValues({}); setAddOpen(true); }}>
            <Plus className="h-3.5 w-3.5" /> Add record
          </Button>
        </div>
      </div>

      {/* Column visibility panel */}
      {colsOpen && allCols.length > 0 && (
        <div className="shrink-0 border-b border-border bg-muted/20 px-4 py-3">
          <div className="flex flex-wrap gap-2">
            {allCols.map((col) => {
              const hidden = hiddenCols.has(col);
              return (
                <button key={col} onClick={() => setHiddenCols((prev) => { const next = new Set(prev); hidden ? next.delete(col) : next.add(col); return next; })}
                  className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition-colors ${hidden ? 'border-border bg-muted/20 text-muted-foreground/50' : 'border-primary/30 bg-primary/5 text-foreground'}`}>
                  {hidden ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                  {col}
                </button>
              );
            })}
            {hiddenCols.size > 0 && (
              <button onClick={() => setHiddenCols(new Set())} className="rounded-lg border border-border px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground">
                Show all
              </button>
            )}
          </div>
        </div>
      )}

      {/* Query error */}
      {queryError && (
        <div className="shrink-0 flex items-start gap-3 border-b border-red-200 dark:border-red-900/50 bg-red-50 dark:bg-red-950/20 px-4 py-3">
          <AlertTriangle className="h-4 w-4 shrink-0 text-red-500 mt-0.5" />
          <div className="flex-1 min-w-0">
            <p className="text-xs font-semibold text-red-600 dark:text-red-400 mb-0.5">Query error</p>
            <p className="font-mono text-xs text-red-700 dark:text-red-300 break-words whitespace-pre-wrap">{queryError}</p>
          </div>
          <button onClick={() => setQueryError(null)} className="shrink-0 text-red-400 hover:text-red-600 transition-colors">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Table */}
      <div className="flex-1 overflow-auto">
        {loading ? (
          <div className="p-4 space-y-2">{[...Array(8)].map((_, i) => <Skeleton key={i} className="h-8 w-full" />)}</div>
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <Table2 className="mb-3 h-8 w-8 text-muted-foreground/30" />
            <p className="text-sm text-muted-foreground">No rows in this table</p>
          </div>
        ) : (
          <table className="w-full text-xs border-collapse">
            <thead className="sticky top-0 z-10 bg-muted">
              <tr>
                {displayCols.map((col) => {
                  const meta = columns.find((c) => c.COLUMN_NAME === col);
                  return (
                    <th key={col} onClick={() => handleSort(col)}
                      className="cursor-pointer border-b border-r border-border px-3 py-2 text-left font-semibold text-muted-foreground hover:bg-accent transition-colors whitespace-nowrap select-none">
                      <div className="flex items-center gap-1.5">
                        <span>{col}</span>
                        {meta && <span className="text-[10px] font-normal opacity-50">{meta.DATA_TYPE}</span>}
                        {meta?.IS_NULLABLE === 'YES' && <span className="text-[10px] font-normal text-muted-foreground/50">?</span>}
                        {sortCol === col && (sortDir === 'ASC' ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />)}
                      </div>
                    </th>
                  );
                })}
                <th className="border-b border-border px-3 py-2 text-left font-semibold text-muted-foreground whitespace-nowrap w-20">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => {
                const isEditing = editingRow === i;
                return (
                  <tr key={i} className={`group border-b border-border/50 transition-colors ${
                    savingRow === i ? 'animate-pulse bg-primary/5' : isEditing ? 'bg-accent/60' : 'hover:bg-accent/40'
                  }`}>
                    {displayCols.map((col) => {
                      const colMeta = columns.find((c) => c.COLUMN_NAME === col);
                      const enumVals = isEditing && colMeta?.DATA_TYPE === 'enum' ? parseEnumValues(colMeta.COLUMN_TYPE) : [];
                      const cellClass = "w-full min-w-[80px] rounded border border-border bg-background px-1.5 py-0.5 text-xs font-mono focus:outline-none focus:ring-1 focus:ring-ring";
                      return (
                        <td key={col} className="border-r border-border/30 px-3 py-1.5 font-mono">
                          {isEditing && col !== primaryKey ? (
                            enumVals.length > 0 ? (
                              <select value={editValues[col] ?? ''}
                                onChange={(e) => setEditValues((p) => ({ ...p, [col]: e.target.value }))}
                                className={cellClass}>
                                {colMeta?.IS_NULLABLE === 'YES' && <option value="">NULL</option>}
                                {enumVals.map((v) => <option key={v} value={v}>{v}</option>)}
                              </select>
                            ) : (
                              <input value={editValues[col] ?? ''}
                                onChange={(e) => setEditValues((p) => ({ ...p, [col]: e.target.value }))}
                                onKeyDown={(e) => { if (e.key === 'Enter' && savingRow === null) saveEdit(i, row); if (e.key === 'Escape') cancelEdit(); }}
                                className={cellClass}
                              />
                            )
                          ) : row[col] === null || row[col] === undefined ? (
                            <span className="italic text-muted-foreground/50">null</span>
                          ) : (
                            <span className="flex items-center gap-1">
                              <span className="max-w-[300px] truncate">{String(row[col])}</span>
                              {!isEditing && <CopyBtn value={String(row[col])} />}
                            </span>
                          )}
                        </td>
                      );
                    })}
                    <td className="w-28 border-r-0 px-2 py-1.5">
                      {isEditing ? (
                        <div className="flex items-center gap-1">
                          <button onClick={() => saveEdit(i, row)} disabled={savingRow === i}
                            className="flex items-center gap-1 rounded bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-500 hover:bg-emerald-500/20 transition-colors disabled:opacity-50">
                            {savingRow === i ? <Loader2 className="h-2.5 w-2.5 animate-spin" /> : null} Save
                          </button>
                          <button onClick={cancelEdit}
                            className="rounded bg-muted px-2 py-0.5 text-[10px] font-semibold text-muted-foreground hover:bg-muted/80 transition-colors">
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1">
                          {primaryKey && (
                            <button onClick={() => { setEditingRow(i); setEditValues(Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v === null ? '' : String(v)]))); }}
                              title="Edit row" className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors">
                              <Edit3 className="h-3 w-3" />
                            </button>
                          )}
                          {primaryKey && (
                            <button onClick={() => setDeleteConfirmRow({ index: i, row })} title="Delete row"
                              className="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition-colors">
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Pagination */}
      {total > 0 && (
        <div className="shrink-0 flex items-center justify-between border-t border-border px-4 py-2 text-xs text-muted-foreground">
          <span>{total.toLocaleString()} rows{lastDurationMs != null ? ` · ${lastDurationMs}ms` : ''}</span>
          <div className="flex items-center gap-1">
            <Button size="sm" variant="ghost" className="h-6 w-6 p-0 rounded" disabled={page === 0} onClick={() => handlePageChange(page - 1)}>
              <ChevronLeft className="h-3 w-3" />
            </Button>
            <span className="px-2">Page {page + 1} of {Math.max(1, totalPages)}</span>
            <Button size="sm" variant="ghost" className="h-6 w-6 p-0 rounded" disabled={page >= totalPages - 1} onClick={() => handlePageChange(page + 1)}>
              <ChevronRight className="h-3 w-3" />
            </Button>
          </div>
        </div>
      )}

      {/* Add Record Sheet */}
      <Sheet open={addOpen} onOpenChange={setAddOpen}>
        <SheetContent side="right" className="flex w-full flex-col sm:max-w-md">
          <SheetHeader className="border-b border-border pb-4">
            <div>
              <SheetTitle className="text-base font-bold tracking-tight">Add Record</SheetTitle>
              <p className="text-xs text-muted-foreground font-mono">{tableName}</p>
            </div>
          </SheetHeader>
          <div className="flex-1 overflow-y-auto py-4">
            <div className="grid gap-4">
              {columns.filter((c) => !isAutoCol(c)).map((col) => (
                <div key={col.COLUMN_NAME} className="space-y-1.5">
                  <Label className="flex items-center gap-1.5 text-xs">
                    {col.COLUMN_NAME}
                    <span className="font-mono text-[10px] text-muted-foreground/60">{col.DATA_TYPE}</span>
                    {col.IS_NULLABLE === 'YES' && <span className="text-[10px] text-muted-foreground/40">optional</span>}
                  </Label>
                  {col.DATA_TYPE === 'enum' ? (
                    <select
                      value={addValues[col.COLUMN_NAME] ?? ''}
                      onChange={(e) => setAddValues((p) => ({ ...p, [col.COLUMN_NAME]: e.target.value }))}
                      className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus:outline-none focus:ring-1 focus:ring-ring">
                      <option value="">{col.IS_NULLABLE === 'YES' ? 'NULL (optional)' : 'Select…'}</option>
                      {parseEnumValues(col.COLUMN_TYPE).map((v) => <option key={v} value={v}>{v}</option>)}
                    </select>
                  ) : (
                    <Input
                      placeholder={col.COLUMN_DEFAULT ? `default: ${col.COLUMN_DEFAULT}` : col.IS_NULLABLE === 'YES' ? 'null' : ''}
                      value={addValues[col.COLUMN_NAME] ?? ''}
                      onChange={(e) => setAddValues((p) => ({ ...p, [col.COLUMN_NAME]: e.target.value }))}
                      type={MYSQL_NUMERIC.includes(col.DATA_TYPE?.toLowerCase()) ? 'number' : 'text'}
                      className="text-sm"
                    />
                  )}
                </div>
              ))}
            </div>
          </div>
          <SheetFooter className="border-t border-border pt-4">
            <Button className={`w-full font-bold transition-colors ${addSuccess ? 'bg-emerald-600 hover:bg-emerald-600' : 'bg-primary hover:bg-primary/90'}`}
              onClick={handleAddRecord} disabled={addLoading || addSuccess}>
              {addLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {addSuccess ? <><Check className="mr-2 h-4 w-4" /> Record added</> : 'Insert Record'}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      <ConfirmModal
        open={!!deleteConfirmRow}
        onOpenChange={(v) => { if (!v) setDeleteConfirmRow(null); }}
        onConfirm={() => { if (deleteConfirmRow) deleteRow(deleteConfirmRow.index, deleteConfirmRow.row); }}
        title="Delete row?"
        description={primaryKey && deleteConfirmRow
          ? `Permanently delete the row where ${primaryKey} = ${String(deleteConfirmRow.row[primaryKey])}. This cannot be undone.`
          : 'Permanently delete this row. This cannot be undone.'}
        confirmText={deletingRow !== null ? 'Deleting…' : 'Delete'}
        variant="danger"
      />
    </div>
  );
}

// ── ClickHouse ────────────────────────────────────────────────────────────────

interface ClickHouseTable {
  name: string;
  database: string;
  total_rows: string | number;
  data_compressed_bytes: string | number;
}

interface ClickHouseColumn {
  name: string;
  type: string;
  default_type: string;
  default_expression: string;
  comment: string;
}

interface ClickHouseTableRef {
  database: string;
  table: string;
}

function formatCHBytes(bytes: string | number): string {
  const n = Number(bytes) || 0;
  if (n === 0) return '0 B';
  const k = 1024;
  const s = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(n) / Math.log(k)), s.length - 1);
  return parseFloat((n / Math.pow(k, i)).toFixed(1)) + ' ' + s[i];
}

const CH_TYPES = [
  'String', 'UInt8', 'UInt16', 'UInt32', 'UInt64', 'Int8', 'Int16', 'Int32', 'Int64',
  'Float32', 'Float64', 'Bool', 'Date', 'DateTime', 'DateTime64(3)', 'UUID', 'Array(String)',
];

// ── ClickHouse: New Table modal ────────────────────────────────────────────────
function ClickHouseNewTableModal({ dbId, defaultDatabase, onClose, onCreated }: {
  dbId: string; defaultDatabase: string; onClose: () => void; onCreated: (database: string, name: string) => void;
}) {
  const [databases, setDatabases] = useState<string[]>([defaultDatabase]);
  const [database, setDatabase] = useState(defaultDatabase);
  const [tableName, setTableName] = useState('');
  const [engine, setEngine] = useState('MergeTree');
  const [orderBy, setOrderBy] = useState('');
  const [columns, setColumns] = useState([{ name: 'id', type: 'UInt64', nullable: false }]);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    apiCall<{ databases: { name: string }[] }>(`/databases/${dbId}/clickhouse/databases`)
      .then(({ databases: rows }) => {
        const names = rows.map((r) => r.name).filter((n) => !['system', 'information_schema', 'INFORMATION_SCHEMA'].includes(n));
        if (names.length > 0) setDatabases(names);
      })
      .catch(() => {});
  }, [dbId]);

  const addCol = () => setColumns((c) => [...c, { name: '', type: 'String', nullable: false }]);
  const removeCol = (i: number) => setColumns((c) => c.filter((_, idx) => idx !== i));
  const updateCol = (i: number, patch: Partial<typeof columns[0]>) =>
    setColumns((c) => c.map((col, idx) => idx === i ? { ...col, ...patch } : col));

  const needsOrderBy = /MergeTree/i.test(engine);

  const create = async () => {
    setError(null);
    const name = tableName.trim();
    if (!name) return setError('Table name is required');
    if (columns.some((c) => !c.name.trim())) return setError('All columns must have a name');

    const colDefs = columns.map((c) => {
      const type = c.nullable ? `Nullable(${c.type})` : c.type;
      return `\`${c.name.trim()}\` ${type}`;
    }).join(', ');

    let sql = `CREATE TABLE \`${database}\`.\`${name}\` (${colDefs}) ENGINE = ${engine}`;
    if (needsOrderBy) {
      const cols = (orderBy.trim() || columns[0].name.trim())
        .split(',').map((s) => `\`${s.trim()}\``).join(', ');
      sql += ` ORDER BY (${cols})`;
    }

    setCreating(true);
    try {
      await apiCall(`/databases/${dbId}/clickhouse/query`, {
        method: 'POST',
        body: JSON.stringify({ query: sql, database }),
      });
      onCreated(database, name);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setCreating(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
      <div className="max-h-[90dvh] w-[calc(100vw-2rem)] overflow-y-auto rounded-xl border border-border bg-background p-4 shadow-xl sm:w-[580px] sm:p-6">
        <h3 className="mb-4 text-sm font-semibold">Create Table</h3>

        <div className="mb-4 grid grid-cols-2 gap-3">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-muted-foreground">Database</label>
            <select value={database} onChange={(e) => setDatabase(e.target.value)}
              className="w-full rounded-md border border-border bg-muted/30 px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-ring">
              {databases.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          </div>
          <div>
            <label className="mb-1.5 block text-xs font-medium text-muted-foreground">Table name</label>
            <input
              value={tableName} onChange={(e) => setTableName(e.target.value)}
              onKeyDown={(e) => e.key === 'Escape' && onClose()}
              placeholder="e.g. events"
              autoFocus
              className="w-full rounded-md border border-border bg-muted/30 px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-ring"
            />
          </div>
        </div>

        <div className="mb-4">
          <label className="mb-1.5 block text-xs font-medium text-muted-foreground">Engine</label>
          <select value={engine} onChange={(e) => setEngine(e.target.value)}
            className="w-full rounded-md border border-border bg-muted/30 px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-ring">
            <option value="MergeTree">MergeTree</option>
            <option value="ReplacingMergeTree">ReplacingMergeTree</option>
            <option value="SummingMergeTree">SummingMergeTree</option>
            <option value="AggregatingMergeTree">AggregatingMergeTree</option>
            <option value="Log">Log</option>
            <option value="TinyLog">TinyLog</option>
            <option value="Memory">Memory</option>
          </select>
        </div>

        <div className="mb-2 flex items-center justify-between">
          <label className="text-xs font-medium text-muted-foreground">Columns</label>
          <button onClick={addCol} className="flex items-center gap-1 text-[11px] text-primary hover:underline">
            <Plus className="h-3 w-3" /> Add column
          </button>
        </div>
        <div className="space-y-2 mb-4">
          {columns.map((col, i) => (
            <div key={i} className="flex items-center gap-2">
              <input
                value={col.name} onChange={(e) => updateCol(i, { name: e.target.value })}
                placeholder="column_name"
                className="flex-1 min-w-0 rounded-md border border-border bg-muted/30 px-2 py-1.5 font-mono text-xs outline-none focus:ring-1 focus:ring-ring"
              />
              <select
                value={col.type} onChange={(e) => updateCol(i, { type: e.target.value })}
                className="rounded-md border border-border bg-muted/30 px-2 py-1.5 text-xs outline-none focus:ring-1 focus:ring-ring"
              >
                {CH_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
              <button title="Nullable" onClick={() => updateCol(i, { nullable: !col.nullable })}
                className={cn('flex h-6 shrink-0 items-center justify-center rounded border px-1 text-[9px] font-bold transition-colors', col.nullable ? 'border-sky-500/50 bg-sky-500/10 text-sky-500' : 'border-border text-muted-foreground hover:border-sky-500/50')}>
                NULL
              </button>
              {columns.length > 1 && (
                <button onClick={() => removeCol(i)} className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-red-400">
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          ))}
        </div>

        {needsOrderBy && (
          <div className="mb-4">
            <label className="mb-1.5 block text-xs font-medium text-muted-foreground">Order by (comma-separated columns)</label>
            <input
              value={orderBy} onChange={(e) => setOrderBy(e.target.value)}
              placeholder={columns[0]?.name || 'id'}
              className="w-full rounded-md border border-border bg-muted/30 px-3 py-2 font-mono text-xs outline-none focus:ring-1 focus:ring-ring"
            />
          </div>
        )}

        {error && <p className="mb-3 text-xs text-red-400">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={create} disabled={creating}>
            {creating ? <Loader2 className="h-3 w-3 animate-spin" /> : 'Create'}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function ClickHouseTableList({ dbId, selected, onSelect }: {
  dbId: string;
  selected: ClickHouseTableRef | null;
  onSelect: (t: ClickHouseTableRef | null) => void;
}) {
  const [tables, setTables] = useState<ClickHouseTable[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [newTableOpen, setNewTableOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ClickHouseTable | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiCall<{ tables: ClickHouseTable[] }>(`/databases/${dbId}/clickhouse/tables`);
      setTables(res.tables);
      const dbs = [...new Set(res.tables.map((t) => t.database))];
      setExpanded(new Set(dbs));
      // Auto-select first table if nothing is selected, or if the previously
      // selected table no longer exists (e.g. dropped from the Console tab) -
      // otherwise the view keeps querying a gone table and shows a scary error.
      const stillExists = selected && res.tables.some((t) => t.database === selected.database && t.name === selected.table);
      if (!stillExists) {
        const first = res.tables[0];
        onSelect(first ? { database: first.database, table: first.name } : null);
      }
    } catch (e) { console.error('[ClickHouseTableList] load failed', e); }
    setLoading(false);
  }, [dbId, selected, onSelect]);

  useEffect(() => { load(); }, [load]);

  const filtered = tables.filter((t) =>
    t.name.toLowerCase().includes(search.toLowerCase()) ||
    t.database.toLowerCase().includes(search.toLowerCase())
  );

  const grouped = filtered.reduce<Record<string, ClickHouseTable[]>>((acc, t) => {
    (acc[t.database] ??= []).push(t);
    return acc;
  }, {});

  const toggleDb = (db: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(db)) next.delete(db);
      else next.add(db);
      return next;
    });
  };

  const isSelected = (t: ClickHouseTable) =>
    selected?.database === t.database && selected?.table === t.name;

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-11 items-center justify-between border-b border-border px-3">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Tables</span>
        <div className="flex items-center gap-1">
          <button onClick={() => setNewTableOpen(true)} title="New Table"
            className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
            <Plus className="h-3.5 w-3.5" />
          </button>
          <button onClick={load} title="Refresh"
            className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
      {newTableOpen && (
        <ClickHouseNewTableModal
          dbId={dbId}
          defaultDatabase={tables[0]?.database || 'default'}
          onClose={() => setNewTableOpen(false)}
          onCreated={(database, name) => { setNewTableOpen(false); load(); onSelect({ database, table: name }); }}
        />
      )}
      <div className="border-b border-border px-3 py-2">
        <div className="relative">
          <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search tables…"
            className="w-full rounded-md bg-muted/50 py-2 pl-8 pr-3 text-xs outline-none placeholder:text-muted-foreground/50" />
        </div>
      </div>
      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {loading ? (
          [...Array(4)].map((_, i) => <div key={i} className="mb-1 h-8 animate-pulse rounded-md bg-muted/40" />)
        ) : Object.keys(grouped).length === 0 ? (
          <p className="p-4 text-center text-xs text-muted-foreground">No tables found</p>
        ) : (
          Object.entries(grouped).sort(([a], [b]) => a.localeCompare(b)).map(([database, dbTables]) => (
            <div key={database}>
              <button onClick={() => toggleDb(database)}
                className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left hover:bg-muted/50">
                {expanded.has(database) ? <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" /> : <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground" />}
                <Database className="h-3 w-3 shrink-0 text-muted-foreground" />
                <span className="truncate text-xs font-semibold">{database}</span>
                <span className="ml-auto text-[10px] tabular-nums text-muted-foreground">{dbTables.length}</span>
              </button>
              {expanded.has(database) && (
                <div className="ml-3 space-y-0.5 border-l border-border/50 pl-2">
                  {dbTables.map((t) => (
                    <div key={`${t.database}.${t.name}`}
                      className={cn('group flex w-full items-center justify-between rounded-md px-2 py-1.5 transition-colors',
                        isSelected(t) ? 'bg-accent text-accent-foreground' : 'hover:bg-muted/50')}>
                      <button onClick={() => onSelect({ database: t.database, table: t.name })}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left">
                        <Table2 className="h-3 w-3 shrink-0 text-muted-foreground" />
                        <span className="truncate text-xs font-medium">{t.name}</span>
                      </button>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <span className="text-[10px] tabular-nums opacity-60">
                          {Number(t.total_rows || 0).toLocaleString()} · {formatCHBytes(t.data_compressed_bytes)}
                        </span>
                        <button onClick={(e) => { e.stopPropagation(); setDeleteTarget(t); }} title="Drop table"
                          className="flex h-4 w-4 items-center justify-center rounded opacity-0 transition-opacity group-hover:opacity-100 text-red-400/60 hover:text-red-400">
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))
        )}
      </div>

      <ConfirmModal
        open={!!deleteTarget}
        onOpenChange={(v) => { if (!v) setDeleteTarget(null); }}
        onConfirm={async () => {
          if (!deleteTarget) return;
          setDeleting(true);
          try {
            await apiCall(`/databases/${dbId}/clickhouse/query`, {
              method: 'POST',
              body: JSON.stringify({ query: `DROP TABLE \`${deleteTarget.database}\`.\`${deleteTarget.name}\`` }),
            });
            const remaining = tables.filter((t) => !(t.database === deleteTarget.database && t.name === deleteTarget.name));
            setTables(remaining);
            if (selected?.database === deleteTarget.database && selected?.table === deleteTarget.name) {
              const next = remaining[0];
              onSelect(next ? { database: next.database, table: next.name } : null);
            }
          } catch (err: any) {
            showToast.error('Drop failed', err.message || 'Could not drop table');
          } finally {
            setDeleteTarget(null);
            setDeleting(false);
          }
        }}
        title={`Drop table "${deleteTarget?.name}"?`}
        description="This will permanently delete the table and all its data. This action cannot be undone."
        confirmText={deleting ? 'Dropping…' : 'Drop table'}
        variant="danger"
      />
    </div>
  );
}

function ClickHouseTableView({ dbId, tableRef, onOpenConsole }: {
  dbId: string;
  tableRef: ClickHouseTableRef;
  onOpenConsole?: () => void;
}) {
  const fullName = `\`${tableRef.database}\`.\`${tableRef.table}\``;
  const PAGE_SIZE = 100;
  const [columns, setColumns] = useState<ClickHouseColumn[]>([]);
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [rowCount, setRowCount] = useState<number | null>(null);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [durationMs, setDurationMs] = useState<number | null>(null);
  const [exporting, setExporting] = useState(false);

  // Schema + total row count - only needs to run when the table itself changes
  const loadSchemaAndCount = useCallback(async () => {
    try {
      const encoded = encodeURIComponent(fullName);
      const [schemaRes, countRes] = await Promise.all([
        apiCall<{ columns: ClickHouseColumn[] }>(`/databases/${dbId}/clickhouse/schema/${encoded}`),
        apiCall<{ rows: { count: string }[] }>(`/databases/${dbId}/clickhouse/query`, {
          method: 'POST',
          body: JSON.stringify({ query: `SELECT count() AS count FROM ${fullName}` }),
        }),
      ]);
      setColumns(schemaRes.columns);
      setRowCount(Number(countRes.rows[0]?.count ?? 0));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load table');
    }
  }, [dbId, fullName]);

  // Row page - runs on table change and page navigation
  const loadRows = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const previewRes = await apiCall<{ rows: Record<string, unknown>[]; durationMs?: number }>(`/databases/${dbId}/clickhouse/query`, {
        method: 'POST',
        body: JSON.stringify({ query: `SELECT * FROM ${fullName} LIMIT ${PAGE_SIZE} OFFSET ${page * PAGE_SIZE}` }),
      });
      setRows(previewRes.rows);
      if (previewRes.durationMs != null) setDurationMs(previewRes.durationMs);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to load table');
    } finally {
      setLoading(false);
    }
  }, [dbId, fullName, page]);

  useEffect(() => { setPage(0); loadSchemaAndCount(); }, [loadSchemaAndCount]);
  useEffect(() => { loadRows(); }, [loadRows]);

  const load = () => { loadSchemaAndCount(); loadRows(); };
  const totalPages = rowCount != null ? Math.max(1, Math.ceil(rowCount / PAGE_SIZE)) : null;

  const downloadCSV = async () => {
    setExporting(true);
    try {
      const token = localStorage.getItem('token') || '';
      const base = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api').replace(/\/api\/?$/, '');
      // Pre-check row count to enforce 10,000 row cap
      const countRes = await fetch(`${base}/api/databases/${dbId}/clickhouse/query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ query: `SELECT count() AS count FROM ${fullName}` }),
      });
      const countData = await countRes.json();
      const totalRows = Number(countData?.rows?.[0]?.count ?? 0);
      if (totalRows > 10000) {
        showToast.warning('Export capped', `Table has ${totalRows.toLocaleString()} rows. Exporting first 10,000 rows only.`);
      }
      const res = await fetch(`${base}/api/databases/${dbId}/clickhouse/query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ query: `SELECT * FROM ${fullName} LIMIT 10000 FORMAT CSV` }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Export failed');
      const csv = data.raw || '';
      const a = Object.assign(document.createElement('a'), {
        href: URL.createObjectURL(new Blob([csv], { type: 'text/csv' })),
        download: `${tableRef.table}.csv`,
      });
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (err: unknown) {
      showToast.error('Export failed', err instanceof Error ? err.message : 'Could not export CSV');
    } finally {
      setExporting(false);
    }
  };

  const displayCols = rows.length > 0 ? Object.keys(rows[0]) : columns.map((c) => c.name);

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-border px-4">
        <div className="flex items-center gap-2 min-w-0">
          <span className="truncate font-mono text-sm font-medium">{tableRef.database}.{tableRef.table}</span>
        </div>
        <div className="flex items-center gap-1.5">
          {durationMs != null && (
            <span className="text-[10px] text-muted-foreground tabular-nums">{durationMs}ms</span>
          )}
          <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" onClick={downloadCSV} disabled={exporting}>
            {exporting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}
            Export CSV
          </Button>
          <Button size="sm" variant="ghost" className="h-7 w-7 p-0" onClick={load} disabled={loading}>
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
          </Button>
        </div>
      </div>

      {error && (
        <div className="shrink-0 flex items-start gap-2 border-b border-red-900/50 bg-red-950/20 px-4 py-2">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-400 mt-0.5" />
          <p className="font-mono text-xs text-red-300">{error}</p>
        </div>
      )}

      {/* Schema */}
      {columns.length > 0 && (
        <div className="shrink-0 border-b border-border">
          <div className="px-4 py-2 text-[10px] font-semibold uppercase tracking-widest text-muted-foreground">Schema</div>
          <div className="max-h-40 overflow-auto">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-b border-border bg-muted/30">
                  <th className="px-4 py-1.5 text-left font-semibold text-muted-foreground">Column</th>
                  <th className="px-4 py-1.5 text-left font-semibold text-muted-foreground">Type</th>
                  <th className="px-4 py-1.5 text-left font-semibold text-muted-foreground">Default</th>
                  <th className="px-4 py-1.5 text-left font-semibold text-muted-foreground">Comment</th>
                </tr>
              </thead>
              <tbody>
                {columns.map((col) => (
                  <tr key={col.name} className="border-b border-border/40">
                    <td className="px-4 py-1 font-mono">{col.name}</td>
                    <td className="px-4 py-1 font-mono text-muted-foreground">{col.type}</td>
                    <td className="px-4 py-1 font-mono text-muted-foreground/70">
                      {col.default_expression || '—'}
                    </td>
                    <td className="px-4 py-1 text-muted-foreground/70">{col.comment || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Preview */}
      <div className="flex-1 overflow-auto">
        {loading ? (
          <div className="p-4 space-y-2">
            {[...Array(8)].map((_, i) => <Skeleton key={i} className="h-8 w-full" />)}
          </div>
        ) : rows.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center p-6">
            <p className="text-sm text-muted-foreground">No rows in preview</p>
            {onOpenConsole && (
              <button onClick={onOpenConsole} className="text-xs text-primary hover:underline">
                Run queries in Console tab
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="sticky top-0 border-b border-border bg-muted/30 px-4 py-1.5 text-[10px] uppercase tracking-widest text-muted-foreground">
              Preview · rows {page * PAGE_SIZE + 1}–{page * PAGE_SIZE + rows.length}
            </div>
            <table className="w-full border-collapse">
              <thead>
                <tr className="border-b border-border bg-muted/50">
                  {displayCols.map((c) => (
                    <th key={c} className="border-r border-border px-3 py-2 text-left text-[11px] font-semibold text-muted-foreground">{c}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, i) => (
                  <tr key={i} className="border-b border-border/50 hover:bg-accent/20">
                    {displayCols.map((col) => (
                      <td key={col} className="border-r border-border/30 px-3 py-1.5 font-mono text-xs max-w-[240px] truncate">
                        {row[col] == null ? <span className="italic text-muted-foreground/50">null</span> : String(row[col])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </div>

      {totalPages != null && totalPages > 1 && (
        <div className="shrink-0 flex items-center justify-between border-t border-border px-4 py-2 text-xs text-muted-foreground">
          <span>{rowCount?.toLocaleString()} rows total</span>
          <div className="flex items-center gap-1">
            <Button size="sm" variant="ghost" className="h-6 w-6 p-0 rounded" disabled={page === 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}>
              <ChevronLeft className="h-3 w-3" />
            </Button>
            <span className="px-2">Page {page + 1} of {totalPages}</span>
            <Button size="sm" variant="ghost" className="h-6 w-6 p-0 rounded" disabled={page >= totalPages - 1}
              onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}>
              <ChevronRight className="h-3 w-3" />
            </Button>
          </div>
        </div>
      )}

      <div className="shrink-0 border-t border-border px-4 py-2 text-[11px] text-muted-foreground">
        ClickHouse rows are immutable. Use the{' '}
        {onOpenConsole ? (
          <button onClick={onOpenConsole} className="text-primary hover:underline">Console tab</button>
        ) : 'Console tab'}{' '}
        to run DDL statements.
      </div>
    </div>
  );
}

const CH_FUNCTIONS = [
  'count', 'sum', 'avg', 'min', 'max', 'uniq', 'uniqExact', 'groupArray', 'arrayJoin',
  'toDate', 'toDateTime', 'toString', 'toInt32', 'toFloat64', 'formatDateTime',
  'if', 'multiIf', 'coalesce', 'nullIf', 'length', 'lower', 'upper', 'trim',
  'now', 'today', 'yesterday', 'dateDiff', 'dateAdd', 'parseDateTimeBestEffort',
];

function ClickHouseConsole({ dbId }: { dbId: string }) {
  const { resolvedTheme } = useTheme();
  const [sql, setSql] = useState('');
  const [result, setResult] = useState<QueryResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [sqlError, setSqlError] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [selectedHistoryLabel, setSelectedHistoryLabel] = useState<string | null>(null);
  const [history, setHistory] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem(`ch-sql-history-${dbId}`) || '[]'); } catch { return []; }
  });
  const [sqlSchema, setSqlSchema] = useState<Record<string, string[]>>({ functions: CH_FUNCTIONS });
  const sqlSchemaRef = useRef(sqlSchema);
  sqlSchemaRef.current = sqlSchema;

  // Lazy-load schema: only fetch tables/columns when a table name is actually referenced in the query
  useEffect(() => {
    const match = sql.match(/(?:FROM|JOIN|INTO|UPDATE|TABLE)\s+`?([a-zA-Z_][a-zA-Z0-9_]*)`?/i);
    if (!match) return;
    const tableName = match[1];
    // Don't fetch for keywords/functions
    if (CH_FUNCTIONS.includes(tableName.toLowerCase()) || ['SELECT', 'WHERE', 'AND', 'OR', 'NOT', 'LIMIT', 'OFFSET', 'ORDER', 'GROUP', 'BY', 'HAVING', 'AS', 'DISTINCT', 'UNION', 'ALL', 'INSERT', 'VALUES', 'SET', 'DELETE', 'CREATE', 'DROP', 'ALTER', 'SHOW', 'DESCRIBE', 'EXISTS', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'IF', 'NULLIF', 'COALESCE', 'CAST', 'ARRAY', 'MAP', 'STRUCT', 'TUPLE', 'FORMAT'].includes(tableName.toUpperCase())) {
      return;
    }
    
    apiCall<{ tables: ClickHouseTable[] }>(`/databases/${dbId}/clickhouse/tables`)
      .then(async ({ tables }) => {
        const matchTable = tables.find(t => t.name === tableName);
        if (!matchTable) return;
        const full = `${matchTable.database}.${matchTable.name}`;
        // Skip if already cached
        if (sqlSchemaRef.current[full]) return;
        try {
          const { columns } = await apiCall<{ columns: ClickHouseColumn[] }>(`/databases/${dbId}/clickhouse/schema/${encodeURIComponent(full)}`);
          setSqlSchema((prev) => ({
            ...prev,
            [full]: columns.map((c) => c.name),
            [matchTable.name]: columns.map((c) => c.name),
          }));
        } catch (e) { console.error('[ClickHouseConsole] schema fetch failed', e); }
      })
      .catch((e) => console.error('[ClickHouseConsole] tables fetch failed', e));
  }, [sql, dbId]);

  // Initialize schema with just functions
  useEffect(() => {
    setSqlSchema((prev) => ({
      ...prev,
      functions: CH_FUNCTIONS,
    }));
  }, []);

  const execute = async () => {
    if (!sql.trim()) return;
    setLoading(true);
    setSqlError(null);
    try {
      const res = await apiCall<QueryResult>(`/databases/${dbId}/clickhouse/query`, {
        method: 'POST',
        body: JSON.stringify({ query: sql.trim() }),
      });
      setResult(res);
      const newHistory = [sql.trim(), ...history.filter((h) => h !== sql.trim())].slice(0, 20);
      setHistory(newHistory);
      localStorage.setItem(`ch-sql-history-${dbId}`, JSON.stringify(newHistory));
    } catch (err: unknown) {
      setSqlError(err instanceof Error ? err.message : 'Query failed');
    }
    setLoading(false);
  };

  return (
    <div className="flex h-full flex-col bg-background">
      <div className="flex-1 overflow-auto [&_.cm-editor]:h-full [&_.cm-editor.cm-focused]:outline-none [&_.cm-scroller]:font-mono [&_.cm-scroller]:text-sm [&_.cm-gutters]:border-r [&_.cm-gutters]:border-border">
        <CodeMirror
          value={sql}
          onChange={(val) => setSql(val)}
          extensions={[sqlLang({ schema: sqlSchema, upperCaseKeywords: true })]}
          theme={resolvedTheme === 'dark' ? 'dark' : 'light'}
          placeholder="SELECT * FROM default.my_table LIMIT 10;  -- ⌘↵ to run"
          height="100%"
          style={{ height: '100%' }}
          onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); execute(); } }}
          basicSetup={{ lineNumbers: true, foldGutter: false, highlightActiveLine: true, bracketMatching: true, autocompletion: true }}
        />
      </div>

      {sqlError && (
        <div className="shrink-0 flex items-start gap-3 border-t border-red-900/50 bg-red-950/20 px-5 py-3">
          <AlertTriangle className="h-4 w-4 shrink-0 text-red-400 mt-0.5" />
          <div className="flex-1 min-w-0">
            <p className="text-xs font-semibold text-red-400 mb-0.5">Query error</p>
            <p className="font-mono text-xs text-red-300 break-words whitespace-pre-wrap">{sqlError}</p>
          </div>
          <button onClick={() => setSqlError(null)} className="shrink-0 text-red-500 hover:text-red-300 transition-colors">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {result && (
        <div className="max-h-64 shrink-0 overflow-auto border-t border-border">
          <div className="border-b border-border px-5 py-1.5 text-[10px] uppercase tracking-widest text-muted-foreground">
            {result.rowCount} rows · {result.durationMs}ms
          </div>
          {result.columns.length > 0 ? (
            <table className="w-full border-collapse">
              <thead>
                <tr className="border-b border-border bg-muted/50">
                  {result.columns.map((c) => (
                    <th key={c} className="border-r border-border px-4 py-2 text-left text-[11px] font-semibold text-muted-foreground">{c}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.rows.map((row, i) => (
                  <tr key={i} className="border-b border-border/50 hover:bg-accent/30">
                    {result.columns.map((col) => (
                      <td key={col} className="border-r border-border/30 px-4 py-1.5 font-mono text-xs">
                        {row[col] == null ? <span className="italic text-muted-foreground/50">null</span> : String(row[col])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="px-5 py-3 text-xs text-muted-foreground">Query executed successfully</div>
          )}
        </div>
      )}

      <div className="flex shrink-0 items-center justify-between border-t border-border bg-muted/20 px-4 py-2">
        <span className="text-[11px] text-muted-foreground">⌘↵ to run · FORMAT JSONCompact auto-appended</span>
        <div className="flex items-center gap-2">
          {history.length > 0 && (
            <Popover open={historyOpen} onOpenChange={setHistoryOpen}>
              <PopoverTrigger asChild>
                <Button size="sm" variant="outline" className="h-7 max-w-[200px] gap-1.5 px-3 text-[10px]">
                  <Clock className="h-3 w-3 shrink-0" />
                  <span className="truncate">{selectedHistoryLabel ?? 'History'}</span>
                  <ChevronDown className="h-3 w-3 shrink-0 ml-auto opacity-50" />
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-80 p-0" sideOffset={6}>
                <div className="border-b border-border px-3 py-2 text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">Recent queries</div>
                <div className="max-h-60 overflow-y-auto py-1">
                  {history.map((h, i) => (
                    <button key={i} onClick={() => { setSql(h); setSelectedHistoryLabel(h.slice(0, 50)); setHistoryOpen(false); }}
                      className="flex w-full items-start gap-2 px-3 py-2 text-left hover:bg-accent transition-colors">
                      <Clock className="h-3 w-3 shrink-0 mt-0.5 text-muted-foreground" />
                      <span className="font-mono text-xs text-foreground line-clamp-2">{h}</span>
                    </button>
                  ))}
                </div>
              </PopoverContent>
            </Popover>
          )}
          <Button size="sm" disabled={!sql.trim() || loading} onClick={() => execute()}
            className="h-7 gap-1.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs">
            {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
            Run
          </Button>
        </div>
      </div>
    </div>
  );
}

interface ClickHouseQueryLogEntry {
  query: string;
  user: string;
  event_time: string;
  query_duration_ms: number;
  read_rows: number;
  read_bytes: number;
  result_rows: number;
  exception: string;
}

function ClickHouseQueryLog({ dbId }: { dbId: string }) {
  const [logs, setLogs] = useState<ClickHouseQueryLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiCall<{ logs: ClickHouseQueryLogEntry[] }>(`/databases/${dbId}/clickhouse/query-log`);
      setLogs(res.logs);
    } catch {}
    setLoading(false);
  }, [dbId]);

  useEffect(() => { load(); }, [load]);

  return (
    <div className="flex flex-1 flex-col overflow-hidden px-3 pb-4 pt-3 sm:px-6 sm:pb-6 sm:pt-4">
      <div className="mb-3 flex items-center justify-between shrink-0">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Recent queries (last 50)</p>
        <Button size="sm" variant="outline" className="h-8 w-8 p-0" onClick={load} disabled={loading} title="Refresh">
          <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
        </Button>
      </div>
      <div className="flex-1 overflow-auto rounded-xl border border-border">
        {loading && logs.length === 0 ? (
          <div className="flex h-48 items-center justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : logs.length === 0 ? (
          <div className="flex h-48 flex-col items-center justify-center text-center">
            <Activity className="mb-2 h-8 w-8 text-muted-foreground/30" />
            <p className="text-sm text-muted-foreground">No query log entries yet</p>
          </div>
        ) : (
          <table className="w-full border-collapse text-xs">
            <thead className="sticky top-0 z-10 bg-muted">
              <tr className="border-b border-border">
                {['Query', 'User', 'Time', 'Duration', 'Read rows', 'Read bytes', 'Result rows', 'Exception'].map((h) => (
                  <th key={h} className="px-3 py-2 text-left text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {logs.map((entry, i) => {
                const failed = !!(entry.exception && String(entry.exception).trim());
                const slow = Number(entry.query_duration_ms) > 1000;
                const isExpanded = expanded === i;
                return (
                  <tr key={i} onClick={() => setExpanded(isExpanded ? null : i)}
                    className={cn('border-b border-border/50 cursor-pointer transition-colors hover:bg-accent/20',
                      failed && 'bg-red-500/5', slow && !failed && 'bg-amber-500/5')}>
                    <td className="px-3 py-2 font-mono max-w-[280px]">
                      <span className={cn('line-clamp-1', isExpanded && 'line-clamp-none whitespace-pre-wrap break-all')}>
                        {entry.query || '—'}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">{entry.user || '—'}</td>
                    <td className="px-3 py-2 text-muted-foreground whitespace-nowrap">{entry.event_time ? new Date(entry.event_time).toLocaleString() : '—'}</td>
                    <td className={cn('px-3 py-2 tabular-nums', slow && 'text-amber-500 font-medium')}>
                      {entry.query_duration_ms != null ? `${entry.query_duration_ms}ms` : '—'}
                    </td>
                    <td className="px-3 py-2 tabular-nums text-muted-foreground">{entry.read_rows?.toLocaleString?.() ?? entry.read_rows ?? '—'}</td>
                    <td className="px-3 py-2 tabular-nums text-muted-foreground">{formatCHBytes(entry.read_bytes ?? 0)}</td>
                    <td className="px-3 py-2 tabular-nums text-muted-foreground">{entry.result_rows?.toLocaleString?.() ?? entry.result_rows ?? '—'}</td>
                    <td className={cn('px-3 py-2 max-w-[160px] truncate', failed && 'text-red-400')}>
                      {failed ? entry.exception : '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

const MONGO_PRESET_COMMANDS: { label: string; command: Record<string, any> }[] = [
  { label: 'buildInfo',        command: { buildInfo: 1 } },
  { label: 'dbStats',          command: { dbStats: 1 } },
  { label: 'listCollections',  command: { listCollections: 1 } },
  { label: 'currentOp',        command: { currentOp: 1 } },
  { label: 'serverStatus',     command: { serverStatus: 1 } },
];

// ── MongoDB Admin Console (db.runCommand) ──────────────────────────────────────
function MongoConsole({ dbId }: { dbId: string }) {
  const { resolvedTheme } = useTheme();
  const [command, setCommand] = useState('{\n  "buildInfo": 1\n}');
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const execute = async () => {
    setError(null);
    let parsed: Record<string, any>;
    try {
      parsed = JSON.parse(command);
    } catch {
      setError('Invalid JSON — check for missing quotes/commas');
      return;
    }
    setLoading(true);
    try {
      const res = await apiCall<{ result: any }>(`/databases/${dbId}/mongo/admin`, {
        method: 'POST',
        body: JSON.stringify({ command: parsed }),
      });
      setResult(JSON.stringify(res.result, null, 2));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Command failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex h-full flex-col bg-background">
      <div className="flex shrink-0 items-center justify-between border-b border-border px-4 py-2">
        <span className="text-[11px] text-muted-foreground">db.runCommand(...)</span>
        <Popover>
          <PopoverTrigger asChild>
            <Button size="sm" variant="outline" className="h-7 gap-1.5 px-3 text-[10px]">
              Presets <ChevronDown className="h-3 w-3 opacity-50" />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-56 p-1">
            {MONGO_PRESET_COMMANDS.map((p) => (
              <button key={p.label} onClick={() => setCommand(JSON.stringify(p.command, null, 2))}
                className="flex w-full items-center rounded-md px-2 py-1.5 text-left font-mono text-xs hover:bg-accent transition-colors">
                {p.label}
              </button>
            ))}
          </PopoverContent>
        </Popover>
      </div>

      <div className="flex-1 overflow-auto [&_.cm-editor]:h-full [&_.cm-editor.cm-focused]:outline-none [&_.cm-scroller]:font-mono [&_.cm-scroller]:text-sm [&_.cm-gutters]:border-r [&_.cm-gutters]:border-border">
        <CodeMirror
          value={command}
          onChange={(val) => setCommand(val)}
          extensions={[jsonLang()]}
          theme={resolvedTheme === 'dark' ? 'dark' : 'light'}
          placeholder='{ "dbStats": 1 }  -- ⌘↵ to run'
          height="100%"
          style={{ height: '100%' }}
          onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); execute(); } }}
          basicSetup={{ lineNumbers: true, foldGutter: false, highlightActiveLine: true, bracketMatching: true }}
        />
      </div>

      {error && (
        <div className="shrink-0 flex items-start gap-3 border-t border-red-900/50 bg-red-950/20 px-5 py-3">
          <AlertTriangle className="h-4 w-4 shrink-0 text-red-400 mt-0.5" />
          <p className="font-mono text-xs text-red-300 break-words whitespace-pre-wrap">{error}</p>
          <button onClick={() => setError(null)} className="shrink-0 text-red-500 hover:text-red-300 transition-colors">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {result && !error && (
        <div className="max-h-64 shrink-0 overflow-auto border-t border-border">
          <pre className="p-4 font-mono text-xs text-foreground whitespace-pre-wrap break-words">{result}</pre>
        </div>
      )}

      <div className="flex shrink-0 items-center justify-between border-t border-border bg-muted/20 px-4 py-2">
        <span className="text-[11px] text-muted-foreground">⌘↵ to run</span>
        <Button size="sm" disabled={!command.trim() || loading} onClick={execute}
          className="h-7 gap-1.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs">
          {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
          Run
        </Button>
      </div>
    </div>
  );
}

// ── MongoDB New Collection Modal (used when no collection exists yet) ─────────
function MongoNewCollectionModal({ dbId, onClose, onCreated }: {
  dbId: string; onClose: () => void; onCreated: (collection: string) => void;
}) {
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const create = async () => {
    setError(null);
    const trimmed = name.trim();
    if (!trimmed) return setError('Collection name is required');
    setLoading(true);
    try {
      await apiCall(`/databases/${dbId}/mongo/collection`, { method: 'POST', body: JSON.stringify({ name: trimmed }) });
      onCreated(trimmed);
    } catch (err: any) {
      setError(err.message || 'Failed to create collection');
    } finally {
      setLoading(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
      <div className="w-[calc(100vw-2rem)] rounded-xl border border-border bg-background p-4 shadow-xl sm:w-[400px] sm:p-6">
        <h3 className="mb-4 text-sm font-semibold">New Collection</h3>
        <label className="mb-1.5 block text-xs font-medium text-muted-foreground">Collection name</label>
        <input
          value={name} onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && create()}
          placeholder="e.g. orders"
          autoFocus
          className="w-full rounded-md border border-border bg-muted/30 px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-ring"
        />
        {error && <p className="mt-2 text-xs text-red-400">{error}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={create} disabled={loading}>
            {loading ? <Loader2 className="h-3 w-3 animate-spin" /> : 'Create'}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

// ── MongoDB Collection List ───────────────────────────────────────────────────
interface MongoCollection { name: string; count: number }

function MongoCollectionList({ dbId, selectedCollection, onSelect, onNewCollection, refreshKey, countAdjust }: {
  dbId: string; selectedCollection: string | null; onSelect: (c: string | null) => void; onNewCollection?: () => void; refreshKey?: number; countAdjust?: Record<string, number>;
}) {
  const [collections, setCollections] = useState<MongoCollection[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    apiCall<{ collections: MongoCollection[] }>(`/databases/${dbId}/mongo/collections`)
      .then((res) => {
        setCollections(res.collections);
        if (res.collections.length > 0 && !selectedCollection) onSelect(res.collections[0].name);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [dbId]);

  useEffect(() => { load(); }, [load, refreshKey]);

  const dropCollection = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await apiCall(`/databases/${dbId}/mongo/collection/${encodeURIComponent(deleteTarget)}`, { method: 'DELETE' });
      if (selectedCollection === deleteTarget) onSelect(null);
      setDeleteTarget(null);
      load();
    } finally { setDeleting(false); }
  };

  const filtered = collections.filter((c) => c.name.toLowerCase().includes(search.toLowerCase()));

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-11 items-center justify-between border-b border-border px-3">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Collections</span>
        <button onClick={onNewCollection} title="New Collection"
          className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>
      <div className="border-b border-border px-3 py-2">
        <div className="relative">
          <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search…"
            className="w-full rounded-md bg-muted/50 py-2 pl-8 pr-3 text-xs outline-none placeholder:text-muted-foreground/50" />
        </div>
      </div>
      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {loading ? ([...Array(3)].map((_, i) => <div key={i} className="h-9 animate-pulse rounded-md bg-muted/40" />)) :
         filtered.length === 0 ? (
           <div className="flex flex-col items-center justify-center gap-2 pt-8 text-center">
             {search ? (
               <p className="text-xs text-muted-foreground">No collections match</p>
             ) : (
               <>
                 <p className="text-xs text-muted-foreground">No collections yet</p>
                 <button onClick={onNewCollection} className="text-xs text-primary hover:underline">Create one</button>
               </>
             )}
           </div>
         ) :
         filtered.map((c) => (
          <div key={c.name} className={cn('group flex w-full items-center justify-between rounded-md px-3 py-1.5 transition-colors',
            selectedCollection === c.name ? 'bg-accent text-accent-foreground' : 'hover:bg-muted/50')}>
            <button onClick={() => onSelect(c.name)} className="flex min-w-0 flex-1 items-center gap-2 text-left">
              <Folder className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate text-xs font-medium">{c.name}</span>
            </button>
            <div className="flex shrink-0 items-center gap-1">
              <span className="text-[10px] tabular-nums opacity-50">{Math.max(0, c.count + (countAdjust?.[c.name] ?? 0)).toLocaleString()}</span>
              <button onClick={(e) => { e.stopPropagation(); setDeleteTarget(c.name); }} title="Drop collection"
                className="flex h-4 w-4 items-center justify-center rounded opacity-0 transition-opacity group-hover:opacity-100 text-red-400/60 hover:text-red-400">
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
          </div>
        ))}
      </div>

      <ConfirmModal
        open={!!deleteTarget}
        onOpenChange={(v) => { if (!v) setDeleteTarget(null); }}
        onConfirm={dropCollection}
        title="Drop collection?"
        description={`This will permanently delete the "${deleteTarget}" collection and all its documents. This cannot be undone.`}
        confirmText={deleting ? 'Dropping…' : 'Drop'}
        variant="danger"
      />
    </div>
  );
}

// ── MongoDB value renderer ────────────────────────────────────────────────────
function MongoValue({ value }: { value: any }) {
  if (value === null || value === undefined) return <span className="text-muted-foreground/50 italic">null</span>;
  if (typeof value === 'boolean') return <span className="text-orange-400">{String(value)}</span>;
  if (typeof value === 'number') return <span className="text-blue-400">{value}</span>;
  if (typeof value === 'string') {
    const t = value.length > 64 ? value.slice(0, 64) + '…' : value;
    return <span className="text-emerald-400/90">"{t}"</span>;
  }
  if (Array.isArray(value)) return <span className="text-muted-foreground/60 italic">[ {value.length} {value.length === 1 ? 'item' : 'items'} ]</span>;
  if (typeof value === 'object') return <span className="text-muted-foreground/60 italic">{'{ … }'}</span>;
  return <span>{String(value)}</span>;
}

function MongoDocCard({ doc, onDelete, onEdit }: { doc: any; onDelete: () => void; onEdit: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const entries = Object.entries(doc);
  const preview = entries.slice(0, 7);
  const hasMore = entries.length > 7;

  return (
    <div className="group rounded-lg border border-border bg-muted/10 transition-colors hover:bg-muted/20">
      <div className="px-4 py-3">
        <div className="flex items-start gap-2">
          <div className="flex-1 min-w-0">
            {expanded ? (
              <pre className="overflow-x-auto whitespace-pre-wrap font-mono text-[11px] text-foreground/80">
                {JSON.stringify(doc, null, 2)}
              </pre>
            ) : (
              <div className="space-y-0.5">
                {preview.map(([k, v]) => (
                  <div key={k} className="flex items-center gap-1.5 font-mono text-[11px]">
                    <span className={cn('shrink-0 text-muted-foreground', k === '_id' && 'opacity-40')}>{k}:</span>
                    <span className={cn(k === '_id' && 'opacity-40')}><MongoValue value={v} /></span>
                    {k === '_id' && typeof v === 'string' && <CopyBtn value={v} />}
                  </div>
                ))}
                {hasMore && <span className="font-mono text-[10px] text-muted-foreground/40">+{entries.length - 7} more fields</span>}
              </div>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <button onClick={() => setExpanded(!expanded)} title={expanded ? 'Collapse' : 'View JSON'}
              className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
              {expanded ? <ChevronUp className="h-3 w-3" /> : <Code2 className="h-3 w-3" />}
            </button>
            <button onClick={onEdit} title="Edit document"
              className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
              <Edit3 className="h-3 w-3" />
            </button>
            <button onClick={onDelete} title="Delete document"
              className="flex h-6 w-6 items-center justify-center rounded text-red-400/50 transition-colors hover:bg-red-500/10 hover:text-red-400">
              <Trash2 className="h-3 w-3" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── MongoDB Document View ─────────────────────────────────────────────────────
function MongoDocumentView({ dbId, collection, onCountChange }: { dbId: string; collection: string; onCountChange?: (delta: number) => void }) {
  const [docs, setDocs] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [addJson, setAddJson] = useState('{\n  \n}');
  const [addError, setAddError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [editTarget, setEditTarget] = useState<{ id: string; json: string } | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [filterText, setFilterText] = useState('');
  const [activeFilter, setActiveFilter] = useState<Record<string, any> | null>(null);
  const [filterError, setFilterError] = useState<string | null>(null);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (addOpen) { setAddOpen(false); setAddError(null); }
      else if (editTarget) { setEditTarget(null); setEditError(null); }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [addOpen, editTarget]);
  const limit = 20;
  const totalPages = Math.ceil(total / limit);

  const fetchDocs = useCallback(async () => {
    setLoading(true);
    try {
      const filterParam = activeFilter ? `&filter=${encodeURIComponent(JSON.stringify(activeFilter))}` : '';
      const res = await apiCall<{ documents: any[]; total: number }>(`/databases/${dbId}/mongo/collection/${collection}?page=${page}&limit=${limit}${filterParam}`);
      setDocs(res.documents);
      setTotal(res.total);
    } catch { /* silent */ }
    finally { setLoading(false); }
  }, [dbId, collection, page, activeFilter]);

  useEffect(() => {
    setPage(0);
    setEditTarget(null);
    setAddOpen(false);
    setAddJson('{\n  \n}');
    setFilterText('');
    setActiveFilter(null);
    setFilterError(null);
    setDeleteTarget(null);
  }, [collection]);
  useEffect(() => { setPage(0); }, [activeFilter]);
  useEffect(() => { fetchDocs(); }, [fetchDocs]);

  const applyFilter = () => {
    setFilterError(null);
    const text = filterText.trim();
    if (!text || text === '{}') { setActiveFilter(null); return; }
    try { setActiveFilter(JSON.parse(text)); }
    catch { setFilterError('Invalid JSON filter'); }
  };

  const clearFilter = () => { setFilterText(''); setActiveFilter(null); setFilterError(null); };

  const insertDoc = async () => {
    setAddError(null); setAdding(true);
    try {
      const parsed = JSON.parse(addJson);
      await apiCall(`/databases/${dbId}/mongo/document`, { method: 'POST', body: JSON.stringify({ collection, document: parsed }) });
      setAddOpen(false); setAddJson('{\n  \n}'); fetchDocs(); onCountChange?.(+1);
    } catch (err: any) { setAddError(err.message || 'Invalid JSON'); }
    finally { setAdding(false); }
  };

  const saveEdit = async () => {
    if (!editTarget) return;
    setEditError(null); setSaving(true);
    try {
      const parsed = JSON.parse(editTarget.json);
      await apiCall(`/databases/${dbId}/mongo/document/${editTarget.id}`, { method: 'PUT', body: JSON.stringify({ collection, document: parsed }) });
      setEditTarget(null); fetchDocs();
    } catch (err: any) { setEditError(err.message || 'Invalid JSON'); }
    finally { setSaving(false); }
  };

  const [deleteError, setDeleteError] = useState<string | null>(null);

  const deleteDoc = async () => {
    if (!deleteTarget) return;
    setDeleting(true); setDeleteError(null);
    try {
      await apiCall(`/databases/${dbId}/mongo/document/${deleteTarget}`, { method: 'DELETE', body: JSON.stringify({ collection }) });
      setDeleteTarget(null); fetchDocs(); onCountChange?.(-1);
    } catch (err: any) {
      setDeleteError(err.message || 'Delete failed');
    } finally { setDeleting(false); }
  };

  const start = page * limit + 1;
  const end = Math.min((page + 1) * limit, total);

  return (
    <div className="flex h-full flex-col">
      {/* Toolbar */}
      <div className="flex h-11 items-center justify-between border-b border-border px-4">
        <span className="text-xs font-medium text-muted-foreground">
          {collection}
          {total > 0 && <span className="ml-1.5 opacity-60">· {start}–{end} of {total.toLocaleString()}</span>}
        </span>
        <div className="flex items-center gap-1.5">
          <Button size="sm" variant="ghost" onClick={fetchDocs} className="h-7 px-2"><RefreshCw className="h-3 w-3" /></Button>
          <Button size="sm" onClick={() => setAddOpen(true)} className="h-7 gap-1.5 text-xs">
            <Plus className="h-3 w-3" /> Add Document
          </Button>
        </div>
      </div>

      {/* Filter bar */}
      <div className="border-b border-border px-4 py-2">
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
            <input
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && applyFilter()}
              placeholder='{ "field": "value" }'
              className={cn('w-full rounded-md bg-muted/50 py-2 pl-8 pr-3 font-mono text-xs outline-none placeholder:text-muted-foreground/40 focus:ring-1 focus:ring-ring', filterError && 'ring-1 ring-red-500/50')}
            />
          </div>
          {activeFilter ? (
            <button onClick={clearFilter} className="flex items-center gap-1 rounded-md bg-primary/10 px-2 py-1 text-[11px] font-medium text-primary hover:bg-primary/20 transition-colors">
              <X className="h-3 w-3" /> Clear
            </button>
          ) : (
            <button onClick={applyFilter} className="rounded-md bg-muted/60 px-2 py-1 text-[11px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground transition-colors">
              Find
            </button>
          )}
        </div>
        {filterError && <p className="mt-1 text-[11px] text-red-400">{filterError}</p>}
      </div>

      {/* Document list */}
      <div className="flex-1 overflow-y-auto p-4 space-y-3">
        {loading ? (
          [...Array(4)].map((_, i) => (
            <div key={i} className="rounded-lg border border-border bg-muted/10 px-4 py-3">
              <div className="space-y-2">
                <div className="h-2.5 w-1/4 animate-pulse rounded bg-muted/50" />
                <div className="h-2.5 w-2/5 animate-pulse rounded bg-muted/50" />
                <div className="h-2.5 w-1/3 animate-pulse rounded bg-muted/50" />
              </div>
            </div>
          ))
        ) : docs.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
            <FileText className="h-8 w-8 text-muted-foreground/20" />
            <p className="text-sm text-muted-foreground/50">No documents in <span className="font-mono">{collection}</span></p>
          </div>
        ) : docs.map((doc) => {
          const id = doc._id ? String(doc._id) : JSON.stringify(doc).slice(0, 12);
          return <MongoDocCard key={id} doc={doc} onDelete={() => setDeleteTarget(id)} onEdit={() => setEditTarget({ id, json: JSON.stringify(doc, null, 2) })} />;
        })}
      </div>

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-end gap-1 border-t border-border px-4 py-2">
          <Button size="sm" variant="outline" onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={page === 0} className="h-7 w-7 p-0"><ChevronLeft className="h-3.5 w-3.5" /></Button>
          <span className="px-2 text-xs text-muted-foreground tabular-nums">Page {page + 1} of {totalPages}</span>
          <Button size="sm" variant="outline" onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))} disabled={page >= totalPages - 1} className="h-7 w-7 p-0"><ChevronRight className="h-3.5 w-3.5" /></Button>
        </div>
      )}

      {/* Add Document modal */}
      {addOpen && createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
          <div className="w-[calc(100vw-2rem)] rounded-xl border border-border bg-background p-4 shadow-xl sm:w-[520px] sm:p-6">
            <h3 className="mb-3 text-sm font-semibold">Add Document</h3>
            <div className="overflow-hidden rounded-md border border-border text-xs">
              <CodeMirror value={addJson} onChange={setAddJson} extensions={[jsonLang()]} height="260px"
                theme="dark" basicSetup={{ lineNumbers: false, foldGutter: false }} />
            </div>
            {addError && <p className="mt-2 text-xs text-red-400">{addError}</p>}
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => { setAddOpen(false); setAddError(null); }}>Cancel</Button>
              <Button size="sm" onClick={insertDoc} disabled={adding}>{adding ? <Loader2 className="h-3 w-3 animate-spin" /> : 'Insert'}</Button>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {/* Edit Document modal */}
      {editTarget && createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
          <div className="w-[calc(100vw-2rem)] rounded-xl border border-border bg-background p-4 shadow-xl sm:w-[520px] sm:p-6">
            <h3 className="mb-1 text-sm font-semibold">Edit Document</h3>
            <p className="mb-3 font-mono text-[11px] text-muted-foreground">{editTarget.id}</p>
            <div className="overflow-hidden rounded-md border border-border text-xs">
              <CodeMirror value={editTarget.json} onChange={(v) => setEditTarget({ ...editTarget, json: v })} extensions={[jsonLang()]} height="300px"
                theme="dark" basicSetup={{ lineNumbers: false, foldGutter: false }} />
            </div>
            {editError && <p className="mt-2 text-xs text-red-400">{editError}</p>}
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => { setEditTarget(null); setEditError(null); }}>Cancel</Button>
              <Button size="sm" onClick={saveEdit} disabled={saving}>{saving ? <Loader2 className="h-3 w-3 animate-spin" /> : 'Save'}</Button>
            </div>
          </div>
        </div>,
        document.body,
      )}

      <ConfirmModal
        open={!!deleteTarget}
        onOpenChange={(v) => { if (!v) { setDeleteTarget(null); setDeleteError(null); } }}
        onConfirm={deleteDoc}
        title="Delete document?"
        description={deleteError ?? `Permanently delete document _id: ${deleteTarget ?? ''}. This cannot be undone.`}
        confirmText={deleting ? 'Deleting…' : 'Delete'}
        variant="danger"
      />
    </div>
  );
}

// ── Inject App Selector ───────────────────────────────────────────────────────
function InjectAppSelector({ dbId, engine, serverId, publicAccess, onLinked }: { dbId: string; engine: string; serverId: string; publicAccess: boolean; onLinked: () => void }) {
  const [deployments, setDeployments] = useState<{ id: string; name: string; serverId: string }[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [linking, setLinking] = useState(false);

  useEffect(() => {
    apiCall<{ deployments: any[] }>('/deployments').then((r) => setDeployments(r.deployments || [])).catch(() => {});
  }, []);

  const handleInject = async () => {
    if (!selectedId) return;
    setLinking(true);
    try {
      const res = await apiCall<{ message: string }>(`/databases/${dbId}/link-app`, {
        method: 'POST', body: JSON.stringify({ deploymentId: selectedId }),
      });
      showToast.success('Connected', res.message);
      setSelectedId('');
      onLinked();
    } catch (err: any) {
      showToast.error('Failed', err.message || 'Could not connect');
    } finally { setLinking(false); }
  };

  const envKey = databaseEnvKey(engine);
  // An app on another server can only use the public address.
  const apps = deployments.filter((d) => d.serverId === serverId || publicAccess);

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        Sets <code className="rounded bg-muted px-1 font-mono text-[11px]">{envKey}</code> on the app for you. Redeploy the app after to apply.
      </p>
      <div className="flex gap-2">
        <Select value={selectedId} onValueChange={setSelectedId}>
          <SelectTrigger className="flex-1 h-9 text-sm">
            <SelectValue placeholder="Select an app…" />
          </SelectTrigger>
          <SelectContent>
            {apps.length === 0 ? (
              <div className="px-3 py-2 text-xs text-muted-foreground">No apps on this server yet</div>
            ) : (
              apps.map((d) => <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>)
            )}
          </SelectContent>
        </Select>
        <Button size="sm" disabled={!selectedId || linking} onClick={handleInject} className="h-9 shrink-0">
          {linking ? 'Connecting...' : 'Connect'}
        </Button>
      </div>
    </div>
  );
}

// ── Database Overview ─────────────────────────────────────────────────────────

// ── Database Variables (Redis CONFIG GET *) ───────────────────────────────────
function DatabaseVariables({ dbId }: { dbId: string }) {
  const [variables, setVariables] = useState<{ key: string; value: string }[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');

  useEffect(() => {
    apiCall<{ variables: { key: string; value: string }[] }>(`/databases/${dbId}/variables`)
      .then((r) => setVariables(r.variables))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [dbId]);

  const filtered = variables.filter(
    (v) => v.key.toLowerCase().includes(search.toLowerCase()) || v.value.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-xl border border-border bg-card shadow-sm">
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between border-b border-border px-4 py-2.5">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-foreground">Runtime Configuration</span>
          <span className="text-[10px] text-muted-foreground/60">{variables.length} variables</span>
        </div>
        <div className="relative w-52">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input placeholder="Search variables…" value={search} onChange={(e) => setSearch(e.target.value)}
            className="h-7 pl-8 text-xs" />
        </div>
      </div>

      {/* Table */}
      <div className="flex-1 overflow-y-auto">
        {loading ? (
          <div className="flex h-full items-center justify-center gap-2 text-muted-foreground text-sm">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading…
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
            {search ? `No variables matching "${search}"` : 'No variables found'}
          </div>
        ) : (
          <table className="w-full text-xs border-collapse">
            <thead className="sticky top-0 z-10 bg-muted/80 backdrop-blur">
              <tr>
                <th className="border-b border-r border-border px-4 py-2 text-left font-semibold text-muted-foreground w-1/3">Key</th>
                <th className="border-b border-border px-4 py-2 text-left font-semibold text-muted-foreground">Value</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((v, i) => (
                <tr key={`${v.key}-${i}`} className="border-b border-border/50 hover:bg-accent/30 transition-colors">
                  <td className="border-r border-border/30 px-4 py-2 font-mono font-medium text-foreground">{v.key}</td>
                  <td className="px-4 py-2 font-mono text-muted-foreground break-all">
                    {v.value || <span className="italic text-muted-foreground/40">empty</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

interface LinkedApp {
  id: string; name: string; serverName: string; envKey: string; sameServer: boolean;
  /** The app holds an address it cannot reach from where it runs. */
  problem: 'wrong-address' | 'public-access-off' | null;
}

// ── Database Logs ─────────────────────────────────────────────────────────────
interface LogEntry {
  id: number;
  ts: string;
  level: 'LOG' | 'FATAL' | 'ERROR' | 'WARN' | 'DETAIL' | 'HINT' | 'INFO' | 'OTHER';
  message: string;
  raw: string;
}

function parseLogLine(raw: string, id: number): LogEntry {
  // Strip Docker timestamp prefix
  const cleaned = raw.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s*/, '');
  // Try to parse PG format: "2026-06-06 19:01:48.799 UTC [54102] FATAL: message"
  const match = cleaned.match(/^(\d{4}-\d{2}-\d{2} [\d:.]+ \w+) \[\d+\] (FATAL|ERROR|WARNING|LOG|DETAIL|HINT|INFO|NOTICE):?\s*(.*)/);
  if (match) {
    const level = match[2] as LogEntry['level'];
    return { id, ts: match[1], level, message: match[3], raw: cleaned };
  }
  // Continuation line (e.g. DETAIL, Connection matched...)
  const contMatch = cleaned.match(/^(DETAIL|HINT|CONTEXT|Connection matched)[:.\s]/i);
  if (contMatch) return { id, ts: '', level: 'DETAIL', message: cleaned, raw: cleaned };
  return { id, ts: '', level: 'OTHER', message: cleaned, raw: cleaned };
}

function DatabaseLogs({ dbId, serverId, containerName }: { dbId: string; serverId: string; containerName: string }) {
  const { socket } = useSocket();
  const [lines, setLines] = useState<LogEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [isLive, setIsLive] = useState(false);
  const [tail, setTail] = useState(100);
  const scrollRef = useRef<HTMLDivElement>(null);
  const counterRef = useRef(0);

  const scrollToBottom = () =>
    setTimeout(() => scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' }), 50);

  const fetchSnapshot = useCallback(async (t: number) => {
    setLoading(true);
    try {
      const res = await apiCall<{ success: boolean; actionId: string }>(`/databases/${dbId}/logs?tail=${t}`);
      const start = Date.now();
      while (Date.now() - start < 30000) {
        await new Promise(r => setTimeout(r, 300));
        const action = await apiCall<{ action: { status: string; result?: any } }>(
          `/servers/${serverId}/actions/${res.actionId}`
        ).catch(() => null);
        if (action?.action?.status === 'completed') {
          const raw: string = action.action.result?.logs ?? '';
          const parsed = raw.split('\n').filter(Boolean).map(l => parseLogLine(l, ++counterRef.current));
          setLines(parsed);
          scrollToBottom();
          break;
        }
        if (action?.action?.status === 'failed') break;
      }
    } catch { /* silent */ }
    finally { setLoading(false); }
  }, [dbId, serverId]);

  // Auto-fetch 100 lines on mount
  useEffect(() => { fetchSnapshot(100); }, []);

  // Live stream via socket
  useEffect(() => {
    if (!socket) return;
    if (isLive) {
      socket.emit('start-log-stream', { serverId, container: containerName, tail: 0 });
      const handleLine = ({ line }: { line: string }) => {
        const parsed = parseLogLine(line, ++counterRef.current);
        setLines(prev => [...prev.slice(-2000), parsed]);
        const el = scrollRef.current;
        if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 60)
          requestAnimationFrame(() => { if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight; });
      };
      socket.on('log-stream-line', handleLine);
      return () => {
        socket.emit('stop-log-stream', { serverId, container: containerName });
        socket.off('log-stream-line', handleLine);
      };
    }
  }, [socket, isLive, serverId, containerName]);

  const levelColor = (level: LogEntry['level']) => {
    if (level === 'FATAL' || level === 'ERROR') return 'text-red-500 dark:text-red-400';
    if (level === 'WARN') return 'text-amber-600 dark:text-amber-400';
    if (level === 'DETAIL' || level === 'HINT') return 'text-muted-foreground/70';
    if (level === 'LOG' || level === 'INFO') return 'text-emerald-600 dark:text-emerald-400';
    return 'text-foreground/80';
  };

  const levelBadge = (level: LogEntry['level']) => {
    if (level === 'FATAL') return 'bg-red-500/20 text-red-500 dark:text-red-400';
    if (level === 'ERROR') return 'bg-red-500/10 text-red-500 dark:text-red-400';
    if (level === 'WARN') return 'bg-amber-500/10 text-amber-600 dark:text-amber-400';
    if (level === 'LOG' || level === 'INFO') return 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400';
    return '';
  };

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-xl border border-border bg-card shadow-sm">
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between border-b border-border px-4 py-2.5">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-foreground">Container Logs</span>
          <span className="rounded bg-muted px-1.5 py-px font-mono text-[10px] text-muted-foreground">{containerName}</span>
          {isLive && (
            <span className="flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500 dark:bg-emerald-400" />
              Live
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {lines.length > 0 && (
            <button onClick={() => setLines([])}
              className="h-7 rounded-md border border-border bg-transparent px-2.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
              Clear
            </button>
          )}
          <select value={tail} onChange={(e) => setTail(Number(e.target.value))}
            className="h-7 rounded-md border border-border bg-background px-2 text-[11px] text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring">
            {[100, 200, 500, 1000].map(t => <option key={t} value={t}>{t} lines</option>)}
          </select>
          <Button size="sm" variant="outline"
            onClick={() => fetchSnapshot(tail)} disabled={loading}
            className="h-7 gap-1.5 text-xs">
            {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {loading ? 'Fetching…' : 'Fetch'}
          </Button>
          <button onClick={() => setIsLive(v => !v)}
            className={`flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-[11px] font-medium transition-colors ${
              isLive
                ? 'border-red-500/30 bg-red-500/10 text-red-500 dark:text-red-400'
                : 'border-border bg-transparent text-muted-foreground hover:bg-muted hover:text-foreground'
            }`}>
            <Radio className={`h-3 w-3 ${isLive ? 'animate-pulse' : ''}`} />
            {isLive ? 'Stop' : 'Live'}
          </button>
        </div>
      </div>

      {/* Log area */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto p-3 font-mono text-xs [scrollbar-width:thin]">
        {loading && lines.length === 0 ? (
          <div className="flex h-full items-center justify-center gap-2 text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading logs…
          </div>
        ) : lines.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-muted-foreground/50">
            <div className="text-2xl">▤</div>
            <span className="text-xs">No logs loaded — click Fetch or enable Live</span>
          </div>
        ) : (
          <div className="space-y-px">
            {lines.map((entry) => (
              <div key={entry.id}
                className={`group flex items-start gap-3 rounded-sm px-1.5 py-[3px] leading-5 transition-colors hover:bg-muted/40 ${levelColor(entry.level)}`}>
                {/* Timestamp */}
                <span className="w-36 shrink-0 select-none pt-px text-[10px] tabular-nums text-muted-foreground/50">
                  {entry.ts || ''}
                </span>
                {/* Level badge */}
                {entry.level !== 'OTHER' && entry.level !== 'DETAIL' && entry.ts && (
                  <span className={`mt-px shrink-0 rounded px-1.5 py-px text-[9px] font-bold uppercase ${levelBadge(entry.level)}`}>
                    {entry.level}
                  </span>
                )}
                {/* Message */}
                <span className="min-w-0 break-words">{entry.message || entry.raw}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="flex shrink-0 items-center justify-between border-t border-border px-4 py-2">
        <span className="text-[10px] text-muted-foreground/60">
          {lines.length} {lines.length === 1 ? 'line' : 'lines'}
          {isLive ? ' · streaming live' : ' · snapshot'}
        </span>
        {loading && (
          <span className="flex items-center gap-1 text-[10px] text-muted-foreground/60">
            <Loader2 className="h-2.5 w-2.5 animate-spin" /> fetching…
          </span>
        )}
      </div>
    </div>
  );
}

function DatabaseOverview({ db, dbId, socket }: { db: DbInfo; dbId: string; socket: any }) {
  const [connDetails, setConnDetails] = useState<{
    password: string; username: string; connectionString: string; internalConnectionString: string;
    /** True when the server held the password and connection URLs back: only the owner and admins get them. */
    credentialsHidden: boolean;
    publicAccess: boolean; publicAccessExpiresAt: string | null; allowedIps: AllowedIpEntry[];
  } | null>(null);
  const [publicAccessLoading, setPublicAccessLoading] = useState(false);
  const [publicAccessConfirmOpen, setPublicAccessConfirmOpen] = useState(false);
  const [disablePublicConfirmOpen, setDisablePublicConfirmOpen] = useState(false);
  const [fixingApp, setFixingApp] = useState<string | null>(null);
  const [publicAccessDuration, setPublicAccessDuration] = useState<'1h' | '24h' | '7d' | 'never'>('24h');
  const [newIpInput, setNewIpInput] = useState('');
  const [newIpLabel, setNewIpLabel] = useState('');
  const [ipError, setIpError] = useState('');
  const [addingIp, setAddingIp] = useState(false);
  const [usingMyIp, setUsingMyIp] = useState(false);
  const [removingIp, setRemovingIp] = useState<string | null>(null);
  const [confirmRemoveIp, setConfirmRemoveIp] = useState<string | null>(null);
  const [addIpModalOpen, setAddIpModalOpen] = useState(false);
  const [linkedApps, setLinkedApps] = useState<LinkedApp[]>([]);
  const [liveMetrics, setLiveMetrics] = useState<{ cpu: number; mem: number } | null>(null);
  const [metricsLoading, setMetricsLoading] = useState(true);
  const [connections, setConnections] = useState<number | null>(null);
  const [connectionsLoading, setConnectionsLoading] = useState(true);
  const [now, setNow] = useState(Date.now());
  const [snippetLang, setSnippetLang] = useState('prisma');
  const [snippetOpen, setSnippetOpen] = useState(false);

  const isPostgres = db.engine === 'POSTGRES';
  const isMySQL = db.engine === 'MYSQL' || db.engine === 'MARIADB';
  const isClickHouse = db.engine === 'CLICKHOUSE';
  const emptyStateIcon = getEngineIcon(db.engine);
  const port = db.port;

  const formatUptime = (from: string) => {
    const diff = Math.max(0, now - new Date(from).getTime());
    const days  = Math.floor(diff / 86_400_000);
    const hours = Math.floor((diff % 86_400_000) / 3_600_000);
    const mins  = Math.floor((diff % 3_600_000) / 60_000);
    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${mins}m`;
    return `${mins}m`;
  };

  const formatExpiry = (iso: string) => {
    const diff = new Date(iso).getTime() - now;
    if (diff <= 0) return 'any moment now';
    const hours = Math.floor(diff / 3_600_000);
    const mins = Math.floor((diff % 3_600_000) / 60_000);
    if (hours > 0) return `in ${hours}h ${mins}m`;
    return `in ${mins}m`;
  };

  const fetchConnDetails = useCallback(() => {
    return apiCall<{ database: any }>(`/databases/${dbId}`)
      .then((r) => {
        setConnDetails({
          password: r.database.password || '',
          username: r.database.username || '',
          connectionString: r.database.connectionString || '',
          internalConnectionString: r.database.internalConnectionString || '',
          credentialsHidden: !!r.database.credentialsHidden,
          publicAccess: !!r.database.publicAccess,
          publicAccessExpiresAt: r.database.publicAccessExpiresAt || null,
          allowedIps: r.database.allowedIps || [],
        });
      }).catch(() => {});
  }, [dbId]);

  // Connection details + linked apps - only need to load once
  useEffect(() => {
    fetchConnDetails();

    apiCall<{ apps: LinkedApp[] }>(`/databases/${dbId}/linked-apps`)
      .then((r) => setLinkedApps(r.apps)).catch(() => {});
  }, [dbId, fetchConnDetails]);

  // The public-access toggle recreates the container (status flips to
  // 'provisioning' then back to 'running' via the parent's socket listener,
  // which only patches `status` on the `db` prop) - refetch here once it
  // settles so the External URL panel picks up the new password/expiry.
  useEffect(() => {
    if (!socket) return;
    const handleDbUpdated = (data: { id: string; status: string }) => {
      if (data.id === dbId && (data.status === 'running' || data.status === 'error')) {
        fetchConnDetails();
      }
    };
    socket.on('database-updated', handleDbUpdated);
    return () => { socket.off('database-updated', handleDbUpdated); };
  }, [socket, dbId, fetchConnDetails]);

  const appsOverPublic = linkedApps.filter((a) => !a.sameServer);

  const togglePublicAccess = async (enabled: boolean) => {
    setPublicAccessLoading(true);
    try {
      const res = await apiCall<{ ok: boolean; publicAccessExpiresAt: string | null }>(
        `/databases/${dbId}/public-access`,
        { method: 'POST', body: JSON.stringify({ enabled, duration: publicAccessDuration }) }
      );
      setConnDetails((prev) => prev ? { ...prev, publicAccess: enabled, publicAccessExpiresAt: res.publicAccessExpiresAt } : prev);
      showToast.success(
        enabled ? 'Public access enabled' : 'Public access disabled',
        enabled ? 'The database is now reachable from outside.' : 'The database is no longer reachable from outside.'
      );
    } catch (err) {
      showToast.error('Error', err instanceof Error ? err.message : 'Failed to update public access');
    } finally {
      setPublicAccessLoading(false);
      setPublicAccessConfirmOpen(false);
      loadLinkedApps();
    }
  };

  const loadLinkedApps = () => {
    apiCall<{ apps: LinkedApp[] }>(`/databases/${dbId}/linked-apps`)
      .then((r) => setLinkedApps(r.apps)).catch(() => {});
  };

  const fixLink = async (appId: string) => {
    setFixingApp(appId);
    try {
      await apiCall(`/databases/${dbId}/link-app`, { method: 'POST', body: JSON.stringify({ deploymentId: appId }) });
      showToast.success('Address fixed', 'Redeploy the app to apply it.');
      loadLinkedApps();
    } catch (err) {
      showToast.error('Could not fix it', err instanceof Error ? err.message : 'The address could not be updated.');
    } finally {
      setFixingApp(null);
    }
  };

  const addAllowedIp = async (ipToAdd: string) => {
    setIpError('');
    const trimmed = ipToAdd.trim();
    if (!trimmed) return;
    if (!isValidIp(trimmed)) {
      setIpError('Not a valid IPv4 or IPv6 address');
      return;
    }
    if (connDetails?.allowedIps.some((e) => e.ip === trimmed)) {
      setIpError('That IP is already on the allowlist');
      return;
    }
    setAddingIp(true);
    try {
      const res = await apiCall<{ ok: boolean; allowedIps: AllowedIpEntry[] }>(`/databases/${dbId}/allowed-ips`, {
        method: 'POST',
        body: JSON.stringify({ ip: trimmed, label: newIpLabel.trim() || undefined }),
      });
      setConnDetails((prev) => prev ? { ...prev, allowedIps: res.allowedIps } : prev);
      setNewIpInput('');
      setNewIpLabel('');
      setAddIpModalOpen(false);
      showToast.success('IP added', `${trimmed} can now reach this database.`);
    } catch (err) {
      setIpError(err instanceof Error ? err.message : 'Failed to add IP');
    } finally {
      setAddingIp(false);
    }
  };

  const removeAllowedIp = async (ip: string) => {
    setRemovingIp(ip);
    setConfirmRemoveIp(null);
    try {
      const res = await apiCall<{ ok: boolean; allowedIps: AllowedIpEntry[] }>(
        `/databases/${dbId}/allowed-ips/${encodeURIComponent(ip)}`,
        { method: 'DELETE' }
      );
      setConnDetails((prev) => prev ? { ...prev, allowedIps: res.allowedIps } : prev);
      showToast.success('IP removed', `${ip} can no longer reach this database.`);
    } catch (err) {
      showToast.error('Error', err instanceof Error ? err.message : 'Failed to remove IP');
    } finally {
      setRemovingIp(null);
    }
  };

  const useMyCurrentIp = async () => {
    setUsingMyIp(true);
    setIpError('');
    try {
      const res = await apiCall<{ ip: string }>(`/databases/my-ip`);
      setNewIpInput(res.ip);
    } catch {
      setIpError('Could not detect your IP, enter it manually');
    } finally {
      setUsingMyIp(false);
    }
  };

  // Connections + metrics - re-run when status changes
  useEffect(() => {
    if (db.status !== 'running') {
      setConnections(null);
      setConnectionsLoading(false);
      setMetricsLoading(false);
      return;
    }

    // Connections query - delayed 4s to let the DB finish initialising after a start
    const token = typeof window !== 'undefined' ? localStorage.getItem('token') : '';
    const base = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api').replace(/\/api\/?$/, '');
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

    let connRetryTimer: ReturnType<typeof setTimeout> | null = null;

    const fetchConnections = (isRetry = false) => {
      if (isPostgres && db.databaseName) {
        fetch(`${base}/api/databases/${dbId}/query`, {
          method: 'POST', headers,
          body: JSON.stringify({ query: `SELECT count(*)::int AS connections FROM pg_stat_activity WHERE datname = '${db.databaseName}' AND pid <> pg_backend_pid()` }),
        }).then((r) => r.json()).then((data) => {
          const count = data?.rows?.[0]?.connections;
          if (count !== undefined) {
            setConnections(Number(count));
            setConnectionsLoading(false);
          } else if (!isRetry) {
            // Postgres not ready yet (just started) - retry once after 4s
            connRetryTimer = setTimeout(() => fetchConnections(true), 4000);
          } else {
            setConnectionsLoading(false);
          }
        }).catch(() => {
          if (!isRetry) {
            connRetryTimer = setTimeout(() => fetchConnections(true), 4000);
          } else {
            setConnectionsLoading(false);
          }
        });
      } else if (db.engine === 'REDIS' || db.engine === 'VALKEY') {
        fetch(`${base}/api/databases/${dbId}/redis/command`, {
          method: 'POST', headers, body: JSON.stringify({ command: ['INFO', 'clients'] }),
        }).then((r) => r.json()).then((data) => {
          const match = (data?.raw || '').match(/connected_clients:(\d+)/);
          const total = match ? parseInt(match[1], 10) : null;
          if (total !== null) setConnections(Math.max(0, total - 1));
        }).catch(() => {}).finally(() => setConnectionsLoading(false));
      } else if (isMySQL) {
        fetch(`${base}/api/databases/${dbId}/mysql/query`, {
          method: 'POST', headers,
          body: JSON.stringify({ query: "SHOW GLOBAL STATUS LIKE 'Threads_connected'" }),
        }).then((r) => r.json()).then((data) => {
          const row = data?.rows?.find((r: any) => r.Variable_name === 'Threads_connected');
          if (row) setConnections(parseInt(row.Value, 10));
        }).catch(() => {}).finally(() => setConnectionsLoading(false));
      } else if (isClickHouse) {
        fetch(`${base}/api/databases/${dbId}/clickhouse/processes`, { headers: { Authorization: `Bearer ${token}` } })
          .then((r) => r.json()).then((data) => {
            if (data?.processes) setConnections(data.processes.length);
          }).catch(() => {}).finally(() => setConnectionsLoading(false));
      } else {
        setConnectionsLoading(false);
      }
    };

    fetchConnections();

    // Seed metrics from the latest stored server metrics (instant, no polling)
    // Socket subscription below keeps it live after this initial load
    apiCall<{ server: { metrics: any[] } }>(`/servers/${db.server.id}`)
      .then((r) => {
        const latest = r.server?.metrics?.[0];
        if (latest) {
          const dockerStats: any[] = latest.dockerData || latest.dockerStats || [];
          const stats = dockerStats.find(
            (s: any) => s.name === db.containerName || s.name?.includes(db.containerName)
          );
          if (stats) {
            setLiveMetrics({
              cpu: parseFloat(stats.cpu?.replace('%', '')) || 0,
              mem: parseFloat(stats.memPerc?.replace('%', '')) || 0,
            });
          }
        }
        setMetricsLoading(false);
      })
      .catch(() => setMetricsLoading(false));

    return () => {
      if (connRetryTimer) clearTimeout(connRetryTimer);
    };
  }, [dbId, db.status, db.server.id, db.containerName, db.databaseName]);

  // Subscribe to server metrics via socket - this replaces REST polling entirely
  useEffect(() => {
    if (!socket || !db.server) return;
    socket.emit('subscribe', `server-${db.server.id}`);
    const handleMetrics = (data: any) => {
      const stats = data.dockerStats?.find(
        (s: any) => s.name === db.containerName || s.name?.includes(db.containerName)
      );
      if (stats) {
        const cpu = parseFloat(stats.cpu?.replace('%', '')) || 0;
        const mem = parseFloat(stats.memPerc?.replace('%', '')) || 0;
        setLiveMetrics({ cpu, mem });
        setMetricsLoading(false);
      }
    };
    socket.on(`server-metrics-${db.server.id}`, handleMetrics);
    return () => { socket.off(`server-metrics-${db.server.id}`, handleMetrics); };
  }, [socket, db.server?.id, db.containerName]);

  // Uptime ticks every minute
  useEffect(() => {
    if (db.status !== 'running') return;
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, [db.status]);

  // Empty for anyone who is not an owner or admin. The snippets below then show a
  // placeholder instead of a blank string that would look like a bug.
  // With public access off, the public address would only time out.
  const reachableUrl = connDetails?.publicAccess ? connDetails.connectionString : connDetails?.internalConnectionString;
  const connStr = reachableUrl || (connDetails?.credentialsHidden ? '<ask an owner or admin for the connection URL>' : '');
  const internalAddress = (() => {
    try { return new URL(connDetails?.internalConnectionString || ''); } catch { return null; }
  })();
  const snippetHost = !connDetails?.publicAccess && internalAddress ? internalAddress.hostname : db.server.ipAddress;
  const snippetPort = !connDetails?.publicAccess && internalAddress?.port ? internalAddress.port : port;

  const SNIPPETS: Record<string, { label: string; code: string }> = isPostgres ? {
    prisma: {
      label: 'Prisma',
      code: `// schema.prisma\ndatasource db {\n  provider = "postgresql"\n  url      = env("DATABASE_URL")\n}\n\n// .env\nDATABASE_URL="${connStr}"`,
    },
    node: {
      label: 'Node.js (pg)',
      code: `import { Pool } from 'pg';\n\nconst pool = new Pool({\n  connectionString: '${connStr}',\n});\n\nconst { rows } = await pool.query('SELECT NOW()');`,
    },
    python: {
      label: 'Python (psycopg2)',
      code: `import psycopg2\n\nconn = psycopg2.connect('${connStr}')\ncur = conn.cursor()\ncur.execute('SELECT NOW()')\nprint(cur.fetchone())`,
    },
    go: {
      label: 'Go (pgx)',
      code: `import "github.com/jackc/pgx/v5"\n\nconn, _ := pgx.Connect(ctx, "${connStr}")\ndefer conn.Close(ctx)`,
    },
  } : isClickHouse ? {
    node: {
      label: 'Node.js (@clickhouse/client)',
      code: `import { createClient } from '@clickhouse/client';\n\nconst client = createClient({ url: '${connStr}' });\nconst rows = await client.query({ query: 'SELECT 1' });`,
    },
    python: {
      label: 'Python (clickhouse-connect)',
      code: `import clickhouse_connect\n\nclient = clickhouse_connect.get_client(host='${snippetHost}', port=${snippetPort}, username='default', password='***')\nprint(client.query('SELECT 1').result_rows)`,
    },
    curl: {
      label: 'HTTP (curl)',
      code: `curl '${connStr}' \\\n  --user 'default:***' \\\n  --data-binary 'SELECT 1 FORMAT JSON'`,
    },
  } : {
    node: {
      label: 'Node.js (ioredis)',
      code: `import Redis from 'ioredis';\n\nconst redis = new Redis('${connStr}');\nawait redis.set('key', 'value');\nconst val = await redis.get('key');`,
    },
    python: {
      label: 'Python (redis-py)',
      code: `import redis\n\nr = redis.from_url('${connStr}')\nr.set('key', 'value')\nprint(r.get('key'))`,
    },
    go: {
      label: 'Go (go-redis)',
      code: `import "github.com/redis/go-redis/v9"\n\nrdb := redis.NewClient(&redis.Options{\n  Addr:     "${snippetHost}:${snippetPort}",\n  Password: "***",\n})`,
    },
  };

  const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
    <div className="rounded-2xl border border-border bg-card p-5 space-y-4">
      <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">{title}</p>
      {children}
    </div>
  );

  const Field = ({ label, value, mono = true, secret = false }: { label: string; value: string; mono?: boolean; secret?: boolean }) => {
    const [show, setShow] = useState(!secret);
    return (
      <div className="flex items-center justify-between py-1.5 border-b border-border/40 last:border-0 gap-4">
        <span className="text-sm text-muted-foreground shrink-0">{label}</span>
        <div className="flex items-center gap-1.5 min-w-0">
          <span className={`truncate text-sm ${mono ? 'font-mono' : ''}`}>
            {secret && !show ? '••••••••••••' : value}
          </span>
          {secret && (
            <button onClick={() => setShow(!show)} className="shrink-0 text-muted-foreground hover:text-foreground transition-colors">
              {show ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            </button>
          )}
          <button onClick={() => { navigator.clipboard.writeText(value); showToast.success('Copied', label); }}
            className="shrink-0 text-muted-foreground hover:text-foreground transition-colors">
            <Copy className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    );
  };

  // Build a fake ServerMetric array from live docker stats so MetricsCircles can render
  const fakeMetrics = liveMetrics ? [{
    id: 'live', serverId: db.server.id,
    cpuUsage: liveMetrics.cpu, memoryUsage: liveMetrics.mem,
    diskUsage: 0, networkIn: 0, networkOut: 0, timestamp: new Date().toISOString(),
  }] : [];

  return (
    <div className="flex-1 overflow-auto p-4 sm:p-6">
      <div className="flex flex-col gap-4 sm:gap-6 md:flex-row md:items-start">

        {/* ── Left: stat cards + Metrics Circles ── */}
        <div className="w-full md:w-[280px] flex-shrink-0 space-y-3">
          {/* Uptime + Connections - above the gauges */}
          {db.status === 'running' && (
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-2xl border border-border bg-card p-4">
                <p className="text-xs font-medium text-muted-foreground">Uptime</p>
                <p className="mt-1.5 text-xl font-bold tracking-tight text-foreground">
                  {formatUptime(db.updatedAt || db.createdAt)}
                </p>
              </div>
              <div className="rounded-2xl border border-border bg-card p-4">
                <p className="text-xs font-medium text-muted-foreground">Connections</p>
                <p className="mt-1.5 text-xl font-bold tracking-tight text-foreground">
                  {connectionsLoading ? <span className="inline-block h-5 w-8 animate-pulse rounded bg-muted" /> : connections !== null ? connections : '—'}
                </p>
              </div>
            </div>
          )}

          {metricsLoading ? (
            <div className="glass-card grid min-h-[130px] grid-cols-3 gap-3 p-4 md:block md:min-h-[300px] md:space-y-4 md:p-6">
              {[...Array(3)].map((_, i) => <Skeleton key={i} className="h-20 rounded-full md:h-24" />)}
            </div>
          ) : liveMetrics ? (
            <MetricsCircles metrics={fakeMetrics as any} status={db.status === 'running' ? 'online' : 'offline'} />
          ) : (
            <div className="glass-card flex min-h-[300px] flex-col items-center justify-center p-6 text-muted-foreground">
              <Icon icon={emptyStateIcon} className="mb-3 h-8 w-8 opacity-30" />
              {db.status === 'stopped' ? (
                <>
                  <p className="text-sm text-center">Database stopped</p>
                  <p className="mt-1 text-xs opacity-60 text-center">Start the database to resume metrics</p>
                </>
              ) : (
                <>
                  <p className="text-sm text-center">Fetching metrics…</p>
                  <p className="mt-1 text-xs opacity-60 text-center flex items-center gap-1.5">
                    <RefreshCw className="h-3 w-3 animate-spin" /> Waiting for container stats
                  </p>
                </>
              )}
            </div>
          )}
        </div>

        {/* ── Right: Info cards ── */}
        <div className="flex-1 min-w-0 space-y-4">

          {/* Connect to an app: first, because it is what most people came for */}
          <div id="linked-apps" className="scroll-mt-4 rounded-2xl border border-border bg-card p-4 shadow-sm sm:p-6">
            <div className="mb-4 flex items-center justify-between border-b border-border pb-4">
              <div className="flex items-center gap-2">
                <Link2 className="h-4 w-4 text-primary" />
                <h3 className="text-sm font-semibold">Connect to an app</h3>
              </div>
            </div>

            <InjectAppSelector dbId={dbId} engine={db.engine} serverId={db.server.id} publicAccess={!!connDetails?.publicAccess} onLinked={loadLinkedApps} />

            {/* A linked app that is fine is just a name in the dropdown above. One that cannot
                reach the database keeps its row, because that is where it says so and offers Fix. */}
            {linkedApps.some((a) => a.problem) && (
              <div className="mt-4 space-y-2">
                {linkedApps.filter((a) => a.problem).map((app) => (
                  <div key={app.id} className="flex items-center justify-between gap-3 rounded-xl border border-border bg-muted/20 px-4 py-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium">{app.name}</p>
                      <p className="text-xs text-muted-foreground">{app.serverName} · <span className="font-mono">{app.envKey}</span></p>
                      {app.problem === 'wrong-address' && (
                        <p className="mt-1 text-xs text-warning">This app cannot reach the database at the address it has.</p>
                      )}
                      {app.problem === 'public-access-off' && (
                        <p className="mt-1 text-xs text-warning">This app is on another server and public access is off, so it cannot reach the database.</p>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-3">
                      {app.problem === 'wrong-address' && (
                        <Button size="sm" variant="outline" className="h-7 text-xs" disabled={fixingApp === app.id} onClick={() => fixLink(app.id)}>
                          {fixingApp === app.id ? <Loader2 className="h-3 w-3 animate-spin" /> : 'Fix'}
                        </Button>
                      )}
                      <a href={`/dashboard/apps/${app.id}`} className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors">
                        <ExternalLink className="h-3.5 w-3.5" /> Open
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Connection Details */}
          <div className="rounded-2xl border border-border bg-card p-4 shadow-sm sm:p-6">
            <div className="mb-5 flex items-center justify-between border-b border-border pb-4">
              <div className="flex items-center gap-2">
                <Link2 className="h-4 w-4 text-primary" />
                <h3 className="text-sm font-semibold">Connection Details</h3>
              </div>
            </div>
            {connDetails ? (
              <div className="space-y-0">
                {([
                  // With public access off nothing outside can reach the host and port,
                  // so they are not shown, and the address an app can use leads.
                  ...(!connDetails.publicAccess ? internalUrlRow(connDetails.internalConnectionString) : []),
                  ...(connDetails.publicAccess ? [
                    { label: 'HOST', value: db.server.ipAddress },
                    { label: 'PORT', value: String(db.port) },
                  ] : []),
                  ...(db.databaseName ? [{ label: 'DATABASE', value: db.databaseName }] : []),
                  ...(connDetails.username ? [{ label: 'USERNAME', value: connDetails.username }] : []),
                  ...(connDetails.credentialsHidden ? [] : [{ label: 'PASSWORD', value: connDetails.password, secret: true }]),
                  ...(connDetails.publicAccess ? internalUrlRow(connDetails.internalConnectionString) : []),
                ] as { label: string; value: string; secret?: boolean; info?: string }[]).map(({ label, value, secret, info }) => (
                  <FieldRow key={label} label={label} value={value} secret={secret} info={info} />
                ))}

                {connDetails.credentialsHidden && (
                  <p className="flex items-center gap-1.5 border-b border-border/40 py-3 text-xs text-muted-foreground">
                    <Lock className="h-3 w-3 shrink-0" />
                    The password and connection URLs are visible to the owner, team admins and whoever created this database.
                  </p>
                )}

                {/* Public Access - one unified section. Allowed IPs is a
                    filter *within* this, not a sibling feature: it has no
                    on/off state of its own and does nothing until the
                    toggle above it is on, so it's nested (indented, left
                    border) under the same header rather than sitting in
                    its own separate block, which read as two unrelated
                    features. Off by default: the database's port is bound
                    to loopback only, so the URL genuinely doesn't work
                    until enabled. */}
                <div className="py-3 border-b border-border/40 last:border-0">
                  <div className="flex items-center justify-between gap-4 mb-2">
                    <span className="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground shrink-0 flex items-center gap-1.5">
                      {connDetails.publicAccess ? <Unlock className="h-3 w-3" /> : <Lock className="h-3 w-3" />}
                      Public Access
                    </span>
                    <Button
                      size="sm"
                      variant={connDetails.publicAccess ? 'outline' : 'secondary'}
                      disabled={publicAccessLoading}
                      onClick={() => {
                        if (!connDetails.publicAccess) setPublicAccessConfirmOpen(true);
                        else if (appsOverPublic.length > 0) setDisablePublicConfirmOpen(true);
                        else togglePublicAccess(false);
                      }}
                      className="h-7 text-xs"
                    >
                      {publicAccessLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : connDetails.publicAccess ? 'Disable' : 'Enable'}
                    </Button>
                  </div>
                  {connDetails.publicAccess ? (
                    <>
                      {!connDetails.credentialsHidden && (
                      <FieldRow label="URL" value={connDetails.connectionString} secret
                        info="Connect from your own machine or external tools (TablePlus, pgAdmin, DBeaver, local migrations). Do NOT use this inside an app deployed on this server, it points at the public IP, which apps on this server cannot reach." />
                      )}
                      {connDetails.publicAccessExpiresAt ? (
                        <p className="mt-1 flex items-center gap-1 text-[11px] text-muted-foreground">
                          <Clock className="h-3 w-3" />
                          Turns off automatically {formatExpiry(connDetails.publicAccessExpiresAt)}
                        </p>
                      ) : (
                        <p className="mt-1 text-[11px] text-warning">
                          No auto-expiry set, this stays on until you disable it
                        </p>
                      )}
                    </>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      Public access is off. Connecting from your own machine or an app hosted elsewhere (Vercel, Netlify, etc.) won't work until you enable it.
                    </p>
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                {[...Array(4)].map((_, i) => <Skeleton key={i} className="h-8 w-full" />)}
              </div>
            )}
          </div>

          {/* Allowed IPs - a companion to Connection Details above (it only
              matters once Public Access there is on), but broken out into
              its own section since it was crowding that card. */}
          <div className="rounded-2xl border border-border bg-card p-4 shadow-sm sm:p-6">
            <div className="mb-4 flex flex-col items-start justify-between gap-2 border-b border-border pb-4 sm:flex-row sm:items-center">
              <div className="flex items-center gap-2">
                <Shield className="h-4 w-4 text-primary" />
                <h3 className="text-sm font-semibold">Allowed IPs</h3>
              </div>
              {connDetails?.publicAccess && (
                connDetails.allowedIps.length > 0 ? (
                  <span className="flex items-center gap-1 text-[11px] font-medium text-success">
                    <ShieldCheck className="h-3 w-3" />
                    Restricted to {connDetails.allowedIps.length} IP{connDetails.allowedIps.length === 1 ? '' : 's'}
                  </span>
                ) : (
                  <span className="flex items-center gap-1 text-[11px] font-medium text-warning">
                    <ShieldAlert className="h-3 w-3" />
                    Accessible from any IP
                  </span>
                )
              )}
            </div>

            {connDetails ? (
              <>
                {!connDetails.publicAccess && (
                  <p className="mb-3 text-xs text-muted-foreground">
                    Public access is off. Add IPs now, they'll take effect as soon as you enable it above.
                  </p>
                )}

                {connDetails.allowedIps.length === 0 ? (
                  <p className="mb-3 text-xs text-muted-foreground">No IPs added yet. Add one or use your current IP.</p>
                ) : (
                  <div className="mb-3 space-y-1">
                    {connDetails.allowedIps.map(({ ip, label }) => (
                      <div key={ip} className="flex items-center justify-between gap-2 rounded-lg bg-muted/30 px-2.5 py-1.5">
                        <div className="min-w-0 truncate">
                          <span className="font-mono text-xs">{ip}</span>
                          {label && <span className="ml-2 text-[11px] text-muted-foreground">{label}</span>}
                        </div>
                        {confirmRemoveIp === ip ? (
                          <div className="flex shrink-0 items-center gap-2">
                            <button
                              onClick={() => removeAllowedIp(ip)}
                              disabled={removingIp === ip}
                              className="text-[11px] font-medium text-destructive hover:underline"
                            >
                              {removingIp === ip ? 'Removing…' : 'Confirm'}
                            </button>
                            <button onClick={() => setConfirmRemoveIp(null)} className="text-muted-foreground hover:text-foreground">
                              <X className="h-3 w-3" />
                            </button>
                          </div>
                        ) : (
                          <button
                            onClick={() => setConfirmRemoveIp(ip)}
                            className="shrink-0 p-0.5 text-muted-foreground transition-colors hover:text-destructive"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                <Button
                  size="sm" variant="outline" className="h-7 text-xs"
                  onClick={() => { setIpError(''); setAddIpModalOpen(true); }}
                >
                  <Plus className="h-3 w-3 mr-1" /> Add IP
                </Button>
              </>
            ) : (
              <Skeleton className="h-8 w-full" />
            )}
          </div>

          <ConfirmModal
            open={disablePublicConfirmOpen}
            onOpenChange={setDisablePublicConfirmOpen}
            onConfirm={() => { setDisablePublicConfirmOpen(false); togglePublicAccess(false); }}
            variant="danger"
            noPulse
            title="Disable public access?"
            description={`${appsOverPublic.map((a) => a.name).join(', ')} ${appsOverPublic.length === 1 ? 'is' : 'are'} on another server and will lose the connection to this database.`}
            confirmText="Disable it"
          />

          <ConfirmModal
            open={publicAccessConfirmOpen}
            onOpenChange={setPublicAccessConfirmOpen}
            onConfirm={() => togglePublicAccess(true)}
            title="Enable public access?"
            description={
              <div className="space-y-3">
                <div>Lets you connect to this database from outside, like your laptop or an app hosted elsewhere, using its current password.</div>
                <div className="inline-flex items-center gap-1 p-1 rounded-full border border-border bg-foreground/5">
                  {[
                    { value: '1h', label: '1 hour' },
                    { value: '24h', label: '24 hours' },
                    { value: '7d', label: '7 days' },
                    { value: 'never', label: 'Never' },
                  ].map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setPublicAccessDuration(opt.value as typeof publicAccessDuration)}
                      className={cn(
                        'px-3 py-1.5 rounded-full text-xs font-medium normal-case tracking-normal transition-colors',
                        publicAccessDuration === opt.value
                          ? 'bg-background text-foreground shadow-sm'
                          : 'text-muted-foreground hover:text-foreground'
                      )}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <div className={cn('text-xs', publicAccessDuration === 'never' ? 'text-warning' : 'text-muted-foreground')}>
                  {publicAccessDuration === 'never'
                    ? 'Stays on with no reminder until you turn it off.'
                    : 'You\'ll get a warning an hour before it turns off.'}
                </div>
              </div>
            }
            confirmText="Enable public access"
            loading={publicAccessLoading}
            variant="warning"
            icon={<Unlock className="h-6 w-6" />}
          />

          <ConfirmModal
            open={addIpModalOpen}
            onOpenChange={(open) => { setAddIpModalOpen(open); if (!open) { setIpError(''); setNewIpInput(''); setNewIpLabel(''); } }}
            onConfirm={() => addAllowedIp(newIpInput)}
            title="Add allowed IP"
            description={
              <div className="space-y-3">
                <div>Only this IP will be able to reach the database once public access is on.</div>
                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <label className="text-xs font-medium text-foreground">IP address</label>
                    <button
                      type="button"
                      disabled={usingMyIp}
                      onClick={useMyCurrentIp}
                      className="text-[11px] font-medium text-primary hover:underline disabled:opacity-50"
                    >
                      {usingMyIp ? 'Detecting…' : 'Use my current IP'}
                    </button>
                  </div>
                  <Input
                    value={newIpInput}
                    onChange={(e) => { setNewIpInput(e.target.value); setIpError(''); }}
                    placeholder="e.g. 203.0.113.5"
                    className="h-8 text-xs font-mono"
                    autoFocus
                  />
                </div>
                <Input
                  value={newIpLabel}
                  onChange={(e) => setNewIpLabel(e.target.value)}
                  placeholder="Label (optional), e.g. My laptop"
                  className="h-8 text-xs"
                />
                {ipError && <div className="text-[11px] text-destructive">{ipError}</div>}
              </div>
            }
            confirmText="Add IP"
            loading={addingIp}
            variant="info"
            noPulse
          />

          {/* Quick Connect */}
          <div className="rounded-2xl border border-border bg-card overflow-hidden shadow-sm">
            <button onClick={() => setSnippetOpen(!snippetOpen)}
              className="flex w-full items-center justify-between px-5 py-4 hover:bg-accent/30 transition-colors">
              <div className="flex items-center gap-2">
                <Code2 className="h-4 w-4 text-primary" />
                <h3 className="text-sm font-semibold">Quick Connect</h3>
              </div>
              {snippetOpen ? <ChevronUp className="h-4 w-4 text-muted-foreground" /> : <ChevronDown className="h-4 w-4 text-muted-foreground" />}
            </button>
            {snippetOpen && connDetails && (
              <div className="border-t border-border">
                <div className="flex gap-1 border-b border-border p-2">
                  {Object.entries(SNIPPETS).map(([key, { label }]) => (
                    <button key={key} onClick={() => setSnippetLang(key)}
                      className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${snippetLang === key ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:text-foreground'}`}>
                      {label}
                    </button>
                  ))}
                </div>
                <div className="relative">
                  <pre className="overflow-x-auto p-4 font-mono text-xs text-foreground bg-muted/30 leading-relaxed">{SNIPPETS[snippetLang]?.code || ''}</pre>
                  <button onClick={() => { navigator.clipboard.writeText(SNIPPETS[snippetLang]?.code || ''); showToast.success('Copied', 'Snippet copied'); }}
                    className="absolute right-3 top-3 rounded border border-border bg-background p-1.5 text-muted-foreground hover:text-foreground transition-colors">
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>

        </div>
      </div>
    </div>
  );
}

// ── Shared field row ──────────────────────────────────────────────────────────
function internalUrlRow(url: string) {
  return url ? [{
    label: 'APP URL (internal)',
    value: url,
    secret: true,
    info: 'Use this inside an app deployed on THIS server, it uses the private container network. Easiest: use Connect to an app above, which fills this in automatically. Do not use it from your laptop; it only resolves on the server.',
  }] : [];
}

function FieldRow({ label, value, secret, info }: { label: string; value: string; secret?: boolean; info?: string }) {
  const [show, setShow] = useState(!secret);
  return (
    <div className="flex flex-col items-start gap-1.5 border-b border-border/40 py-2.5 last:border-0 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:py-2">
      <span className="flex shrink-0 items-center gap-1 text-[10px] font-semibold uppercase tracking-widest text-muted-foreground sm:w-40 sm:text-[11px]">
        {label}
        {info && (
          <Tooltip delayDuration={100}>
            <TooltipTrigger asChild>
              <span className="cursor-help text-muted-foreground/70 hover:text-foreground transition-colors">
                <Info className="h-3 w-3" />
              </span>
            </TooltipTrigger>
            <TooltipContent side="top" className="max-w-xs text-xs leading-relaxed normal-case tracking-normal font-normal">
              {info}
            </TooltipContent>
          </Tooltip>
        )}
      </span>
      <div className="flex w-full min-w-0 flex-1 items-center gap-1.5 sm:w-auto sm:justify-end">
        <span className="block min-w-0 flex-1 truncate font-mono text-sm text-foreground sm:text-right">
          {secret && !show ? '••••••••••••' : value}
        </span>
        {secret && (
          <button onClick={() => setShow(!show)} className="shrink-0 text-muted-foreground hover:text-foreground transition-colors p-0.5">
            {show ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          </button>
        )}
        <button onClick={() => { navigator.clipboard.writeText(value); showToast.success('Copied', label); }}
          className="shrink-0 text-muted-foreground hover:text-foreground transition-colors p-0.5">
          <Copy className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}

// ── Database Backups ──────────────────────────────────────────────────────────
interface DbBackup {
  id: string; databaseId: string; serverId: string; bucketName: string; s3Key: string;
  size: string | null; status: 'pending' | 'completed' | 'failed'; engine: string;
  isAutomatic: boolean; note: string | null; expiresAt: string | null; createdAt: string;
}

function formatBytes(bytes: string | null): string {
  if (!bytes) return '0 B';
  const n = parseInt(bytes, 10);
  if (n === 0) return '0 B';
  const k = 1024, s = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(n) / Math.log(k));
  return parseFloat((n / Math.pow(k, i)).toFixed(2)) + ' ' + s[i];
}
function formatRelativeTime(d: string): string {
  const diff = Date.now() - new Date(d).getTime();
  const s = Math.floor(diff / 1000);
  if (s < 60) return 'Just now';
  const m = Math.floor(s / 60); if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60); if (h < 24) return `${h}h ago`;
  const dy = Math.floor(h / 24); if (dy < 7) return `${dy}d ago`;
  return new Date(d).toLocaleDateString();
}
function formatExpiresIn(d: string): string {
  const diff = new Date(d).getTime() - Date.now();
  if (diff <= 0) return 'expired';
  const dy = Math.floor(diff / 86_400_000);
  if (dy > 0) return `expires in ${dy}d`;
  const h = Math.floor(diff / 3_600_000);
  return `expires in ${h}h`;
}
function formatDate(d: string): string {
  return new Date(d).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function DatabaseBackups({ dbId, engine, socket, onRestoringChange, initialSchedule, onScheduleChange, isRestoring: externalRestoring, serverName, serverOs }: {
  /** Shown on a backup kept on the server's own disk. */
  serverName?: string;
  serverOs?: string | null;
  dbId: string; engine: string; socket: any;
  onRestoringChange?: (v: boolean) => void;
  initialSchedule?: string | null;
  onScheduleChange?: (s: string | null) => void;
  isRestoring?: boolean;
}) {
  const [backups, setBackups] = useState<DbBackup[]>([]);
  const [loading, setLoading] = useState(true);
  const [triggering, setTriggering] = useState(false);
  const [noteInput, setNoteInput] = useState('');
  const [schedule, setSchedule] = useState<string | null>(initialSchedule ?? null);
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [backupPopoverOpen, setBackupPopoverOpen] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [restoringBackupId, setRestoringBackupId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<DbBackup | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [, setTick] = useState(0);

  // Parent owns the definitive restoring state; sync down when it clears
  const restoring_ = externalRestoring ?? restoring;
  useEffect(() => { if (externalRestoring === false) { setRestoring(false); setRestoringBackupId(null); } }, [externalRestoring]);

  const setRestoringState = (v: boolean) => { setRestoring(v); onRestoringChange?.(v); if (!v) setRestoringBackupId(null); };

  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);

  const load = useCallback(async () => {
    try {
      const res = await apiCall<{ backups: DbBackup[] }>(`/databases/${dbId}/backups`);
      setBackups(res.backups);
    } catch { showToast.error('Error', 'Failed to load backups'); }
    setLoading(false);
  }, [dbId]);

  useEffect(() => { load(); }, [load]);

  // Socket live updates
  useEffect(() => {
    if (!socket) return;
    socket.emit('subscribe', `db-backups-${dbId}`);
    const onUpdate = (b: DbBackup) => {
      setBackups((prev) => prev.map((x) => x.id === b.id ? { ...x, ...b } : x));
    };
    socket.on(`db-backup-update-${dbId}`, onUpdate);
    return () => {
      socket.off(`db-backup-update-${dbId}`, onUpdate);
    };
  }, [socket, dbId]);

  const handleBackupNow = async () => {
    setBackupPopoverOpen(false);
    setTriggering(true);
    const note = noteInput.trim();
    setNoteInput('');
    try {
      const res = await apiCall<{ backup: DbBackup }>(`/databases/${dbId}/backups`, { method: 'POST', body: JSON.stringify({ note: note || null }) });
      setBackups((prev) => [res.backup, ...prev]);
      showToast.success('Backup Started', 'Backup is running in the background');
    } catch (e: any) { showToast.error('Error', e.message || 'Failed to start backup'); }
    setTriggering(false);
  };

  const handleScheduleChange = async (value: string | null) => {
    const previous = schedule;
    setSavingSchedule(true);
    setSchedule(value);
    try {
      await apiCall(`/databases/${dbId}/backup-schedule`, { method: 'PATCH', body: JSON.stringify({ schedule: value }) });
      onScheduleChange?.(value);
    } catch (e: any) {
      showToast.error('Error', e.message || 'Failed to update schedule');
      setSchedule(previous);
    }
    setSavingSchedule(false);
  };

  const handleDownload = async (b: DbBackup) => {
    setDownloadingId(b.id);
    try {
      const res = await apiCall<{ url: string }>(`/databases/${dbId}/backups/${b.id}/download`);
      const link = document.createElement('a');
      link.href = apiHref(res.url);
      link.rel = 'noopener';
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch (e: any) { showToast.error('Download unavailable', e?.message || 'Failed to get download link'); }
    finally { setDownloadingId(null); }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await apiCall(`/databases/${dbId}/backups/${deleteTarget}`, { method: 'DELETE' });
      setBackups((prev) => prev.filter((b) => b.id !== deleteTarget));
      showToast.success('Deleted', 'Backup removed');
    } catch (e: any) { showToast.error('Error', e.message || 'Failed to delete'); throw e; }
    finally { setDeleteTarget(null); }
  };

  const handleRestore = async () => {
    if (!restoreTarget) return;
    const targetId = restoreTarget.id;
    setRestoreTarget(null);
    setRestoringBackupId(targetId);
    setRestoringState(true);
    try {
      await apiCall(`/databases/${dbId}/backups/${targetId}/restore`, { method: 'POST' });
      showToast.success('Restore Started', 'Restoring — this may take a moment');
    } catch (e: any) {
      showToast.error('Error', e.message || 'Failed to start restore');
      setRestoringBackupId(null);
      setRestoringState(false);
    }
    // restoring stays true until socket fires db-restore-result
  };

  const statusConfig = {
    completed: { label: 'Completed', className: 'bg-emerald-500/10 text-emerald-500 border-emerald-500/20' },
    pending:   { label: 'In Progress', className: 'bg-amber-500/10 text-amber-500 border-amber-500/20' },
    failed:    { label: 'Failed', className: 'bg-red-500/10 text-red-500 border-red-500/20' },
  };

  const completed = backups.filter((b) => b.status === 'completed');
  const totalBytes = completed.reduce((s, b) => s + (b.size ? parseInt(b.size, 10) : 0), 0);
  const lastBackup = backups[0] ?? null;

  return (
    <div className="flex flex-1 flex-col overflow-hidden px-4 pb-4 pt-4 sm:px-6 sm:pb-6">
      {/* ── Stat strip ── */}
      <div className="mb-5 grid grid-cols-3 gap-2 sm:gap-3 shrink-0">
        <div className="min-w-0 rounded-2xl border border-border bg-card p-3 sm:p-4">
          <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Total Backups</p>
          {loading ? (
            <div className="mt-1.5 h-7 w-10 animate-pulse rounded bg-muted" />
          ) : (
            <p className="mt-1.5 text-xl font-bold tracking-tight text-foreground sm:text-2xl">{completed.length}</p>
          )}
        </div>
        <div className="min-w-0 rounded-2xl border border-border bg-card p-3 sm:p-4">
          <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Storage Used</p>
          {loading ? (
            <div className="mt-1.5 h-7 w-16 animate-pulse rounded bg-muted" />
          ) : (
            <p className="mt-1.5 break-words text-base font-bold tracking-tight text-foreground sm:text-2xl">{formatBytes(String(totalBytes))}</p>
          )}
        </div>
        <div className="min-w-0 rounded-2xl border border-border bg-card p-3 sm:p-4">
          <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Last Backup</p>
          {loading ? (
            <div className="mt-1.5 h-7 w-20 animate-pulse rounded bg-muted" />
          ) : (
            <p className="mt-1.5 truncate text-base font-bold tracking-tight text-foreground sm:text-2xl">
              {lastBackup ? formatRelativeTime(lastBackup.createdAt) : 'Never'}
            </p>
          )}
        </div>
      </div>

      {/* ── List header ── */}
      <div className="mb-3 flex flex-col items-start justify-between gap-3 sm:flex-row sm:items-center shrink-0">
        <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Recent backups</p>
        <div className="grid w-full grid-cols-2 items-center gap-2 sm:flex sm:w-auto">
          <Select value={schedule ?? 'none'} onValueChange={(v) => handleScheduleChange(v === 'none' ? null : v)} disabled={savingSchedule || restoring_}>
            <SelectTrigger className="h-11 w-full text-xs sm:h-8 sm:w-36">
              {savingSchedule ? <Loader2 className="h-3 w-3 animate-spin" /> : <SelectValue />}
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">No schedule</SelectItem>
              <SelectItem value="daily">Daily</SelectItem>
              <SelectItem value="weekly">Weekly</SelectItem>
              <SelectItem value="monthly">Monthly</SelectItem>
            </SelectContent>
          </Select>
          <Popover open={backupPopoverOpen} onOpenChange={setBackupPopoverOpen}>
            <PopoverTrigger asChild>
              <Button size="sm" disabled={triggering || restoring_} className="h-11 w-full gap-1.5 sm:h-8 sm:w-auto">
                {triggering ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                Back Up Now
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-72 p-3" sideOffset={6}>
              <p className="mb-2 text-xs font-medium text-foreground">Add a note <span className="text-muted-foreground font-normal">(optional)</span></p>
              <input
                autoFocus
                value={noteInput}
                onChange={(e) => setNoteInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') handleBackupNow(); }}
                placeholder="e.g. before deploying v2"
                maxLength={120}
                className="mb-3 h-8 w-full rounded-lg border border-border bg-transparent px-3 text-xs text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:ring-1 focus:ring-ring"
              />
              <Button size="sm" className="w-full h-8 gap-1.5" onClick={handleBackupNow}>
                <Play className="h-3.5 w-3.5" /> Back Up Now
              </Button>
            </PopoverContent>
          </Popover>
        </div>
      </div>

      {loading ? (
        <div className="space-y-2">
          {[...Array(4)].map((_, i) => (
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
        <div className="flex flex-col items-center justify-center rounded-xl py-16 text-center">
          <HardDrive className="mb-3 h-8 w-8 text-muted-foreground/30" />
          <p className="text-sm font-medium text-muted-foreground">No backups yet</p>
          <p className="mt-1 text-xs text-muted-foreground/60">Click "Back Up Now" to create your first backup</p>
        </div>
      ) : (
        <div className="space-y-2 overflow-y-auto">
          {backups.map((b) => {
            const sc = statusConfig[b.status] ?? statusConfig.pending;
            const isPending = b.status === 'pending';
            const isFailed = b.status === 'failed';

            if (isPending) {
              return (
                <div key={b.id} className="flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3 animate-pulse">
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
              <div key={b.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card px-3 py-3 transition-all hover:border-primary/40 hover:shadow-sm sm:flex-nowrap sm:px-4">
                {/* DB icon */}
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-border bg-muted/40">
                  <Icon icon={getEngineIcon(b.engine)} className="h-4 w-4" />
                </div>

                {/* Date + meta */}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-foreground">{formatDate(b.createdAt)}</span>
                    {/* Status dot with tooltip */}
                    <TooltipProvider delayDuration={100}>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <div className={`h-2 w-2 rounded-full cursor-default ${isFailed ? 'bg-red-500' : 'bg-emerald-500'}`} />
                        </TooltipTrigger>
                        <TooltipContent side="top" className="z-50 text-xs">
                          {sc.label}
                        </TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  </div>
                  <div className="mt-0.5 flex items-center gap-2.5 text-[11px] text-muted-foreground">
                    <span>{formatRelativeTime(b.createdAt)}</span>
                    {b.isAutomatic && <><span className="opacity-30">·</span><span className="text-primary/70">auto</span></>}
                    {b.size && b.status === 'completed' && (
                      <><span className="opacity-30">·</span><span>{formatBytes(b.size)}</span></>
                    )}
                    {b.expiresAt && b.status === 'completed' && (
                      <><span className="opacity-30">·</span><span>{formatExpiresIn(b.expiresAt)}</span></>
                    )}
                    {b.bucketName?.startsWith('local:') && (
                      <><span className="opacity-30">·</span><span className="flex items-center gap-1" title="Kept on this server's own disk, so it is lost if the server is. Connect storage in Settings to keep copies elsewhere."><Icon icon={getOsIcon(serverOs)} className="h-2.5 w-2.5 shrink-0" />{serverName || 'This server'}</span></>
                    )}
                    {b.note && (
                      <><span className="opacity-30">·</span>
                      <span className={`flex items-center gap-1 ${isFailed ? 'text-red-400/80' : 'text-primary/70'}`} title={b.note}>
                        <MessageSquare className="h-2.5 w-2.5 shrink-0" />
                        <span className="truncate max-w-[220px] italic">{b.note}</span>
                      </span></>
                    )}
                  </div>
                </div>

                {/* Actions - always visible */}
                <div className="ml-auto flex shrink-0 items-center gap-1">
                  {b.status === 'completed' && (
                    <Button variant="ghost" size="icon" className="h-7 w-7" title="Download" disabled={restoring_ || downloadingId === b.id} onClick={() => handleDownload(b)}>
                      {downloadingId === b.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                    </Button>
                  )}
                  {b.status === 'completed' && (
                    <Button variant="ghost" size="icon" className="h-7 w-7" title="Restore" disabled={restoring_} onClick={() => setRestoreTarget(b)}>
                      {restoringBackupId === b.id
                        ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        : <RotateCcw className="h-3.5 w-3.5" />}
                    </Button>
                  )}
                  <Button variant="ghost" size="icon" className="h-7 w-7 hover:text-red-500" title="Delete" disabled={restoring_} onClick={() => setDeleteTarget(b.id)}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <ConfirmModal
        open={!!deleteTarget}
        onOpenChange={(v) => { if (!v) setDeleteTarget(null); }}
        onConfirm={handleDelete}
        title="Delete Backup"
        description="This permanently deletes the backup from S3. This cannot be undone."
        confirmText="Delete"
        variant="danger"
      />
      <ConfirmModal
        open={!!restoreTarget}
        onOpenChange={(v) => { if (!v) setRestoreTarget(null); }}
        onConfirm={handleRestore}
        title="Restore Database"
        description={restoreTarget ? `This will overwrite ALL current data with the backup from ${formatDate(restoreTarget.createdAt)}. The database will briefly restart and any changes made after that backup will be lost.` : ''}
        confirmText="Yes, overwrite & restore"
        variant="warning"
      />
    </div>
  );
}

// ── Database Settings ─────────────────────────────────────────────────────────
function DatabaseSettings({ db, dbId, onRename, onStatusChange }: { db: DbInfo; dbId: string; onRename: (name: string) => void; onStatusChange: (status: string) => void }) {
  const router = useRouter();
  const [name, setName] = useState(db.name);
  const [savingName, setSavingName] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [starting, setStarting] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [deleting, setDeleting] = useState(false);

  const handleSaveName = async () => {
    if (!name.trim() || name === db.name) return;
    setSavingName(true);
    try {
      await apiCall(`/databases/${dbId}`, { method: 'PATCH', body: JSON.stringify({ name: name.trim() }) } as any);
      onRename(name.trim());
      showToast.success('Saved', 'Database renamed');
    } catch { showToast.error('Error', 'Failed to rename'); }
    setSavingName(false);
  };

  const handleStop = async () => {
    setStopping(true);
    try {
      await apiCall(`/databases/${dbId}/stop`, { method: 'POST' } as any);
      onStatusChange('stopped');
      showToast.success('Stopped', `${db.name} has been stopped`);
    } catch { showToast.error('Error', 'Failed to stop'); }
    setStopping(false);
  };

  const handleStart = async () => {
    setStarting(true);
    try {
      await apiCall(`/databases/${dbId}/start`, { method: 'POST' } as any);
      onStatusChange('running');
      showToast.success('Started', `${db.name} is starting up`);
    } catch { showToast.error('Error', 'Failed to start'); }
    setStarting(false);
  };

  const handleDelete = async () => {
    setDeleting(true);
    try {
      await apiCall(`/databases/${dbId}?deleteData=true`, { method: 'DELETE' } as any);
      showToast.success('Deleted', `${db.name} removed`);
      router.push('/dashboard/databases');
    } catch { showToast.error('Error', 'Failed to delete'); }
    setDeleting(false);
  };

  const isPostgres = db.engine === 'POSTGRES';

  return (
    <div className="flex-1 overflow-auto p-4 sm:p-6">
      <div className="space-y-5">

        {/* ── General ── */}
        <div className="rounded-2xl border border-border bg-card p-4 shadow-sm sm:p-6">
          <div className="mb-6 flex items-start gap-4">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-500">
              <Icon icon="mdi:cog-outline" className="h-6 w-6" />
            </div>
            <div>
              <h3 className="text-lg font-bold">General Settings</h3>
              <p className="text-sm text-muted-foreground">Database name and metadata</p>
            </div>
          </div>
          <div className="space-y-5">
            <div className="space-y-2">
              <Label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Display Name</Label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input value={name} onChange={(e) => setName(e.target.value)}
                  placeholder="Database name"
                  className="h-11 rounded-xl border-border bg-muted/50 focus-visible:ring-emerald-500" />
                <Button onClick={handleSaveName} disabled={savingName || name === db.name || !name.trim()}
                  className="h-11 w-full rounded-xl bg-emerald-500 px-6 font-semibold hover:bg-emerald-600 sm:w-auto">
                  {savingName ? 'Saving…' : 'Save'}
                </Button>
              </div>
            </div>
          </div>
        </div>

        {/* ── Danger Zone ── */}
        <div className="rounded-2xl border border-destructive/20 bg-destructive/5 p-4 sm:p-6 space-y-0">
          <div className="mb-5 flex items-start gap-4 border-b border-destructive/10 pb-5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-destructive/10 text-destructive">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-lg font-bold">Danger Zone</h3>
              <p className="text-sm text-muted-foreground">Irreversible and destructive actions</p>
            </div>
          </div>

          {db.status === 'stopped' ? (
            <div className="flex flex-col items-start justify-between gap-3 py-4 border-b border-destructive/10 sm:flex-row">
              <div>
                <p className="text-sm font-semibold">Start Database</p>
                <p className="text-xs text-muted-foreground mt-1">Resume the stopped container. All existing data will be available immediately.</p>
              </div>
              <Button variant="outline" size="sm" disabled={starting} onClick={handleStart}
                className="h-11 w-full shrink-0 border-emerald-500/30 text-emerald-500 hover:bg-emerald-500/10 sm:h-9 sm:w-auto">
                {starting ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Play className="mr-1.5 h-4 w-4" />}
                Start Database
              </Button>
            </div>
          ) : db.status === 'running' ? (
            <div className="flex flex-col items-start justify-between gap-3 py-4 border-b border-destructive/10 sm:flex-row">
              <div>
                <p className="text-sm font-semibold">Stop Database</p>
                <p className="text-xs text-muted-foreground mt-1">Stop the container. All data is preserved and the database can be restarted at any time.</p>
              </div>
              <Button variant="outline" size="sm" disabled={stopping} onClick={handleStop}
                className="h-11 w-full shrink-0 border-destructive/30 text-destructive hover:bg-destructive/10 sm:h-9 sm:w-auto">
                {stopping ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Square className="mr-1.5 h-4 w-4" />}
                Stop Database
              </Button>
            </div>
          ) : null}

          <div className="flex flex-col items-start justify-between gap-3 pt-4 sm:flex-row">
            <div>
              <p className="text-sm font-semibold">Delete Database</p>
              <p className="text-xs text-muted-foreground mt-1">Permanently stops the container and deletes all stored data. This action cannot be undone.</p>
            </div>
            <Button variant="destructive" size="sm" className="h-11 w-full shrink-0 sm:h-9 sm:w-auto" onClick={() => setDeleteOpen(true)}>
              <Trash2 className="mr-1.5 h-4 w-4" /> Delete Database
            </Button>
          </div>
        </div>

      </div>

      <ConfirmModal
        open={deleteOpen}
        onOpenChange={(o) => { if (!o) { setDeleteOpen(false); setDeleteConfirm(''); } }}
        variant="danger"
        title="Delete Database?"
        description={<>This will permanently delete <strong>{db.name}</strong> and all its data. This cannot be undone.</>}
        requireTyped={db.name}
        confirmText={deleting ? 'Deleting…' : 'Delete Database'}
        loading={deleting}
        onConfirm={handleDelete}
      />
    </div>
  );
}

export default function DatabaseDataPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const isMobile = useIsMobile();
  const [db, setDb] = useState<DbInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedTable, setSelectedTable] = useState<TableRow | null>(null);
  const [selectedKey, setSelectedKey] = useState<RedisKey | null>(null);
  const [dbIndex, setDbIndex] = useState(0);
  const [keyListKey, setKeyListKey] = useState(0);
  const [addKeyOpen, setAddKeyOpen] = useState(false);
  const [selectedMysqlTable, setSelectedMysqlTable] = useState<string | null>(null);
  const [selectedClickHouseTable, setSelectedClickHouseTable] = useState<ClickHouseTableRef | null>(null);
  const [selectedCollection, setSelectedCollection] = useState<string | null>(null);
  const [mongoNewCollectionOpen, setMongoNewCollectionOpen] = useState(false);
  const [mongoCollectionRefreshKey, setMongoCollectionRefreshKey] = useState(0);
  const [mongoCountAdjust, setMongoCountAdjust] = useState<Record<string, number>>({});
  const [newKey, setNewKey] = useState('');
  const [newValue, setNewValue] = useState('');
  const [newType, setNewType] = useState('string');
  const [addingKey, setAddingKey] = useState(false);

  const handleAddKey = async () => {
    if (!newKey.trim() || !newValue.trim()) return;
    setAddingKey(true);
    try {
      const commandMap: Record<string, string[]> = {
        string: ['SET', newKey, newValue],
        list: ['RPUSH', newKey, newValue],
        set: ['SADD', newKey, newValue],
        hash: ['HSET', newKey, 'field', newValue],
      };
      await apiCall(`/databases/${id}/redis/command`, {
        method: 'POST',
        body: JSON.stringify({ command: commandMap[newType] || ['SET', newKey, newValue], dbIndex }),
      });
      showToast.success('Key added', `"${newKey}" saved`);
      setNewKey(''); setNewValue(''); setNewType('string'); setAddKeyOpen(false);
      setKeyListKey(k => k + 1);
    } catch { showToast.error('Error', 'Failed to add key'); }
    finally { setAddingKey(false); }
  };
  const [activeTab, setActiveTab] = useState('overview');
  const [importOpen, setImportOpen] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const [rowCountAdjust, setRowCountAdjust] = useState<Record<string, number>>({});
  const [tableListRefreshKey, setTableListRefreshKey] = useState(0);
  const { socket } = useSocket();
  const [slowQueryAlert, setSlowQueryAlert] = useState<{ count: number; queries: { pid: string; duration: string; query: string }[] } | null>(null);

  useEffect(() => {
    apiCall<{ database: DbInfo }>(`/databases/${id}`).then((r) => {
      setDb(r.database);
    }).catch(() => {
      showToast.error('Error', 'Database not found');
      router.push('/dashboard/databases');
    }).finally(() => setLoading(false));
  }, [id]);

  // Listen for slow query alerts from the monitor
  useEffect(() => {
    if (!socket) return;
    const handleAlert = (data: { databaseId: string; count: number; queries: any[] }) => {
      if (data.databaseId === id) setSlowQueryAlert({ count: data.count, queries: data.queries });
    };
    socket.on('slow-query-alert', handleAlert);
    return () => { socket.off('slow-query-alert', handleAlert); };
  }, [socket, id]);

  // Restore result listener lives here so it persists across tab switches
  useEffect(() => {
    if (!socket) return;
    const onRestore = ({ status, message }: { status: string; message: string }) => {
      setIsRestoring(false);
      setRowCountAdjust({});
      setMongoCountAdjust({});
      setSelectedTable(null);
      setSelectedCollection(null);
      setSelectedKey(null);
      setTableListRefreshKey((k) => k + 1);
      setMongoCollectionRefreshKey((k) => k + 1);
      setKeyListKey((k) => k + 1);
      if (status === 'completed') showToast.success('Restore', 'Database restore completed');
      else showToast.error('Restore Failed', message || 'Restore failed');
    };
    socket.on(`db-restore-result-${id}`, onRestore);
    return () => { socket.off(`db-restore-result-${id}`, onRestore); };
  }, [socket, id]);

  // Live status updates (stop/start)
  useEffect(() => {
    if (!socket) return;
    const handleDbUpdated = (data: { id: string; status: string }) => {
      if (data.id !== id) return;
      setDb((prev) => {
        if (!prev) return prev;
        // Only treat this as "just came back online" (and bump the uptime
        // basis) when status is actually *transitioning* into running from
        // something else - not when it was already running and stays
        // running, which is what a public-access toggle now looks like
        // (a firewall-only flip, no restart). Confirmed live: without this
        // check, toggling public access on an already-running database
        // briefly showed "Uptime 0m" until a refresh corrected it.
        const justCameOnline = data.status === 'running' && prev.status !== 'running';
        return { ...prev, status: data.status, ...(justCameOnline ? { updatedAt: new Date().toISOString() } : {}) };
      });
    };
    socket.on('database-updated', handleDbUpdated);
    return () => { socket.off('database-updated', handleDbUpdated); };
  }, [socket, id]);

  if (loading) return (
    <div className="-mx-4 -mt-20 flex flex-col pt-14 sm:-mx-6" style={{ height: '100dvh' }}>
      {/* Header skeleton */}
      <div className="mb-4 flex shrink-0 items-start justify-between px-4 pt-4 sm:px-6 sm:pt-6">
        <div className="flex items-center gap-4">
          <Skeleton className="h-14 w-14 rounded-2xl" />
          <div className="space-y-2">
            <Skeleton className="h-7 w-48 rounded-lg" />
            <div className="flex gap-2">
              <Skeleton className="h-5 w-24 rounded-full" />
              <Skeleton className="h-5 w-20 rounded-full" />
            </div>
          </div>
        </div>
      </div>
      {/* Tabs skeleton */}
      <div className="grid shrink-0 grid-cols-4 gap-1 border-b border-border px-4 sm:flex sm:px-6">
        {[...Array(5)].map((_, i) => <Skeleton key={i} className="h-9 w-20 rounded-t-lg" />)}
      </div>
      {/* Content skeleton */}
      <div className="flex flex-1 flex-col gap-4 p-4 sm:gap-6 sm:p-6 md:flex-row">
        <div className="w-full space-y-3 md:w-[280px]">
          <div className="grid grid-cols-2 gap-3">
            <Skeleton className="h-20 rounded-2xl" />
            <Skeleton className="h-20 rounded-2xl" />
          </div>
          <Skeleton className="h-[300px] rounded-2xl" />
        </div>
        <div className="flex-1 space-y-4">
          <Skeleton className="h-48 rounded-2xl" />
          <Skeleton className="h-32 rounded-2xl" />
        </div>
      </div>
    </div>
  );

  if (!db) return null;

  const isPostgres = db.engine === 'POSTGRES';
  const isMariaDB = db.engine === 'MARIADB';
  const isMySQL = db.engine === 'MYSQL' || isMariaDB;
  const isMongo = db.engine === 'MONGODB';
  const isRedis = db.engine === 'REDIS' || db.engine === 'VALKEY';
  const isClickHouse = db.engine === 'CLICKHOUSE';
  const engineIcon = getEngineIcon(db.engine);

  // Viewers see the database, not the data in it: no data, console, query log or
  // variables. The API refuses those to them too; this just stops offering them.
  const canOpenData = db?.canOpenData !== false;
  const DB_TABS = [
    { key: 'overview',  label: 'Overview'  },
    ...(canOpenData ? [{ key: 'data', label: 'Data' }] : []),
    ...(canOpenData && (isPostgres || isMySQL || isClickHouse || isMongo) ? [{ key: 'console', label: 'Console' }] : []),
    ...(canOpenData && isClickHouse ? [{ key: 'query-log', label: 'Query Log' }] : []),
    { key: 'logs',      label: 'Logs'      },
    ...(canOpenData && isRedis ? [{ key: 'variables', label: 'Variables' }] : []),
    { key: 'backups',   label: 'Backups'   },
    { key: 'settings',  label: 'Settings'  },
  ];

  return (
    <div className="-mx-4 -mt-20 flex flex-col pt-14 duration-500 animate-in fade-in slide-in-from-left-4 fill-mode-both sm:-mx-6" style={{ height: '100dvh' }}>
      {/* ── Page Header - matches app/server detail style ── */}
      <div className="mb-4 flex shrink-0 items-start justify-between gap-3 px-4 pt-4 sm:px-6 sm:pt-6">
        <div className="flex min-w-0 flex-1 items-center gap-3 sm:gap-4">
          {/* Engine avatar */}
          <div className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl shadow-sm sm:h-14 sm:w-14 ${isPostgres ? 'bg-blue-500/10' : isMariaDB ? 'bg-rose-600/10' : isMySQL ? 'bg-sky-600/10' : isMongo ? 'bg-green-500/10' : isClickHouse ? 'bg-yellow-400/10' : db.engine === 'VALKEY' ? 'bg-violet-500/10' : 'bg-red-500/10'}`}>
            <Icon icon={engineIcon} className="h-7 w-7 sm:h-8 sm:w-8" />
          </div>
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-2 sm:gap-3">
              <h1 className="truncate text-xl font-bold tracking-tight text-foreground sm:text-2xl">{db.name}</h1>
              <StatusDot
                status={db.status === 'running' ? 'deployed' : db.status === 'provisioning' ? 'deploying' : 'failed'}
                label={db.status.charAt(0).toUpperCase() + db.status.slice(1)}
                className="mt-1"
              />
            </div>
            <div className="mt-1.5 flex items-center gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                <Icon icon={engineIcon} className="h-3 w-3" />
                {db.engine} {db.version}
              </span>
              <span className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                <Icon icon={getOsIcon(db.server.os)} className="h-3 w-3" />
                {db.server.name}
              </span>
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1 sm:mt-1">
          <Button variant="ghost" size="icon" className="h-10 w-10 shrink-0 text-muted-foreground hover:text-foreground sm:h-8 sm:w-8"
            onClick={() => router.refresh()}>
            <RefreshCw className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <Sheet open={importOpen} onOpenChange={setImportOpen}>
        {/* Focus the address field, not the first focusable element: that is the
            (i) beside its label, and its tooltip opens on focus as the sheet slides in. */}
        <SheetContent className="flex flex-col gap-0 p-0 sm:max-w-[600px]"
          onOpenAutoFocus={(e) => { e.preventDefault(); document.getElementById('import-url')?.focus(); }}>
          <SheetHeader className="shrink-0 border-b bg-muted/20 p-6">
            <SheetTitle>Import data into {db.name}</SheetTitle>
            <SheetDescription>Copy a database from Railway, Supabase, Neon, Render or anywhere else</SheetDescription>
          </SheetHeader>
          <ImportDataSheet
            dbId={db.id} dbName={db.name} engine={db.engine} onClose={() => setImportOpen(false)}
            // The Data tab loaded its lists before the copy; show what arrived.
            onImported={() => {
              setRowCountAdjust({}); setMongoCountAdjust({});
              setSelectedTable(null); setSelectedMysqlTable(null); setSelectedCollection(null); setSelectedKey(null);
              setTableListRefreshKey((k) => k + 1); setMongoCollectionRefreshKey((k) => k + 1); setKeyListKey((k) => k + 1);
            }}
            onOpenLinkedApps={() => {
              setImportOpen(false); setActiveTab('overview');
              setTimeout(() => document.getElementById('linked-apps')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 300);
            }}
          />
        </SheetContent>
      </Sheet>

      {/* ── Tab bar - matches app/server detail style ── */}
      <div className="mb-0 shrink-0 px-4 sm:px-6">
        <div className="mb-0 flex-shrink-0 rounded-2xl border border-border bg-card p-1.5 shadow-sm">
          <div className="flex items-center justify-between gap-1.5">
            <div className="grid h-auto w-full grid-cols-4 items-center gap-0.5 rounded-xl bg-muted/50 p-1 xl:inline-flex xl:w-auto">
              {DB_TABS.map((tab) => (
                <button key={tab.key} onClick={() => setActiveTab(tab.key)}
                  className={`relative min-w-0 rounded-lg px-1.5 py-2 text-[11px] font-medium transition-all duration-150 hover:text-foreground sm:px-3 sm:text-sm xl:px-4 xl:py-1.5 ${
                    activeTab === tab.key
                      ? 'bg-background text-foreground shadow-sm'
                      : 'text-muted-foreground'
                  }`}>
                  {tab.label}
                </button>
              ))}
            </div>
            {canOpenData && db.engine !== 'CLICKHOUSE' && db.engine !== 'RABBITMQ' && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="outline" size="icon" onClick={() => setImportOpen(true)} aria-label="Import data" className="h-11 w-11 shrink-0 sm:h-9 sm:w-9">
                    <Icon icon="tabler:database-import" className="h-4 w-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Import data</TooltipContent>
              </Tooltip>
            )}
          </div>
        </div>
      </div>

      {/* Slow query alert banner */}
      {slowQueryAlert && (
        <div className="mx-4 mt-3 flex items-start gap-3 rounded-2xl border border-destructive/20 bg-destructive/5 px-4 py-3 sm:mx-6">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold text-destructive">
              {slowQueryAlert.count} slow {slowQueryAlert.count === 1 ? 'query' : 'queries'} detected
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {slowQueryAlert.queries[0]?.duration} — <span className="font-mono">{slowQueryAlert.queries[0]?.query.slice(0, 80)}…</span>
            </p>
          </div>
          <button onClick={() => setSlowQueryAlert(null)} className="shrink-0 text-muted-foreground hover:text-foreground transition-colors">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Overview tab */}
      {activeTab === 'overview' && (
        <DatabaseOverview db={db} dbId={id} socket={socket} />
      )}

      {/* Console tab */}
      {activeTab === 'console' && db?.status !== 'running' && (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 pb-4 pt-4 text-center sm:px-6 sm:pb-6">
          <Icon icon={engineIcon} className="h-10 w-10 opacity-25" />
          <p className="text-sm font-medium text-muted-foreground">Database is stopped</p>
          <p className="text-xs text-muted-foreground/60">Start the database from the Settings tab to use the console</p>
        </div>
      )}
      {activeTab === 'console' && db?.status === 'running' && (
        <div className="flex-1 overflow-hidden px-4 pb-4 pt-4 sm:px-6 sm:pb-6">
          <div className="h-full overflow-hidden rounded-xl border border-border">
            {isClickHouse ? (
              <ClickHouseConsole dbId={id} />
            ) : isMongo ? (
              <MongoConsole dbId={id} />
            ) : (
              <SQLConsole dbId={id} endpoint={isMySQL ? `/databases/${id}/mysql/query` : `/databases/${id}/query`} fullscreen />
            )}
          </div>
        </div>
      )}

      {/* Query Log tab (ClickHouse only) */}
      {activeTab === 'query-log' && isClickHouse && db?.status !== 'running' && (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center px-6 pb-6 pt-4">
          <Icon icon="simple-icons:clickhouse" className="h-10 w-10 opacity-25" />
          <p className="text-sm font-medium text-muted-foreground">Database is stopped</p>
          <p className="text-xs text-muted-foreground/60">Start the database from the Settings tab to view query log</p>
        </div>
      )}
      {activeTab === 'query-log' && db?.status === 'running' && isClickHouse && (
        <ClickHouseQueryLog dbId={id} />
      )}

      {/* Logs tab */}
      {activeTab === 'logs' && db && (
        <div className="flex flex-1 flex-col overflow-hidden px-4 pb-4 pt-4 sm:px-6 sm:pb-6">
          <DatabaseLogs dbId={id} serverId={db.server.id} containerName={db.containerName} />
        </div>
      )}

      {/* Variables tab */}
      {activeTab === 'variables' && db && db.status !== 'running' && (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 pb-4 pt-4 text-center sm:px-6 sm:pb-6">
          <Icon icon={engineIcon} className="h-10 w-10 opacity-25" />
          <p className="text-sm font-medium text-muted-foreground">Database is stopped</p>
          <p className="text-xs text-muted-foreground/60">Start the database from the Settings tab to view variables</p>
        </div>
      )}
      {activeTab === 'variables' && db && db.status === 'running' && (
        <div className="flex flex-1 flex-col overflow-hidden px-4 pb-4 pt-4 sm:px-6 sm:pb-6">
          {db.engine === 'REDIS' || db.engine === 'VALKEY' ? (
            <DatabaseVariables dbId={id} />
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center text-center">
              <Database className="mb-3 h-8 w-8 text-muted-foreground/30" />
              <p className="text-sm font-medium text-muted-foreground">Not available for PostgreSQL</p>
              <p className="mt-1 text-xs text-muted-foreground/60">Runtime variables are only shown for Redis/Valkey databases.</p>
            </div>
          )}
        </div>
      )}

      {/* Backups tab */}
      {activeTab === 'backups' && db && (
        <DatabaseBackups dbId={id} serverName={db.server?.name} serverOs={db.server?.os} engine={db.engine} socket={socket} onRestoringChange={setIsRestoring} isRestoring={isRestoring} initialSchedule={db.backupSchedule} onScheduleChange={(s) => setDb((prev) => prev ? { ...prev, backupSchedule: s } : prev)} />
      )}

      {/* Settings tab */}
      {activeTab === 'settings' && db && (
        <DatabaseSettings db={db} dbId={id} onRename={(n) => setDb((prev) => prev ? { ...prev, name: n } : prev)} onStatusChange={(s) => setDb((prev) => prev ? { ...prev, status: s, ...(s === 'running' ? { updatedAt: new Date().toISOString() } : {}) } : prev)} />
      )}

      {/* Body */}
      {activeTab === 'data' && db?.status !== 'running' && (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-4 pb-4 pt-4 text-center sm:px-6 sm:pb-6">
          <Icon icon={engineIcon} className="h-10 w-10 opacity-25" />
          <p className="text-sm font-medium text-muted-foreground">Database is stopped</p>
          <p className="text-xs text-muted-foreground/60">Start the database from the Settings tab to access data</p>
        </div>
      )}

      {activeTab === 'data' && db?.status === 'running' && (
      <div className="relative flex-1 overflow-hidden px-4 pb-4 pt-4 sm:px-6 sm:pb-6">
        {isRestoring ? (
          <div className="flex h-full flex-col items-center justify-center gap-4 rounded-2xl border border-border bg-muted/10 text-center">
            {/* Engine icon with animated restore ring */}
            <div className="relative flex h-20 w-20 items-center justify-center">
              {/* Spinning arc */}
              <svg className="absolute inset-0 h-full w-full animate-spin" viewBox="0 0 80 80" fill="none" style={{ animationDuration: '1.4s' }}>
                <circle cx="40" cy="40" r="34" stroke="currentColor" strokeWidth="3" strokeDasharray="80 134" strokeLinecap="round" className="text-primary/60" />
              </svg>
              {/* Counter-rotating small dot */}
              <svg className="absolute inset-0 h-full w-full animate-spin" viewBox="0 0 80 80" fill="none" style={{ animationDuration: '1.4s', animationDirection: 'reverse' }}>
                <circle cx="40" cy="6" r="4" className="fill-primary/80" />
              </svg>
              {/* Engine icon center */}
              <Icon icon={engineIcon} className="h-9 w-9 drop-shadow-sm" />
            </div>
            <div className="flex flex-col gap-1">
              <p className="text-sm font-semibold text-foreground">Restoring database…</p>
              <p className="text-xs text-muted-foreground">Do not close this page — data will be available once complete</p>
            </div>
          </div>
        ) : (
        <div className="h-full overflow-hidden rounded-xl border border-border">
        <ResizablePanelGroup direction={isMobile ? 'vertical' : 'horizontal'} className="h-full">
          {/* Left sidebar */}
          <ResizablePanel defaultSize={isMobile ? 35 : 18} minSize={isMobile ? 22 : 12} maxSize={isMobile ? 55 : 30} className="border-b border-border md:border-b-0 md:border-r">
            {isPostgres ? (
              <PgTableList
                dbId={id}
                selectedTable={selectedTable?.table_name ?? null}
                onSelect={setSelectedTable}
                rowCountAdjust={rowCountAdjust}
                refreshKey={tableListRefreshKey}
              />
            ) : isMySQL ? (
              <MysqlTableList key={tableListRefreshKey} dbId={id} selectedTable={selectedMysqlTable} onSelect={setSelectedMysqlTable} />
            ) : isClickHouse ? (
              <ClickHouseTableList dbId={id} selected={selectedClickHouseTable} onSelect={setSelectedClickHouseTable} />
            ) : isMongo ? (
              <MongoCollectionList dbId={id} selectedCollection={selectedCollection} onSelect={setSelectedCollection} onNewCollection={() => setMongoNewCollectionOpen(true)} refreshKey={mongoCollectionRefreshKey} countAdjust={mongoCountAdjust} />
            ) : (
              <RedisKeyList
                key={keyListKey}
                dbId={id}
                selectedKey={selectedKey?.key ?? null}
                dbIndex={dbIndex}
                onSelect={setSelectedKey}
                onDbChange={(i) => { setDbIndex(i); setSelectedKey(null); setKeyListKey((k) => k + 1); }}
                onAddKey={() => setAddKeyOpen(true)}
                isRestoring={isRestoring}
              />
            )}
          </ResizablePanel>

          <ResizableHandle withHandle />

          {/* Main content */}
          <ResizablePanel defaultSize={82}>
            {isPostgres ? (
              <div className="flex h-full flex-col">
                <div className="flex-1 overflow-hidden">
                  {selectedTable ? (
                    <PgTableView key={`${selectedTable.table_name}-${tableListRefreshKey}`} dbId={id} table={selectedTable} onRowCountChange={(delta) => setRowCountAdjust((prev) => ({ ...prev, [selectedTable.table_name]: (prev[selectedTable.table_name] ?? 0) + delta }))} />
                  ) : (
                    <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
                      <Icon icon="logos:postgresql" className="h-10 w-10 opacity-25" />
                      <p className="text-sm text-muted-foreground">Select a table from the sidebar</p>
                    </div>
                  )}
                </div>
              </div>
            ) : isMySQL ? (
              selectedMysqlTable ? (
                <MysqlTableView key={selectedMysqlTable} dbId={id} tableName={selectedMysqlTable} />
              ) : (
                <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
                  <Icon icon={engineIcon} className="h-10 w-10 opacity-25" />
                  <p className="text-sm text-muted-foreground">Select a table from the sidebar</p>
                </div>
              )
            ) : isClickHouse ? (
              selectedClickHouseTable ? (
                <ClickHouseTableView
                  key={`${selectedClickHouseTable.database}.${selectedClickHouseTable.table}`}
                  dbId={id}
                  tableRef={selectedClickHouseTable}
                  onOpenConsole={() => setActiveTab('console')}
                />
              ) : (
                <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
                  <Icon icon="simple-icons:clickhouse" className="h-10 w-10 opacity-25" />
                  <p className="text-sm text-muted-foreground">Select a table from the sidebar</p>
                </div>
              )
            ) : isMongo ? (
              <>
                {selectedCollection ? (
                  <MongoDocumentView key={selectedCollection} dbId={id} collection={selectedCollection} onCountChange={(delta) => setMongoCountAdjust((prev) => ({ ...prev, [selectedCollection]: (prev[selectedCollection] ?? 0) + delta }))} />
                ) : (
                  <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
                    <Icon icon="logos:mongodb-icon" className="h-10 w-10 opacity-25" />
                    <p className="text-sm text-muted-foreground">Select a collection from the sidebar</p>
                  </div>
                )}
                {mongoNewCollectionOpen && (
                  <MongoNewCollectionModal
                    dbId={id}
                    onClose={() => setMongoNewCollectionOpen(false)}
                    onCreated={(col) => { setSelectedCollection(col); setMongoNewCollectionOpen(false); setMongoCollectionRefreshKey((k) => k + 1); }}
                  />
                )}
              </>
            ) : (
              selectedKey ? (
                <RedisKeyDetail
                  key={selectedKey.key}
                  dbId={id}
                  redisKey={selectedKey}
                  dbIndex={dbIndex}
                  onDeleted={() => { setSelectedKey(null); setKeyListKey((k) => k + 1); }}
                />
              ) : (
                <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
                  <Icon icon={engineIcon} className="h-10 w-10 opacity-25" />
                  <p className="text-sm text-muted-foreground">Select a key from the sidebar</p>
                </div>
              )
            )}
          </ResizablePanel>
        </ResizablePanelGroup>
        </div>
        )}
      </div>
      )}

      {/* Add Redis Key Sheet */}
      <Sheet open={addKeyOpen} onOpenChange={setAddKeyOpen}>
        <SheetContent side="right" className="flex w-full flex-col sm:max-w-md">
          <SheetHeader className="border-b border-border pb-4">
            <SheetTitle className="text-base font-bold tracking-tight">Add Key</SheetTitle>
            <p className="text-xs text-muted-foreground font-mono">DB {dbIndex}</p>
          </SheetHeader>
          <div className="flex-1 overflow-y-auto py-4">
            <div className="grid gap-4">
              <div className="space-y-1.5">
                <Label className="text-xs">Type</Label>
                <select value={newType} onChange={(e) => setNewType(e.target.value)}
                  className="h-9 w-full rounded-md border border-border bg-background px-3 text-sm focus:outline-none">
                  <option value="string">String</option>
                  <option value="list">List</option>
                  <option value="set">Set</option>
                  <option value="hash">Hash</option>
                </select>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Key name</Label>
                <Input placeholder="e.g. user:session:123" value={newKey} onChange={(e) => setNewKey(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">Value</Label>
                <Input placeholder="Value" value={newValue} onChange={(e) => setNewValue(e.target.value)} />
              </div>
            </div>
          </div>
          <SheetFooter className="border-t border-border pt-4">
            <Button className="w-full font-bold" onClick={handleAddKey} disabled={addingKey || !newKey.trim() || !newValue.trim()}>
              {addingKey && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Add Key
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </div>
  );
}
