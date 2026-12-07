'use client';

import { useState } from 'react';
import { apiCall } from '@/lib/api';
import type { FileEntry } from '@/lib/api-types';

/** Hook for server file browsing and discovery */
export function useServerExplorer() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** Browse directory on server */
  const browse = async (serverId: string, path: string = ''): Promise<FileEntry[] | null> => {
    setError(null);
    setLoading(true);
    try {
      const queueRes = await apiCall<{ success: boolean; actionId: string }>(
        `/servers/${serverId}/browse`,
        { method: 'POST', body: JSON.stringify({ path }) }
      );

      const result = await pollServerAction(serverId, queueRes.actionId);
      if (result?.entries) return result.entries;
      if (result?.message) {
        setError(result.message);
        return null;
      }
      return null;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to browse directory');
      return null;
    } finally {
      setLoading(false);
    }
  };

  /** Read file from server */
  const browseFile = async (
    serverId: string,
    path: string
  ): Promise<{ content: string; size: number } | null> => {
    setError(null);
    try {
      const queueRes = await apiCall<{ success: boolean; actionId: string }>(
        `/servers/${serverId}/browse-file`,
        { method: 'POST', body: JSON.stringify({ path }) }
      );

      const result = await pollServerAction(serverId, queueRes.actionId);
      if (result?.content !== undefined) {
        return { content: result.content, size: result.size || 0 };
      }
      if (result?.message) {
        setError(result.message);
        return null;
      }
      return null;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to read file');
      return null;
    }
  };

  return { loading, error, setError, browse, browseFile };
}

// Poll for agent action result
async function pollServerAction(
  serverId: string,
  actionId: string,
  maxMs = 60000,
): Promise<Record<string, any> | null> {
  const start = Date.now();
  const delays = [200, 400, 600, 1000];
  let attempt = 0;

  while (Date.now() - start < maxMs) {
    const delay = delays[Math.min(attempt, delays.length - 1)];
    await new Promise((r) => setTimeout(r, delay));
    attempt++;

    const statusRes = await apiCall<{
      success: boolean;
      action: { status: string; result?: any };
    }>(`/servers/${serverId}/actions/${actionId}`);

    const action = statusRes.action;
    if (action?.status === 'completed') return action.result ?? {};
    if (action?.status === 'failed') return { message: action.result?.message || 'Action failed' };
  }

  return { message: 'Timed out waiting for agent response' };
}
