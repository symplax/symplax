'use client';

import { useState } from 'react';
import { apiCall } from '@/lib/api';
import type { Deployment, DeploymentLog } from '@/lib/api-types';

export function useDeployments(teamId?: string | null) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const teamHeaders = teamId ? { headers: { 'x-team-id': teamId } } : {};

  const getDeployments = async (): Promise<Deployment[]> => {
    setLoading(true);
    setError(null);

    try {
      const response = await apiCall<{ deployments: Deployment[] }>('/deployments', teamHeaders);
      return response.deployments;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to fetch deployments';
      setError(message);
      return [];
    } finally {
      setLoading(false);
    }
  };

  const getDeployment = async (
    id: string
  ): Promise<{
    deployment: Deployment;
    logs: DeploymentLog[];
    history: any[];
    activeExecutionId?: string;
    failureInsight?: any;
    runtimeLogs?: any;
  } | null> => {
    if (!id) return null;
    setLoading(true);
    setError(null);

    try {
      const response = await apiCall<{
        deployment: Deployment;
        logs: DeploymentLog[];
        history: any[];
        activeExecutionId?: string;
        failureInsight?: any;
        runtimeLogs?: any;
      }>(`/deployments/${id}`);
      return response;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to fetch deployment';
      setError(message);
      return null;
    } finally {
      setLoading(false);
    }
  };

  const createDeployment = async (data: {
    name: string;
    gitUrl: string;
    branch?: string;
    serverId: string;
    domain?: string;
    rootPath?: string;
    port?: number;
    envVars?: Record<string, string>;
    releaseCommand?: string;
    framework?: string;
    /** A managed database to link: the server sets its variable with the address that works from this server. */
    databaseId?: string;
    /** No website: no domain, no port, healthy when it keeps running. */
    background?: boolean;
  }): Promise<{ deployment: Deployment | null; error?: string }> => {
    setLoading(true);
    setError(null);

    try {
      const response = await apiCall<{ deployment: Deployment }>('/deployments', {
        method: 'POST',
        body: JSON.stringify(data),
      });
      return { deployment: response.deployment };
    } catch (err) {
      if ((err as any).error === 'PLAN_LIMIT_REACHED') throw err;
      const message = err instanceof Error ? err.message : 'Failed to create deployment';
      setError(message);
      return { deployment: null, error: message };
    } finally {
      setLoading(false);
    }
  };

  /**
   * Deploy a prebuilt image the user named, rather than one built from a repo.
   *
   * Its own call rather than a flag on createDeployment, because the server
   * route is separate for the same reason: no repository, no build, no branch
   * and no webhook, so almost none of the fields above apply.
   *
   * `image` comes back resolved (a bare "nginx" answers as "nginx:latest"), so
   * the caller can tell the user what was actually pulled rather than letting
   * them find out later.
   */
  const createImageDeployment = async (data: {
    name: string;
    serverId: string;
    image: string;
    /** Omitted when the agent should read it off the image's EXPOSE. */
    port?: number;
    domain?: string;
    envVars?: Record<string, string>;
    healthCheckPath?: string;
    healthCheckStatus?: number;
    background?: boolean;
  }): Promise<{ deployment: Deployment | null; image?: string; taggedByDefault?: boolean; error?: string }> => {
    setLoading(true);
    setError(null);

    try {
      const response = await apiCall<{ deployment: Deployment; image: string; taggedByDefault: boolean }>(
        '/deployments/image',
        { method: 'POST', body: JSON.stringify(data) }
      );
      return {
        deployment: response.deployment,
        image: response.image,
        taggedByDefault: response.taggedByDefault,
      };
    } catch (err) {
      if ((err as any).error === 'PLAN_LIMIT_REACHED') throw err;
      const message = err instanceof Error ? err.message : 'Failed to create deployment';
      setError(message);
      return { deployment: null, error: message };
    } finally {
      setLoading(false);
    }
  };

  /**
   * What Symplax would make of a repo's compose file, without creating
   * anything.
   *
   * `unsupported` is a successful answer, not an error: the file was read and
   * understood, and Symplax cannot deploy that particular shape. It carries the
   * reason, which the step shows in place of the plan.
   */
  const previewCompose = async (data: { gitUrl: string; rootPath?: string }, signal?: AbortSignal) => {
    return apiCall<{
      path: string;
      plan: {
        app: { serviceName: string; build: boolean; image: string | null; port: number | null; env: Record<string, string> };
        databases: { serviceName: string; engine: string; image: string }[];
      } | null;
      unsupported?: string;
      /** Set when the file was found somewhere other than where we looked. */
      foundIn?: string;
      /** Detected language, so the preview shows the icon the app will get. */
      framework?: string | null;
    }>('/deployments/compose/preview', { method: 'POST', body: JSON.stringify(data), signal });
  };

  const createComposeDeployment = async (data: {
    name: string;
    gitUrl: string;
    branch?: string;
    serverId: string;
    rootPath?: string;
    domain?: string;
    envVars?: Record<string, string>;
  }): Promise<{ deployment: Deployment | null; error?: string }> => {
    setLoading(true);
    setError(null);
    try {
      const response = await apiCall<{ deployment: Deployment }>('/deployments/compose', {
        method: 'POST',
        body: JSON.stringify(data),
      });
      return { deployment: response.deployment };
    } catch (err) {
      if ((err as any).error === 'PLAN_LIMIT_REACHED') throw err;
      const message = err instanceof Error ? err.message : 'Failed to create deployment';
      setError(message);
      return { deployment: null, error: message };
    } finally {
      setLoading(false);
    }
  };

  /**
   * The managed databases linked to this app, or null if we could not find out.
   *
   * Null rather than an empty array, because they mean opposite things to the
   * person about to delete the app. This used to swallow every failure as "no
   * databases", so a request that 404'd, timed out or hit an older server
   * looked exactly like an app that genuinely has none, and the checkbox
   * offering to remove them simply did not appear. That is how a database
   * outlives the only thing that ever used it.
   */
  const getLinkedDatabases = async (id: string) => {
    try {
      const r = await apiCall<{ databases: { id: string; name: string; engine: string }[] }>(
        `/deployments/${id}/linked-databases`
      );
      return r.databases ?? [];
    } catch {
      return null;
    }
  };

  const deleteDeployment = async (id: string, deleteDatabases = false): Promise<boolean> => {
    setLoading(true);
    setError(null);

    try {
      await apiCall(`/deployments/${id}${deleteDatabases ? '?deleteDatabases=true' : ''}`, {
        method: 'DELETE',
      });
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to delete deployment';
      setError(message);
      return false;
    } finally {
      setLoading(false);
    }
  };

  const updateDeployment = async (
    id: string,
    data: {
      publicPort?: number;
      domain?: string;
      rootPath?: string;
      port?: number;
      envVars?: Record<string, string>;
    }
  ): Promise<Deployment | null> => {
    setLoading(true);
    setError(null);

    try {
      const response = await apiCall<{ deployment: Deployment }>(`/deployments/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(data),
      });
      return response.deployment;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to update deployment';
      setError(message);
      return null;
    } finally {
      setLoading(false);
    }
  };

  /**
   * Plan limits rethrow rather than resolving to an error string, matching
   * createDeployment. Swallowing them here meant hitting the daily deploy cap
   * surfaced as a toast reading "PLAN_LIMIT_REACHED", which is the internal
   * code rather than anything a person can act on, and the upgrade prompt that
   * exists for exactly this never opened.
   */
  const redeployDeployment = async (
    id: string
  ): Promise<{ success: boolean; executionId?: string; error?: string }> => {
    setLoading(true);
    setError(null);

    try {
      const response = await apiCall<{ message: string; executionId?: string }>(
        `/deployments/${id}/redeploy`,
        {
          method: 'POST',
        }
      );
      return { success: true, executionId: response.executionId };
    } catch (err) {
      if ((err as any).error === 'PLAN_LIMIT_REACHED') throw err;
      const message = err instanceof Error ? err.message : 'Failed to redeploy';
      setError(message);
      return { success: false, error: message };
    } finally {
      setLoading(false);
    }
  };

  const rollbackDeployment = async (
    id: string,
    historyId?: string
  ): Promise<{
    success: boolean;
    targetImageUri?: string;
    executionId?: string;
    error?: string;
  }> => {
    setLoading(true);
    setError(null);

    try {
      const response = await apiCall<{
        message: string;
        targetImageUri: string;
        executionId?: string;
      }>(`/deployments/${id}/rollback`, {
        method: 'POST',
        ...(historyId ? { body: JSON.stringify({ historyId }) } : {}),
      });
      return {
        success: true,
        targetImageUri: response.targetImageUri,
        executionId: response.executionId,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to rollback';
      setError(message);
      return { success: false, error: message };
    } finally {
      setLoading(false);
    }
  };

  const restartDeployment = async (id: string): Promise<{ success: boolean; actionId?: string; error?: string }> => {
    setLoading(true);
    setError(null);
    try {
      const response = await apiCall<{ success: boolean; actionId: string }>(`/deployments/${id}/restart`, {
        method: 'POST',
      });
      return { success: true, actionId: response.actionId };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to restart deployment';
      setError(message);
      return { success: false, error: message };
    } finally {
      setLoading(false);
    }
  };

  return {
    getDeployments,
    getDeployment,
    createDeployment,
    createImageDeployment,
    previewCompose,
    createComposeDeployment,
    updateDeployment,
    deleteDeployment,
    getLinkedDatabases,
    redeployDeployment,
    rollbackDeployment,
    restartDeployment,
    loading,
    error,
  };
}
