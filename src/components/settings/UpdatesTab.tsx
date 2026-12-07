'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, Loader2 } from 'lucide-react';
import { apiCall, ApiErrorWithDetails } from '@/lib/api';
import { showToast } from '@/lib/toast-utils';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { compareVersions } from '@/lib/version';

/**
 * Settings > Updates, on a self-hosted install, for its admin: whether a newer Symplax exists and
 * updating in one click (the installer runs again on this install's own server). One button does
 * all of it: when Symplax is back on the new version, the agents on the servers that are behind are
 * updated too, and then the page reloads. When only agents are behind, the same button updates
 * them. Kept deliberately plain.
 * See server/src/routes/instance-update.routes.ts.
 */
type UpdateInfo = {
  current: string;
  latest: string | null;
  available: boolean;
  checkedAt: string;
  checked: boolean;
  host: { connected: boolean; online: boolean };
  agent: { bundled: string; autoUpdate: boolean };
};
type ServerRow = { id: string; name: string; status: string; agentVersion?: string | null };
type Running = { target: string; startedAt: number; restarted: boolean };

const MANUAL = 'curl -fsSL https://symplax.com/install.sh | sudo bash';
const GIVE_UP_MS = 15 * 60_000;
const RUNNING_KEY = 'symplax-update-running';

// An update outlives a page refresh, so what is being installed is remembered in this browser.
function remember(run: Running | null) {
  try {
    if (run) localStorage.setItem(RUNNING_KEY, JSON.stringify(run));
    else localStorage.removeItem(RUNNING_KEY);
  } catch { /* private window: the progress is simply not kept */ }
}
function remembered(): Running | null {
  try {
    const run = JSON.parse(localStorage.getItem(RUNNING_KEY) || 'null') as Running | null;
    return run?.target && Date.now() - run.startedAt < GIVE_UP_MS ? run : null;
  } catch { return null; }
}

/** The API is back before the dashboard may be: reload only once the page itself answers. */
async function reloadWhenDashboardAnswers() {
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    try { if ((await fetch(window.location.href, { cache: 'no-store' })).ok) break; } catch { /* still starting */ }
  }
  window.location.reload();
}

