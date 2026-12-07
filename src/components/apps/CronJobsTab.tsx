'use client';

import { useState, useEffect, useCallback } from 'react';
import cronstrue from 'cronstrue';
import { motion } from 'framer-motion';
import { Icon } from '@iconify/react';
import {
  Plus, Play, Pause, Trash2, MoreHorizontal, ChevronDown, ChevronRight,
  Clock, CheckCircle2, XCircle, Loader2, Lock,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription, SheetFooter,
} from '@/components/ui/sheet';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { StatusDot } from '@/components/ui/StatusDot';
import { Buddy } from '@/components/mascot';
import { apiCall } from '@/lib/api';
import { showToast } from '@/lib/toast-utils';
import { useSocket } from '@/context/SocketContext';
import { usePlanGate } from '@/hooks/usePlanGate';
import { UpgradeModal } from '@/components/ui/UpgradeModal';
import { ShellCommand, ShellCommandInput, LogLine } from '@/components/ui/shell-highlight';

// ── Types ─────────────────────────────────────────────────────────────────────

interface CronJobRun {
  id: string;
  status: 'success' | 'failed' | 'running';
  output: string | null;
  startedAt: string;
  completedAt: string | null;
}

interface CronJob {
  id: string;
  name: string;
  command: string;
  schedule: string;
  status: 'active' | 'paused';
  lastRunAt: string | null;
  lastRunStatus: string | null;
  runs: CronJobRun[];
}

// ── Schedule quick-fills ──────────────────────────────────────────────────────

const PRESETS = [
  { label: 'Every minute', value: '* * * * *'  },
  { label: 'Hourly',       value: '0 * * * *'  },
  { label: 'Daily',        value: '0 0 * * *'  },
  { label: 'Weekly',       value: '0 0 * * 0'  },
  { label: 'Monthly',      value: '0 0 1 * *'  },
];

// ── Helpers ───────────────────────────────────────────────────────────────────

function humanSchedule(expr: string): string {
  try { return cronstrue.toString(expr, { throwExceptionOnParseError: true }); }
  catch { return expr; }
}

