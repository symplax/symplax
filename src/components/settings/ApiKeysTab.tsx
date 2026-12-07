'use client';

import { useCallback, useEffect, useState } from 'react';
import { AnthropicKeyForm } from '@/components/agent/AnthropicKeyForm';
import { KeyRound, Plus, Copy, Trash2, Loader2, Check } from 'lucide-react';
import { apiCall, ApiErrorWithDetails } from '@/lib/api';
import { Buddy } from '@/components/mascot';
import { API_KEY_LIFETIME_OPTIONS, API_KEY_SCOPE_OPTIONS, scopeLabel } from '@/lib/api-key-scopes';
import { showToast } from '@/lib/toast-utils';
import { useTeam, type Team } from '@/hooks/useTeam';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LabelWithHint } from '@/components/ui/LabelWithHint';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetFooter } from '@/components/ui/sheet';

/**
 * Settings > API keys. Keys for scripts, CI and AI assistants: each acts as its
 * creator, in one workspace, limited to the scopes ticked here. The key is shown once,
 * when it is made. See server/API_KEYS_DESIGN.md.
 */

type ApiKey = {
  id: string;
  name: string;
  prefix: string;
  teamId: string | null;
  scopes: string[];
  expiresAt: string | null;
  lastUsedAt: string | null;
  lastUsedVia?: 'cli' | 'mcp' | 'api' | null;
  createdAt: string;
  mine: boolean;
  expired: boolean;
  team?: { name: string } | null;
  user?: { name: string; email: string };
};

type ListResponse = { keys: ApiKey[]; limit: number; used: number };

const SCOPES = API_KEY_SCOPE_OPTIONS;
const LIFETIMES = API_KEY_LIFETIME_OPTIONS;

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

