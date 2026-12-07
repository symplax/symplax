'use client';

import { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { XCircle, Loader2 } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useTeam, type Team } from '@/hooks/useTeam';
import { apiCall, ApiErrorWithDetails } from '@/lib/api';
import { API_KEY_LIFETIME_OPTIONS, API_KEY_SCOPE_OPTIONS } from '@/lib/api-key-scopes';
import { Buddy } from '@/components/mascot';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

/**
 * Where `symplax login` sends people: check the code matches the terminal, choose what
 * the CLI may do, approve. The terminal picks the key up by itself. See
 * server/src/routes/cli-login.routes.ts for the flow and why it is shaped this way.
 */

type Login = { userCode: string; clientName: string; requestIp: string | null; createdAt: string; expiresAt: string; status: 'pending' | 'approved' | 'denied' | 'consumed' | 'expired' };

// What a CLI needs for its everyday loop. Changing apps and reading secrets stay opt-in.
const DEFAULT_SCOPES = ['apps:read', 'apps:deploy', 'logs:read', 'servers:read', 'databases:read'];

// One click for the common cases. An AI assistant working through `symplax mcp`
// sets up apps, variables, databases and cron jobs, which the everyday set cannot,
// so its first change would otherwise fail on a missing scope. Secrets stay opt-in
// for both: nothing here hands out passwords.
const PRESETS = [
  { id: 'cli', label: 'Everyday CLI', hint: 'Deploy, read logs, roll back', scopes: DEFAULT_SCOPES },
  { id: 'ai', label: 'AI assistant', hint: 'Also create apps, set variables, manage databases', scopes: [...DEFAULT_SCOPES, 'apps:write', 'databases:write'] },
];

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <div className="w-full max-w-md">{children}</div>
    </div>
  );
}

