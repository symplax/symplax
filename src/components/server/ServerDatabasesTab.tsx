'use client';

import { DbVersionField } from '@/components/databases/DbVersionField';
import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { motion } from 'framer-motion';
import { Plus, Database, Trash2, Loader2, AlertTriangle } from 'lucide-react';
import { StatusDot } from '@/components/ui/StatusDot';
import { Icon } from '@iconify/react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { apiCall } from '@/lib/api';
import { showToast } from '@/lib/toast-utils';
import { usePlanGate } from '@/hooks/usePlanGate';
import { UpgradeModal } from '@/components/ui/UpgradeModal';
import { AnimatePresence } from 'framer-motion';
import { getOsIcon } from '@/lib/os-icon';

interface DbServer { id: string; name: string; ipAddress: string; status: string; }
interface Database {
  id: string; name: string; engine: string; version: string; status: string;
  port: number; databaseName: string | null; containerName: string;
  createdAt: string; server: DbServer;
}

const ENGINES = [
  { id: 'POSTGRES', name: 'PostgreSQL', version: '15', icon: 'logos:postgresql', bg: 'bg-blue-500/10', border: 'border-blue-500/30', description: 'Advanced open-source relational database' },
  { id: 'REDIS',    name: 'Redis',      version: '7',  icon: 'logos:redis',       bg: 'bg-red-500/10',  border: 'border-red-500/30',  description: 'In-memory data structure store & cache' },
  { id: 'MYSQL',    name: 'MySQL',      version: '8.4',  icon: 'logos:mysql-icon',  bg: 'bg-sky-600/10', border: 'border-sky-600/30', description: 'Popular open-source relational database' },
  { id: 'MARIADB',  name: 'MariaDB',    version: '11', icon: 'logos:mariadb-icon',bg: 'bg-rose-600/10',  border: 'border-rose-600/30', description: 'MySQL-compatible relational database' },
  { id: 'VALKEY',   name: 'Valkey',     version: '8',  icon: 'selfhst:valkey',bg: 'bg-violet-500/10', border: 'border-violet-500/30', description: 'Redis-compatible key-value store' },
  { id: 'CLICKHOUSE',name: 'ClickHouse', version: '24', icon: 'simple-icons:clickhouse',bg: 'bg-yellow-400/10', border: 'border-yellow-400/30', description: 'High-performance columnar database' },
  { id: 'MONGODB',  name: 'MongoDB',    version: '7',  icon: 'logos:mongodb-icon',bg: 'bg-green-500/10',  border: 'border-green-500/30',  description: 'Document database for modern applications' },
];

function renderEngineIcon(engine: (typeof ENGINES)[number]) {
  return <Icon icon={engine.icon} className="h-4 w-4 shrink-0" />;
}

const STATUS_CONFIG: Record<string, { label: string; dot: string; text: string }> = {
  provisioning: { label: 'Provisioning', dot: 'bg-amber-400 animate-pulse', text: 'text-amber-500' },
  running:      { label: 'Running',      dot: 'bg-emerald-500',             text: 'text-emerald-500' },
  stopped:      { label: 'Stopped',      dot: 'bg-zinc-400',                text: 'text-zinc-400' },
  error:        { label: 'Error',        dot: 'bg-red-500',                 text: 'text-red-500' },
};


