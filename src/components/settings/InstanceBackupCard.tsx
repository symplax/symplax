'use client';

import { useCallback, useEffect, useState } from 'react';
import { Check, Copy, Download, KeyRound, Loader2, PowerOff, RefreshCw, Plus } from 'lucide-react';
import { API_URL, apiCall, getToken } from '@/lib/api';
import { showToast } from '@/lib/toast-utils';
import { Button } from '@/components/ui/button';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { Skeleton } from '@/components/ui/skeleton';
import { Sheet, SheetContent, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';

/**
 * Settings > Storage > Symplax Backup, on a self-hosted install, for its admin: Symplax backing up
 * itself (its accounts, servers and settings) so a new server can take over. Laid out like the
 * storage row above it. See server/src/routes/instance-backup.routes.ts.
 */
type State = {
  enabled: boolean;
  storageConnected: boolean;
  movedFrom: string | null;
  last: null | { at: string; ok: boolean; error: string | null; size: number; storage: 'saved' | 'none' | 'failed' };
  copies: { name: string; size: number }[];
};
type Reconnected = { id: string; name: string; ok: boolean; error?: string }[];

const ago = (iso: string) => {
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  if (mins < 60 * 24) return `${Math.round(mins / 60)} h ago`;
  return `${Math.round(mins / 60 / 24)} d ago`;
};
const size = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

export default function InstanceBackupCard({ storageKey }: { storageKey?: string }) {
  const [state, setState] = useState<State | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [key, setKey] = useState<string | null>(null);
  const [firstTime, setFirstTime] = useState(false);
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const [reconnected, setReconnected] = useState<Reconnected | null>(null);

  const load = useCallback(async () => {
    try { setState(await apiCall<State>('/instance/backup')); }
    catch (e) { showToast.error('Could not load Symplax backup', e instanceof Error ? e.message : 'Try again.'); }
  }, []);
  // Again when storage is connected or changed above: what the card says about where copies go depends on it.
  useEffect(() => { load(); }, [load, storageKey]);

  if (!state) return <div className="rounded-2xl border border-border bg-card p-4 sm:p-6"><Skeleton className="h-5 w-40" /><Skeleton className="mt-3 h-4 w-64" /></div>;

  const showKey = async () => {
    setBusy('key');
    try { setKey((await apiCall<{ recoveryKey: string }>('/instance/backup/key')).recoveryKey); setFirstTime(false); setSaved(true); setCopied(false); }
    catch (e) { showToast.error('Could not show the recovery key', e instanceof Error ? e.message : 'Try again.'); }
    finally { setBusy(null); }
  };
  const turnOn = async () => {
    setBusy('on');
    try {
      const r = await apiCall<State & { recoveryKey: string }>('/instance/backup/enable', { method: 'POST' });
      setState(r); setKey(r.recoveryKey); setFirstTime(true); setSaved(false); setCopied(false);
    } catch (e) { showToast.error('Could not turn on backups', e instanceof Error ? e.message : 'Try again.'); }
    finally { setBusy(null); }
  };
  const turnOff = async () => {
    setBusy('off');
    try { setState(await apiCall<State>('/instance/backup/disable', { method: 'POST' })); }
    catch (e) { showToast.error('Could not turn off backups', e instanceof Error ? e.message : 'Try again.'); }
    finally { setBusy(null); setConfirmOff(false); }
  };
  const backUpNow = async () => {
    setBusy('run');
    try { setState(await apiCall<State>('/instance/backup/run', { method: 'POST' })); showToast.success('Backed up', 'Symplax saved a copy of itself.'); }
    catch (e) { showToast.error('Could not back up', e instanceof Error ? e.message : 'Try again.'); await load(); }
    finally { setBusy(null); }
  };
  const download = async () => {
    const name = state.copies[0]?.name;
    if (!name) return;
    setBusy('download');
    try {
      const res = await fetch(`${API_URL}/instance/backup/download/${name}`, { headers: { Authorization: `Bearer ${getToken() ?? ''}` } });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'The download failed.');
      const url = URL.createObjectURL(await res.blob());
      const a = Object.assign(document.createElement('a'), { href: url, download: name });
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) { showToast.error('Could not download', e instanceof Error ? e.message : 'Try again.'); }
    finally { setBusy(null); }
  };
  const reconnect = async () => {
    setBusy('reconnect');
    try {
      const r = await apiCall<State & { results: Reconnected }>('/instance/backup/reconnect', { method: 'POST' });
      setState(r); setReconnected(r.results);
      if (r.results.every((x) => x.ok)) showToast.success('Servers reconnected', 'They report to the new address.');
    } catch (e) { showToast.error('Could not reconnect', e instanceof Error ? e.message : 'Try again.'); }
    finally { setBusy(null); }
  };
  const copyKey = () => { navigator.clipboard?.writeText(key ?? ''); setCopied(true); };

  const last = state.last;
  const where = !last ? '' : last.storage === 'saved' ? 'On this server and in your storage' : 'On this server only';
  const iconButton = 'rounded-xl p-2.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40 sm:rounded-md sm:p-1.5';

  return (
    <div className="rounded-2xl border border-border bg-card p-4 sm:p-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-foreground">Symplax Backup</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">A copy of Symplax itself, to rebuild it on a new server.</p>
        </div>
        {!state.enabled && (
          <Button size="sm" onClick={turnOn} disabled={busy === 'on'} className="h-11 w-full shrink-0 gap-1.5 sm:h-9 sm:w-auto">
            {busy === 'on' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            Turn On
          </Button>
        )}
      </div>

      {state.movedFrom && (
        <div className="mt-5 flex flex-col gap-3 rounded-xl border border-amber-500/30 bg-amber-500/5 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground">Symplax has a new address</p>
            <p className="mt-0.5 text-xs text-muted-foreground">Your servers still look for the old one.</p>
          </div>
          <Button size="sm" variant="outline" onClick={reconnect} disabled={busy === 'reconnect'} className="shrink-0 gap-1.5">
            {busy === 'reconnect' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Reconnect Servers
          </Button>
        </div>
      )}
      {reconnected && reconnected.some((r) => !r.ok) && (
        <ul className="mt-3 space-y-1 text-xs text-muted-foreground">
          {reconnected.map((r) => (
            <li key={r.id} className="flex gap-2">
              {r.ok ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" /> : <span className="mt-0.5 w-3.5 shrink-0 text-center text-red-400">!</span>}
              <span><span className="text-foreground">{r.name}</span>{r.ok ? '' : `: ${r.error}. Connect it again from its page.`}</span>
            </li>
          ))}
        </ul>
      )}

      {state.enabled && (
        <div className="mt-5 flex items-center justify-between gap-3 rounded-xl border border-border p-4">
          <div className="flex min-w-0 items-center gap-3.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-muted">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/symplax-icon.png" alt="" className={`h-5 w-5 object-contain ${last && !last.ok ? 'opacity-60 grayscale' : ''}`} />
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-foreground">
                {!last ? 'No backup yet' : last.ok ? `Backed up ${ago(last.at)}` : `Last backup failed ${ago(last.at)}`}
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {last?.error
                  ? last.error
                  : last
                    ? <>{size(last.size)} · {where}{last.storage !== 'saved' && !state.storageConnected && ' · lost if this server is. Connect storage above.'}</>
                    : 'The first one is made tonight, or press back up now.'}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button type="button" onClick={backUpNow} disabled={!!busy} className={iconButton} title="Back up now" aria-label="Back up now">
              {busy === 'run' ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            </button>
            <button type="button" onClick={download} disabled={!!busy || state.copies.length === 0} className={iconButton} title="Download the latest copy" aria-label="Download the latest copy">
              <Download className="h-4 w-4" />
            </button>
            <button type="button" onClick={showKey} disabled={!!busy} className={iconButton} title="Recovery key" aria-label="Show the recovery key">
              <KeyRound className="h-4 w-4" />
            </button>
            <button type="button" onClick={() => setConfirmOff(true)} disabled={!!busy} className={`${iconButton} hover:!bg-red-500/10 hover:!text-red-400`} title="Turn off" aria-label="Turn off backups">
              <PowerOff className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      <ConfirmModal
        open={confirmOff}
        onOpenChange={setConfirmOff}
        variant="danger"
        title="Turn off Symplax backups?"
        description="No more copies are made. The ones already saved stay, and the recovery key still opens them."
        confirmText="Turn Off"
        loading={busy === 'off'}
        onConfirm={turnOff}
      />

      {/* While a key is new, it cannot be closed until the admin says it is saved. */}
      <Sheet open={key !== null} onOpenChange={(open) => { if (!open && (saved || !firstTime)) setKey(null); }}>
        <SheetContent side="right" locked={firstTime && !saved} className="flex w-full flex-col sm:max-w-md">
          <SheetHeader className="border-b border-border pb-4">
            <SheetTitle className="text-base font-bold tracking-tight">Recovery Key</SheetTitle>
            <p className="text-xs text-muted-foreground">Keep this somewhere safe, like a password manager.</p>
          </SheetHeader>
          <div className="flex-1 space-y-5 overflow-y-auto px-1 py-4">
            <div className={`rounded-lg border bg-muted/40 p-4 transition-colors ${copied ? 'border-primary/50' : 'border-border'}`}>
              <code className="block break-words font-mono text-sm leading-relaxed text-foreground">{key}</code>
              <Button size="sm" variant={copied ? 'outline' : 'default'} onClick={copyKey} className="mt-3 h-8 gap-1.5 px-3">
                {copied ? <><Check className="h-3.5 w-3.5" /> Copied</> : <><Copy className="h-3.5 w-3.5" /> Copy</>}
              </Button>
            </div>
            <p className="text-sm text-muted-foreground">
              It opens your backups. If this server is lost and you do not have it, the backups cannot be opened.
            </p>
            {firstTime && (
              <label className="flex cursor-pointer items-center gap-3 text-sm leading-none text-foreground">
                <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} className="h-4 w-4 shrink-0 accent-[hsl(var(--primary))]" />
                <span>I saved the recovery key</span>
              </label>
            )}
          </div>
          <SheetFooter className="border-t border-border pt-4">
            <Button className="w-full font-bold" disabled={firstTime && !saved} onClick={() => setKey(null)}>Done</Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </div>
  );
}
