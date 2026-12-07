'use client';

import { useCallback, useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { Icon } from '@iconify/react';
import { Loader2, MoreHorizontal, Plus, RotateCw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription, SheetFooter } from '@/components/ui/sheet';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { StatusDot } from '@/components/ui/StatusDot';
import { Buddy } from '@/components/mascot';
import { ShellCommand, ShellCommandInput, LogLine } from '@/components/ui/shell-highlight';
import { apiCall } from '@/lib/api';
import { showToast } from '@/lib/toast-utils';

/**
 * An app's workers: always-on processes beside its web server, such as a Laravel
 * queue worker. Each runs in its own container from the app's current version,
 * with the same variables, and follows every deploy and rollback.
 *
 * Laid out like Cron Jobs on purpose, next to it: a worker is "always running,
 * restart it if it stops", a cron job is "run at 2:00 and stop".
 */

interface Worker { id: string; name: string; command: string }
interface WorkerState { id: string; status: 'running' | 'crashing' | 'stopped' | 'missing'; restarts: number; logTail?: string }

const EXAMPLES = [
  { label: 'Laravel queue', name: 'queue', command: 'php artisan queue:work --tries=3' },
  { label: 'Laravel Horizon', name: 'horizon', command: 'php artisan horizon' },
  { label: 'Sidekiq', name: 'sidekiq', command: 'bundle exec sidekiq' },
  { label: 'Celery', name: 'celery', command: 'celery -A app worker --loglevel=info' },
  { label: 'Node worker', name: 'worker', command: 'node worker.js' },
];

const DOT: Record<WorkerState['status'], { status: string; label: string }> = {
  running: { status: 'online', label: 'Running' },
  crashing: { status: 'error', label: 'Crashing' },
  stopped: { status: 'offline', label: 'Stopped' },
  missing: { status: 'pending', label: 'Not started' },
};

function WorkerCard({ worker, state, checking, onEdit, onDelete, onRestart, onLogs }: {
  worker: Worker; state?: WorkerState; checking: boolean;
  onEdit: () => void; onDelete: () => void; onRestart: () => Promise<void>; onLogs: () => void;
}) {
  const [restarting, setRestarting] = useState(false);
  const dot = state ? DOT[state.status] : { status: 'pending', label: checking ? 'Checking' : 'Unknown' };
  const down = state && state.status !== 'running';
  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.98 }}
      animate={{ opacity: 1, scale: 1 }}
      aria-busy={restarting}
      className={`group flex flex-col gap-3 rounded-2xl border border-border bg-card p-4 shadow-sm transition-all hover:border-primary/30 hover:shadow-md ${restarting ? 'opacity-70' : ''}`}
    >
      <div className="flex items-start justify-between">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${down ? 'bg-destructive/10' : 'bg-primary/10'}`}>
            <Icon icon="tabler:engine" className={`h-5 w-5 ${down ? 'text-destructive' : 'text-primary'}`} />
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-bold text-foreground transition-colors group-hover:text-primary">{worker.name}</p>
            <p className="text-xs text-muted-foreground">
              {state && state.restarts > 0 ? `Restarted ${state.restarts} time${state.restarts === 1 ? '' : 's'}` : 'Always on'}
            </p>
          </div>
        </div>
        <StatusDot status={dot.status} label={dot.label} spinning={checking && !state} className="mt-1.5" />
      </div>

      <code className="block truncate rounded-lg bg-muted/40 px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground" title={worker.command}>
        <ShellCommand command={worker.command} />
      </code>

      {down && state?.logTail && (
        <pre className="max-h-24 overflow-y-auto whitespace-pre-wrap rounded-lg bg-destructive/5 px-2.5 py-1.5 font-mono text-[10.5px] text-destructive/90">
          {state.logTail.split('\n').slice(-4).join('\n')}
        </pre>
      )}

      <div className="flex items-center gap-2 pt-0.5">
        <Button size="sm" variant="outline" className="h-9 flex-1 rounded-xl text-[11px] font-bold uppercase tracking-widest" onClick={onLogs} disabled={restarting}>
          Logs
        </Button>
        <Button
          size="sm" variant="outline" className="h-9 w-9 shrink-0 rounded-xl" title="Restart" disabled={restarting}
          onClick={async () => { setRestarting(true); try { await onRestart(); } finally { setRestarting(false); } }}
        >
          {restarting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCw className="h-3.5 w-3.5" />}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild disabled={restarting}>
            <Button variant="outline" size="icon" className="h-9 w-9 shrink-0 rounded-xl" disabled={restarting}><MoreHorizontal className="h-4 w-4" /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={onEdit} className="cursor-pointer"><Icon icon="tabler:pencil" className="mr-2 h-4 w-4" /> Edit</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={onDelete} className="cursor-pointer text-red-600 focus:text-red-600">
              <Trash2 className="mr-2 h-4 w-4" /> Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </motion.div>
  );
}

function WorkerDrawer({ open, existing, saving, onClose, onSave }: {
  open: boolean; existing: Worker | null; saving: boolean;
  onClose: () => void; onSave: (name: string, command: string) => void;
}) {
  const [name, setName] = useState('');
  const [command, setCommand] = useState('');
  useEffect(() => { if (open) { setName(existing?.name ?? ''); setCommand(existing?.command ?? ''); } }, [open, existing]);
  const nameOk = /^[a-z0-9][a-z0-9-]{0,39}$/.test(name);

  return (
    <Sheet open={open} onOpenChange={(o) => { if (!o && !saving) onClose(); }}>
      <SheetContent side="right" locked={saving} className="flex w-full flex-col gap-0 p-0 sm:max-w-md">
        <SheetHeader className="border-b border-border bg-muted/20 px-6 py-5">
          <SheetTitle className="text-base">{existing ? 'Edit Worker' : 'New Worker'}</SheetTitle>
          <SheetDescription className="truncate text-xs text-muted-foreground">
            Always on beside your app, restarted if it stops.
          </SheetDescription>
        </SheetHeader>

        <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
          {/* Name */}
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-foreground">Name</p>
            <Input
              value={name} disabled={!!existing}
              onChange={(e) => setName(e.target.value.toLowerCase().replace(/\s+/g, '-'))}
              placeholder="e.g. queue" className="h-9 text-sm"
            />
            {name && !nameOk && <p className="text-[11px] text-red-500">Lowercase letters, numbers and dashes.</p>}
            {existing && <p className="text-[11px] text-muted-foreground">A worker keeps its name. Delete it and add a new one to rename it.</p>}
          </div>

          {/* Command - terminal style, as in Cron Jobs */}
          <div className="space-y-3">
            <p className="text-xs font-medium text-foreground">Start command</p>
            {!existing && (
              <div className="flex flex-wrap gap-1.5">
                {EXAMPLES.map((e) => (
                  <button
                    key={e.label} type="button"
                    onClick={() => { setCommand(e.command); if (!name || EXAMPLES.some((x) => x.name === name)) setName(e.name); }}
                    className={`cursor-pointer rounded-full border px-3 py-1 text-[11px] font-medium transition-all ${
                      command === e.command
                        ? 'border-primary bg-primary/10 text-primary'
                        : 'border-border bg-muted/30 text-muted-foreground hover:border-primary/40 hover:text-foreground'
                    }`}
                  >
                    {e.label}
                  </button>
                ))}
              </div>
            )}
            <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white dark:border-border dark:bg-card">
              <div className="flex items-center border-b border-zinc-100 px-3 py-2 dark:border-border">
                <Icon icon="tabler:terminal-2" className="h-3.5 w-3.5 text-zinc-400 dark:text-zinc-600" />
              </div>
              <div className="flex items-start gap-2 px-3 py-2.5">
                <span className="shrink-0 font-mono text-xs leading-5 text-emerald-500 dark:text-emerald-400">$</span>
                <ShellCommandInput value={command} onChange={setCommand} placeholder="php artisan queue:work" />
              </div>
            </div>
            <p className="text-[11px] text-muted-foreground">
              Runs in your app&apos;s folder with its variables, the way its own start command does. It should keep running: one that exits is restarted.
            </p>
          </div>
        </div>

        <SheetFooter className="flex flex-row items-center gap-3 border-t border-border bg-muted/20 px-6 py-4">
          <Button variant="outline" onClick={onClose} disabled={saving} className="h-9 flex-1 text-xs">Cancel</Button>
          <Button onClick={() => onSave(name, command.trim())} disabled={!nameOk || !command.trim() || saving} className="h-9 flex-1 gap-1.5 text-xs">
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {existing ? 'Save Changes' : 'Create Worker'}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

export function WorkersTab({ deploymentId }: { deploymentId: string }) {
  const [workers, setWorkers] = useState<Worker[]>([]);
  const [states, setStates] = useState<Record<string, WorkerState>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<Worker | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Worker | null>(null);
  const [logsFor, setLogsFor] = useState<Worker | null>(null);
  const [logs, setLogs] = useState<string[] | null>(null);

  const applyStates = (list: WorkerState[] | null | undefined) => {
    if (!list) return;
    setStates((prev) => ({ ...prev, ...Object.fromEntries(list.map((s) => [s.id, s])) }));
  };

  const load = useCallback(async () => {
    try {
      const r = await apiCall<{ workers: Worker[]; error: string | null }>(`/deployments/${deploymentId}/workers`);
      setWorkers(r.workers);
      setNotice(r.error);
      setLoading(false);
      if (r.workers.length && !r.error) {
        setChecking(true);
        const live = await apiCall<{ states: WorkerState[] | null; error: string | null }>(`/deployments/${deploymentId}/workers?status=1`);
        applyStates(live.states);
        if (live.error) setNotice(live.error);
      }
    } catch (e) {
      showToast.error('Could not load workers', (e as Error)?.message || 'Try again.');
    } finally {
      setLoading(false);
      setChecking(false);
    }
  }, [deploymentId]);

  useEffect(() => { void load(); }, [load]);

  const save = async (name: string, command: string) => {
    setSaving(true);
    try {
      const r = editTarget
        ? await apiCall<{ worker: Worker; states: WorkerState[] | null; error: string | null }>(`/deployments/${deploymentId}/workers/${editTarget.id}`, { method: 'PATCH', body: JSON.stringify({ command }) })
        : await apiCall<{ worker: Worker; states: WorkerState[] | null; error: string | null }>(`/deployments/${deploymentId}/workers`, { method: 'POST', body: JSON.stringify({ name, command }) });
      setWorkers((prev) => (editTarget ? prev.map((w) => (w.id === r.worker.id ? r.worker : w)) : [...prev, r.worker]));
      applyStates(r.states);
      const mine = r.states?.find((s) => s.id === r.worker.id);
      if (r.error) showToast.error('Saved, but not started', r.error);
      else if (mine && mine.status !== 'running') showToast.error(`${name} is not running`, 'It exited right after starting. Its last lines are on the card.');
      else showToast.success(editTarget ? 'Worker restarted' : 'Worker running', `${name} is running.`);
      setDrawerOpen(false);
      setEditTarget(null);
    } catch (e) {
      showToast.error('Not saved', (e as Error)?.message || 'Try again.');
    } finally {
      setSaving(false);
    }
  };

  const restart = async (w: Worker) => {
    try {
      const r = await apiCall<{ states: WorkerState[] | null }>(`/deployments/${deploymentId}/workers/${w.id}/restart`, { method: 'POST' });
      applyStates(r.states);
      showToast.success('Restarted', `${w.name} restarted.`);
    } catch (e) {
      showToast.error('Not restarted', (e as Error)?.message || 'Try again.');
    }
  };

  const remove = async () => {
    if (!deleteTarget) return;
    try {
      await apiCall(`/deployments/${deploymentId}/workers/${deleteTarget.id}`, { method: 'DELETE' });
      setWorkers((prev) => prev.filter((w) => w.id !== deleteTarget.id));
      showToast.success('Deleted', `${deleteTarget.name} was stopped and removed.`);
    } catch (e) {
      showToast.error('Not deleted', (e as Error)?.message || 'Try again.');
    } finally {
      setDeleteTarget(null);
    }
  };

  const openLogs = async (w: Worker) => {
    setLogsFor(w);
    setLogs(null);
    try {
      const r = await apiCall<{ lines: string[] }>(`/deployments/${deploymentId}/workers/${w.id}/logs?tail=300`);
      setLogs(r.lines);
    } catch (e) {
      setLogs([(e as Error)?.message || 'Could not read the logs.']);
    }
  };

  if (loading) {
    return (
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {[1, 2, 3].map((i) => <Skeleton key={i} className="h-44 rounded-2xl" />)}
      </div>
    );
  }

  return (
    <div className="space-y-5 pb-20">
      {notice && (
        <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 px-4 py-3 text-xs text-amber-600 dark:text-amber-500">{notice}</div>
      )}

      {workers.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-8 text-center">
          <Buddy pose="workers" size={160} className="mb-3" />
          <div className="space-y-1">
            <h3 className="text-lg font-semibold text-foreground">No workers yet</h3>
            <p className="mx-auto max-w-sm text-sm text-muted-foreground">
              Keep queues and other background jobs running beside your app.
            </p>
          </div>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {workers.map((w) => (
            <WorkerCard
              key={w.id} worker={w} state={states[w.id]} checking={checking}
              onEdit={() => { setEditTarget(w); setDrawerOpen(true); }}
              onDelete={() => setDeleteTarget(w)}
              onRestart={() => restart(w)}
              onLogs={() => void openLogs(w)}
            />
          ))}
        </div>
      )}

      <button
        onClick={() => { setEditTarget(null); setDrawerOpen(true); }}
        title="Add worker"
        className="fixed bottom-8 right-8 z-40 flex h-14 w-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg transition-all hover:bg-primary/90 active:scale-95"
      >
        <Plus className="h-6 w-6" />
      </button>

      <WorkerDrawer open={drawerOpen} existing={editTarget} saving={saving} onClose={() => { setDrawerOpen(false); setEditTarget(null); }} onSave={save} />

      <Sheet open={!!logsFor} onOpenChange={(o) => { if (!o) setLogsFor(null); }}>
        <SheetContent side="right" className="flex flex-col gap-0 p-0 sm:max-w-[640px]">
          <SheetHeader className="border-b border-border bg-muted/20 px-6 py-5">
            <SheetTitle className="text-base">{logsFor?.name} logs</SheetTitle>
            <SheetDescription className="font-mono text-xs text-muted-foreground">{logsFor?.command}</SheetDescription>
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto bg-neutral-950 px-4 py-3 font-mono text-[11px] leading-relaxed text-zinc-300">
            {logs === null ? (
              <div className="flex items-center gap-2 text-zinc-500"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Reading from the server…</div>
            ) : logs.length === 0 ? (
              <div className="text-zinc-500">Nothing logged yet.</div>
            ) : (
              logs.map((l, i) => <div key={i} className="whitespace-pre-wrap break-words"><LogLine line={l} onDark /></div>)
            )}
          </div>
          <SheetFooter className="flex flex-row border-t border-border bg-muted/20 px-6 py-4">
            <Button variant="outline" className="h-9 flex-1 text-xs" onClick={() => logsFor && void openLogs(logsFor)}>Refresh</Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>

      <ConfirmModal
        open={!!deleteTarget}
        onOpenChange={(o) => { if (!o) setDeleteTarget(null); }}
        onConfirm={remove}
        title={`Delete ${deleteTarget?.name}?`}
        description="The worker is stopped and removed from the server. Jobs it was in the middle of are not finished."
        confirmText="Delete"
        variant="danger"
      />
    </div>
  );
}