export default function ServerDatabasesTab({ serverId, serverIp, serverOs }: { serverId: string; serverIp: string; serverOs?: string }) {
  const router = useRouter();
  const { limitData, clearLimit, intercept } = usePlanGate();
  const [databases, setDatabases] = useState<Database[]>([]);
  const [loading, setLoading] = useState(true);
  const [server, setServer] = useState<DbServer | null>(null);
  const [deployments, setDeployments] = useState<{ id: string; name: string }[]>([]);
  const [injectAppId, setInjectAppId] = useState('');

  // Create drawer
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [step, setStep] = useState<2 | 3>(2); // skip step 1 (server already known)
  const [selectedEngine, setSelectedEngine] = useState<typeof ENGINES[0] | null>(null);
  // Chosen at creation and fixed afterwards: changing the image tag on an existing
  // database does not upgrade it, the new version refuses the old data directory.
  const [selectedVersion, setSelectedVersion] = useState<string>('');
  const [dbName, setDbName] = useState('');
  const [creating, setCreating] = useState(false);

  // Delete
  const [deleteDb, setDeleteDb] = useState<Database | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [deleting, setDeleting] = useState(false);

  const fetchDatabases = useCallback(async () => {
    try {
      const res = await apiCall<{ databases: Database[] }>('/databases');
      setDatabases(res.databases.filter((d) => d.server.id === serverId));
    } catch { /* ignore */ }
    setLoading(false);
  }, [serverId]);

  const fetchServer = useCallback(async () => {
    try {
      const res = await apiCall<{ server: DbServer }>(`/servers/${serverId}`);
      setServer(res.server);
    } catch { /* ignore */ }
  }, [serverId]);

  useEffect(() => {
    fetchDatabases();
    fetchServer();
    // Fetch deployments on this server for inject dropdown
    apiCall<{ deployments: { id: string; name: string; serverId: string }[] }>('/deployments')
      .then((r) => setDeployments(r.deployments.filter(d => d.serverId === serverId)))
      .catch(() => {});
  }, [fetchDatabases, fetchServer, serverId]);

  const openDrawer = () => {
    setStep(2);
    setSelectedEngine(null);
    setSelectedVersion('');
    setDbName('');
    setInjectAppId('');
    setDrawerOpen(true);
  };

  const handleCreate = async () => {
    if (!selectedEngine || !dbName.trim() || !server) return;
    setCreating(true);
    try {
      const res = await apiCall<{ database: Database }>('/databases', {
        method: 'POST',
        body: JSON.stringify({ serverId, engine: selectedEngine.id, name: dbName.trim(), version: selectedVersion || selectedEngine.version }),
      });
      setDatabases((prev) => [res.database, ...prev]);
      setDrawerOpen(false);
      showToast.success('Provisioning started', `${dbName} is being set up`);
      if (injectAppId) {
        apiCall(`/databases/${res.database.id}/link-app`, {
          method: 'POST', body: JSON.stringify({ deploymentId: injectAppId }),
        }).then(() => showToast.success('Injected', 'Connection string will be added once DB is running'))
          .catch((err) => showToast.error('Could not connect the app', err instanceof Error ? err.message : 'Connect it from the database page.'));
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
    if (!deleteDb || deleteConfirm !== deleteDb.name) return;
    setDeleting(true);
    try {
      await apiCall(`/databases/${deleteDb.id}?deleteData=true`, { method: 'DELETE' });
      setDatabases((prev) => prev.filter((d) => d.id !== deleteDb.id));
      setDeleteDb(null);
      setDeleteConfirm('');
      showToast.success('Removed', `${deleteDb.name} removed`);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not remove database';
      showToast.error('Failed', message);
    } finally {
      setDeleting(false);
    }
  };

  if (loading) return (
    <div className="grid gap-4 sm:grid-cols-2 pt-4">
      {[...Array(2)].map((_, i) => <div key={i} className="h-36 animate-pulse rounded-2xl bg-muted/50" />)}
    </div>
  );

  return (
    <div className="space-y-4 pt-2">

      {databases.length === 0 ? (
        <div className="flex min-h-[260px] flex-col items-center justify-center py-10 text-center">
          <Database className="mb-3 h-10 w-10 text-muted-foreground/30" />
          <p className="text-sm font-medium text-muted-foreground">No databases yet</p>
          <p className="mt-1 text-xs text-muted-foreground/60">Use the + button to add PostgreSQL, Redis, MySQL, MongoDB, MariaDB, Valkey, RabbitMQ, or ClickHouse.</p>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {databases.map((db) => {
            const engine = ENGINES.find((e) => e.id === db.engine);
            const status = STATUS_CONFIG[db.status] || STATUS_CONFIG.stopped;
            return (
              <motion.div key={db.id} initial={{ opacity: 0, scale: 0.98 }} animate={{ opacity: 1, scale: 1 }}
                className="group flex flex-col gap-3 rounded-2xl border border-border bg-card p-4 shadow-sm transition-all hover:border-primary/30 hover:shadow-md">
                <div className="flex items-start justify-between">
                  <div className="flex items-center gap-2.5">
                    <div className={`flex h-10 w-10 items-center justify-center rounded-xl ${engine?.bg || 'bg-muted'}`}>
                      {engine ? renderEngineIcon(engine) : <Icon icon="tabler:database" className="h-5 w-5" />}
                    </div>
                    <div>
                      <p className="font-bold text-sm text-foreground group-hover:text-primary transition-colors truncate">{db.name}</p>
                      <p className="text-xs text-muted-foreground">{engine?.name} {db.version}</p>
                    </div>
                  </div>
                  <StatusDot
                    status={db.status === 'running' ? 'deployed' : db.status === 'provisioning' ? 'deploying' : 'failed'}
                    label={status.label}
                  />
                </div>
                <p className="font-mono text-xs text-muted-foreground">:{db.port}</p>
                <Button size="sm" variant="outline"
                  className="h-9 w-full rounded-xl text-[11px] font-bold uppercase tracking-widest"
                  onClick={() => router.push(`/dashboard/databases/${db.id}`)}>
                  Manage
                </Button>
              </motion.div>
            );
          })}
        </div>
      )}

      {/* Create Drawer */}
      <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
        <SheetContent className="flex flex-col gap-0 p-0 sm:max-w-[480px]">
          <SheetHeader className="border-b bg-muted/20 p-6">
            <SheetTitle>Add Database</SheetTitle>
            <SheetDescription>Configure your new database for this server.</SheetDescription>
          </SheetHeader>

          <ScrollArea className="flex-1">
            <div className="space-y-6 p-6">

              {/* Server - read-only chip since it's pre-selected */}
              <div className="grid gap-2">
                <Label>Server</Label>
                <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2.5">
                  <Icon icon={getOsIcon(serverOs)} className="h-3.5 w-3.5 shrink-0" />
                  <span className="text-sm font-medium flex-1">{server?.name}</span>
                  <span className="font-mono text-xs text-muted-foreground">{serverIp}</span>
                </div>
              </div>

              {/* Database name */}
              <div className="grid gap-2">
                <Label htmlFor="dbname2">Database name</Label>
                <Input id="dbname2" placeholder="my-database" autoFocus
                  value={dbName} onChange={(e) => setDbName(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ''))}
                  className="font-mono" />
              </div>

              {/* Engine and version, side by side */}
              <div className="flex items-end gap-3">
              <div className="grid gap-2 min-w-0 flex-1">
                <Label>Engine</Label>
                <Select value={selectedEngine?.id || ''} onValueChange={(id) => { const eng = ENGINES.find(e => e.id === id) || null; setSelectedEngine(eng); setSelectedVersion(eng?.version || ''); }}>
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

              {/* Inject into app */}
              <div className="grid gap-2">
                <Label>Inject into app <span className="text-muted-foreground font-normal">(optional)</span></Label>
                <Select value={injectAppId} onValueChange={setInjectAppId}>
                  <SelectTrigger className="h-10">
                    <SelectValue placeholder="Select an app on this server…" />
                  </SelectTrigger>
                  <SelectContent>
                    {deployments.length === 0 ? (
                      <div className="py-4 text-center text-sm text-muted-foreground">No apps on this server</div>
                    ) : deployments.map((d) => (
                      <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {injectAppId && selectedEngine && (
                  <p className="text-[11px] text-muted-foreground">
                    <code className="rounded bg-muted px-1 font-mono">{(selectedEngine.id === 'REDIS' || selectedEngine.id === 'VALKEY') ? 'REDIS_URL' : 'DATABASE_URL'}</code> will be injected once the database is running.
                  </p>
                )}
              </div>

            </div>
          </ScrollArea>

          <div className="border-t bg-muted/20 p-6">
            <Button className="w-full" disabled={!selectedEngine || !dbName.trim() || creating} onClick={handleCreate}>
              {creating ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Provisioning…</> : 'Create Database'}
            </Button>
          </div>
        </SheetContent>
      </Sheet>

      {/* Delete modal */}
      <AnimatePresence>
        {deleteDb && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
            onClick={() => { setDeleteDb(null); setDeleteConfirm(''); }}>
            <motion.div initial={{ scale: 0.95 }} animate={{ scale: 1 }} exit={{ scale: 0.95 }}
              className="w-full max-w-md rounded-2xl border border-border bg-background p-6 shadow-2xl"
              onClick={(e) => e.stopPropagation()}>
              <div className="flex items-start gap-4">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-destructive/10">
                  <AlertTriangle className="h-5 w-5 text-destructive" />
                </div>
                <div className="flex-1">
                  <h3 className="font-semibold">Remove Database</h3>
                  <p className="mt-1 text-sm text-muted-foreground">Permanently deletes all data in <strong>{deleteDb.name}</strong>.</p>
                  <div className="mt-4 space-y-2">
                    <Label className="text-xs text-muted-foreground">Type <strong className="text-foreground">{deleteDb.name}</strong> to confirm</Label>
                    <Input value={deleteConfirm} onChange={(e) => setDeleteConfirm(e.target.value)} placeholder={deleteDb.name} className="font-mono" />
                  </div>
                  <div className="mt-4 flex gap-2">
                    <Button variant="outline" className="flex-1" onClick={() => { setDeleteDb(null); setDeleteConfirm(''); }}>Cancel</Button>
                    <Button variant="destructive" className="flex-1" disabled={deleteConfirm !== deleteDb.name || deleting} onClick={handleDelete}>
                      {deleting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Trash2 className="mr-2 h-4 w-4" />} Remove
                    </Button>
                  </div>
                </div>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* FAB */}
      <button onClick={openDrawer}
        className="fixed bottom-8 right-8 z-40 flex h-14 w-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg hover:bg-primary/90 active:scale-95 transition-all">
        <Plus className="h-6 w-6" />
      </button>

      <UpgradeModal data={limitData} onClose={clearLimit} />
    </div>
  );
}
