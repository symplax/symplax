'use client';

import { useState, useEffect, useCallback } from 'react';
import { apiCall } from '@/lib/api';

export interface SshKey {
  id: string;
  name: string;
  publicKey: string;
  privateKey?: string | null;
  isManaged?: boolean;
  createdAt: string;
}

export function useSshKeys() {
  const [keys, setKeys] = useState<SshKey[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchKeys = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiCall<SshKey[]>('/ssh-keys');
      setKeys(data || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch SSH keys');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchKeys();
  }, [fetchKeys]);

  const addKey = async (data: { name: string; publicKey: string }): Promise<SshKey | null> => {
    setLoading(true);
    setError(null);
    try {
      const key = await apiCall<SshKey>('/ssh-keys', {
        method: 'POST',
        body: JSON.stringify(data),
      });
      await fetchKeys(); // Refresh list
      return key;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add SSH key');
      return null;
    } finally {
      setLoading(false);
    }
  };

  const deleteKey = async (id: string): Promise<boolean> => {
    setLoading(true);
    setError(null);
    try {
      await apiCall(`/ssh-keys/${id}`, { method: 'DELETE' });
      await fetchKeys(); // Refresh list
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete SSH key');
      return false;
    } finally {
      setLoading(false);
    }
  };

  return {
    keys,
    fetchKeys,
    addKey,
    deleteKey,
    loading,
    error,
  };
}
