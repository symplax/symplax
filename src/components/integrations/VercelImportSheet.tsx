'use client';

import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ChevronRight, Loader2, Pencil, RefreshCw, Server as ServerIcon, Unplug,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Step, type StepState } from '@/components/ui/FlowStep';
import { LabelWithHint, Hint } from '@/components/ui/LabelWithHint';
import { AttentionNotice } from '@/components/ui/AttentionNotice';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { Icon } from '@iconify/react';
import { Buddy } from '@/components/mascot';
import { getOsIcon } from '@/lib/os-icon';
import { getFrameworkStyle } from '@/lib/framework-icon';
import { apiCall } from '@/lib/api';
import { showToast } from '@/lib/toast-utils';
import { usePlanGate } from '@/hooks/usePlanGate';
import { UpgradeModal } from '@/components/ui/UpgradeModal';

/**
 * Importing a Vercel project.
 *
 * The same four steps and the same shapes as the other two sheets, so someone
 * who has moved a project once recognises this rather than learning it.
 *
 * Two things read differently because Vercel is different. A project is one
 * thing rather than a list of components, so step 3 reviews a single app. And
 * there are no databases anywhere in it, because Vercel has none to import:
 * its storage is resold from other providers and stays with them.
 *
 * The secrets step is the DigitalOcean one unchanged. The cause differs,
 * Vercel's Secret type rather than DigitalOcean's encryption, and the thing
 * being asked of someone is identical.
 */

interface ProjectRow {
  id: string; name: string; framework: string | null;
  repo: string | null; updatedAt: number | null;
}
interface ServerRow { id: string; name: string; status: string; os?: string | null }
interface AppPlan {
  projectName: string; importName: string; kind: 'server' | 'static';
  framework: string | null;
  repo: string; branch: string; rootDirectory: string | null;
  buildCommand: string | null; outputDirectory: string | null;
  plainKeys: string[]; secretKeys: string[]; blocker: string | null;
}
interface Plan {
  projectId: string; projectName: string;
  app: AppPlan | null;
  skipped: { projectName: string; reason: string }[];
  notImported: string[];
  summary: { willCreate: number; needsAction: number; secrets: number; skipped: number; empty: boolean };
}

const isNameBlocker = (b: string | null) =>
  !!b && (b.includes('already have an app') || b.includes('not a usable app name'));

