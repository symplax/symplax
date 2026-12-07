'use client';

import { useCallback, useEffect, useState } from 'react';
import { Loader2, Copy, Check, Eye, EyeOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion';
import { apiCall } from '@/lib/api';
import { showToast } from '@/lib/toast-utils';

/**
 * The API keys an app minted for itself.
 *
 * Meilisearch is why this exists. It derives a key hierarchy from the master key
 * Symplax generates, and the two a developer actually needs live only inside the
 * running instance: a search key that is safe in browser code, and an admin key
 * for indexing. Without this the install ended with a master key sitting in the
 * Variables tab, which is specifically the one key that must never reach a
 * frontend - it can delete every index.
 *
 * Read live rather than cached. These belong to the app and it can rotate them
 * from its own UI, so a stored copy would be a cache that goes quietly wrong.
 *
 * Collapsed by default, and the fetch only happens on first expand. Secrets you
 * look up occasionally do not need to be on screen by default, and it means
 * Symplax stops making an outbound call to the customer's own app every time
 * anyone opens this tab for an unrelated reason.
 */

interface ApiKey {
  name: string;
  key: string;
  actions: string[];
  safeForBrowser: boolean;
}

interface Props {
  deploymentId: string;
  appName: string;
  /** Keys can only be read from a running app, so the card says so instead. */
  isDeployed: boolean;
}

export function AppApiKeys({ deploymentId, appName, isDeployed }: Props) {
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<Set<string>>(new Set());
  const [copied, setCopied] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiCall<{ keys: ApiKey[] }>(`/marketplace/${deploymentId}/keys`);
      setKeys(res.keys ?? []);
      setLoaded(true);
    } catch (err: any) {
      setError(err?.message || 'Could not read this app’s keys.');
    } finally {
      setLoading(false);
    }
  }, [deploymentId]);

  // Fetched the first time it is opened, not on mount. Nothing here is worth an
  // outbound request to the customer's app until someone actually looks.
  const [open, setOpen] = useState('');
  useEffect(() => {
    if (open && isDeployed && !loaded && !loading) load();
  }, [open, isDeployed, loaded, loading, load]);

  const toggle = (name: string) =>
    setRevealed((prev) => {
      const next = new Set(prev);
      next.has(name) ? next.delete(name) : next.add(name);
      return next;
    });

  const copy = async (k: ApiKey) => {
    try {
      await navigator.clipboard.writeText(k.key);
      setCopied(k.name);
      setTimeout(() => setCopied((c) => (c === k.name ? null : c)), 1500);
    } catch {
      showToast.error('Could not copy', 'Reveal the key and copy it manually.');
    }
  };

  const body = !isDeployed ? (
    <p className="px-5 pb-4 text-xs text-muted-foreground">
      Keys are read from the running app, so they appear once it is deployed.
    </p>
  ) : loading && !loaded ? (
    <div className="flex items-center justify-center py-6">
      <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
    </div>
  ) : error ? (
    <div className="px-5 pb-4">
      <p className="text-[11px] font-medium text-destructive">Could not read the keys</p>
      <p className="mt-1 break-words text-[11px] leading-relaxed text-muted-foreground">{error}</p>
    </div>
  ) : keys.length === 0 ? (
    <p className="px-5 pb-4 text-xs text-muted-foreground">This app has not issued any keys yet.</p>
  ) : (
    <div className="divide-y divide-border/60 border-t border-border/60">
      {keys.map((k) => (
        <div key={k.name} className="px-5 py-3.5">
          <p className="mb-1.5 truncate text-xs font-medium text-foreground">{k.name}</p>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-lg border border-border bg-muted/30 px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground">
              {revealed.has(k.name) ? k.key : '•'.repeat(Math.min(k.key.length, 44))}
            </code>
            <Button
              size="icon"
              variant="ghost"
              onClick={() => toggle(k.name)}
              title={revealed.has(k.name) ? 'Hide' : 'Reveal'}
              className="h-8 w-8 shrink-0 rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              {revealed.has(k.name) ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            </Button>
            <Button
              size="icon"
              variant="ghost"
              onClick={() => copy(k)}
              title="Copy"
              className="h-8 w-8 shrink-0 rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              {copied === k.name ? (
                <Check className="h-3.5 w-3.5 text-emerald-500" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
            </Button>
          </div>
        </div>
      ))}
    </div>
  );

  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
      <Accordion type="single" collapsible value={open} onValueChange={setOpen}>
        <AccordionItem value="keys" className="border-b-0">
          {/* The whole header is the trigger, so the click target is the card
              rather than a small chevron in a corner. */}
          <AccordionTrigger className="px-5 py-4 hover:no-underline">
            <div className="min-w-0 text-left">
              <p className="text-sm font-semibold text-foreground">API keys</p>
              <p className="mt-1 pr-3 text-xs leading-relaxed text-muted-foreground">
                {appName} issues these itself. Use the search key in browser code and the admin
                key server-side.
              </p>
            </div>
          </AccordionTrigger>
          <AccordionContent className="pb-0">{body}</AccordionContent>
        </AccordionItem>
      </Accordion>
    </div>
  );
}
