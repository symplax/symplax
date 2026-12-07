'use client';

import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Icon } from '@iconify/react';
import { ExternalLink, Loader2 } from 'lucide-react';
import { apiCall, ApiErrorWithDetails } from '@/lib/api';
import { showToast } from '@/lib/toast-utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { LabelWithHint } from '@/components/ui/LabelWithHint';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusDot } from '@/components/ui/StatusDot';

/**
 * Settings > GitHub, on a self-hosted install, for its admin. Creates the
 * install's own GitHub App from a manifest: GitHub asks the admin to confirm,
 * then hands the app's credentials straight to Symplax, so nothing is copied
 * by hand. See server/src/routes/instance-github.routes.ts.
 */

type Status = { selfHosted: boolean; configured: boolean; source: 'env' | 'dashboard' | null; slug: string | null };

export default function GitHubSetupTab() {
  const params = useSearchParams();
  const [status, setStatus] = useState<Status | null>(null);
  const [org, setOrg] = useState('');
  const [starting, setStarting] = useState(false);
  const [showOrg, setShowOrg] = useState(false);

  const load = useCallback(async () => {
    try { setStatus(await apiCall<Status>('/instance/github')); } catch { setStatus(null); }
  }, []);

  useEffect(() => { load(); }, [load]);

  // Back from GitHub.
  useEffect(() => {
    const result = params.get('github');
    if (result === 'connected') showToast.success('GitHub is set up', 'People here can now connect GitHub and deploy from their repositories.');
    if (result === 'failed') showToast.error('GitHub was not set up', 'GitHub did not finish creating the app. Try again.');
  }, [params]);

  // GitHub only takes a manifest as a form post from the browser.
  const create = async () => {
    setStarting(true);
    try {
      const { action, manifest } = await apiCall<{ action: string; manifest: object }>('/instance/github/manifest', {
        method: 'POST',
        body: JSON.stringify({ organization: org.trim() || undefined }),
      });
      const form = document.createElement('form');
      form.method = 'POST';
      form.action = action;
      const field = document.createElement('input');
      field.type = 'hidden';
      field.name = 'manifest';
      field.value = JSON.stringify(manifest);
      form.appendChild(field);
      document.body.appendChild(form);
      form.submit();
    } catch (e) {
      setStarting(false);
      showToast.error('Could not start', e instanceof ApiErrorWithDetails || e instanceof Error ? e.message : 'Try again.');
    }
  };

  if (!status) {
    return <div className="rounded-2xl border border-border bg-card p-4 sm:p-6"><Skeleton className="h-5 w-40" /><Skeleton className="mt-3 h-4 w-full" /></div>;
  }

  const access = [
    { icon: 'tabler:code', label: 'Read code', note: 'to build your apps' },
    { icon: 'tabler:webhook', label: 'Add a webhook', note: 'so a push deploys' },
  ];

  if (status.configured) {
    return (
      <div className="rounded-2xl border border-border bg-card p-4 sm:p-6">
        <div className="flex items-start gap-4">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-border bg-muted/40">
            <Icon icon="mdi:github" className="h-6 w-6 text-foreground" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-foreground">GitHub</h2>
              {/* The same green dot every healthy thing in Symplax gets. */}
              <StatusDot status="online" label="Connected" />
            </div>
            <p className="mt-1 text-sm text-muted-foreground">
              This install uses the GitHub App <span className="font-mono text-foreground">{status.slug}</span>
              {status.source === 'env' ? ', set in its environment.' : '.'} Anyone here can connect GitHub from the new app form and choose which repositories Symplax may read.
            </p>
            {status.slug && (
              <a
                href={`https://github.com/apps/${status.slug}`}
                target="_blank"
                rel="noreferrer"
                className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline"
              >
                Manage on GitHub <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-border bg-card">
      <div className="flex flex-col gap-5 p-4 sm:flex-row sm:items-start sm:justify-between sm:p-6">
        <div className="flex min-w-0 items-start gap-4">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-border bg-muted/40">
            <Icon icon="mdi:github" className="h-6 w-6 text-foreground" />
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-foreground">Connect GitHub to this install</h2>
            <p className="mt-1 max-w-prose text-sm text-muted-foreground">
              One click creates a private GitHub App for this install. You confirm it on GitHub, and it is ready.
            </p>
          </div>
        </div>
        <Button className="shrink-0" onClick={create} disabled={starting}>
          {starting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {starting ? 'Opening GitHub…' : 'Create GitHub App'}
        </Button>
      </div>

      <div className="grid gap-px border-t border-border bg-border sm:grid-cols-3">
        {[
          { n: '1', title: 'Create', body: 'Symplax opens GitHub with the app already filled in.' },
          { n: '2', title: 'Confirm', body: 'Rename it if you like, then create it on GitHub.' },
          { n: '3', title: 'Back here', body: 'GitHub hands the app to Symplax. Nothing to copy.' },
        ].map((step) => (
          <div key={step.n} className="flex gap-3 bg-card p-4 sm:p-5">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">{step.n}</span>
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">{step.title}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">{step.body}</p>
            </div>
          </div>
        ))}
      </div>

      <div className="space-y-4 border-t border-border p-4 sm:p-6">
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">What it can do, only on repositories you pick</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {access.map((a) => (
              <span key={a.label} className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-muted/40 px-2.5 py-1.5 text-xs text-foreground">
                <Icon icon={a.icon} className="h-3.5 w-3.5 text-muted-foreground" />
                {a.label}
                <span className="text-muted-foreground">{a.note}</span>
              </span>
            ))}
          </div>
        </div>

        {showOrg ? (
          <div className="max-w-sm space-y-1.5">
            <LabelWithHint htmlFor="gh-org" hint="You need to be an owner of the organization. Leave blank to create the app on your own account.">
              GitHub organization
            </LabelWithHint>
            <Input id="gh-org" value={org} onChange={(e) => setOrg(e.target.value)} placeholder="acme" autoComplete="off" autoFocus />
          </div>
        ) : (
          <button type="button" onClick={() => setShowOrg(true)} className="text-xs font-medium text-primary hover:underline">
            Create it under an organization instead
          </button>
        )}

        <p className="text-xs text-muted-foreground">GitHub sends pushes to this install, so it has to be reachable from the internet.</p>
      </div>
    </div>
  );
}
