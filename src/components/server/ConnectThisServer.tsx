'use client';

import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Icon } from '@iconify/react';
import { apiCall, ApiErrorWithDetails } from '@/lib/api';
import { showToast } from '@/lib/toast-utils';
import { Button } from '@/components/ui/button';
import { useInstance } from '@/hooks/useInstance';

/**
 * On a self-hosted install, the server Symplax runs on, offered as the first
 * server in one click. Shown to the admin until it is connected; see
 * server/src/routes/instance-host.routes.ts.
 */
type Host = { available: boolean; connected: boolean; ip?: string; name?: string };

export default function ConnectThisServer() {
  const instance = useInstance();
  const [host, setHost] = useState<Host | null>(null);
  const [connecting, setConnecting] = useState(false);

  useEffect(() => {
    if (instance.mode !== 'selfhosted') return;
    // Admins only: anyone else is refused, and sees nothing.
    apiCall<Host>('/instance/host').then(setHost).catch(() => setHost(null));
  }, [instance.mode]);

  if (!host?.available || host.connected) return null;

  const connect = async () => {
    setConnecting(true);
    try {
      await apiCall('/instance/host/connect', { method: 'POST' });
      setHost({ ...host, connected: true });
      showToast.success('Server connected', `${host.name} is being set up. It shows as online in a minute or two.`);
    } catch (e) {
      showToast.error('Could not connect it', e instanceof ApiErrorWithDetails || e instanceof Error ? e.message : 'Try again.');
    } finally {
      setConnecting(false);
    }
  };

  return (
    <div className="flex flex-col gap-4 rounded-2xl border border-primary/30 bg-primary/[0.04] p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
      <div className="flex min-w-0 items-start gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10">
          <Icon icon="tabler:server-bolt" className="h-5 w-5 text-primary" />
        </div>
        <div className="min-w-0">
          <p className="text-sm font-semibold text-foreground">Use the server Symplax runs on</p>
          <p className="mt-0.5 text-sm text-muted-foreground">
            <span className="font-medium text-foreground">{host.name}</span>
            <span className="font-mono text-xs"> {host.ip}</span> is ready to host your apps and databases. Nothing to type.
          </p>
        </div>
      </div>
      <Button className="shrink-0" onClick={connect} disabled={connecting}>
        {connecting && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
        {connecting ? 'Connecting...' : 'Connect this server'}
      </Button>
    </div>
  );
}
