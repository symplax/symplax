'use client';

import { useState } from 'react';
import { apiCall } from '@/lib/api';
import type { Project, FileEntry } from '@/lib/api-types';

export function useProjects() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const getProjects = async (serverId: string): Promise<Project[]> => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiCall<{ success: boolean; projects: Project[] }>(
        `/projects/server/${serverId}`
      );
      return res.projects;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch projects');
      return [];
    } finally {
      setLoading(false);
    }
  };

  const getProject = async (projectId: string): Promise<Project | null> => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiCall<{ success: boolean; project: Project }>(`/projects/${projectId}`);
      return res.project;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch project');
      return null;
    } finally {
      setLoading(false);
    }
  };

  const createProject = async (data: {
    name: string;
    rootPath: string;
    serverId: string;
  }): Promise<Project | null> => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiCall<{ success: boolean; project: Project }>('/projects', {
        method: 'POST',
        body: JSON.stringify(data),
      });
      return res.project;
    } catch (err) {
      if ((err as any).error === 'PLAN_LIMIT_REACHED') throw err;
      setError(err instanceof Error ? err.message : 'Failed to create project');
      return null;
    } finally {
      setLoading(false);
    }
  };

  const deleteProject = async (projectId: string): Promise<boolean> => {
    setLoading(true);
    setError(null);
    try {
      await apiCall(`/projects/${projectId}`, { method: 'DELETE' });
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete project');
      return false;
    } finally {
      setLoading(false);
    }
  };

  const listDirectory = async (
    projectId: string,
    relativePath: string = ''
  ): Promise<FileEntry[] | null> => {
    setError(null);
    try {
      const queueRes = await apiCall<{ success: boolean; actionId: string }>(
        `/projects/${projectId}/list-directory`,
        { method: 'POST', body: JSON.stringify({ relativePath }) }
      );

      const result = await pollAction(queueRes.actionId, projectId);
      if (result?.entries) return result.entries;
      if (result?.message) {
        setError(result.message);
        return null;
      }
      return null;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to list directory');
      return null;
    }
  };

  const readFile = async (
    projectId: string,
    relativePath: string
  ): Promise<{ content: string; size: number } | null> => {
    setError(null);
    try {
      const queueRes = await apiCall<{ success: boolean; actionId: string }>(
        `/projects/${projectId}/read-file`,
        { method: 'POST', body: JSON.stringify({ relativePath }) }
      );

      const result = await pollAction(queueRes.actionId, projectId);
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

  return {
    loading,
    error,
    setError,
    getProjects,
    getProject,
    createProject,
    deleteProject,
    listDirectory,
    readFile,
  };
}

// Poll for agent action result

async function pollAction(
  actionId: string,
  projectId: string,
  maxMs = 60000,
  intervalMs = 2000
): Promise<Record<string, any> | null> {
  // Get serverId to poll
  const project = await apiCall<{ success: boolean; project: { serverId: string } }>(
    `/projects/${projectId}`
  );
  const serverId = project.project.serverId;

  const start = Date.now();

  while (Date.now() - start < maxMs) {
    await new Promise((r) => setTimeout(r, intervalMs));

    const statusRes = await apiCall<{
      success: boolean;
      action: { status: string; result?: any };
    }>(`/servers/${serverId}/actions/${actionId}`);

    const action = statusRes.action;
    if (action?.status === 'completed') {
      return action.result ?? {};
    }
    if (action?.status === 'failed') {
      return { message: action.result?.message || 'Action failed' };
    }
  }

  return { message: 'Timed out waiting for agent response' };
}