function duration(run: CronJobRun): string {
  if (!run.completedAt) return '…';
  const ms = new Date(run.completedAt).getTime() - new Date(run.startedAt).getTime();
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`;
}

function relativeTime(dateStr: string): string {
  const diff = Date.now() - new Date(dateStr).getTime();
  const s = Math.floor(diff / 1000);
  if (s < 60) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

// ── Cron expression input with live preview ───────────────────────────────────

function CronInput({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [preview, setPreview] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!value.trim()) { setPreview(''); setError(''); return; }
    try {
      setPreview(cronstrue.toString(value.trim(), { throwExceptionOnParseError: true }));
      setError('');
    } catch {
      setPreview('');
      setError('Invalid cron expression');
    }
  }, [value]);

  return (
    <div className="space-y-1.5">
      <Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="e.g. 0 2 * * *"
        className="h-8 text-xs font-mono"
      />
      {preview && (
        <p className="text-[11px] text-emerald-500">Runs {preview.toLowerCase()}</p>
      )}
      {error && (
        <p className="text-[11px] text-red-500">{error}</p>
      )}
    </div>
  );
}

// ── Add/Edit Drawer ───────────────────────────────────────────────────────────

function CronJobDrawer({
  open, onClose, onSaved, deploymentId, existing, planBlocked, onPlanBlock,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: (job: CronJob) => void;
  deploymentId: string;
  existing?: CronJob | null;
  planBlocked?: boolean;
  onPlanBlock?: () => void;
}) {
  const [name, setName] = useState('');
  const [command, setCommand] = useState('');
  const [schedule, setSchedule] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      if (existing) {
        setName(existing.name);
        setCommand(existing.command);
        setSchedule(existing.schedule);
      } else {
        setName(''); setCommand(''); setSchedule('');
      }
    }
  }, [open, existing]);

  const isValid = (() => {
    if (!name.trim() || !command.trim() || !schedule.trim()) return false;
    try { cronstrue.toString(schedule, { throwExceptionOnParseError: true }); return true; }
    catch { return false; }
  })();

  const handleSave = async () => {
    setSaving(true);
    try {
      const url = existing
        ? `/deployments/${deploymentId}/cron-jobs/${existing.id}`
        : `/deployments/${deploymentId}/cron-jobs`;
      const method = existing ? 'PATCH' : 'POST';
      const data = await apiCall<{ success: boolean; job: CronJob }>(url, {
        method,
        body: JSON.stringify({ name: name.trim(), command: command.trim(), schedule: schedule.trim() }),
      });
      showToast.success(existing ? 'Updated' : 'Created', `Cron job "${name}" ${existing ? 'updated' : 'created'}`);
      onSaved(data.job);
      onClose();
    } catch (e: any) {
      showToast.error('Error', e.message || 'Failed to save cron job');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <SheetContent side="right" className="w-full sm:max-w-md flex flex-col gap-0 p-0">
        <SheetHeader className="px-6 py-5 border-b border-border bg-muted/20">
          <SheetTitle className="text-base">{existing ? 'Edit Cron Job' : 'New Cron Job'}</SheetTitle>
          <SheetDescription className="text-xs text-muted-foreground">
            Scheduled tasks run inside your app container via <code className="font-mono">docker exec</code>
          </SheetDescription>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
          {/* Name */}
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-foreground">Name</p>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. cleanup-sessions" className="h-9 text-sm" />
          </div>

          {/* Command - terminal style */}
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-foreground">Command</p>
            <div className="overflow-hidden rounded-xl border border-zinc-200 dark:border-border bg-white dark:bg-card">
              {/* Title bar */}
              <div className="flex items-center border-b border-zinc-100 dark:border-border px-3 py-2">
                <Icon icon="tabler:terminal-2" className="h-3.5 w-3.5 text-zinc-400 dark:text-zinc-600" />
              </div>
              {/* Input row */}
              <div className="flex items-start gap-2 px-3 py-2.5">
                <span className="shrink-0 font-mono text-xs leading-5 text-emerald-500 dark:text-emerald-400">$</span>
                <ShellCommandInput value={command} onChange={setCommand} placeholder="node scripts/cleanup.js" />
              </div>
            </div>
          </div>

          {/* Schedule */}
          <div className="space-y-3">
            <p className="text-xs font-medium text-foreground">Schedule</p>

            {/* Quick-fill chips */}
            <div className="flex flex-wrap gap-1.5">
              {PRESETS.map((p) => (
                <button
                  key={p.value}
                  type="button"
                  onClick={() => setSchedule(p.value)}
                  className={`rounded-full border px-3 py-1 text-[11px] font-medium transition-all cursor-pointer ${
                    schedule === p.value
                      ? 'border-primary bg-primary/10 text-primary'
                      : 'border-border bg-muted/30 text-muted-foreground hover:border-primary/40 hover:text-foreground'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            {/* Cron expression - always visible */}
            <div className="space-y-1.5">
              <Input
                value={schedule}
                onChange={(e) => setSchedule(e.target.value)}
                placeholder="* * * * *"
                className="h-10 font-mono text-sm tracking-widest"
              />
              {schedule.trim() && (() => {
                try {
                  const human = cronstrue.toString(schedule.trim(), { throwExceptionOnParseError: true });
                  return <p className="text-[11px] text-emerald-500">Runs {human.toLowerCase()}</p>;
                } catch {
                  return <p className="text-[11px] text-red-500">Invalid cron expression</p>;
                }
              })()}
            </div>
          </div>
        </div>

        <SheetFooter className="flex flex-row items-center gap-3 border-t border-border bg-muted/20 px-6 py-4">
          <Button variant="outline" onClick={onClose} disabled={saving} className="flex-1 h-9 text-xs">Cancel</Button>
          <Button
            onClick={planBlocked && !existing ? onPlanBlock : handleSave}
            disabled={!isValid || saving}
            className="flex-1 h-9 text-xs gap-1.5"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {existing ? 'Save Changes' : 'Create Job'}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}

// ── Run history row ───────────────────────────────────────────────────────────

function RunRow({ run }: { run: CronJobRun }) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="border-b border-border/40 last:border-0">
      <button
        onClick={() => run.output && setExpanded((v) => !v)}
        className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-muted/30 transition-colors"
      >
        {run.status === 'success' ? (
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
        ) : run.status === 'failed' ? (
          <XCircle className="h-3.5 w-3.5 shrink-0 text-red-500" />
        ) : (
          <Loader2 className="h-3.5 w-3.5 shrink-0 text-amber-500 animate-spin" />
        )}
        <span className="flex-1 font-mono text-[11px] text-muted-foreground">
          {new Date(run.startedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
        </span>
        <span className="text-[11px] text-muted-foreground/60">{duration(run)}</span>
        {run.output && (
          expanded ? <ChevronDown className="h-3 w-3 text-muted-foreground/40" /> : <ChevronRight className="h-3 w-3 text-muted-foreground/40" />
        )}
      </button>
      {expanded && run.output && (
        <pre className="mx-3 mb-2 max-h-40 overflow-y-auto rounded-lg bg-muted/30 p-3 font-mono text-[11px] text-muted-foreground whitespace-pre-wrap">
          {run.output.split('\n').map((l, i) => <div key={i}><LogLine line={l} /></div>)}
        </pre>
      )}
    </div>
  );
}

// ── Job card ──────────────────────────────────────────────────────────────────

function JobCard({
  job, onToggle, onEdit, onDelete, onViewRuns,
}: {
  job: CronJob;
  onToggle: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onViewRuns: () => void;
}) {
  const isPaused = job.status === 'paused';

  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.98 }}
      animate={{ opacity: 1, scale: 1 }}
      className="group flex flex-col gap-3 rounded-2xl border border-border bg-card p-4 shadow-sm transition-all hover:border-primary/30 hover:shadow-md"
    >
      {/* Header: icon + name + status dot */}
      <div className="flex items-start justify-between">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition-colors ${isPaused ? 'bg-muted/60' : 'bg-primary/10'}`}>
            <Icon
              icon="tabler:clock-play"
              className={`h-5 w-5 transition-colors ${isPaused ? 'text-muted-foreground/50' : 'text-primary'}`}
            />
          </div>
          <div className="min-w-0">
            <p className="font-bold text-sm text-foreground group-hover:text-primary transition-colors truncate">{job.name}</p>
            <p className="text-xs text-muted-foreground truncate">{humanSchedule(job.schedule)}</p>
          </div>
        </div>
        <StatusDot
          status={isPaused ? 'offline' : 'online'}
          label={isPaused ? 'Paused' : 'Active'}
          className="mt-1.5"
        />
      </div>

      {/* Command */}
      <code className="block truncate rounded-lg bg-muted/40 px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground">
        <ShellCommand command={job.command} />
      </code>

      {/* Schedule expression + last run */}
      <div className="flex items-center justify-between text-[11px]">
        <span className="font-mono text-muted-foreground/50">{job.schedule}</span>
        {job.lastRunAt ? (
          <div className="flex items-center gap-1">
            {job.lastRunStatus === 'success' ? (
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
            ) : job.lastRunStatus === 'failed' ? (
              <XCircle className="h-3.5 w-3.5 text-red-500" />
            ) : (
              <Loader2 className="h-3.5 w-3.5 text-amber-500 animate-spin" />
            )}
            <span className="text-muted-foreground">{relativeTime(job.lastRunAt)}</span>
          </div>
        ) : (
          <span className="text-muted-foreground/40">Never run</span>
        )}
      </div>

      {/* Action bar */}
      <div className="flex items-center gap-2 pt-0.5">
        <Button
          size="sm" variant="outline"
          className="h-9 flex-1 rounded-xl text-[11px] font-bold uppercase tracking-widest"
          onClick={onViewRuns}
        >
          Runs
        </Button>
        <Button
          size="sm" variant="outline"
          className="h-9 w-9 shrink-0 rounded-xl"
          onClick={onToggle}
          title={isPaused ? 'Resume' : 'Pause'}
        >
          {isPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="icon" className="h-9 w-9 shrink-0 rounded-xl">
              <MoreHorizontal className="h-4 w-4" />
            </Button>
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

// ── Main tab ──────────────────────────────────────────────────────────────────

export function CronJobsTab({ deploymentId }: { deploymentId: string }) {
  const { socket } = useSocket();
  const { limitData, clearLimit, intercept, openLimit } = usePlanGate();

  const [jobs, setJobs] = useState<CronJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [plan, setPlan] = useState('FREE');
  const [limit, setLimit] = useState(0);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<CronJob | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CronJob | null>(null);
  const [runsJobId, setRunsJobId] = useState<string | null>(null);
  const runsJob = runsJobId ? jobs.find((j) => j.id === runsJobId) ?? null : null;

  const load = useCallback(async () => {
    try {
      const data = await apiCall<{ success: boolean; jobs: CronJob[]; plan: string; limit: number }>(
        `/deployments/${deploymentId}/cron-jobs`
      );
      setJobs(data.jobs);
      setPlan(data.plan);
      setLimit(data.limit);
    } catch {
      showToast.error('Error', 'Failed to load cron jobs');
    } finally {
      setLoading(false);
    }
  }, [deploymentId]);

  useEffect(() => { load(); }, [load]);

  // Real-time run updates via socket
  useEffect(() => {
    if (!socket) return;
    socket.emit('subscribe', `deployment-${deploymentId}`);
    const handler = ({ jobId, run }: { jobId: string; run: CronJobRun }) => {
      setJobs((prev) => prev.map((j) => {
        if (j.id !== jobId) return j;
        const runs = [run, ...j.runs.filter((r) => r.id !== run.id)].slice(0, 50);
        return { ...j, runs, lastRunAt: run.startedAt, lastRunStatus: run.status };
      }));
    };
    socket.on(`cron-run-${deploymentId}`, handler);
    return () => { socket.off(`cron-run-${deploymentId}`, handler); };
  }, [socket, deploymentId]);

  const handleToggle = async (job: CronJob) => {
    if (limit === 0 && job.status === 'paused') {
      openLimit({ resource: 'maxCronJobs', currentPlan: plan, limit: 0, current: 0, upgradeRequired: 'PRO' });
      return;
    }
    try {
      const data = await apiCall<{ success: boolean; job: CronJob }>(
        `/deployments/${deploymentId}/cron-jobs/${job.id}/toggle`,
        { method: 'POST' }
      );
      setJobs((prev) => prev.map((j) => (j.id === job.id ? { ...j, ...data.job, runs: j.runs } : j)));
    } catch (e: any) {
      showToast.error('Error', e.message || 'Failed to toggle job');
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await apiCall(`/deployments/${deploymentId}/cron-jobs/${deleteTarget.id}`, { method: 'DELETE' });
      setJobs((prev) => prev.filter((j) => j.id !== deleteTarget.id));
      showToast.success('Deleted', `"${deleteTarget.name}" removed`);
    } catch (e: any) {
      showToast.error('Error', e.message || 'Failed to delete');
      throw e;
    } finally {
      setDeleteTarget(null);
    }
  };

  const handleSaved = (job: CronJob) => {
    setJobs((prev) => {
      const idx = prev.findIndex((j) => j.id === job.id);
      if (idx >= 0) { const next = [...prev]; next[idx] = job; return next; }
      return [...prev, job];
    });
  };

  const isPlanBlocked = limit === 0;
  const isAtLimit = !isPlanBlocked && limit < 999999 && jobs.length >= limit;

  // ── Loading ────────────────────────────────────────────────────────────────

  if (loading) {
    return (
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {[1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-52 rounded-2xl" />
        ))}
      </div>
    );
  }

  // ── Main view ──────────────────────────────────────────────────────────────

  return (
    <div className="space-y-5 pb-20">
      {/* Plan limit banner */}
      {isAtLimit && (
        <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 px-4 py-3 text-xs text-amber-600 flex items-center gap-2">
          <Lock className="h-3.5 w-3.5 shrink-0" />
          You've used all {limit} cron jobs on your plan. Upgrade to Team for unlimited jobs.
        </div>
      )}

      {limit < 999999 && jobs.length > 0 && (
        <p className="text-[11px] text-muted-foreground/60">
          {jobs.length} of {limit} jobs used
        </p>
      )}

      {/* Job grid */}
      {jobs.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-8 text-center">
          <Buddy pose="scheduling" size={160} className="mb-3" />
          <div className="space-y-1">
            <h3 className="text-lg font-semibold text-foreground">No cron jobs yet</h3>
            <p className="mx-auto max-w-sm text-sm text-muted-foreground">
              Run cleanups, reports and syncs on a schedule inside your app.
            </p>
          </div>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {jobs.map((job) => (
            <JobCard
              key={job.id}
              job={job}
              onToggle={() => handleToggle(job)}
              onEdit={() => { setEditTarget(job); setDrawerOpen(true); }}
              onDelete={() => setDeleteTarget(job)}
              onViewRuns={() => setRunsJobId(job.id)}
            />
          ))}
        </div>
      )}

      {/* Floating action button */}
      <button
        disabled={isAtLimit}
        onClick={() => { setEditTarget(null); setDrawerOpen(true); }}
        title={isAtLimit ? `Upgrade to add more than ${limit} cron jobs` : 'Add cron job'}
        className="fixed bottom-8 right-8 z-40 flex h-14 w-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg hover:bg-primary/90 active:scale-95 transition-all disabled:opacity-40 disabled:cursor-not-allowed"
      >
        <Plus className="h-6 w-6" />
      </button>

      {/* Run history drawer */}
      <Sheet open={!!runsJob} onOpenChange={(o) => { if (!o) setRunsJobId(null); }}>
        <SheetContent side="right" className="flex flex-col gap-0 p-0 sm:max-w-[440px]">
          <SheetHeader className="border-b border-border bg-muted/20 px-6 py-5">
            <SheetTitle className="text-base">{runsJob?.name}</SheetTitle>
            <SheetDescription className="text-xs text-muted-foreground">
              {runsJob ? humanSchedule(runsJob.schedule) : ''} &middot; <code className="font-mono">{runsJob?.schedule}</code>
            </SheetDescription>
          </SheetHeader>
          <ScrollArea className="flex-1">
            {runsJob && runsJob.runs.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-20 text-center">
                <Clock className="mb-3 h-8 w-8 text-muted-foreground/30" />
                <p className="text-sm text-muted-foreground">No runs yet</p>
                <p className="mt-1 text-xs text-muted-foreground/50">Runs will appear here as the cron job fires.</p>
              </div>
            ) : (
              <div className="divide-y divide-border/40">
                {runsJob?.runs.map((r) => <RunRow key={r.id} run={r} />)}
              </div>
            )}
          </ScrollArea>
        </SheetContent>
      </Sheet>

      {/* Edit/create drawer */}
      <CronJobDrawer
        open={drawerOpen}
        onClose={() => { setDrawerOpen(false); setEditTarget(null); }}
        onSaved={handleSaved}
        deploymentId={deploymentId}
        existing={editTarget}
        planBlocked={isPlanBlocked}
        onPlanBlock={() => {
          setDrawerOpen(false);
          openLimit({ resource: 'maxCronJobs', currentPlan: plan, limit: 0, current: 0, upgradeRequired: 'PRO' });
        }}
      />

      {/* Delete confirm */}
      <ConfirmModal
        open={!!deleteTarget}
        onOpenChange={(o) => { if (!o) setDeleteTarget(null); }}
        onConfirm={handleDelete}
        title="Delete Cron Job"
        description={`"${deleteTarget?.name}" will be removed and its schedule uninstalled from the server.`}
        confirmText="Delete"
        variant="danger"
      />

      <UpgradeModal data={limitData} onClose={clearLimit} />
    </div>
  );
}
