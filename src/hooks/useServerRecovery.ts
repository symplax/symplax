import { useCallback, useState } from 'react';
import { apiCall } from '@/lib/api';

export interface RecoveryStatus {
  recoveryStatus: string | null;
  recoveryStartedAt: string | null;
  recoveryError: string | null;
  recoveryLog: Array<{ at: string; step: string; detail: string | null }> | null;
}

export function useServerRecovery() {
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const startRecovery = useCallback(async (serverId: string): Promise<boolean> => {
    try {
      setStarting(true);
      setError(null);
      await apiCall(`/servers/${serverId}/recover`, { method: 'POST' });
      return true;
    } catch (err: any) {
      setError(err.message || 'Failed to start recovery');
      return false;
    } finally {
      setStarting(false);
    }
  }, []);

  const fetchRecoveryStatus = useCallback(async (serverId: string): Promise<RecoveryStatus> => {
    return apiCall<RecoveryStatus>(`/servers/${serverId}/recovery`);
  }, []);

  return { starting, error, startRecovery, fetchRecoveryStatus };
}