export function VercelImportSheet({ onDone }: { onDone?: () => void }) {
  const router = useRouter();

  const [checking, setChecking] = useState(true);
  const [account, setAccount] = useState<string | null>(null);
  const [token, setToken] = useState('');
  const [connecting, setConnecting] = useState(false);

  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [loadingProjects, setLoadingProjects] = useState(false);
  const [projectId, setProjectId] = useState('');
  const [search, setSearch] = useState('');

  const [plan, setPlan] = useState<Plan | null>(null);
  const [planning, setPlanning] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [secrets, setSecrets] = useState<Record<string, string>>({});

  const [servers, setServers] = useState<ServerRow[]>([]);
  const [serverId, setServerId] = useState('');
  const [importing, setImporting] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const renameInputRef = useRef<HTMLInputElement>(null);
  const { limitData, clearLimit, intercept } = usePlanGate();
  const [result, setResult] = useState<{
    apps: { id: string; name: string; framework: string | null }[];
    unresolved: { app: string; keys: string[] }[];
  } | null>(null);

  useEffect(() => {
    apiCall<{ connected: boolean; account: string | null }>('/integrations/vercel/status')
      .then((r) => { if (r.connected) setAccount(r.account); })
      .catch(() => {})
      .finally(() => setChecking(false));
  }, []);

  const loadProjects = useCallback(async () => {
    setLoadingProjects(true);
    try {
      const r = await apiCall<{ projects: ProjectRow[] }>('/integrations/vercel/projects');
      setProjects(r.projects ?? []);
    } catch (err: any) {
      showToast.error('Could not list your projects', err?.message || 'Try again in a moment.');
    } finally { setLoadingProjects(false); }
  }, []);

  useEffect(() => { if (account) void loadProjects(); }, [account, loadProjects]);

  useEffect(() => {
    apiCall<{ servers: ServerRow[] }>('/servers')
      .then((r) => {
        const rows = r.servers ?? [];
        setServers(rows);
        const online = rows.find((s) => s.status === 'online');
        if (online) setServerId(online.id);
      })
      .catch(() => {});
  }, []);

  const connect = async () => {
    setConnecting(true);
    try {
      const r = await apiCall<{ account: string }>('/integrations/vercel/connect', {
        method: 'POST', body: JSON.stringify({ token: token.trim() }),
      });
      setAccount(r.account);
      setToken('');
    } catch (err: any) {
      showToast.error('Could not connect', err?.message || 'That token was not accepted.');
    } finally { setConnecting(false); }
  };

  const disconnect = async () => {
    await apiCall('/integrations/vercel/connect', { method: 'DELETE' }).catch(() => {});
    setAccount(null); setProjects([]); setProjectId(''); setPlan(null); setSecrets({});
  };

  const loadPlan = useCallback(async (id: string, withName?: string) => {
    setPlanning(true); setPlanError(null);
    try {
      const p = withName
        ? await apiCall<Plan>(`/integrations/vercel/projects/${id}/plan`, {
            method: 'POST', body: JSON.stringify({ name: withName }),
          })
        : await apiCall<Plan>(`/integrations/vercel/projects/${id}/plan`);
      setPlan(p);
    } catch (err: any) {
      setPlanError(err?.message || 'Could not read that project');
    } finally { setPlanning(false); }
  }, []);

  const runImport = async () => {
    if (!projectId || !serverId) return;
    setImporting(true);
    try {
      const r = await apiCall<any>(`/integrations/vercel/projects/${projectId}/import`, {
        method: 'POST', body: JSON.stringify({ serverId, name, secrets }),
      });
      setResult(r);
    } catch (err: any) {
      if (!intercept(err)) {
        showToast.error('Import did not run', err?.message || 'Nothing was created.');
      }
    } finally { setImporting(false); }
  };

  const app = plan?.app ?? null;
  const resolved = !!plan && plan.summary.needsAction === 0;
  const planReady = !!plan && !plan.summary.empty && plan.summary.needsAction === 0;
  const canImport = planReady && !!serverId && !importing && !planning && !result;

  const st = (done: boolean, active: boolean): StepState =>
    done ? 'done' : active ? 'active' : 'todo';

  // An account can hold fifty projects, so the picker needs a filter in a way
  // the other two never did.
  const visible = search.trim()
    ? projects.filter((p) => p.name.toLowerCase().includes(search.trim().toLowerCase()))
    : projects;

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
              {result.apps.length} app{result.apps.length === 1 ? '' : 's'} created.
              The first build is starting now.
            </p>
          </div>

          <ul className="mt-6 space-y-2">
            {result.apps.map((a) => {
              const fw = getFrameworkStyle(a.framework, a.name, null);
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
          <Button variant="outline" className="flex-1" onClick={() => onDone?.()}>Close</Button>
          <Button className="flex-1"
            onClick={() => { onDone?.(); if (openApp) router.push(`/dashboard/apps/${openApp.id}`); }}>
            Open app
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
      variant="info"
      noPulse
      icon={<Pencil className="h-5 w-5 text-primary-foreground" />}
      title="Choose a different name"
      description={
        <>
          You already have an app called{' '}
          <span className="font-mono text-foreground">{renaming}</span>. Pick a name that is not in
          use. This only changes the name in Symplax, nothing in Vercel is touched.
        </>
      }
      confirmText="Use this name"
      autoFocusRef={renameInputRef}
      confirmDisabled={!renameValue.trim() || renameValue.trim() === renaming}
      onConfirm={() => {
        if (!projectId) return;
        setName(renameValue.trim());
        void loadPlan(projectId, renameValue.trim());
      }}
    >
      <Input ref={renameInputRef} value={renameValue}
        onChange={(e) => setRenameValue(e.target.value)}
        placeholder="New name" className="h-9 font-mono text-sm" />
    </ConfirmModal>

    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        {/* 1 ── Connect ───────────────────────────────────────────────── */}
        <Step index={1} total={4} title="Connect Vercel" state={st(!!account, true)}>
          {account ? (
            <div className="flex items-center justify-between rounded-lg border border-border/60 bg-muted/20 px-3 py-2">
              <span className="flex items-center gap-2 text-xs text-muted-foreground">
                <Icon icon="simple-icons:vercel" className="h-3.5 w-3.5 shrink-0 text-foreground" />
                {account}
              </span>
              <Button variant="ghost" size="sm" onClick={disconnect} className="h-7 text-[11px]">
                <Unplug className="mr-1.5 h-3 w-3" />Disconnect
              </Button>
            </div>
          ) : (
            <div className="space-y-2">
              <LabelWithHint
                htmlFor="vc-token"
                hint="In Vercel, open your account Settings, then Tokens, then Create. Scope it to your personal account if you can, which avoids needing a team id. Vercel has no read-only token, so this one can write as well as read: delete it once the import is done. Symplax stores it encrypted and only reads from it."
              >
                API token
              </LabelWithHint>
              <div className="flex gap-2">
                {/* text, not password, and masked in CSS. See the Railway
                    sheet: type=password makes Chrome offer to overwrite the
                    saved Symplax password with the token. */}
                <Input id="vc-token" name="vc-token" type="text" value={token}
                  onChange={(e) => setToken(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') void connect(); }}
                  autoComplete="off" spellCheck={false}
                  data-1p-ignore data-lpignore="true" data-bwignore
                  style={{ WebkitTextSecurity: 'disc' } as React.CSSProperties}
                  placeholder="Paste your Vercel token" className="h-9 font-mono text-xs" />
                <Button onClick={connect} disabled={!token.trim() || connecting} size="sm" className="h-9">
                  {connecting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Connect'}
                </Button>
              </div>
            </div>
          )}
        </Step>

        {/* 2 ── Project ───────────────────────────────────────────────── */}
        <Step index={2} total={4} title="Choose a project" state={st(!!plan, !!account)}>
          {!account ? (
            <div className="grid gap-2">
              {[0, 1].map((i) => (
                <div key={i}
                  className="flex items-center gap-3 rounded-xl border border-dashed border-border/60 bg-muted/10 px-3.5 py-3">
                  <Icon icon="simple-icons:vercel" className="h-5 w-5 shrink-0 text-muted-foreground/40" />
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
                <Icon icon="simple-icons:vercel" className="h-3.5 w-3.5 shrink-0 text-foreground" />
                <span className="font-medium">{plan.projectName}</span>
              </span>
              <Button variant="ghost" size="sm" className="h-7 text-[11px]"
                onClick={() => { setPlan(null); setProjectId(''); setSecrets({}); setName(''); }}>
                Change
              </Button>
            </div>
          ) : loadingProjects ? (
            <div className="grid gap-2">
              {[0, 1].map((i) => <Skeleton key={i} className="h-14 w-full rounded-xl" />)}
            </div>
          ) : projects.length === 0 ? (
            <p className="text-xs text-muted-foreground">This account has no projects.</p>
          ) : (
            <div className="space-y-2">
              {projects.length > 6 && (
                <Input value={search} onChange={(e) => setSearch(e.target.value)}
                  placeholder={`Search ${projects.length} projects`} className="h-8 text-xs" />
              )}
              <div className="grid max-h-[260px] gap-2 overflow-y-auto pr-1">
                {visible.map((p) => (
                  <button key={p.id}
                    onClick={() => { setProjectId(p.id); void loadPlan(p.id); }}
                    className={`group relative flex items-start gap-3 rounded-xl border p-3.5 text-left transition-colors ${
                      projectId === p.id
                        ? 'border-primary/40 bg-primary/5 ring-1 ring-primary/30'
                        : 'border-border bg-card hover:bg-muted/40'
                    }`}>
                    <Icon icon="simple-icons:vercel" className="mt-0.5 h-5 w-5 shrink-0 text-foreground" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-semibold">{p.name}</span>
                      <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                        {p.framework ?? 'framework not stated'}
                        {p.repo ? ` · ${p.repo}` : ''}
                      </span>
                    </span>
                  </button>
                ))}
                {visible.length === 0 && (
                  <p className="text-xs text-muted-foreground">Nothing matches that.</p>
                )}
              </div>
            </div>
          )}
        </Step>

        {/* 3 ── Review ────────────────────────────────────────────────── */}
        <Step index={3} total={4} title="Review what will be created" state={st(planReady, !!plan)}
          action={plan && !planError ? (
            <Button variant="ghost" size="icon" title="Recheck this project"
              className="h-7 w-7 text-muted-foreground hover:text-foreground"
              disabled={planning}
              onClick={() => projectId && loadPlan(projectId, name || undefined)}>
              <RefreshCw className={`h-3.5 w-3.5 ${planning ? 'animate-spin' : ''}`} />
              <span className="sr-only">Recheck</span>
            </Button>
          ) : undefined}>
          {planning && !plan ? (
            <div className="space-y-2">
              <Skeleton className="h-20 w-full" />
              <p className="text-[11px] text-muted-foreground">
                Reading the project, its variables and its configuration.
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
              {['Will be created', 'Will not come across'].map((label) => (
                <div key={label}
                  className="rounded-lg border border-dashed border-border/60 bg-muted/10 p-3">
                  <div className="h-2 w-28 rounded bg-muted-foreground/15" />
                  <div className="mt-2.5 h-2 w-40 rounded bg-muted-foreground/10" />
                </div>
              ))}
            </div>
          ) : (
            <div className="space-y-3">
              {/* A refused project is the whole answer, so it is the whole step. */}
              {!app && plan.skipped.length > 0 && (
                <AttentionNotice
                  title={`${plan.projectName} cannot be imported`}
                  message={plan.skipped[0].reason}
                />
              )}

              {app?.blocker && (
                <AttentionNotice
                  icon="tabler:alert-triangle"
                  title={
                    isNameBlocker(app.blocker)
                      ? `${app.projectName} needs a different name`
                      : `${app.projectName} cannot be imported`
                  }
                  message={app.blocker}
                  action={isNameBlocker(app.blocker) ? (
                    <Button size="icon" variant="ghost" title="Rename"
                      className="h-6 w-6 text-amber-700 hover:bg-amber-500/15 hover:text-amber-800 dark:text-amber-300 dark:hover:text-amber-200"
                      onClick={() => { setRenameValue(app.importName); setRenaming(app.importName); }}>
                      <Pencil className="h-3 w-3" />
                      <span className="sr-only">Rename</span>
                    </Button>
                  ) : undefined} />
              )}

              {resolved && app && (
                <div className="rounded-lg border border-border/60 bg-card p-3">
                  <h4 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Will be created
                  </h4>
                  <ul className="mt-2.5 space-y-2">
                    <li className="flex items-start gap-3 rounded-lg border border-border/50 bg-background p-3 text-xs">
                      {(() => {
                        const fw = getFrameworkStyle(app.framework, app.importName, app.repo);
                        return (
                          <Icon icon={fw.icon ?? 'logos:docker-icon'}
                            className={`mt-0.5 h-4 w-4 shrink-0 ${fw.icon ? fw.color : ''}`} />
                        );
                      })()}
                      <div className="min-w-0">
                        <span className="text-xs font-semibold">{app.importName}</span>
                        {app.importName !== app.projectName && (
                          <span className="ml-1.5 text-[10px] text-muted-foreground">
                            renamed from {app.projectName}
                          </span>
                        )}
                        <span className="ml-1.5 text-[10px] text-muted-foreground">
                          {app.kind === 'static' ? 'static site' : 'server'}
                        </span>
                        <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                          {app.repo}
                          {app.branch !== 'main' ? `@${app.branch}` : ''}
                          {app.rootDirectory ? ` (${app.rootDirectory}/)` : ''}
                        </p>
                        {app.plainKeys.length > 0 && (
                          <p className="mt-0.5 text-[11px] text-muted-foreground">
                            {app.plainKeys.length} variable{app.plainKeys.length === 1 ? '' : 's'} come across
                          </p>
                        )}
                      </div>
                    </li>
                  </ul>
                </div>
              )}

              {resolved && app && app.secretKeys.length > 0 && (
                <div className="rounded-lg border border-border/60 bg-card p-3">
                  <div className="flex items-center gap-1.5">
                    <h4 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                      Secrets to supply
                    </h4>
                    <Hint>
                      Vercel stores these as Secrets, which are write-only: it will not give the
                      values back to anyone, including you. Fill in what you have to hand. Anything
                      left blank arrives unset and is listed afterwards, which is safer than
                      arriving wrong.
                    </Hint>
                  </div>
                  <div className="mt-2.5 space-y-2">
                    {app.secretKeys.map((key) => (
                      <div key={key} className="flex items-center gap-2">
                        <Label htmlFor={`sec-${key}`} className="w-40 shrink-0 truncate font-mono text-[11px]">
                          {key}
                        </Label>
                        {/* Masked without being a password field. Several
                            type=password inputs in a row make Chrome read the
                            step as a login form and offer the account's saved
                            passwords, which autocomplete="new-password" does
                            not prevent. */}
                        <Input id={`sec-${key}`} type="text" value={secrets[key] ?? ''}
                          onChange={(e) => setSecrets((s) => ({ ...s, [key]: e.target.value }))}
                          autoComplete="off" spellCheck={false}
                          data-1p-ignore data-lpignore="true" data-bwignore
                          placeholder="Leave blank to set later"
                          style={{ WebkitTextSecurity: 'disc' } as React.CSSProperties}
                          className="h-8 font-mono text-xs" />
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {resolved && plan.notImported.length > 0 && (
                <details className="rounded-lg border border-border/60 bg-card p-3" open={plan.notImported.some((n) => n.startsWith('Routing'))}>
                  <summary className="cursor-pointer text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Will not come across ({plan.notImported.length})
                  </summary>
                  <ul className="mt-2.5 space-y-2">
                    {plan.notImported.map((n) => (
                      <li key={n} className="text-[11px] leading-relaxed text-muted-foreground">{n}</li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}
        </Step>

        {/* 4 ── Server ────────────────────────────────────────────────── */}
        <Step index={4} total={4} title="Choose a server" state={st(false, planReady)} isLast
          description="The app is created here.">
          {!planReady ? (
            <div className="flex h-9 items-center gap-2 rounded-lg border border-dashed border-border/60 bg-muted/10 px-3">
              <ServerIcon className="h-3.5 w-3.5 text-muted-foreground/40" />
              <div className="h-2.5 w-32 rounded bg-muted-foreground/15" />
            </div>
          ) : servers.length === 0 ? (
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
        </Step>
      </div>

      <div className="z-10 flex w-full shrink-0 flex-row items-center gap-4 border-t bg-card p-6">
        <Button variant="outline" className="flex-1" onClick={() => onDone?.()} disabled={importing}>
          Cancel
        </Button>
        <Button className="flex-1" onClick={runImport} disabled={!canImport}>
          {importing
            ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Importing</>
            : 'Import this project'}
        </Button>
      </div>
    </div>
    </>
  );
}
