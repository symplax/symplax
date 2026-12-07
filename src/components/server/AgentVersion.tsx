'use client';

import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { apiCall, ApiErrorWithDetails } from '@/lib/api';
import { showToast } from '@/lib/toast-utils';
import { useInstance } from '@/hooks/useInstance';
import { compareVersions } from '@/lib/version';

/**
 * The agent's version on a server's page, and on a self-hosted install an Update button when it
 * is behind the agent this install carries. (Hosted rolls agents out itself, so it shows only
 * the version.) See server/src/routes/instance-update.routes.ts.
 */
export default function AgentVersion({ serverId, version, onUpdated }: { serverId: string; version?: string | null; onUpdated?: () => void }) {
  const instance = useInstance();
  const [updating, setUpdating] = useState(false);
  if (!version) return null;

  const behind = instance.mode === 'selfhosted' && !!instance.agentVersion && compareVersions(version, instance.agentVersion) < 0;

  const update = async () => {
    setUpdating(true);
    try {
      const r = await apiCall<{ ok: boolean; upToDate?: boolean; note?: string }>(`/instance/update/agents/${serverId}`, { method: 'POST' });
      showToast.success(r.upToDate ? 'Already up to date' : 'Agent updated', r.note || 'It reports the new version in a moment.');
      // The agent restarts, so give it a few seconds to report in again.
      if (onUpdated) setTimeout(onUpdated, 8000);
    } catch (e) {
      showToast.error('Could not update the agent', e instanceof ApiErrorWithDetails || e instanceof Error ? e.message : 'Try again.');
    } finally {
      setUpdating(false);
    }
  };

  return (
    <span className="flex items-center gap-1.5">
      <span className="truncate">Agent {version}</span>
      {behind && (
        <button
          type="button"
          onClick={update}
          disabled={updating}
          className="inline-flex items-center gap-1 font-medium text-primary hover:underline disabled:opacity-60"
          title={`This install carries agent ${instance.agentVersion}`}
        >
          {updating && <Loader2 className="h-3 w-3 animate-spin" />}
          {updating ? 'Updating…' : `Update to ${instance.agentVersion}`}
        </button>
      )}
    </span>
  );
}
