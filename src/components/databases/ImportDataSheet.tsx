'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, Loader2, MoveRight } from 'lucide-react';
import { Icon } from '@iconify/react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Step, type StepState } from '@/components/ui/FlowStep';
import { LabelWithHint, Hint } from '@/components/ui/LabelWithHint';
import { AttentionNotice } from '@/components/ui/AttentionNotice';
import { apiCall } from '@/lib/api';
import { showToast } from '@/lib/toast-utils';

/**
 * Copy a database from somewhere else (Railway, Supabase, Neon, Render, any
 * host) into this one. The server this database runs on does the copy, with
 * the tools inside the database's own container: nothing passes through
 * Symplax, and the old database is only read.
 *
 * Connect, review, copy, done. The address is sent for the check and again for
 * the copy, and never kept: the agent's job forgets it once it answers.
 */

interface Probe {
  host: string; engine: string; version: string; sizeBytes: number;
  tables: Record<string, number | null>; targetTables: Record<string, number | null>;
  blocking?: string; sourceDatabase?: string;
}
interface Job {
  status: 'running' | 'completed' | 'failed';
  log: string[];
  result: { message?: string; source?: Record<string, number | null>; target?: Record<string, number | null>; problems?: string[]; problemCount?: number; seconds?: number } | null;
}

const PLACEHOLDER: Record<string, string> = {
  POSTGRES: 'postgresql://user:password@host:5432/database',
  MYSQL: 'mysql://user:password@host:3306/database', MARIADB: 'mysql://user:password@host:3306/database',
  MONGODB: 'mongodb://user:password@host:27017/database',
  REDIS: 'redis://default:password@host:6379', VALKEY: 'redis://default:password@host:6379',
};
const WHERE_TO_FIND =
  'Use an address this server can reach over the internet. Railway: the service\'s Variables, the *_PUBLIC_URL one. ' +
  'Supabase: Connect, then the Session pooler string. Neon: the connection string on the dashboard. Render: the External Database URL.';
const ENGINE_NAME: Record<string, string> = { POSTGRES: 'Postgres', MYSQL: 'MySQL', MARIADB: 'MariaDB', MONGODB: 'MongoDB', REDIS: 'Redis', VALKEY: 'Valkey' };
const ENGINE_ICON: Record<string, string> = {
  POSTGRES: 'logos:postgresql', MYSQL: 'logos:mysql-icon', MARIADB: 'logos:mariadb-icon', MONGODB: 'logos:mongodb-icon', REDIS: 'logos:redis', VALKEY: 'logos:redis',
};
/** What a "table" is called for each engine, in the counts. */
const UNIT: Record<string, string> = { MONGODB: 'collections', REDIS: 'databases', VALKEY: 'databases' };

const size = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);
const plural = (n: number, word: string) => `${n.toLocaleString()} ${n === 1 ? word.replace(/s$/, '') : word}`;
const total = (t: Record<string, number | null>) => Object.values(t).reduce<number>((s, n) => s + (n ?? 0), 0);
const duration = (s: number) => (s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m` : s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`);