function since(iso: string | null): string {
  if (!iso) return 'Never used';
  const mins = Math.floor((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return 'Used just now';
  if (mins < 60) return `Used ${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `Used ${hours}h ago`;
  return `Used ${fmtDate(iso)}`;
}

export default function ApiKeysTab() {
  const { getMyTeams } = useTeam();
  const [data, setData] = useState<ListResponse | null>(null);
  const [teams, setTeams] = useState<Team[]>([]);
  const [showCreate, setShowCreate] = useState(false);
  const [name, setName] = useState('');
  const [workspace, setWorkspace] = useState('personal');
  const [scopes, setScopes] = useState<Set<string>>(new Set(['apps:read', 'logs:read']));
  const [lifetime, setLifetime] = useState('90');
  const [creating, setCreating] = useState(false);
  const [newKey, setNewKey] = useState<string | null>(null);
  const [created, setCreated] = useState<ApiKey | null>(null);
  const [copied, setCopied] = useState(false);
  const [toRevoke, setToRevoke] = useState<ApiKey | null>(null);
  const [revokeAllOpen, setRevokeAllOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await apiCall<ListResponse>('/api-keys'));
    } catch {
      showToast.error('Error', 'Failed to load API keys');
    }
  }, []);

  useEffect(() => {
    load();
    getMyTeams().then(setTeams).catch(() => setTeams([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  const resetForm = () => {
    setName(''); setWorkspace('personal'); setLifetime('90');
    setScopes(new Set(['apps:read', 'logs:read']));
  };

  const toggleScope = (id: string) => {
    setScopes((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const handleCreate = async () => {
    setCreating(true);
    try {
      const res = await apiCall<{ key: string; apiKey: ApiKey }>('/api-keys', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          teamId: workspace === 'personal' ? null : workspace,
          scopes: [...scopes],
          lifetimeDays: lifetime === 'never' ? null : Number(lifetime),
        }),
      });
      setNewKey(res.key);
      setCreated(res.apiKey);
      setCopied(false);
      resetForm();
      load();
    } catch (err) {
      showToast.error('Could not create the key', err instanceof ApiErrorWithDetails ? err.message : 'Please try again.');
    } finally {
      setCreating(false);
    }
  };

  const handleCopyKey = () => {
    if (!newKey) return;
    navigator.clipboard.writeText(newKey);
    setCopied(true);
    showToast.success('Copied', 'Store it somewhere safe.');
  };

  const handleRevoke = async () => {
    if (!toRevoke) return;
    try {
      await apiCall(`/api-keys/${toRevoke.id}`, { method: 'DELETE' });
      showToast.success('Revoked', `"${toRevoke.name}" no longer works.`);
      load();
    } catch {
      showToast.error('Error', 'Failed to revoke the key');
    } finally {
      setToRevoke(null);
    }
  };

  const handleRevokeAll = async () => {
    try {
      const res = await apiCall<{ revoked: number }>('/api-keys/revoke-all', { method: 'POST' });
      showToast.success('Revoked', `${res.revoked} key${res.revoked === 1 ? '' : 's'} no longer work.`);
      load();
    } catch {
      showToast.error('Error', 'Failed to revoke your keys');
    }
  };

  const atLimit = !!data && data.used >= data.limit;
  const myActive = data?.keys.filter((k) => k.mine && !k.expired).length ?? 0;

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-border bg-card p-4 sm:p-6">
        <h2 className="text-base font-semibold text-foreground">Bring your own AI key</h2>
        <p className="mb-4 mt-0.5 text-sm text-muted-foreground">
          Buddy, the AI in your dashboard, uses your Anthropic key, so you choose the model and pay Anthropic directly.
        </p>
        <AnthropicKeyForm />
      </div>

      <div className="rounded-2xl border border-border bg-card p-4 sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-foreground">API Keys</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              For scripts, CI and AI tools.
            </p>
            {data && (
              <p className="mt-2 text-xs text-muted-foreground">
                {data.used} of {data.limit} keys used{atLimit ? '. Revoke one, or upgrade for more.' : ''}
              </p>
            )}
          </div>
          <Button size="sm" onClick={() => setShowCreate(true)} disabled={atLimit} className="h-11 w-full shrink-0 gap-1.5 sm:h-9 sm:w-auto">
            <Plus className="h-4 w-4" />
            Create Key
          </Button>
        </div>

        <div className="mt-5 space-y-3">
          {!data ? (
            [1, 2].map((i) => <Skeleton key={i} className="h-[72px] w-full rounded-xl" />)
          ) : data.keys.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl py-4 text-center">
              {/* Landscape, unlike most poses, so a little wider to keep Buddy the same size. */}
              <Buddy pose="api-key" size={180} className="mb-4" />
              <p className="mx-auto max-w-xs text-xs text-muted-foreground">
                Create a key to deploy from the command line, CI, or an AI assistant.
              </p>
            </div>
          ) : (
            data.keys.map((key) => (
              <div
                key={key.id}
                className="group flex flex-col items-stretch gap-3 rounded-xl border border-border p-4 transition-all hover:border-border/80 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 items-start gap-3.5">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-muted">
                    <KeyRound className="h-4.5 w-4.5 text-muted-foreground" />
                  </div>
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-foreground">
                      <span className="truncate">{key.name}</span>
                      {key.expired && <span className="rounded-full bg-red-500/10 px-2 py-0.5 text-[11px] font-medium text-red-500">Expired</span>}
                      {!key.mine && key.user && <span className="text-xs font-normal text-muted-foreground">by {key.user.name}</span>}
                    </p>
                    <p className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                      <span className="font-mono">{key.prefix}...</span>
                      <span>·</span>
                      <span>{key.team ? key.team.name : 'Personal'}</span>
                      <span>·</span>
                      <span>{since(key.lastUsedAt)}{key.lastUsedAt && key.lastUsedVia === 'mcp' ? ' by an AI assistant' : key.lastUsedAt && key.lastUsedVia === 'cli' ? ' from the CLI' : ''}</span>
                      <span>·</span>
                      <span>{key.expiresAt ? `${key.expired ? 'Expired' : 'Expires'} ${fmtDate(key.expiresAt)}` : 'No expiry'}</span>
                    </p>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {key.scopes.map((s) => (
                        <span
                          key={s}
                          className={`rounded-md px-1.5 py-0.5 text-[11px] font-medium ${s === 'secrets:read' ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400' : 'bg-muted text-muted-foreground'}`}
                        >
                          {scopeLabel(s)}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
                <div className="flex items-center justify-end opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100">
                  <button
                    onClick={() => setToRevoke(key)}
                    className="flex items-center gap-1.5 rounded-xl p-2.5 text-xs text-muted-foreground transition-colors hover:bg-red-500/10 hover:text-red-400 sm:rounded-md sm:p-1.5"
                    title="Revoke"
                  >
                    <Trash2 className="h-4 w-4" />
                    <span className="sm:hidden">Revoke</span>
                  </button>
                </div>
              </div>
            ))
          )}
        </div>

        {myActive > 1 && (
          <div className="mt-5 flex justify-end border-t border-border pt-4">
            <Button variant="ghost" size="sm" onClick={() => setRevokeAllOpen(true)} className="text-red-500 hover:bg-red-500/10 hover:text-red-500">
              Revoke all my keys
            </Button>
          </div>
        )}
      </div>

      <ConfirmModal
        open={!!toRevoke}
        onOpenChange={(open) => { if (!open) setToRevoke(null); }}
        variant="danger"
        title="Revoke API key?"
        description={<>Anything using <strong>{toRevoke?.name}</strong> stops working immediately. This cannot be undone.</>}
        confirmText="Revoke Key"
        onConfirm={handleRevoke}
      />

      <ConfirmModal
        open={revokeAllOpen}
        onOpenChange={setRevokeAllOpen}
        variant="danger"
        title="Revoke all your API keys?"
        description="Every key you created stops working immediately. Use this if you think one has leaked."
        confirmText="Revoke All"
        onConfirm={handleRevokeAll}
      />

      <Sheet open={showCreate} onOpenChange={(open) => { setShowCreate(open); if (!open) { setNewKey(null); resetForm(); } }}>
        <SheetContent side="right" className="flex w-full flex-col sm:max-w-md">
          <SheetHeader className="border-b border-border pb-4">
            <SheetTitle className="text-base font-bold tracking-tight">{newKey ? 'Key created' : 'Create API Key'}</SheetTitle>
            <p className="text-xs text-muted-foreground">
              {newKey ? 'Copy it now. For your security, it is only shown once.' : 'It acts as you, in one workspace, with only the access you tick.'}
            </p>
          </SheetHeader>

          {newKey ? (
            <div className="flex-1 space-y-6 overflow-y-auto px-1 py-4">
              {/* The key, with copy built in. One line that scrolls, so it never breaks mid-token. */}
              <div className="space-y-2">
                <Label>Your key</Label>
                <div className={`flex items-center gap-2 rounded-lg border bg-muted/40 py-1.5 pl-3 pr-1.5 transition-colors ${copied ? 'border-primary/50' : 'border-border'}`}>
                  <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-xs text-foreground [scrollbar-width:none]">{newKey}</code>
                  <Button size="sm" variant={copied ? 'outline' : 'default'} onClick={handleCopyKey} className="h-8 shrink-0 gap-1.5 px-3">
                    {copied ? <><Check className="h-3.5 w-3.5" /> Copied</> : <><Copy className="h-3.5 w-3.5" /> Copy</>}
                  </Button>
                </div>
              </div>

              {/* What was just made, so nobody has to go back to check. */}
              {created && (
                <div className="space-y-3 rounded-lg border border-border p-4">
                  <div className="flex items-center justify-between gap-3 text-sm">
                    <span className="text-muted-foreground">Name</span>
                    <span className="truncate font-medium text-foreground">{created.name}</span>
                  </div>
                  <div className="flex items-center justify-between gap-3 text-sm">
                    <span className="text-muted-foreground">Workspace</span>
                    <span className="font-medium text-foreground">{created.team?.name ?? 'Personal'}</span>
                  </div>
                  <div className="flex items-center justify-between gap-3 text-sm">
                    <span className="text-muted-foreground">Expires</span>
                    <span className="font-medium text-foreground">{created.expiresAt ? fmtDate(created.expiresAt) : 'Never'}</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5 border-t border-border pt-3">
                    {created.scopes.map((sc) => (
                      <span key={sc} className={`rounded-md px-1.5 py-0.5 text-[11px] font-medium ${sc === 'secrets:read' ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400' : 'bg-muted text-muted-foreground'}`}>
                        {scopeLabel(sc)}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <Label>Try it</Label>
                <pre className="overflow-x-auto rounded-lg border border-zinc-200 bg-white p-3 font-mono text-[11px] leading-relaxed text-zinc-800 dark:border-border dark:bg-card dark:text-zinc-200">{`curl https://api.symplax.com/api/deployments \\
  -H "Authorization: Bearer $SYMPLAX_API_KEY"`}</pre>
                <p className="text-xs text-muted-foreground">
                  Store it as <code className="font-mono">SYMPLAX_API_KEY</code>.{' '}
                  <a href="/docs/api/authentication" target="_blank" className="text-primary hover:underline">See the API docs</a>
                </p>
              </div>
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto px-1 py-4">
              <div className="grid gap-5">
                <div className="space-y-2">
                  <Label htmlFor="api-key-name">Name</Label>
                  <Input id="api-key-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. GitHub Actions deploy" maxLength={60} />
                </div>

                <div className="space-y-2">
                  <LabelWithHint htmlFor="api-key-workspace" hint="The key only sees apps, databases and servers in this workspace.">Workspace</LabelWithHint>
                  <Select value={workspace} onValueChange={setWorkspace}>
                    <SelectTrigger id="api-key-workspace" className="h-10">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="personal">Personal</SelectItem>
                      {teams.map((t) => <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-2">
                  <LabelWithHint hint="No key can delete anything, or touch billing, teams or other keys.">Access</LabelWithHint>
                  <div className="space-y-1">
                    {SCOPES.map((s) => (
                      <label
                        key={s.id}
                        htmlFor={`scope-${s.id}`}
                        className={`flex cursor-pointer items-start gap-3 rounded-lg p-2.5 transition-colors hover:bg-muted/60 ${s.danger && scopes.has(s.id) ? 'bg-amber-500/5' : ''}`}
                      >
                        <Checkbox id={`scope-${s.id}`} checked={scopes.has(s.id)} onCheckedChange={() => toggleScope(s.id)} className="mt-0.5" />
                        <span className="min-w-0">
                          <span className={`block text-sm font-medium ${s.danger ? 'text-amber-600 dark:text-amber-400' : 'text-foreground'}`}>{s.label}</span>
                          <span className="block text-xs text-muted-foreground">{s.hint}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="api-key-lifetime">Expires after</Label>
                  <Select value={lifetime} onValueChange={setLifetime}>
                    <SelectTrigger id="api-key-lifetime" className="h-10">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {LIFETIMES.map((l) => <SelectItem key={l.value} value={l.value}>{l.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  {lifetime === 'never' && (
                    <p className="text-xs text-amber-600 dark:text-amber-400">A key that never expires works until you revoke it. Prefer an expiry where you can.</p>
                  )}
                </div>
              </div>
            </div>
          )}

          <SheetFooter className="border-t border-border pt-4">
            {newKey ? (
              <Button className="w-full font-bold" variant={copied ? 'default' : 'outline'} onClick={() => { setShowCreate(false); setNewKey(null); setCreated(null); }}>
                {copied ? 'Done' : 'Close without copying'}
              </Button>
            ) : (
              <Button className="w-full gap-1.5 font-bold" onClick={handleCreate} disabled={creating || !name.trim() || scopes.size === 0}>
                {creating && <Loader2 className="h-4 w-4 animate-spin" />}
                Create Key
              </Button>
            )}
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </div>
  );
}
