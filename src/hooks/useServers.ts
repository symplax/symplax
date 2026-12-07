'use client';

import { useState } from 'react';
import { apiCall } from '@/lib/api';
import type { Server, ServerMetric } from '@/lib/api-types';

export function useServers(teamId?: string | null) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const teamHeaders = teamId ? { headers: { 'x-team-id': teamId } } : {};

  const getServers = async (): Promise<Server[]> => {
    setLoading(true);
    setError(null);

    try {
      const response = await apiCall<{ servers: Server[] }>('/servers', teamHeaders);
      return response.servers;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to fetch servers';
      setError(message);
      return [];
    } finally {
      setLoading(false);
    }
  };

  const getServer = async (id: string): Promise<Server | null> => {
    setLoading(true);
    setError(null);

    try {
      const response = await apiCall<{ server: Server }>(`/servers/${id}`);
      return response.server;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to fetch server';
      setError(message);
      return null;
    } finally {
      setLoading(false);
    }
  };

  const createServer = async (data: {
    name: string;
    ipAddress: string;
    port?: number;
    username?: string;
    authMethod?: 'ssh-key' | 'password';
    password?: string;
    privateKey?: string;
    sshKeyId?: string;
  }): Promise<Server> => {
    setLoading(true);
    setError(null);

    try {
      const response = await apiCall<{ server: Server }>('/servers', {
        method: 'POST',
        body: JSON.stringify(data),
        ...teamHeaders,
      });
      return response.server;
    } catch (err) {
      // Always rethrow (not just for PLAN_LIMIT_REACHED) - swallowing this to
      // null left the caller with no way to know *why* it failed beyond a
      // hardcoded generic string, even for specific, actionable backend
      // errors like "needs root access". The caller's own catch already
      // reads err.message correctly; this was the only thing hiding it.
      const message = err instanceof Error ? err.message : 'Failed to create server';
      setError(message);
      throw err;
    } finally {
      setLoading(false);
    }
  };

  const updateServer = async (id: string, data: Partial<Server>): Promise<boolean> => {
    setLoading(true);
    setError(null);

    try {
      await apiCall(`/servers/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      });
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to update server';
      setError(message);
      return false;
    } finally {
      setLoading(false);
    }
  };

  const deleteServer = async (id: string): Promise<boolean> => {
    setLoading(true);
    setError(null);

    try {
      await apiCall(`/servers/${id}`, {
        method: 'DELETE',
      });
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to delete server';
      setError(message);
      return false;
    } finally {
      setLoading(false);
    }
  };

  const getMetrics = async (
    serverId: string,
    timeRange: '24h' | '7d' = '24h'
  ): Promise<ServerMetric[]> => {
    setLoading(true);
    setError(null);

    try {
      const response = await apiCall<{ metrics: ServerMetric[] }>(
        `/servers/${serverId}/metrics?timeRange=${timeRange}`
      );
      return response.metrics;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to fetch metrics';
      setError(message);
      return [];
    } finally {
      setLoading(false);
    }
  };

  const getMetricsBatch = async (
    serverIds: string[],
    timeRange: '24h' | '7d' = '24h'
  ): Promise<Record<string, ServerMetric[]>> => {
    if (serverIds.length === 0) return {};
    try {
      const response = await apiCall<{ metrics: Record<string, ServerMetric[]> }>(
        `/servers/metrics-batch?ids=${serverIds.join(',')}&timeRange=${timeRange}`
      );
      return response.metrics;
    } catch {
      return {};
    }
  };

  const testServerConnection = async (data: {
    ipAddress: string;
    port?: number;
    username?: string;
    authMethod: 'ssh-key' | 'password';
    password?: string;
    privateKey?: string;
    sshKeyId?: string;
  }): Promise<{ success: boolean; method: 'ssh' | 'tcp'; message: string }> => {
    setLoading(true);
    setError(null);

    try {
      const response = await apiCall<{ success: boolean; method: 'ssh' | 'tcp'; message: string }>(
        '/servers/test-connection',
        {
          method: 'POST',
          body: JSON.stringify(data),
        }
      );
      return response;
    } catch (err) {
      // Rethrow so the caller sees the real backend message (e.g. "needs
      // root access") instead of swallowing it to a hardcoded generic
      // string - same fix as createServer above.
      const message = err instanceof Error ? err.message : 'Connection test failed';
      setError(message);
      throw err;
    } finally {
      setLoading(false);
    }
  };

  const updateAgent = async (id: string): Promise<boolean> => {
    setLoading(true);
    setError(null);
    try {
      await apiCall<{ message: string }>(`/servers/${id}/agent/update`, {
        method: 'POST',
      });
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to update agent';
      setError(message);
      return false;
    } finally {
      setLoading(false);
    }
  };

  const scanContainers = async (
    id: string
  ): Promise<{ success: boolean; actionId: string } | null> => {
    setLoading(true);
    setError(null);

    try {
      const response = await apiCall<{ success: boolean; actionId: string }>(
        `/servers/${id}/scan-containers`,
        { method: 'POST' }
      );
      return response;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Scan failed';
      setError(message);
      return null;
    } finally {
      setLoading(false);
    }
  };

  const adoptContainer = async (
    id: string,
    container: any
  ): Promise<{ success: boolean; deployment: any } | null> => {
    setLoading(true);
    setError(null);

    try {
      const response = await apiCall<{ success: boolean; deployment: any }>(
        `/servers/${id}/adopt-container`,
        {
          method: 'POST',
          body: JSON.stringify({ container }),
        }
      );
      return response;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Adoption failed';
      setError(message);
      return null;
    } finally {
      setLoading(false);
    }
  };

  const getActionStatus = async (
    serverId: string,
    actionId: string
  ): Promise<{ success: boolean; action: any } | null> => {
    try {
      const response = await apiCall<{ success: boolean; action: any }>(
        `/servers/${serverId}/actions/${actionId}`
      );
      return response;
    } catch (err) {
      console.error('Fetch action status failed', err);
      return null;
    }
  };

  const runPreflight = async (
    serverId: string,
    deploymentId: string
  ): Promise<{ success: boolean; actionId: string } | null> => {
    try {
      return await apiCall<{ success: boolean; actionId: string }>(
        `/servers/${serverId}/deployments/${deploymentId}/preflight`,
        { method: 'POST' }
      );
    } catch (err) {
      console.error('Preflight failed', err);
      return null;
    }
  };

  const startConversion = async (
    serverId: string,
    deploymentId: string
  ): Promise<{ success: boolean; started: boolean } | null> => {
    try {
      return await apiCall<{ success: boolean; started: boolean }>(
        `/servers/${serverId}/deployments/${deploymentId}/convert`,
        { method: 'POST' }
      );
    } catch (err) {
      console.error('Conversion failed', err);
      return null;
    }
  };

  const getConversionStatus = async (
    serverId: string,
    deploymentId: string
  ): Promise<any | null> => {
    try {
      return await apiCall<any>(
        `/servers/${serverId}/deployments/${deploymentId}/conversion-status`
      );
    } catch (err) {
      console.error('Conversion status failed', err);
      return null;
    }
  };

  const reclaimContainer = async (
    serverId: string,
    deploymentId: string
  ): Promise<{ success: boolean; reclaimed: boolean } | null> => {
    try {
      return await apiCall<{ success: boolean; reclaimed: boolean }>(
        `/servers/${serverId}/deployments/${deploymentId}/reclaim`,
        { method: 'POST' }
      );
    } catch (err) {
      console.error('Reclaim failed', err);
      return null;
    }
  };

  const scanSystemd = async (id: string): Promise<{ success: boolean; actionId: string } | null> => {
    setLoading(true);
    setError(null);
    try {
      const response = await apiCall<{ success: boolean; actionId: string }>(
        `/servers/${id}/scan-systemd`,
        { method: 'POST' }
      );
      return response;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Systemd scan failed';
      setError(message);
      return null;
    } finally {
      setLoading(false);
    }
  };

  const scanPm2 = async (id: string): Promise<{ success: boolean; data?: any } | null> => {
    setLoading(true);
    setError(null);
    try {
      const response = await apiCall<{ success: boolean; data: any }>(`/servers/${id}/scan-pm2`, {
        method: 'POST',
      });
      return response;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'PM2 scan failed';
      setError(message);
      return null;
    } finally {
      setLoading(false);
    }
  };

  const requestPasswordOtp = async (id: string): Promise<boolean> => {
    setLoading(true);
    setError(null);
    try {
      await apiCall(`/servers/${id}/request-password-otp`, {
        method: 'POST',
      });
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to request verification code';
      setError(message);
      return false;
    } finally {
      setLoading(false);
    }
  };

  /** Security MFA Methods */
  const verifyAccountPassword = async (password: string): Promise<boolean> => {
    setLoading(true);
    try {
      await apiCall('/auth/verify-password', {
        method: 'POST',
        body: JSON.stringify({ password }),
      });
      return true;
    } catch (err: any) {
      setError(err.message);
      return false;
    } finally {
      setLoading(false);
    }
  };

  const sendAccountOtp = async (): Promise<boolean> => {
    setLoading(true);
    try {
      await apiCall('/auth/send-otp', { method: 'POST' });
      return true;
    } catch (err: any) {
      setError(err.message);
      return false;
    } finally {
      setLoading(false);
    }
  };

  const verifyPasswordOtp = async (serverId: string, code: string): Promise<boolean> => {
    setLoading(true);
    try {
      await apiCall(`/servers/${serverId}/verify-password-otp`, {
        method: 'POST',
        body: JSON.stringify({ code }),
      });
      return true;
    } catch (err: any) {
      setError(err.message);
      return false;
    } finally {
      setLoading(false);
    }
  };

  const verifyAccountOtp = async (code: string): Promise<boolean> => {
    setLoading(true);
    try {
      await apiCall('/auth/verify-otp', {
        method: 'POST',
        body: JSON.stringify({ code }),
      });
      return true;
    } catch (err: any) {
      setError(err.message);
      return false;
    } finally {
      setLoading(false);
    }
  };

  const rotateAgentSecret = async (id: string): Promise<boolean> => {
    setLoading(true);
    try {
      await apiCall<{ message: string }>(`/servers/${id}/rotate-secret`, { method: 'POST' });
      return true;
    } catch (err: any) {
      setError(err.message);
      return false;
    } finally {
      setLoading(false);
    }
  };

  const changeVpsPassword = async (id: string, newPassword: string): Promise<boolean> => {
    setLoading(true);
    try {
      await apiCall(`/servers/${id}/change-password`, {
        method: 'POST',
        body: JSON.stringify({ newPassword }),
      });
      return true;
    } catch (err: any) {
      setError(err.message);
      return false;
    } finally {
      setLoading(false);
    }
  };

  return {
    getServers,
    getServer,
    createServer,
    updateServer,
    deleteServer,
    getMetrics,
    getMetricsBatch,
    testServerConnection,
    updateAgent,
    scanContainers,
    scanSystemd,
    adoptContainer,
    getActionStatus,
    runPreflight,
    startConversion,
    getConversionStatus,
    reclaimContainer,
    scanPm2,
    requestPasswordOtp,
    verifyPasswordOtp,
    verifyAccountPassword,
    sendAccountOtp,
    verifyAccountOtp,
    changeVpsPassword,
    rotateAgentSecret,
    loading,
    error,
  };
}