export function ImportDataSheet({ dbId, dbName, engine, onClose, onImported, onOpenLinkedApps }: {
  dbId: string; dbName: string; engine: string;
  onClose: () => void;
  /** Once the copy has finished, so the page can reload what it shows. */
  onImported?: () => void;
  /** Takes the person to where an app is linked to this database. */
  onOpenLinkedApps: () => void;
}) {
  const [url, setUrl] = useState('');
  const [checking, setChecking] = useState(false);
  const [probe, setProbe] = useState<Probe | null>(null);
  const [replace, setReplace] = useState(false);
  const [starting, setStarting] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const logRef = useRef<HTMLDivElement>(null);

  const unit = UNIT[engine] ?? 'tables';
  const hasData = !!probe && total(probe.targetTables) > 0;
  const finished = job?.status === 'completed' || job?.status === 'failed';

  const check = async () => {
    setChecking(true); setProbe(null); setReplace(false);
    try {
      setProbe(await apiCall<Probe>(`/databases/${dbId}/import/check`, { method: 'POST', body: JSON.stringify({ url: url.trim() }) }));
    } catch (e: any) {
      showToast.error('Check failed', e?.message || 'Could not read the old database.');
    } finally {
      setChecking(false);
    }
  };

  const start = async () => {
    setStarting(true);
    try {
      const r = await apiCall<{ actionId: string }>(`/databases/${dbId}/import`, { method: 'POST', body: JSON.stringify({ url: url.trim() }) });
      setJobId(r.actionId);
      setJob({ status: 'running', log: [], result: null });
    } catch (e: any) {
      showToast.error('Copy not started', e?.message || 'Could not start the copy.');
    } finally {
      setStarting(false);
    }
  };

  // Follow the copy until it ends.
  useEffect(() => {
    if (!jobId || finished) return;
    const began = Date.now();
    const tick = setInterval(() => setElapsed(Math.round((Date.now() - began) / 1000)), 1000);
    const poll = setInterval(async () => {
      try { setJob(await apiCall<Job>(`/databases/${dbId}/import/${jobId}`)); } catch { /* next poll */ }
    }, 2000);
    return () => { clearInterval(tick); clearInterval(poll); };
  }, [jobId, finished, dbId]);

  useEffect(() => { if (job?.status === 'completed') onImported?.(); }, [job?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { logRef.current?.scrollTo({ top: logRef.current.scrollHeight }); }, [job?.log.length]);

  const st = (done: boolean, active: boolean): StepState => (done ? 'done' : active ? 'active' : 'todo');
  const rows = job?.result?.source
    ? Object.keys({ ...job.result.source, ...(job.result.target ?? {}) }).sort().map((name) => ({ name, from: job.result!.source![name] ?? null, to: job.result!.target?.[name] ?? null }))
    : [];
  const mismatched = rows.filter((r) => r.from !== r.to).length;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        {/* 1 ── Connect ───────────────────────────────────────────────── */}
        <Step index={1} total={4} title="Connect the old database" state={st(!!probe, !jobId)}>
          <div className="space-y-2">
            <LabelWithHint htmlFor="import-url" hint={WHERE_TO_FIND}>Connection string</LabelWithHint>
            <div className="flex gap-2">
              {/* text masked in CSS, as in the import sheets: type=password makes the
                  browser offer to save it as the Symplax password. */}
              <Input id="import-url" type="text" value={url} disabled={!!jobId}
                onChange={(e) => { setUrl(e.target.value); setProbe(null); }}
                onKeyDown={(e) => { if (e.key === 'Enter' && url.trim()) void check(); }}
                autoComplete="off" spellCheck={false} data-1p-ignore data-lpignore="true" data-bwignore
                style={{ WebkitTextSecurity: 'disc' } as React.CSSProperties}
                placeholder={PLACEHOLDER[engine]} className="h-9 font-mono text-xs" />
              <Button onClick={check} disabled={!url.trim() || checking || !!jobId} size="sm" className="h-9">
                {checking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Check'}
              </Button>
            </div>
          </div>
        </Step>

        {/* 2 ── Review ────────────────────────────────────────────────── */}
        <Step index={2} total={4} title="Review" state={st(!!jobId, !!probe && !jobId)}>
          {probe ? (
            <div className="space-y-3">
              <div className="flex items-center gap-1.5">
                <h4 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">What will be copied</h4>
                <Hint>Writes made to the old database after the copy starts are not included. Stop the app that uses it first, or copy again just before you switch.</Hint>
              </div>
              <div className="flex items-stretch gap-2">
                <Endpoint label="Old database" icon={ENGINE_ICON[engine]} title={probe.host} detail={`${ENGINE_NAME[engine] ?? engine} ${probe.version.split(' ')[0]}${probe.sourceDatabase ? ` · ${probe.sourceDatabase}` : ''}`} />
                <div className="flex shrink-0 items-center">
                  <MoveRight className="h-5 w-5 text-primary" strokeWidth={1.75} />
                </div>
                <Endpoint label="Into" icon={ENGINE_ICON[engine]} title={dbName} detail="This database" />
              </div>
              <div className="grid grid-cols-3 divide-x divide-border/60 rounded-lg border border-border/60 bg-muted/20">
                {[
                  [size(probe.sizeBytes), 'size'],
                  [Object.keys(probe.tables).length.toLocaleString(), Object.keys(probe.tables).length === 1 ? unit.replace(/s$/, '') : unit],
                  [total(probe.tables).toLocaleString(), engine === 'REDIS' || engine === 'VALKEY' ? 'keys' : engine === 'MONGODB' ? 'documents' : 'rows'],
                ].map(([n, l]) => (
                  <div key={l} className="px-3 py-2.5 text-center">
                    <p className="text-sm font-semibold tabular-nums text-foreground">{n}</p>
                    <p className="text-[11px] text-muted-foreground">{l}</p>
                  </div>
                ))}
              </div>
              {Object.keys(probe.tables).length > 0 && (
                <div className="overflow-hidden rounded-lg border border-border/60">
                  {Object.entries(probe.tables).sort((x, y) => (y[1] ?? 0) - (x[1] ?? 0)).slice(0, 5).map(([name, n]) => (
                    <div key={name} className="flex items-center justify-between gap-3 border-b border-border/60 px-3 py-1.5 text-xs last:border-b-0">
                      <span className="min-w-0 truncate font-mono text-foreground/90">{name}</span>
                      <span className="shrink-0 tabular-nums text-muted-foreground">{n?.toLocaleString() ?? '?'}</span>
                    </div>
                  ))}
                  {Object.keys(probe.tables).length > 5 && (
                    <p className="bg-muted/20 px-3 py-1.5 text-[11px] text-muted-foreground">and {plural(Object.keys(probe.tables).length - 5, unit)} more</p>
                  )}
                </div>
              )}
              {probe.blocking ? (
                <AttentionNotice title="This one cannot be copied here" message={probe.blocking} icon="tabler:database-x" />
              ) : hasData && (
                <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/[0.07] px-3 py-2.5 text-xs">
                  <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} disabled={!!jobId} className="mt-0.5 accent-amber-500" />
                  <span><span className="font-medium text-foreground">{dbName} already holds {plural(total(probe.targetTables), engine === 'REDIS' || engine === 'VALKEY' ? 'keys' : 'rows')}.</span> Anything with the same name is replaced by the copy. Tick to go ahead.</span>
                </label>
              )}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">What the old database holds shows here once it is checked.</p>
          )}
        </Step>

        {/* 3 ── Copy ──────────────────────────────────────────────────── */}
        <Step index={3} total={4} title="Copy" state={st(finished, !!jobId && !finished)}>
          {job ? (
            <div className="space-y-2">
              <div className="flex items-center gap-2 text-xs">
                {job.status === 'running' && <><Loader2 className="h-3.5 w-3.5 animate-spin text-primary" /><span>Copying… {duration(elapsed)}</span></>}
                {job.status === 'completed' && <><Check className="h-3.5 w-3.5 text-primary" /><span>Copied in {duration(job.result?.seconds ?? elapsed)}</span></>}
                {job.status === 'failed' && <><Icon icon="tabler:alert-triangle" className="h-3.5 w-3.5 text-destructive" /><span className="text-destructive">The copy stopped: {job.result?.message ?? 'no reason given'}</span></>}
              </div>
              <div ref={logRef} className="max-h-40 overflow-y-auto rounded-lg bg-neutral-950 px-3 py-2 font-mono text-[11px] leading-relaxed text-zinc-300">
                {job.log.length ? job.log.map((l, i) => <div key={i}>{l}</div>) : <div className="text-zinc-500">Waiting for the server to start…</div>}
              </div>
              {job.status === 'failed' && <Button variant="outline" size="sm" className="h-8" onClick={() => { setJobId(null); setJob(null); }}>Try again</Button>}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">Runs on this database&apos;s server, and keeps going if you close this.</p>
          )}
        </Step>

        {/* 4 ── Done ──────────────────────────────────────────────────── */}
        <Step index={4} total={4} title="Check and switch over" state={st(false, job?.status === 'completed')} isLast>
          {job?.status === 'completed' ? (
            <div className="space-y-3">
              {rows.length > 0 && (
                <div className="overflow-hidden rounded-lg border border-border">
                  <table className="w-full text-left text-xs tabular-nums">
                    <thead className="bg-muted/40 text-muted-foreground">
                      <tr><th className="px-3 py-1.5 font-medium">{unit[0].toUpperCase() + unit.slice(1, -1)}</th><th className="px-3 py-1.5 text-right font-medium">Old</th><th className="px-3 py-1.5 text-right font-medium">Here now</th></tr>
                    </thead>
                    <tbody>
                      {rows.map((r) => (
                        <tr key={r.name} className="border-t border-border">
                          <td className="max-w-0 truncate px-3 py-1.5 font-mono">{r.name}</td>
                          <td className="px-3 py-1.5 text-right">{r.from?.toLocaleString() ?? '?'}</td>
                          <td className={`px-3 py-1.5 text-right ${r.from === r.to ? 'text-primary' : 'text-amber-500'}`}>{r.to?.toLocaleString() ?? 'missing'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {(mismatched > 0 || !!job.result?.problemCount) && (
                <p className="text-xs text-muted-foreground">
                  {mismatched > 0 ? `${plural(mismatched, unit)} differ: the old database may have changed during the copy. Copy again to bring them in line.` : ''}
                  {job.result?.problemCount ? ` ${plural(job.result.problemCount, 'statements')} could not be applied, usually extensions or roles this database does not have.` : ''}
                </p>
              )}
              {!!job.result?.problems?.length && (
                <details className="text-[11px]">
                  <summary className="cursor-pointer text-muted-foreground">Show what was skipped</summary>
                  <div className="mt-1.5 space-y-1 rounded-lg bg-muted/40 p-2 font-mono">{job.result.problems.map((p, i) => <div key={i} className="break-words">{p}</div>)}</div>
                </details>
              )}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">The row counts on both sides.</p>
          )}
        </Step>
      </div>

      <div className="z-10 flex w-full shrink-0 flex-row items-center gap-4 border-t bg-card p-6">
        <Button variant="outline" className="flex-1" onClick={onClose}>Close</Button>
        {job?.status === 'completed' ? (
          <Button className="flex-1" onClick={onOpenLinkedApps}>Use with an app</Button>
        ) : (
          <Button className="flex-1" onClick={start} disabled={!probe || !!probe.blocking || !!jobId || starting || (hasData && !replace)}>
            {starting || job?.status === 'running' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Start copying'}
          </Button>
        )}
      </div>
    </div>
  );
}

/** One side of the copy: where the data comes from, or where it goes. */
function Endpoint({ label, icon, title, detail }: { label: string; icon?: string; title: string; detail: string }) {
  return (
    <div className="min-w-0 flex-1 rounded-lg border border-border/60 bg-muted/20 px-3 py-2.5">
      <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{label}</p>
      <div className="mt-1.5 flex items-center gap-2">
        <Icon icon={icon ?? 'tabler:database'} className="h-4 w-4 shrink-0" />
        <span className="min-w-0 truncate font-mono text-xs text-foreground" title={title}>{title}</span>
      </div>
      <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{detail}</p>
    </div>
  );
}
