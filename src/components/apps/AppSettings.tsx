'use client';

import React, { useState, useEffect } from 'react';
import {
  GitBranch, CheckCircle2, Loader2, ExternalLink,
  Copy, Check, Plus, RefreshCw, ChevronDown, Search, X,
} from 'lucide-react';
import { Icon } from '@iconify/react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { apiCall } from '@/lib/api';
import { showToast } from '@/lib/toast-utils';

const API_BASE = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api').replace(/\/api\/?$/, '');

interface AppSettingsProps {
  deploymentId: string;
  branch: string;
  gitUrl: string;
  rootPath?: string | null;
  autoDeploy: boolean;
  webhookId?: number | null;
  watchPaths?: string[] | null;
  ignoredPaths?: string[] | null;
  slackWebhook?: string | null;
  discordWebhook?: string | null;
  concurrentBuilds?: string;
  deployOnPr?: boolean;
  releaseCommand?: string | null;
  deployHookSecret?: string | null;
  lastTriggerSource?: string | null;
  onUpdate: (patch: { autoDeploy: boolean; webhookId: number | null }) => void;
  onPlanLimit?: (data: any) => void;
}

function Toggle({ checked, onChange, disabled }: { checked: boolean; onChange: () => void; disabled?: boolean }) {
  return (
    <button onClick={onChange} disabled={disabled}
      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-all duration-200 focus:outline-none disabled:opacity-50 ${checked ? 'bg-primary' : 'bg-muted'}`}>
      <span className={`inline-block h-4 w-4 rounded-full bg-white shadow-sm transition-transform duration-200 ${checked ? 'translate-x-[22px]' : 'translate-x-[3px]'}`} />
    </button>
  );
}

function PathList({ paths, onChange, onSave, gitUrl, rootPath }: {
  paths: string[]; onChange: (p: string[]) => void; onSave: (p: string[]) => void;
  gitUrl: string; rootPath?: string | null;
}) {
  const [entries, setEntries] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const dropdownRef = React.useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setOpen(false);
        setSearch('');
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  useEffect(() => {
    const match = gitUrl.match(/github\.com[:/](.+?)\/(.+?)(?:\.git)?$/);
    if (!match) { setLoading(false); return; }
    const contentsPath = rootPath ? `?path=${encodeURIComponent(rootPath.replace(/\/$/, ''))}` : '';
    apiCall<{ name: string; type: string }[]>(`/github/repos/${match[1]}/${match[2]}/contents${contentsPath}`)
      .then(data => {
        // Show dirs first, then files - prefix dirs with their name for path matching
        const dirs = data.filter(f => f.type === 'dir').map(f => `${f.name}/`);
        const files = data.filter(f => f.type === 'file').map(f => f.name);
        setEntries([...dirs, ...files]);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [gitUrl, rootPath]);

  const suggestions = entries.filter(e => !paths.includes(e));

  const add = (val: string) => {
    if (!val || paths.includes(val)) return;
    const next = [...paths, val];
    onChange(next);
    onSave(next);
  };

  const remove = (i: number) => {
    const next = paths.filter((_, j) => j !== i);
    onChange(next);
    onSave(next);
  };

  return (
    <div className="space-y-2.5">
      {/* Added paths */}
      {paths.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {paths.map((p, i) => (
            <span key={i} className="flex items-center gap-1 rounded-md border border-primary/30 bg-primary/5 px-2 py-1 font-mono text-[11px] text-foreground">
              {p}
              <button onClick={() => remove(i)} className="ml-0.5 text-muted-foreground hover:text-destructive transition-colors">
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}

      {/* Searchable dropdown */}
      <div className="relative" ref={dropdownRef}>
        <button
          onClick={() => { setOpen(v => !v); setSearch(''); }}
          disabled={loading}
          className="flex h-8 w-full items-center justify-between rounded-md border border-border bg-background px-3 text-xs text-muted-foreground hover:bg-muted/40 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          <span className="flex items-center gap-1.5">
            {loading && <Loader2 className="h-3 w-3 animate-spin" />}
            {loading ? 'Loading from repo…' : suggestions.length === 0 ? 'All paths selected' : 'Select a path to add…'}
          </span>
          <ChevronDown className={`h-3.5 w-3.5 transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
        </button>

        {open && (
          <div className="absolute left-0 top-full z-[100] mt-1 w-full rounded-xl border border-border bg-popover shadow-xl overflow-hidden">
            <div className="relative border-b border-border px-3 py-2">
              <Search className="absolute left-5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
              <input
                autoFocus
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && search.trim()) {
                    add(search.trim());
                    setOpen(false);
                    setSearch('');
                  }
                }}
                placeholder={suggestions.length > 0 ? 'Search paths…' : 'Type a path and press Enter…'}
                className="w-full bg-transparent pl-6 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
              />
            </div>
            <div className="max-h-48 overflow-y-auto">
              {suggestions.length === 0 ? (
                <p className="px-4 py-3 text-center text-xs text-muted-foreground">
                  {entries.length === 0 ? 'Could not load repo paths — type a path manually above' : 'All paths selected'}
                </p>
              ) : (
                suggestions.filter(e => e.toLowerCase().includes(search.toLowerCase())).map(e => (
                  <button key={e} onClick={() => { add(e); setOpen(false); setSearch(''); }}
                    className="flex w-full items-center gap-2 px-4 py-2 text-left font-mono text-xs text-foreground hover:bg-muted transition-colors">
                    <Icon icon={e.endsWith('/') ? 'tabler:folder' : 'tabler:file'} className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                    {e}
                  </button>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function AppSettings({
  deploymentId, branch, gitUrl, autoDeploy, webhookId,
  watchPaths: iWP, ignoredPaths: iIP, slackWebhook: iSW, discordWebhook: iDW,
  concurrentBuilds: iCB = 'queue', deployOnPr: iDPR = false, releaseCommand: iRC,
  deployHookSecret: iDHS, lastTriggerSource, rootPath,
  onUpdate, onPlanLimit,
}: AppSettingsProps) {

  const [toggleLoading, setToggleLoading] = useState(false);
  const [toggleError, setToggleError] = useState('');

  // Branch
  const [branchValue, setBranchValue] = useState(branch);
  const [branches, setBranches] = useState<string[]>([]);
  const [branchOpen, setBranchOpen] = useState(false);
  const [branchSearch, setBranchSearch] = useState('');
  const [savingBranch, setSavingBranch] = useState(false);

  // Deploy hook
  const [deployHookSecret, setDeployHookSecret] = useState<string | null>(iDHS ?? null);
  const [deployHookUrl, setDeployHookUrl] = useState<string | null>(null);
  const [generatingHook, setGeneratingHook] = useState(false);
  const [copiedHook, setCopiedHook] = useState(false);

  // Build filters
  const [watchPaths, setWatchPaths] = useState<string[]>(iWP ?? []);
  const [ignoredPaths, setIgnoredPaths] = useState<string[]>(iIP ?? []);
  const [savingPaths, setSavingPaths] = useState(false);

  // Notifications
  const [slackWebhook, setSlackWebhook] = useState(iSW ?? '');
  const [discordWebhook, setDiscordWebhook] = useState(iDW ?? '');
  const [savingNotifications, setSavingNotifications] = useState(false);

  // Build behaviour
  const [concurrentBuilds, setConcurrentBuilds] = useState(iCB);
  const [deployOnPr, setDeployOnPr] = useState(iDPR);
  const [savingBehaviour, setSavingBehaviour] = useState(false);

  // Release command
  const [releaseCommand, setReleaseCommand] = useState(iRC ?? '');
  const [savingRelease, setSavingRelease] = useState(false);

  const repoUrl = gitUrl.replace(/\.git$/, '');
  const repoName = gitUrl.match(/github\.com[:/](.+?)(?:\.git)?$/)?.[1] ?? gitUrl;
  const hookUrl = deployHookUrl ?? (deployHookSecret
    ? `${process.env.NEXT_PUBLIC_APP_URL || (typeof window !== 'undefined' ? window.location.origin : '')}/api/deployments/${deploymentId}/deploy-hook/${deployHookSecret}`
    : null);

  const triggerLabel = lastTriggerSource?.startsWith('github-push:')
    ? `GitHub push by ${lastTriggerSource.split(':')[1]}`
    : lastTriggerSource === 'deploy-hook' ? 'Deploy hook' : 'Manual';

  // Pre-fetch branches on mount using the same endpoint as the deploy form
  useEffect(() => {
    const match = gitUrl.match(/github\.com[:/](.+?)\/(.+?)(?:\.git)?$/);
    if (!match) return;
    apiCall<any[]>(`/github/repos/${match[1]}/${match[2]}/branches`)
      .then(data => setBranches(Array.isArray(data) ? data.map((b: any) => b.name) : []))
      .catch(() => {});
  }, [gitUrl]);

  const patch = async (data: Record<string, any>) => {
    await apiCall(`/deployments/${deploymentId}/cicd`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  };

  const toggle = async () => {
    setToggleLoading(true); setToggleError('');
    try {
      const token = localStorage.getItem('token');
      const method = autoDeploy ? 'DELETE' : 'POST';
      const res = await fetch(`${API_BASE}/api/deployments/${deploymentId}/auto-deploy`, {
        method, headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (res.status === 403 && data.error === 'PLAN_LIMIT_REACHED') { onPlanLimit?.(data); return; }
      if (!res.ok) throw new Error(data.error || 'Request failed');
      onUpdate({ autoDeploy: !autoDeploy, webhookId: autoDeploy ? null : data.webhookId ?? webhookId ?? null });
    } catch (e: any) { setToggleError(e.message); }
    finally { setToggleLoading(false); }
  };

  const saveBranch = async (newBranch: string) => {
    setBranchValue(newBranch);
    setBranchOpen(false);
    if (newBranch === branch) return;
    setSavingBranch(true);
    try {
      await apiCall(`/deployments/${deploymentId}`, { method: 'PATCH', body: JSON.stringify({ branch: newBranch }) });
      showToast.success('Saved', `Branch updated to ${newBranch}`);
    } catch { showToast.error('Error', 'Failed to update branch'); setBranchValue(branch); }
    finally { setSavingBranch(false); }
  };

  const generateDeployHook = async () => {
    setGeneratingHook(true);
    try {
      const data = await apiCall<{ hookUrl: string; secret: string }>(`/deployments/${deploymentId}/deploy-hook`, { method: 'POST' });
      setDeployHookSecret(data.secret);
      setDeployHookUrl(data.hookUrl);
      showToast.success('Deploy hook generated');
    } catch { showToast.error('Error', 'Failed to generate'); }
    finally { setGeneratingHook(false); }
  };

  return (
    <div className="space-y-4">

      {/* ── Auto Deploy ─────────────────────────────────────────────────── */}
      <div className="rounded-2xl border border-border bg-card shadow-sm">
        {/* Header */}
        <div className="flex items-start justify-between px-5 py-5">
          <div className="flex items-start gap-3">
            <div className={`mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${autoDeploy ? 'bg-emerald-500/10' : 'bg-muted'}`}>
              <Icon icon="mdi:github" className="h-6 w-6 text-foreground" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <p className="text-sm font-semibold text-foreground">Auto Deploy</p>
                {autoDeploy && (
                  <span className="flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-500">
                    Active
                  </span>
                )}
              </div>
              {/* Repo link */}
              <a href={repoUrl} target="_blank" rel="noopener noreferrer"
                className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors">
                {repoName} <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          </div>
          {toggleLoading
            ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            : <Toggle checked={autoDeploy} onChange={toggle} />
          }
        </div>

        {/* Info strip */}
        <div className="relative flex items-center gap-0 border-t border-border divide-x divide-border rounded-b-2xl overflow-visible">
          {/* Branch */}
          <div className="relative flex-1 px-4 py-3">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/60 mb-1.5">Branch</p>
            <button
              onClick={() => { setBranchOpen(v => !v); setBranchSearch(''); }}
              className="flex w-full items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs font-mono font-medium text-foreground hover:bg-muted/60 transition-colors">
              <span className="flex items-center gap-1.5">
                <GitBranch className="h-3.5 w-3.5 text-muted-foreground" />
                {savingBranch ? <Loader2 className="h-3 w-3 animate-spin" /> : branchValue}
              </span>
              <ChevronDown className={`h-3.5 w-3.5 text-muted-foreground transition-transform duration-200 ${branchOpen ? 'rotate-180' : ''}`} />
            </button>
            {branchOpen && (
              <div className="absolute left-0 top-full z-50 mt-1 w-full min-w-[200px] rounded-xl border border-border bg-popover shadow-xl overflow-hidden">
                {/* Search */}
                <div className="relative border-b border-border px-3 py-2">
                  <Search className="absolute left-5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                  <input
                    autoFocus
                    value={branchSearch}
                    onChange={(e) => setBranchSearch(e.target.value)}
                    placeholder="Search branches..."
                    className="w-full bg-transparent pl-6 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
                  />
                </div>
                {/* List */}
                <div className="max-h-52 overflow-y-auto">
                  {branches.length === 0 ? (
                    <div className="flex items-center justify-center gap-1.5 py-4 text-xs text-muted-foreground">
                      <Loader2 className="h-3 w-3 animate-spin" /> Loading branches…
                    </div>
                  ) : (() => {
                    const filtered = branches.filter(b => b.toLowerCase().includes(branchSearch.toLowerCase()));
                    return filtered.length === 0 ? (
                      <div className="py-4 text-center text-xs text-muted-foreground">No branches found</div>
                    ) : filtered.map(b => (
                      <button key={b} onClick={() => saveBranch(b)}
                        className={`flex w-full items-center gap-2 px-4 py-2.5 text-left text-xs transition-colors hover:bg-muted ${b === branchValue ? 'text-primary font-medium bg-primary/5' : 'text-foreground'}`}>
                        <GitBranch className="h-3 w-3 shrink-0 text-muted-foreground" />
                        <span className="font-mono">{b}</span>
                        {b === branchValue && <Check className="ml-auto h-3 w-3 text-primary" />}
                      </button>
                    ));
                  })()}
                </div>
              </div>
            )}
          </div>

          {/* Webhook */}
          <div className="flex-1 px-4 py-3">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/60 mb-1">Webhook</p>
            {autoDeploy && webhookId
              ? <span className="flex items-center gap-1.5 text-xs font-medium text-emerald-500"><CheckCircle2 className="h-3.5 w-3.5" /> Connected</span>
              : <span className="text-xs text-muted-foreground">Not registered</span>
            }
          </div>

          {/* Last trigger */}
          <div className="flex-1 px-4 py-3">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/60 mb-1">Last trigger</p>
            <span className="text-xs text-foreground font-medium">{triggerLabel}</span>
          </div>
        </div>

        {toggleError && <div className="border-t border-border bg-destructive/5 px-5 py-3"><p className="text-xs text-destructive">{toggleError}</p></div>}
      </div>

      {/* ── Build Behaviour ──────────────────────────────────────────────── */}
      <div className="rounded-2xl border border-border bg-card shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b border-border/60">
          <p className="text-sm font-semibold text-foreground">Build Behaviour</p>
        </div>
        <div className="divide-y divide-border/60">
          {/* Deploy on PR */}
          <div className="flex items-center justify-between px-5 py-4">
            <div>
              <p className="text-xs font-medium text-foreground">Deploy on PR</p>
              <p className="text-[11px] text-muted-foreground mt-0.5">Auto-deploy when a pull request is opened against this branch</p>
            </div>
            <Toggle checked={deployOnPr} onChange={async () => {
              const next = !deployOnPr;
              setDeployOnPr(next);
              await patch({ deployOnPr: next }).catch(() => setDeployOnPr(v => !v));
            }} />
          </div>

          {/* Concurrent builds */}
          <div className="flex items-center justify-between px-5 py-4">
            <div>
              <p className="text-xs font-medium text-foreground">Concurrent builds</p>
              <p className="text-[11px] text-muted-foreground mt-0.5">What to do when a new push arrives during an active build</p>
            </div>
            <div className="flex rounded-lg border border-border bg-muted/30 p-0.5">
              {(['queue', 'cancel', 'skip'] as const).map((opt) => (
                <button key={opt} onClick={async () => {
                  setConcurrentBuilds(opt);
                  await patch({ concurrentBuilds: opt }).catch(() => setConcurrentBuilds(concurrentBuilds));
                }}
                  className={`rounded-md px-3 py-1 text-[11px] font-medium transition-all capitalize ${
                    concurrentBuilds === opt
                      ? 'bg-background text-foreground shadow-sm'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}>
                  {opt}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* ── Build Filters ────────────────────────────────────────────────── */}
      <div className="rounded-2xl border border-border bg-card shadow-sm">
        <div className="px-5 py-4 border-b border-border/60">
          <p className="text-sm font-semibold text-foreground">Build Filters</p>
        </div>
        <div className="px-5 py-4 space-y-5">
          <div>
            <p className="text-xs font-medium text-foreground">Watch paths</p>
            <p className="text-[11px] text-muted-foreground mt-0.5 mb-2">Only deploy when files in these paths change</p>
            <PathList paths={watchPaths} onChange={setWatchPaths} gitUrl={gitUrl} rootPath={rootPath}
              onSave={(p) => patch({ watchPaths: p.filter(Boolean).length > 0 ? p.filter(Boolean) : null }).catch(() => {})} />
          </div>
          <div>
            <p className="text-xs font-medium text-foreground">Ignored paths</p>
            <p className="text-[11px] text-muted-foreground mt-0.5 mb-2">Never deploy when only these files change</p>
            <PathList paths={ignoredPaths} onChange={setIgnoredPaths} gitUrl={gitUrl} rootPath={rootPath}
              onSave={(p) => patch({ ignoredPaths: p.filter(Boolean).length > 0 ? p.filter(Boolean) : null }).catch(() => {})} />
          </div>
        </div>
      </div>

      {/* ── Deploy Hook ──────────────────────────────────────────────────── */}
      <div className="rounded-2xl border border-border bg-card shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b border-border/60">
          <p className="text-sm font-semibold text-foreground">Deploy Hook</p>
          <p className="mt-0.5 text-xs text-muted-foreground">Trigger a deploy via HTTP POST from any CI tool</p>
        </div>
        <div className="px-5 py-4 space-y-2">
          {hookUrl ? (
            <>
              <div className="flex items-center gap-2">
                <Input value={hookUrl} readOnly className="h-8 font-mono text-xs" />
                <Button size="sm" variant="outline" className="h-8 gap-1.5 text-xs shrink-0"
                  onClick={() => { navigator.clipboard.writeText(hookUrl); setCopiedHook(true); setTimeout(() => setCopiedHook(false), 2000); }}>
                  {copiedHook ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedHook ? 'Copied' : 'Copy'}
                </Button>
                <Button size="sm" variant="outline" className="h-8 shrink-0" onClick={generateDeployHook} disabled={generatingHook}>
                  <RefreshCw className={`h-3.5 w-3.5 ${generatingHook ? 'animate-spin' : ''}`} />
                </Button>
              </div>
              <p className="font-mono text-[10px] text-muted-foreground/60">curl -X POST &quot;{hookUrl}&quot;</p>
            </>
          ) : (
            <div className="flex items-center justify-between">
              <p className="text-xs text-muted-foreground">No deploy hook generated yet</p>
              <Button size="sm" variant="outline" className="h-8 gap-1.5 text-xs" onClick={generateDeployHook} disabled={generatingHook}>
                {generatingHook ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                Generate
              </Button>
            </div>
          )}
        </div>
      </div>

      {/* ── Notifications ────────────────────────────────────────────────── */}
      <div className="rounded-2xl border border-border bg-card shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b border-border/60">
          <p className="text-sm font-semibold text-foreground">Notifications</p>
          <p className="mt-0.5 text-xs text-muted-foreground">Get notified when a deploy fails</p>
        </div>
        <div className="px-5 py-4 space-y-4">
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-foreground flex items-center gap-1.5">
              <Icon icon="logos:slack-icon" className="h-3.5 w-3.5" /> Slack
            </p>
            <div className="flex items-center gap-2">
              <Input value={slackWebhook} onChange={(e) => setSlackWebhook(e.target.value)}
                placeholder="https://hooks.slack.com/services/..." className="h-8 text-xs font-mono" />
              <Button size="sm" variant="outline" className="h-8 shrink-0 text-xs"
                onClick={async () => { try { await patch({ slackWebhook: slackWebhook || null }); showToast.success('Saved'); } catch { showToast.error('Error', 'Failed'); } }}>
                Save
              </Button>
            </div>
          </div>
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-foreground flex items-center gap-1.5">
              <Icon icon="logos:discord-icon" className="h-3.5 w-3.5" /> Discord
            </p>
            <div className="flex items-center gap-2">
              <Input value={discordWebhook} onChange={(e) => setDiscordWebhook(e.target.value)}
                placeholder="https://discord.com/api/webhooks/..." className="h-8 text-xs font-mono" />
              <Button size="sm" variant="outline" className="h-8 shrink-0 text-xs"
                onClick={async () => { try { await patch({ discordWebhook: discordWebhook || null }); showToast.success('Saved'); } catch { showToast.error('Error', 'Failed'); } }}>
                Save
              </Button>
            </div>
          </div>
        </div>
      </div>

      {/* ── Release Command ──────────────────────────────────────────────── */}
      <div className="rounded-2xl border border-border bg-card shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b border-border/60">
          <p className="text-sm font-semibold text-foreground">Release Command</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Runs once from your new image <span className="font-medium text-foreground">before</span> the new version starts, which makes it the place for database migrations. If it exits non-zero, the deploy stops and the previous version keeps running.
          </p>
        </div>
        <div className="px-5 py-4 space-y-3">
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-foreground">Command</p>
            <textarea
              value={releaseCommand}
              onChange={(e) => setReleaseCommand(e.target.value)}
              rows={3}
              placeholder="e.g. npx prisma migrate deploy"
              className="w-full resize-none rounded-xl border border-border bg-muted/30 px-3 py-2.5 text-xs font-mono outline-none transition-colors placeholder:text-muted-foreground focus:border-primary/50 focus:bg-background"
            />
            <p className="text-[11px] text-muted-foreground">Leave blank to skip.</p>
          </div>
          <Button
            size="sm"
            variant="outline"
            className="h-8 text-xs"
            disabled={savingRelease}
            onClick={async () => {
              setSavingRelease(true);
              try {
                await patch({ releaseCommand: releaseCommand.trim() || null });
                showToast.success('Saved');
              } catch {
                showToast.error('Error', 'Failed to save release command');
              } finally {
                setSavingRelease(false);
              }
            }}
          >
            {savingRelease ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" /> : null}
            Save
          </Button>
        </div>
      </div>

    </div>
  );
}