function Outcome({ ok, title, text }: { ok: boolean; title: string; text: string }) {
  return (
    <Shell>
      <div className="space-y-4 text-center">
        <div className="flex justify-center">
          {ok
            // The thumbs-up pose has empty space below the figure, hence the pull-up.
            ? <Buddy pose="email-verified" size={160} className="-mb-12 -mt-6" />
            : <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-muted"><XCircle className="h-8 w-8 text-muted-foreground" /></div>}
        </div>
        <h1 className="text-2xl font-bold text-foreground">{title}</h1>
        <p className="text-muted-foreground">{text}</p>
      </div>
    </Shell>
  );
}

function AuthorizeCli() {
  const params = useSearchParams();
  const router = useRouter();
  const { isAuthenticated, loading: authLoading } = useAuth();
  const { getMyTeams } = useTeam();

  const [code, setCode] = useState(params.get('code') ?? '');
  const [typed, setTyped] = useState('');
  const [login, setLogin] = useState<Login | null>(null);
  const [loadError, setLoadError] = useState('');
  const [teams, setTeams] = useState<Team[]>([]);
  const [workspace, setWorkspace] = useState('personal');
  // `symplax login --ai` asks for the AI assistant preset; still shown, still the person's choice.
  const [scopes, setScopes] = useState<Set<string>>(new Set(params.get('for') === 'ai' ? PRESETS[1].scopes : DEFAULT_SCOPES));
  const [lifetime, setLifetime] = useState('90');
  const [busy, setBusy] = useState<'approve' | 'deny' | null>(null);
  const [actionError, setActionError] = useState('');
  const [done, setDone] = useState<'approved' | 'denied' | null>(null);

  // Signed out: sign in, then come straight back to this page with the code.
  useEffect(() => {
    if (authLoading || isAuthenticated) return;
    const back = `/cli/authorize${code ? `?code=${encodeURIComponent(code)}` : ''}`;
    router.replace(`/login?redirect=${encodeURIComponent(back)}`);
  }, [authLoading, isAuthenticated, code, router]);

  useEffect(() => {
    if (!isAuthenticated) return;
    getMyTeams().then(setTeams).catch(() => setTeams([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated]);

  useEffect(() => {
    if (!isAuthenticated || !code) return;
    setLogin(null); setLoadError('');
    apiCall<{ login: Login }>(`/cli/device/${encodeURIComponent(code)}`)
      .then((r) => setLogin(r.login))
      .catch((e) => setLoadError(e instanceof ApiErrorWithDetails ? e.message : 'Could not load this login.'));
  }, [isAuthenticated, code]);

  const toggle = (id: string) => setScopes((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const act = async (kind: 'approve' | 'deny') => {
    if (!login) return;
    setBusy(kind); setActionError('');
    try {
      await apiCall(`/cli/device/${encodeURIComponent(login.userCode)}/${kind}`, {
        method: 'POST',
        body: kind === 'approve'
          ? JSON.stringify({ teamId: workspace === 'personal' ? null : workspace, scopes: [...scopes], lifetimeDays: lifetime === 'never' ? null : Number(lifetime) })
          : '{}',
      });
      setDone(kind === 'approve' ? 'approved' : 'denied');
    } catch (e) {
      setActionError(e instanceof ApiErrorWithDetails ? e.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(null);
    }
  };

  if (authLoading || !isAuthenticated) {
    return <Shell><Skeleton className="h-80 w-full rounded-2xl" /></Shell>;
  }

  if (done === 'approved') return <Outcome ok title="You're signed in" text="Head back to your terminal, it has your key. You can close this tab." />;
  if (done === 'denied') return <Outcome ok={false} title="Login cancelled" text="Nothing was created. Your terminal will say the login was cancelled." />;

  // No code in the link: the person opened the page on another device. Ask for it.
  if (!code) {
    return (
      <Shell>
        <form
          className="space-y-5 rounded-2xl border border-border bg-card p-6 sm:p-8"
          onSubmit={(e) => { e.preventDefault(); setCode(typed.trim()); }}
        >
          <div className="flex justify-center"><Buddy pose="api-key" size={160} className="mb-1" /></div>
          <div className="space-y-1 text-center">
            <h1 className="text-xl font-bold text-foreground">Sign in to the Symplax CLI</h1>
            <p className="text-sm text-muted-foreground">Enter the code shown in your terminal.</p>
          </div>
          <Input autoFocus value={typed} onChange={(e) => setTyped(e.target.value.toUpperCase())} placeholder="BCDF-GHJK" className="h-12 text-center font-mono text-lg tracking-[0.3em]" maxLength={9} />
          <Button type="submit" className="w-full font-bold" disabled={typed.replace(/[^A-Za-z]/g, '').length !== 8}>Continue</Button>
        </form>
      </Shell>
    );
  }

  if (loadError) {
    return (
      <Shell>
        <div className="space-y-4 text-center">
          <div className="flex justify-center"><div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-destructive/10"><XCircle className="h-8 w-8 text-destructive" /></div></div>
          <h1 className="text-2xl font-bold text-foreground">Code not recognised</h1>
          <p className="text-muted-foreground">{loadError}</p>
          <Button variant="outline" onClick={() => { setCode(''); setTyped(''); setLoadError(''); router.replace('/cli/authorize'); }}>Enter a different code</Button>
        </div>
      </Shell>
    );
  }

  if (!login) return <Shell><Skeleton className="h-80 w-full rounded-2xl" /></Shell>;

  if (login.status === 'expired') return <Outcome ok={false} title="This code has expired" text="Codes last ten minutes. Run symplax login again for a new one." />;
  if (login.status !== 'pending') return <Outcome ok={false} title="Already handled" text="This login was already approved or cancelled. Run symplax login again if you need to." />;

  const minutesAgo = Math.max(0, Math.round((Date.now() - new Date(login.createdAt).getTime()) / 60000));

  return (
    <Shell>
      <div className="overflow-hidden rounded-2xl border border-border bg-card">
        <div className="space-y-3 border-b border-border px-6 py-5 text-center sm:px-8">
          <div className="space-y-0.5">
            <h1 className="text-lg font-bold text-foreground">Authorize the Symplax CLI</h1>
            <p className="text-sm text-muted-foreground">
              <span className="font-medium text-foreground">{login.clientName}</span> · {minutesAgo === 0 ? 'just now' : `${minutesAgo} min ago`}
            </p>
          </div>
          <p className="font-mono text-xl font-bold tracking-[0.2em] text-foreground">{login.userCode}</p>
          <p className="text-xs text-muted-foreground">Should match the code in your terminal</p>
        </div>

        <div className="space-y-5 px-6 py-6 sm:px-8">
          <div className="space-y-2">
            <Label htmlFor="cli-workspace">Workspace</Label>
            <Select value={workspace} onValueChange={setWorkspace}>
              <SelectTrigger id="cli-workspace" className="h-10"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="personal">Personal</SelectItem>
                {teams.map((t) => <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label>The CLI may</Label>
            <div className="grid grid-cols-2 gap-2">
              {PRESETS.map((p) => {
                const on = p.scopes.length === scopes.size && p.scopes.every((x) => scopes.has(x));
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setScopes(new Set(p.scopes))}
                    aria-pressed={on}
                    className={`rounded-lg border p-2.5 text-left transition-colors ${on ? 'border-primary bg-primary/5' : 'border-border hover:bg-muted/60'}`}
                  >
                    <span className="block text-sm font-medium text-foreground">{p.label}</span>
                    <span className="block text-xs text-muted-foreground">{p.hint}</span>
                  </button>
                );
              })}
            </div>
            <div className="space-y-0.5">
              {API_KEY_SCOPE_OPTIONS.map((s) => (
                <label key={s.id} htmlFor={`cli-scope-${s.id}`} className={`flex cursor-pointer items-start gap-3 rounded-lg p-2 transition-colors hover:bg-muted/60 ${s.danger && scopes.has(s.id) ? 'bg-amber-500/5' : ''}`}>
                  <Checkbox id={`cli-scope-${s.id}`} checked={scopes.has(s.id)} onCheckedChange={() => toggle(s.id)} className="mt-0.5" />
                  <span className="min-w-0">
                    <span className={`block text-sm font-medium ${s.danger ? 'text-amber-600 dark:text-amber-400' : 'text-foreground'}`}>{s.label}</span>
                    <span className="block text-xs text-muted-foreground">{s.hint}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="cli-lifetime">Stay signed in for</Label>
            <Select value={lifetime} onValueChange={setLifetime}>
              <SelectTrigger id="cli-lifetime" className="h-10"><SelectValue /></SelectTrigger>
              <SelectContent>
                {API_KEY_LIFETIME_OPTIONS.map((l) => <SelectItem key={l.value} value={l.value}>{l.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          {actionError && <p className="text-sm text-destructive">{actionError}</p>}

          <div className="flex gap-2">
            <Button variant="outline" className="flex-1" onClick={() => act('deny')} disabled={!!busy}>
              {busy === 'deny' && <Loader2 className="h-4 w-4 animate-spin" />} Cancel
            </Button>
            <Button className="flex-1 font-bold" onClick={() => act('approve')} disabled={!!busy || scopes.size === 0}>
              {busy === 'approve' && <Loader2 className="h-4 w-4 animate-spin" />} Authorize
            </Button>
          </div>
        </div>
      </div>
    </Shell>
  );
}

export default function AuthorizeCliPage() {
  return (
    <Suspense fallback={<Shell><Skeleton className="h-80 w-full rounded-2xl" /></Shell>}>
      <AuthorizeCli />
    </Suspense>
  );
}
