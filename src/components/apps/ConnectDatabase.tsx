'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Icon } from '@iconify/react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { apiCall } from '@/lib/api';
import { databaseEnvKey } from '@/lib/database-env';
import { engineStyle } from '@/lib/db-engine-icon';
import { showToast } from '@/lib/toast-utils';

interface Db {
  id: string;
  name: string;
  engine: string;
  version?: string | null;
  status: string;
  publicAccess?: boolean;
  publicAccessExpiresAt?: string | null;
  server?: { id: string; name: string };
}

/** Why this app cannot use a database right now. Null when it can. */
function unavailable(d: Db, serverId: string): string | null {
  if (d.server?.id !== serverId && !d.publicAccess) return `On ${d.server?.name ?? 'another server'}, public access is off`;
  if (d.status !== 'running') return d.status === 'stopped' ? 'Stopped' : 'Not ready yet';
  return null;
}

/**
 * Connects a database from the app's side, so nobody copies an address. Databases the
 * app cannot use stay on the list with the reason, so nobody is left wondering where
 * theirs went.
 */
export function ConnectDatabase({ deploymentId, serverId, existingKeys, isBuilding, beforeConnect, onConnected, onRedeploy }: {
  deploymentId: string;
  serverId: string;
  existingKeys: string[];
  isBuilding: boolean;
  /** Saves any edits on the page first, since connecting reloads the variables. */
  beforeConnect: () => Promise<boolean>;
  onConnected: () => Promise<void> | void;
  onRedeploy: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [databases, setDatabases] = useState<Db[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [connecting, setConnecting] = useState(false);

  const load = useCallback(() => {
    setDatabases(null);
    setFailed(false);
    setSelectedId('');
    apiCall<{ databases: Db[] }>('/databases')
      .then((r) => {
        const all = (r.databases || []).filter((d) => d.status !== 'error');
        // Ones it can use first, then the rest with their reasons.
        const list = [...all].sort((a, b) => Number(!!unavailable(a, serverId)) - Number(!!unavailable(b, serverId)));
        setDatabases(list);
        const usable = list.filter((d) => !unavailable(d, serverId));
        if (usable.length === 1) setSelectedId(usable[0].id);
      })
      .catch(() => setFailed(true));
  }, [serverId]);

  useEffect(() => {
    if (open) load();
  }, [open, load]);

  const selected = databases?.find((d) => d.id === selectedId);
  const envKey = selected ? databaseEnvKey(selected.engine) : '';
  const replaces = !!selected && existingKeys.includes(envKey);
  const endsAt = selected && selected.server?.id !== serverId ? selected.publicAccessExpiresAt : null;

  const connect = async (redeploy: boolean) => {
    if (!selected) return;
    setConnecting(true);
    try {
      if (!(await beforeConnect())) return;
      await apiCall(`/databases/${selected.id}/link-app`, { method: 'POST', body: JSON.stringify({ deploymentId }) });
      await onConnected();
      setOpen(false);
      if (redeploy) onRedeploy();
      else showToast.success('Database connected', `${envKey} is set. Redeploy the app to apply it.`);
    } catch (err: any) {
      showToast.error('Could not connect', err?.message || 'The database could not be connected.');
    } finally {
      setConnecting(false);
    }
  };

  return (
    <>
      <Button variant="outline" size="sm" className="h-9 text-xs" onClick={() => setOpen(true)}>
        Connect Database
      </Button>

      <Dialog open={open} onOpenChange={(o) => { if (!connecting) setOpen(o); }}>
        <DialogContent className="max-w-md gap-3 sm:rounded-xl" onOpenAutoFocus={(e) => e.preventDefault()}>
          <DialogHeader>
            <DialogTitle className="text-base">Connect a database</DialogTitle>
          </DialogHeader>

          {failed ? (
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">Your databases could not be loaded.</p>
              <Button variant="outline" size="sm" className="h-9 text-xs" onClick={load}>Try again</Button>
            </div>
          ) : databases === null ? (
            <div className="flex h-24 items-center justify-center">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          ) : databases.length === 0 ? (
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">You have no databases yet.</p>
              <Button asChild size="sm" className="h-9 text-xs">
                <Link href="/dashboard/databases">Create a database</Link>
              </Button>
            </div>
          ) : (
            <>
              <div role="radiogroup" aria-label="Database" className="max-h-72 divide-y divide-border overflow-y-auto rounded-lg border border-border">
                {databases.map((d) => {
                  const style = engineStyle(d.engine);
                  const reason = unavailable(d, serverId);
                  const active = selectedId === d.id;
                  return (
                    <button
                      key={d.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      disabled={connecting || !!reason}
                      onClick={() => setSelectedId(d.id)}
                      className={`flex w-full items-center gap-3 px-3 py-2.5 text-left outline-none transition-colors focus-visible:bg-muted/50 disabled:cursor-not-allowed ${active ? 'bg-muted/50' : 'enabled:hover:bg-muted/30'}`}
                    >
                      <Icon icon={style.icon} className={`h-5 w-5 shrink-0 ${style.color} ${reason ? 'opacity-40' : ''}`} />
                      <span className="min-w-0 flex-1">
                        <span className={`block truncate text-sm ${reason ? 'text-muted-foreground' : 'text-foreground'}`}>{d.name}</span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {reason ?? [style.label, d.version, d.server?.id !== serverId ? `on ${d.server?.name}` : ''].filter(Boolean).join(' ')}
                        </span>
                      </span>
                      {!reason && (
                        <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${active ? 'border-primary' : 'border-border'}`}>
                          {active && <span className="h-2 w-2 rounded-full bg-primary" />}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {selected && (
                <p className={`text-xs ${replaces || endsAt ? 'text-warning' : 'text-muted-foreground'}`}>
                  {replaces ? 'Replaces' : 'Sets'} this app&apos;s <code className="font-mono">{envKey}</code>.
                  {endsAt && ` Public access on this database ends ${new Date(endsAt).toLocaleString()}, and the app loses the connection then.`}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-1">
                <Button variant="outline" size="sm" className="h-9 text-xs" disabled={!selected || connecting} onClick={() => connect(false)}>
                  Connect only
                </Button>
                <Button size="sm" className="h-9 text-xs" disabled={!selected || connecting || isBuilding} onClick={() => connect(true)}>
                  {connecting ? 'Connecting...' : 'Connect and redeploy'}
                </Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
