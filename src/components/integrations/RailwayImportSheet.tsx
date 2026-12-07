'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ChevronRight,
  Loader2,
  Pencil,
  RefreshCw,
  Server as ServerIcon,
  Unplug,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Step, type StepState } from '@/components/ui/FlowStep';
import { LabelWithHint, Hint } from '@/components/ui/LabelWithHint';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { Icon } from '@iconify/react';
import { Buddy } from '@/components/mascot';
import { getOsIcon } from '@/lib/os-icon';
import { engineStyle } from '@/lib/db-engine-icon';
import { VersionNoteChip } from '@/components/integrations/VersionNoteChip';
import { getFrameworkStyle } from '@/lib/framework-icon';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { AttentionNotice } from '@/components/ui/AttentionNotice';
import { apiCall } from '@/lib/api';
import { showToast } from '@/lib/toast-utils';
import { usePlanGate } from '@/hooks/usePlanGate';
import { UpgradeModal } from '@/components/ui/UpgradeModal';

/**
 * Bringing a Railway project across, as a stepper.
 *
 * Same shape as deploying a new app, deliberately. An import creates apps, so
 * it should feel like the other way of creating apps rather than a fifth kind
 * of screen. The first version of this was four stacked panels with no sense of
 * where you were in it, which is what the rail fixes.
 *
 * The third step carries the weight. It is where someone decides whether to
 * trust this with a running production project, so it is written to be read
 * rather than clicked past, and the one thing it refuses to soften is that
 * databases arrive empty.
 */

interface ProjectRow { id: string; name: string; description: string | null; serviceCount: number }
interface ServiceRef { key: string; service: string; variable: string; dangling?: boolean }
interface AppPlan {
  serviceId: string; serviceName: string; importName: string; repo: string;
  rootDirectory: string | null; references: ServiceRef[]; blocker: string | null;
}
interface DbPlan {
  serviceId: string; serviceName: string; importName: string; engine: string;
  version: string | null; symplaxVersion: string; versionNote: string | null;
  publicEndpoint: { domain: string; proxyPort: number } | null; blocker: string | null;
}
interface Plan {
  projectName: string; environmentName: string;
  apps: AppPlan[]; databases: DbPlan[];
  skipped: { serviceName: string; reason: string }[];
  notImported: string[];
  summary: {
    willCreate: number; apps: number; databases: number; skipped: number;
    needsAction: number; danglingReferences: number; empty: boolean;
  };
}
interface ServerRow { id: string; name: string; status: string; os?: string | null }

/** A blocker a rename would clear, as opposed to one needing Railway. */
const isNameBlocker = (b: string | null) =>
  !!b && (b.includes('already have an app') || b.includes('not a usable app name') || b.includes('same name as'));