export default function UpdatesTab() {
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [servers, setServers] = useState<ServerRow[]>([]);
  const [checking, setChecking] = useState(false);
  const [starting, setStarting] = useState(false);
  const [run, setRun] = useState<Running | null>(null);
  const [stuck, setStuck] = useState(false);
  const [agentsBusy, setAgentsBusy] = useState(false);
  const [sent, setSent] = useState<string[]>([]);
  const finishing = useRef(false);

  const load = useCallback(async () => {
    try { setInfo(await apiCall<UpdateInfo>('/instance/update')); } catch { /* the API restarts while it updates */ }
  }, []);
  const loadServers = useCallback(async () => {
    try { setServers((await apiCall<{ servers: ServerRow[] }>('/servers')).servers ?? []); } catch { setServers([]); }
  }, []);

  useEffect(() => { setRun(remembered()); load(); loadServers(); }, [load, loadServers]);

  // Ask each server in the list to update its agent. A failure on one does not stop the others.
  const updateAgents = useCallback(async (list: ServerRow[]) => {
    const results = await Promise.allSettled(list.map((s) => apiCall(`/instance/update/agents/${s.id}`, { method: 'POST' })));
    const done = list.filter((_, i) => results[i].status === 'fulfilled');
    setSent((prev) => [...prev, ...done.map((s) => s.id)]);
    return { failed: list.filter((_, i) => results[i].status === 'rejected').map((s) => s.name) };
  }, []);

  // Symplax is on the new version: bring the agents of servers that are reporting up to it too, then
  // reload to get the new dashboard. The new API carries the agent, so this has to wait for it.
  const finishUpdate = useCallback(async (next: UpdateInfo) => {
    setAgentsBusy(true);
    let failed: string[] = [];
    try {
      const rows = (await apiCall<{ servers: ServerRow[] }>('/servers')).servers ?? [];
      const behindNow = rows.filter((s) => s.status === 'online' && s.agentVersion && compareVersions(s.agentVersion, next.agent.bundled) < 0);
      failed = (await updateAgents(behindNow)).failed;
    } catch { /* what is still behind is offered again on this page */ }
    if (failed.length) showToast.error('Symplax is updated', `${failed.join(', ')} did not update. Try again from Settings, Updates.`);
    else showToast.success('Symplax is updated', `Now on ${next.current}. Reloading…`);
    void reloadWhenDashboardAnswers();
  }, [updateAgents]);

  // While an update runs: ask every few seconds. The API is down for a moment as it restarts, so a
  // failed answer is normal. When it comes back on the new version, reload to get the new dashboard.
  const target = run?.target;
  const startedAt = run?.startedAt;
  useEffect(() => {
    if (!target || !startedAt) return;
    const t = setInterval(async () => {
      if (finishing.current) return;
      try {
        const next = await apiCall<UpdateInfo>('/instance/update');
        setInfo(next);
        if (next.current === target) {
          finishing.current = true;
          clearInterval(t);
          remember(null);
          void finishUpdate(next);
        }
      } catch {
        setRun((r) => {
          if (!r || r.restarted) return r;
          const restarted = { ...r, restarted: true };
          remember(restarted);
          return restarted;
        });
      }
      if (Date.now() - startedAt > GIVE_UP_MS) setStuck(true);
    }, 5000);
    return () => clearInterval(t);
  }, [target, startedAt, finishUpdate]);

  if (!info) {
    return <div className="rounded-2xl border border-border bg-card p-4 sm:p-6"><Skeleton className="h-6 w-48" /><Skeleton className="mt-3 h-4 w-full" /></div>;
  }

  const check = async () => {
    setChecking(true);
    try { setInfo(await apiCall<UpdateInfo>('/instance/update/check', { method: 'POST' })); }
    catch (e) { showToast.error('Could not check', e instanceof Error ? e.message : 'Try again.'); }
    finally { setChecking(false); }
  };

  const apply = async () => {
    setStarting(true);
    try {
      const r = await apiCall<{ target: string }>('/instance/update/apply', { method: 'POST' });
      const next = { target: r.target, startedAt: Date.now(), restarted: false };
      finishing.current = false;
      setStuck(false);
      remember(next);
      setRun(next);
    } catch (e) {
      showToast.error('Could not start the update', e instanceof ApiErrorWithDetails || e instanceof Error ? e.message : 'Try again.');
    } finally {
      setStarting(false);
    }
  };

  const behind = servers.filter((s) => s.agentVersion && compareVersions(s.agentVersion, info.agent.bundled) < 0 && !sent.includes(s.id));

  // Symplax is current but an agent is behind: the same button brings those up to date.
  const updateServers = async () => {
    setAgentsBusy(true);
    try {
      const { failed } = await updateAgents(behind);
      if (failed.length) showToast.error('Could not update every server', `${failed.join(', ')} did not update. Try again in a minute.`);
      else showToast.success('Servers updated', 'They report the new version in a moment.');
      setTimeout(loadServers, 8000);
    } finally {
      setAgentsBusy(false);
    }
  };
  const copyManual = () => { navigator.clipboard?.writeText(MANUAL); showToast.success('Copied', 'Run it on this install\'s server.'); };

  const updating = !!run && info.current !== run.target;
  const busy = updating || agentsBusy;
  const offer = info.available && !busy;
  const agentsOnly = !info.available && !busy && behind.length > 0;

  const status = updating
    ? stuck
      ? 'Taking longer than usual. See /var/log/symplax-update.log on the server.'
      : run!.restarted ? 'Restarting. This page reloads by itself.' : 'Downloading. This page reloads by itself.'
    : agentsBusy
      ? 'Updating your servers.'
      : offer
        ? `Version ${info.latest} is available`
        : agentsOnly
          ? `${behind.length} of your servers ${behind.length === 1 ? 'needs' : 'need'} an update`
          : info.checked ? 'Up to date' : 'Could not check for updates';

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-border bg-card">
        <div className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-6">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-foreground">Symplax {info.current}</h2>
            <p className={`mt-1 text-sm ${offer || agentsOnly ? 'text-primary' : 'text-muted-foreground'}`} role="status" aria-live="polite">{status}</p>
          </div>
          {busy ? (
            <Button className="shrink-0" disabled><Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />Updating</Button>
          ) : offer ? (
            <Button className="shrink-0" onClick={apply} disabled={starting || !info.host.online}>
              {starting && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              Update to {info.latest}
            </Button>
          ) : agentsOnly ? (
            <Button className="shrink-0" onClick={updateServers}>Update servers</Button>
          ) : (
            <Button variant="outline" className="shrink-0" onClick={check} disabled={checking}>
              {checking && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              Check for updates
            </Button>
          )}
        </div>

        {/* Only when the button cannot work: the one thing to do instead. */}
        {offer && !info.host.online && (
          <div className="border-t border-border p-4 sm:px-6">
            <p className="text-sm text-muted-foreground">
              {info.host.connected ? "This server is not responding. Update from its terminal:" : 'Connect this server, or update from its terminal:'}
            </p>
            <div className="mt-2 flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 px-3 py-2.5">
              <code className="min-w-0 overflow-x-auto whitespace-nowrap font-mono text-xs text-foreground">{MANUAL}</code>
              <button type="button" onClick={copyManual} className="shrink-0 text-muted-foreground hover:text-foreground" aria-label="Copy command"><Copy className="h-4 w-4" /></button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