export function RailwayImportSheet({ onDone }: { onDone?: () => void }) {
  const router = useRouter();

  const [checking, setChecking] = useState(true);
  const [account, setAccount] = useState<string | null>(null);
  const [token, setToken] = useState('');
  const [connecting, setConnecting] = useState(false);

  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [projectId, setProjectId] = useState<string | null>(null);

  const [plan, setPlan] = useState<Plan | null>(null);
  const [planning, setPlanning] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});

  const [servers, setServers] = useState<ServerRow[]>([]);
  const [serverId, setServerId] = useState('');
  const [importing, setImporting] = useState(false);
  // A name clash is a decision, not a field. Inline it sat between the problem
  // and the list of what would be created, so the thing blocking the import
  // read as one more row. It gets the modal the rest of the product uses.
  const [renaming, setRenaming] = useState<{ serviceName: string; current: string } | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const renameInputRef = useRef<HTMLInputElement>(null);
  // A plan refusal is something to act on, so it opens the upgrade modal the
  // rest of the product uses rather than a toast that has to be read fast.
  const { limitData, clearLimit, intercept } = usePlanGate();
  const [result, setResult] = useState<{
    apps: { id: string; name: string }[];
    databases: { id: string; name: string; engine: string }[];
    unresolved: { app: string; keys: string[] }[];
  } | null>(null);

  useEffect(() => {
    apiCall<{ connected: boolean; account: string | null }>('/integrations/railway/status')
      .then((r) => { if (r.connected) setAccount(r.account); })
      .catch(() => {})
      .finally(() => setChecking(false));
  }, []);

  const loadProjects = useCallback(async () => {
    setLoadingProjects(true);
    try {
      const r = await apiCall<{ projects: ProjectRow[] }>('/integrations/railway/projects');
      setProjects(r.projects);
    } catch (err: any) {
      showToast.error('Could not load your projects', err?.message);
    } finally { setLoadingProjects(false); }
  }, []);

  useEffect(() => { if (account) void loadProjects(); }, [account, loadProjects]);

  useEffect(() => {
    if (!plan) return;
    apiCall<{ servers: ServerRow[] }>('/servers')
      .then((r) => {
        const rows = r.servers ?? [];
        setServers(rows);
        const online = rows.find((s) => s.status === 'online');
        if (online) setServerId((cur) => cur || online.id);
      })
      .catch(() => {});
  }, [plan]);

  const connect = async () => {
    if (!token.trim()) return;
    setConnecting(true);
    try {
      const r = await apiCall<{ account: string }>('/integrations/railway/connect', {
        method: 'POST', body: JSON.stringify({ token: token.trim() }),
      });
      setAccount(r.account); setToken('');
      showToast.success('Railway connected');
    } catch (err: any) {
      showToast.error('That token was not accepted', err?.message);
    } finally { setConnecting(false); }
  };

  const disconnect = async () => {
    await apiCall('/integrations/railway/connect', { method: 'DELETE' }).catch(() => {});
    setAccount(null); setProjects([]); setPlan(null); setProjectId(null); setNames({});
  };

  const loadPlan = useCallback(async (id: string, withNames?: Record<string, string>) => {
    setPlanning(true); setPlanError(null);
    try {
      const p = withNames
        ? await apiCall<Plan>(`/integrations/railway/projects/${id}/plan`, {
            method: 'POST', body: JSON.stringify({ names: withNames }),
          })
        : await apiCall<Plan>(`/integrations/railway/projects/${id}/plan`);
      setPlan(p);
    } catch (err: any) {
      setPlanError(err?.message || 'Could not read that project');
    } finally { setPlanning(false); }
  }, []);

  const runImport = async () => {
    if (!projectId || !serverId) return;
    setImporting(true);
    try {
      const r = await apiCall<any>(`/integrations/railway/projects/${projectId}/import`, {
        method: 'POST', body: JSON.stringify({ serverId, names }),
      });
      setResult(r);
    } catch (err: any) {
      if (!intercept(err)) {
        showToast.error('Import did not run', err?.message || 'Nothing was created.');
      }
    } finally { setImporting(false); }
  };

  // ── step states ─────────────────────────────────────────────────────────

  const blockedApps = plan?.apps.filter((a) => a.blocker) ?? [];
  const blockedDbs = plan?.databases.filter((d) => d.blocker) ?? [];
  const creatable =
    (plan?.apps.filter((a) => !a.blocker).length ?? 0) +
    (plan?.databases.filter((d) => !d.blocker).length ?? 0);

  // Nothing blocked. While something is, the import cannot run at all, and a
  // blocked app has no final name yet, so a review of what will be created is
  // at its least accurate exactly when it would sit beneath a blocker. The
  // step shows the blockers alone until they are cleared, then the review.
  const resolved = !!plan && plan.summary.needsAction === 0;
  const planReady = !!plan && !plan.summary.empty && plan.summary.needsAction === 0;
  const canImport = planReady && !!serverId && !importing && !planning && !result;
  // Built from parts rather than a template, so a plan with no apps does not
  // offer to "Import 0 apps and 1 database". Both counts exclude anything
  // blocked, which is what makes the button agree with the list above it.
  const importLabel = (() => {
    if (!plan || plan.summary.empty) return 'Import';
    const parts: string[] = [];
    if (plan.summary.apps) {
      parts.push(`${plan.summary.apps} app${plan.summary.apps === 1 ? '' : 's'}`);
    }
    if (plan.summary.databases) {
      parts.push(`${plan.summary.databases} database${plan.summary.databases === 1 ? '' : 's'}`);
    }
    return parts.length ? `Import ${parts.join(' and ')}` : 'Import';
  })();

  const st = (done: boolean, enabled: boolean): StepState =>
    done ? 'done' : enabled ? 'active' : 'todo';

  // Shaped like the rail it is standing in for: four markers down the left
  // with a line between them, and a title beside each. Two grey bars would
  // have settled into something structurally different, which is the version
  // of a skeleton that makes a page feel like it jumped rather than loaded.
  if (checking) {
    return (
      <div className="flex-1 p-6">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="flex gap-4 sm:gap-6">
            <div className="flex flex-col items-center">
              <Skeleton className="h-8 w-8 shrink-0 rounded-full" />
              {i < 3 && <div className="mt-2 w-px flex-1 bg-border" />}
            </div>
            <div className="min-w-0 flex-1 pb-10">
              <Skeleton className="h-4 w-48" />
              {i === 0 && <Skeleton className="mt-3 h-9 w-full" />}
            </div>
          </div>
        ))}
      </div>
    );
  }

  // Done replaces the flow rather than sitting at the bottom of it: once things
  // exist, the steps that created them are history and the only useful thing on
  // screen is where they went.
  //
  // Deliberately the review screen again, with the same rows and the same
  // icons, now linking to the real thing rather than describing a promise. A
  // confirmation that looks nothing like the screen it confirms makes a person
  // re-read it to check they got what they asked for.
  if (result) {
    const openApp = result.apps[0];
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-y-auto p-6">
          <div className="flex flex-col items-center text-center">
            <div className="flex h-16 w-16 items-center justify-center overflow-hidden rounded-2xl">
              <Buddy pose="email-verified" size={150} className="mt-4" />
            </div>
            <h2 className="mt-2 text-base font-semibold">Imported</h2>
            <p className="mt-1 max-w-[42ch] text-xs leading-relaxed text-muted-foreground">
              {[
                result.apps.length
                  ? `${result.apps.length} app${result.apps.length === 1 ? '' : 's'}`
                  : null,
                result.databases.length
                  ? `${result.databases.length} database${result.databases.length === 1 ? '' : 's'}`
                  : null,
              ].filter(Boolean).join(' and ')} created.
              {result.apps.length > 0 && ' The first build is starting now.'}
            </p>
          </div>

          <ul className="mt-6 space-y-2">
            {result.databases.map((d) => {
              const style = engineStyle(d.engine);
              return (
                <li key={d.id}>
                  <button
                    onClick={() => { onDone?.(); router.push(`/dashboard/databases/${d.id}`); }}
                    className="group flex w-full items-center gap-3 rounded-lg border border-border/50 bg-background p-3 text-left transition-colors hover:border-primary/40 hover:bg-muted/40">
                    <Icon icon={style.icon} className={`h-4 w-4 shrink-0 ${style.color}`} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-semibold">{d.name}</span>
                      <span className="block text-[11px] text-muted-foreground">
                        {style.label}, running and ready
                      </span>
                    </span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                  </button>
                </li>
              );
            })}
            {result.apps.map((a) => {
              const fw = getFrameworkStyle(null, a.name, null);
              return (
                <li key={a.id}>
                  <button
                    onClick={() => { onDone?.(); router.push(`/dashboard/apps/${a.id}`); }}
                    className="group flex w-full items-center gap-3 rounded-lg border border-border/50 bg-background p-3 text-left transition-colors hover:border-primary/40 hover:bg-muted/40">
                    <Icon icon={fw.icon ?? 'logos:docker-icon'}
                      className={`h-4 w-4 shrink-0 ${fw.icon ? fw.color : ''}`} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-semibold">{a.name}</span>
                      <span className="block text-[11px] text-muted-foreground">
                        Building now, watch the log
                      </span>
                    </span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                  </button>
                </li>
              );
            })}
          </ul>

          {/* The one thing here that is not good news, so it gets the card the
              rest of the product uses for exactly that, rather than a quiet
              grey panel under a green tick. */}
          {result.unresolved?.length > 0 && (
            <div className="mt-4">
              <AttentionNotice
                icon="tabler:alert-triangle"
                title="Some variables were left unset"
                footer={
                  <p className="text-[11px] font-medium leading-relaxed text-amber-800 dark:text-amber-200">
                    Set them on the app's Variables tab, then redeploy.
                  </p>
                }
              >
                <ul className="space-y-1.5">
                  {result.unresolved.map((u) => (
                    <li key={u.app} className="text-[11px] leading-relaxed text-amber-800/80 dark:text-amber-200/70">
                      <span className="font-medium text-amber-900 dark:text-amber-100">{u.app}</span>
                      {': '}
                      <span className="font-mono">{u.keys.join(', ')}</span>
                    </li>
                  ))}
                </ul>
              </AttentionNotice>
            </div>
          )}
        </div>

        <div className="z-10 flex w-full shrink-0 flex-row items-center gap-4 border-t bg-card p-6">
          <Button variant="outline" className="flex-1" onClick={() => onDone?.()}>
            Close
          </Button>
          <Button className="flex-1"
            onClick={() => {
              onDone?.();
              router.push(openApp ? `/dashboard/apps/${openApp.id}` : '/dashboard/databases');
            }}>
            {openApp ? 'Open app' : 'View databases'}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <>
    <UpgradeModal data={limitData} onClose={clearLimit} />
    <ConfirmModal
      open={!!renaming}
      onOpenChange={(o) => { if (!o) setRenaming(null); }}
      // Not `warning`: that variant is for destructive confirmations and seals
      // the modal shut, no Escape, no close button, no click outside. Picking a
      // name is benign and reversible. The amber stays on the step, which is
      // where the problem is, rather than on the fix for it.
      variant="info"
      noPulse
      icon={<Pencil className="h-5 w-5 text-primary-foreground" />}
      title="Choose a different name"
      description={
        <>
          You already have an app called{' '}
          <span className="font-mono text-foreground">{renaming?.current}</span>. Pick a name that is
          not in use. This only changes the name in Symplax, nothing in Railway is touched.
        </>
      }
      confirmText="Use this name"
      autoFocusRef={renameInputRef}
      confirmDisabled={!renameValue.trim() || renameValue.trim() === renaming?.current}
      onConfirm={() => {
        if (!renaming || !projectId) return;
        const next = { ...names, [renaming.serviceName]: renameValue.trim() };
        setNames(next);
        // Re-planned rather than assumed: the new name has to clear the same
        // check the old one failed, and only the server can say that.
        void loadPlan(projectId, next);
      }}
    >
      <Input
        ref={renameInputRef}
        value={renameValue}
        onChange={(e) => setRenameValue(e.target.value)}
        placeholder="New name"
        className="h-9 font-mono text-sm"
      />
    </ConfirmModal>
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        {/* 1 ── Connect ─────────────────────────────────────────────────── */}
        <Step index={1} total={4} title="Connect Railway" state={st(!!account, true)}>
          {account ? (
            <div className="flex items-center justify-between rounded-lg border border-border/60 bg-muted/20 px-3 py-2">
              <span className="flex items-center gap-2 text-xs text-muted-foreground">
                <Icon icon="simple-icons:railway" className="h-3.5 w-3.5 shrink-0 text-foreground" />
                {account}
              </span>
              <Button variant="ghost" size="sm" onClick={disconnect} className="h-7 text-[11px]">
                <Unplug className="mr-1.5 h-3 w-3" />Disconnect
              </Button>
            </div>
          ) : (
            <div className="space-y-2">
              {/* Where to find the token is three sentences nobody needs twice,
                  so it sits behind the hint rather than on the step. The step is
                  a field to fill in, not a page to read. */}
              <LabelWithHint
                htmlFor="railway-token"
                hint="In Railway, open your account menu at the bottom left, then Account Settings, then Tokens. Create one with no team selected: a project token cannot list your projects. Symplax stores it encrypted and only reads from it when you ask for a project."
              >
                API token
              </LabelWithHint>
              <div className="flex gap-2">
                {/* A secret, but not a login. type=password is the whole
                    trigger: Chrome treats any field of that type as part of a
                    login form and, on submit, offers to UPDATE the saved
                    Symplax password with whatever was typed. Someone accepting
                    that prompt would overwrite their own account password with
                    a Railway token. autocomplete="new-password" does not
                    prevent it, which is why this is text with the masking done
                    in CSS instead. The data- attributes say the same thing to
                    1Password, LastPass and Bitwarden, which ignore
                    autocomplete, and the name is not "password" because the
                    heuristics read that too. */}
                <Input id="railway-token" name="railway-api-token" type="text"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') void connect(); }}
                  autoComplete="off" spellCheck={false}
                  data-1p-ignore
                  data-lpignore="true"
                  data-bwignore
                  style={{ WebkitTextSecurity: 'disc' } as React.CSSProperties}
                  placeholder="Paste your Railway token" className="h-9 font-mono text-xs" />
                <Button onClick={connect} disabled={!token.trim() || connecting} size="sm" className="h-9">
                  {connecting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Connect'}
                </Button>
              </div>
            </div>
          )}
        </Step>

        {/* 2 ── Project ─────────────────────────────────────────────────── */}
        <Step index={2} total={4} title="Choose a project" state={st(!!plan, !!account)}>
          {!account ? (
            // Dimmed, not hidden. The deploy flow shows every step's shape from
            // the start so the whole journey is legible before you begin; this
            // one rendered nothing and the sheet looked half-built.
            <div className="grid gap-2">
              {[0, 1].map((i) => (
                <div key={i}
                  className="flex items-center gap-3 rounded-xl border border-dashed border-border/60 bg-muted/10 px-3.5 py-3">
                  <Icon icon="simple-icons:railway" className="h-5 w-5 shrink-0 text-muted-foreground/40" />
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="h-2.5 w-28 rounded bg-muted-foreground/15" />
                    <div className="h-2 w-16 rounded bg-muted-foreground/10" />
                  </div>
                </div>
              ))}
            </div>
          ) : plan ? (
            <div className="flex items-center justify-between rounded-lg border border-border/60 bg-muted/20 px-3 py-2">
              <span className="flex items-center gap-2 text-xs">
                <Icon icon="simple-icons:railway" className="h-3.5 w-3.5 shrink-0 text-foreground" />
                <span className="font-medium">{plan.projectName}</span>
                <span className="text-muted-foreground">{plan.environmentName}</span>
              </span>
              <Button variant="ghost" size="sm" className="h-7 text-[11px]"
                onClick={() => { setPlan(null); setProjectId(null); setNames({}); }}>
                Change
              </Button>
            </div>
          ) : loadingProjects ? (
            <div className="space-y-2">{[0, 1].map((i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
          ) : projects.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No projects on this Railway account. If you expected some, the token may belong to a
              different workspace.
            </p>
          ) : (
            <div className="grid gap-2">
              {projects.map((p) => (
                // Same geometry as the deploy flow's source picker, so picking a
                // Railway project and picking a deployment source feel like the
                // same kind of choice.
                <button key={p.id}
                  onClick={() => { setProjectId(p.id); void loadPlan(p.id); }}
                  className={`group relative flex items-start gap-3 rounded-xl border p-3.5 text-left transition-colors ${
                    projectId === p.id
                      ? 'border-primary/40 bg-primary/5 ring-1 ring-primary/30'
                      : 'border-border bg-card hover:bg-muted/40'
                  }`}>
                  <Icon icon="simple-icons:railway" className="mt-0.5 h-5 w-5 shrink-0 text-foreground" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-semibold">{p.name}</span>
                    <span className="mt-0.5 block text-[11px] text-muted-foreground">
                      {p.serviceCount} service{p.serviceCount === 1 ? '' : 's'}
                      {p.description ? ` · ${p.description}` : ''}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </Step>

        {/* 3 ── Review ──────────────────────────────────────────────────── */}
        <Step index={3} total={4} title="Review what will be created" state={st(planReady, !!plan)}
          // One control, not one per blocked service: a recheck re-reads the
          // whole project in a single call, so a button on each card would be
          // three doing identical work. It exists at all because the blockers
          // send someone to Railway and tell them to come back, and until now
          // there was nothing here to come back to.
          action={plan && !planError ? (
            <Button variant="ghost" size="icon" title="Recheck this project"
              className="h-7 w-7 text-muted-foreground hover:text-foreground"
              disabled={planning}
              onClick={() => projectId && loadPlan(projectId, names)}>
              <RefreshCw className={`h-3.5 w-3.5 ${planning ? 'animate-spin' : ''}`} />
              <span className="sr-only">Recheck</span>
            </Button>
          ) : undefined}>
          {planning && !plan ? (
            <div className="space-y-2">
              <Skeleton className="h-20 w-full" />
              <p className="text-[11px] text-muted-foreground">
                Reading each service in Railway. This takes a moment on a large project.
              </p>
            </div>
          ) : planError ? (
            <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3">
              <p className="text-xs text-destructive">{planError}</p>
              <Button variant="outline" size="sm" className="mt-2 h-7 text-[11px]"
                onClick={() => projectId && loadPlan(projectId)}>
                <RefreshCw className="mr-1.5 h-3 w-3" />Try again
              </Button>
            </div>
          ) : !plan ? (
            <div className="space-y-2">
              {['Will be created', 'Will not be imported'].map((label) => (
                <div key={label}
                  className="rounded-xl border border-dashed border-border/60 bg-muted/10 p-3">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground/50">{label}</p>
                  <div className="mt-2 space-y-1.5">
                    <div className="h-2.5 w-40 rounded bg-muted-foreground/15" />
                    <div className="h-2 w-28 rounded bg-muted-foreground/10" />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="space-y-3">
              {plan.summary.empty && (
                <AttentionNotice
                  title="Nothing here can be imported yet"
                  message={
                    plan.skipped.length + plan.notImported.length > 0
                      ? 'No service in this project is something Symplax can build or provision. Each one, and the reason it was left out, is listed below.'
                      : 'This project has no services, so there is nothing to import.'
                  }
                />
              )}
              {/* One card per blocked service, identical to the compose
                  import's refusal: same chrome, same amber, a sentence rather
                  than a list. A list of problems inside one box made each item
                  read as a row of data; each of these is its own thing to
                  decide about. The rename floats clear of the text so the card
                  still reads as a sentence. */}
              {blockedDbs.map((d) => (
                <AttentionNotice
                  key={d.serviceId}
                  icon="tabler:alert-triangle"
                  title={`${d.serviceName} cannot be provisioned`}
                  message={d.blocker ?? undefined}
                />
              ))}
              {blockedApps.map((a) => (
                <AttentionNotice
                  key={a.serviceId}
                  icon="tabler:alert-triangle"
                  title={
                    isNameBlocker(a.blocker)
                      ? `${a.serviceName} needs a different name`
                      : `${a.serviceName} cannot be imported`
                  }
                  message={a.blocker ?? undefined}
                  action={isNameBlocker(a.blocker) ? (
                    <Button
                      size="icon" variant="ghost" title="Rename"
                      className="h-6 w-6 text-amber-700 hover:bg-amber-500/15 hover:text-amber-800 dark:text-amber-300 dark:hover:text-amber-200"
                      onClick={() => {
                        setRenameValue(names[a.serviceName] ?? a.importName);
                        setRenaming({ serviceName: a.serviceName, current: a.importName });
                      }}>
                      <Pencil className="h-3 w-3" />
                      <span className="sr-only">Rename {a.serviceName}</span>
                    </Button>
                  ) : undefined}
                />
              ))}

              {resolved && creatable > 0 && (
                <div className="rounded-lg border border-border/60 bg-card p-3">
                  <div className="flex items-center gap-1.5">
                    <h4 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                      Will be created
                    </h4>
                    {plan.databases.some((d) => !d.blocker) && (
                      <Hint>
                        Databases are created empty. Nothing is copied out of Railway, and nothing in
                        Railway is changed or deleted. Move your data across yourself before pointing
                        anything live at these.
                      </Hint>
                    )}
                  </div>
                  {/* The compose import preview's rows, down to the geometry.
                      Both screens answer the same question about the same kinds
                      of thing, and the engine icons come from the same helper
                      the databases page uses, so what is promised here looks
                      like what gets created. */}
                  <ul className="mt-2.5 space-y-2">
                    {plan.databases.filter((d) => !d.blocker).map((d) => {
                      const style = engineStyle(d.engine);
                      const wired = [...new Set(
                        plan.apps.flatMap((a) =>
                          a.references.filter((r) => !r.dangling && r.service === d.serviceName)
                            .map((r) => r.key))
                      )];
                      return (
                      <li key={d.serviceId}
                        className="flex items-center gap-3 rounded-lg border border-border/50 bg-background p-3">
                        <Icon icon={style.icon} className={`h-4 w-4 shrink-0 ${style.color}`} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate">
                            <span className="text-xs font-semibold">{d.importName}</span>
                            {d.importName !== d.serviceName && (
                              <span className="ml-1.5 text-[10px] text-muted-foreground">
                                from {d.serviceName}
                              </span>
                            )}
                          </span>
                          <span className="block text-[11px] text-muted-foreground">
                            A new, empty {style.label} {d.symplaxVersion} database
                            {wired.length > 0 && `, wired into ${wired.join(', ')}`}
                          </span>
                        </span>
                        <VersionNoteChip note={d.versionNote} source="Railway" sourceVersion={d.version} />
                      </li>
                      );
                    })}
                    {plan.apps.filter((a) => !a.blocker).map((a) => {
                      // No framework is detected until the first build, so this
                      // reads the repository and name the way the app's own card
                      // does. Docker is the fallback there too.
                      const fw = getFrameworkStyle(null, a.importName, a.repo);
                      return (
                      <li key={a.serviceId}
                        className="flex items-start gap-3 rounded-lg border border-border/50 bg-background p-3 text-xs">
                        <Icon icon={fw.icon ?? 'logos:docker-icon'}
                          className={`mt-0.5 h-4 w-4 shrink-0 ${fw.icon ? fw.color : ''}`} />
                        <div className="min-w-0">
                          <span className="text-xs font-semibold">{a.importName}</span>
                          {a.importName !== a.serviceName && (
                            <span className="ml-1.5 text-[10px] text-muted-foreground">
                              renamed from {a.serviceName}
                            </span>
                          )}
                          <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                            {a.repo}{a.rootDirectory ? ` (${a.rootDirectory}/)` : ''}
                          </p>
                        </div>
                      </li>
                      );
                    })}
                  </ul>
                </div>
              )}

              {resolved && plan.summary.danglingReferences > 0 && (
                <div className="rounded-lg border border-border/60 bg-muted/20 p-3">
                  <h4 className="text-xs font-semibold">Some variables will be left unset</h4>
                  <ul className="mt-1 space-y-0.5">
                    {plan.apps.flatMap((a) => a.references.filter((r) => r.dangling).map((r) => (
                      <li key={`${a.serviceId}-${r.key}`} className="text-[11px] text-muted-foreground">
                        <span className="font-mono">{r.key}</span> on {a.serviceName} reads from{' '}
                        {r.service}, which is not being imported.
                      </li>
                    )))}
                  </ul>
                </div>
              )}

              {resolved && (plan.skipped.length > 0 || plan.notImported.length > 0) && (
                <details className="rounded-lg border border-border/60 bg-card p-3">
                  <summary className="cursor-pointer text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Will not be imported ({plan.skipped.length + plan.notImported.length})
                  </summary>
                  <ul className="mt-2.5 space-y-2">
                    {plan.skipped.map((s) => (
                      <li key={s.serviceName} className="text-xs">
                        <span className="font-medium">{s.serviceName}</span>
                        <p className="mt-0.5 text-muted-foreground">{s.reason}</p>
                      </li>
                    ))}
                  </ul>
                  <ul className="mt-2 space-y-1 border-t border-border/60 pt-2">
                    {plan.notImported.map((n) => (
                      <li key={n} className="text-[11px] text-muted-foreground">{n}</li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}
        </Step>

        {/* 4 ── Server and go ───────────────────────────────────────────── */}
        <Step index={4} total={4} title="Choose a server" state={st(false, planReady)} isLast
          description="Everything in this import is created here.">
          {!planReady ? (
            <div className="space-y-3">
              <div className="flex h-9 items-center gap-2 rounded-lg border border-dashed border-border/60 bg-muted/10 px-3">
                <ServerIcon className="h-3.5 w-3.5 text-muted-foreground/40" />
                <div className="h-2.5 w-32 rounded bg-muted-foreground/15" />
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {servers.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  You have no connected servers yet. Connect one first, then come back.
                </p>
              ) : (
                <>
                  <Label className="sr-only">Server</Label>
                  <Select value={serverId} onValueChange={setServerId}>
                    <SelectTrigger className="h-9 text-xs">
                      <SelectValue placeholder="Choose a server" />
                    </SelectTrigger>
                    <SelectContent>
                      {servers.map((s) => (
                        <SelectItem key={s.id} value={s.id} disabled={s.status !== 'online'}>
                          <span className="flex items-center gap-2">
                            <Icon icon={getOsIcon(s.os)} className="h-3.5 w-3.5 shrink-0" />
                            {s.name}
                            {s.status !== 'online' && (
                              <span className="text-[10px] text-muted-foreground">(offline)</span>
                            )}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </>
              )}
            </div>
          )}
        </Step>
      </div>

      <div className="z-10 flex w-full shrink-0 flex-row items-center gap-4 border-t bg-card p-6">
        <Button variant="outline" className="flex-1" onClick={() => onDone?.()} disabled={importing}>
          Cancel
        </Button>
        <Button className="flex-1" onClick={runImport} disabled={!canImport}>
          {importing
            ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Importing</>
            : importLabel}
        </Button>
      </div>
    </div>
    </>
  );
}
