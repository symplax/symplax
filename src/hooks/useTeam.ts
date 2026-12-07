'use client';

import { useState } from 'react';
import { apiCall } from '@/lib/api';

/** What a team still owns, as the server reports it when a delete is refused. */
export interface TeamBlockers {
  servers: { id: string; name: string }[];
  apps: { id: string; name: string; server: string }[];
  databases: { id: string; name: string; engine: string; server: string }[];
  counts: { servers: number; apps: number; databases: number };
}

export interface TeamMember {
  id: string;
  role: 'ADMIN' | 'DEVELOPER' | 'VIEWER';
  joinedAt: string;
  user: { id: string; name: string; email: string; avatar?: string };
}

export interface TeamInvite {
  id: string;
  email: string;
  role: 'ADMIN' | 'DEVELOPER' | 'VIEWER';
  createdAt: string;
  expiresAt: string;
  /** The link to send them. Only the owner and admins get it. */
  link?: string;
}

export interface Team {
  id: string;
  name: string;
  slug: string;
  ownerId: string;
  createdAt: string;
  role?: string;
  _count?: { members: number };
  owner?: { id: string; name: string; email: string; avatar?: string };
  members?: TeamMember[];
  invites?: TeamInvite[];
}

export function useTeam() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const getMyTeams = async (): Promise<Team[]> => {
    setLoading(true); setError(null);
    try {
      const res = await apiCall<{ teams: Team[] }>('/teams/me');
      return res.teams;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch teams');
      return [];
    } finally { setLoading(false); }
  };

  const getTeam = async (id: string): Promise<Team | null> => {
    setLoading(true); setError(null);
    try {
      const res = await apiCall<{ team: Team }>(`/teams/${id}`);
      return res.team;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch team');
      return null;
    } finally { setLoading(false); }
  };

  const createTeam = async (name: string): Promise<Team | null> => {
    setLoading(true); setError(null);
    try {
      const res = await apiCall<{ team: Team }>('/teams', {
        method: 'POST',
        body: JSON.stringify({ name }),
      });
      return res.team;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create team');
      return null;
    } finally { setLoading(false); }
  };

  const inviteMember = async (
    teamId: string,
    email: string,
    role: 'ADMIN' | 'DEVELOPER' | 'VIEWER'
  ): Promise<false | { inviteUrl?: string; emailSent?: boolean }> => {
    setLoading(true); setError(null);
    try {
      // emailSent is false when this install has no mail set up: the link has to be passed on by hand.
      const res = await apiCall<{ inviteUrl?: string; emailSent?: boolean }>(`/teams/${teamId}/invite`, {
        method: 'POST',
        body: JSON.stringify({ email, role }),
      });
      return { inviteUrl: res?.inviteUrl, emailSent: res?.emailSent };
    } catch (err) {
      if ((err as any).error === 'PLAN_LIMIT_REACHED') throw err;
      setError(err instanceof Error ? err.message : 'Failed to send invite');
      return false;
    } finally { setLoading(false); }
  };

  const acceptInvite = async (token: string): Promise<{ teamId: string; teamName: string } | null> => {
    setLoading(true); setError(null);
    try {
      const res = await apiCall<{ success: boolean; teamId: string; teamName: string }>(
        `/teams/invite/${token}/accept`,
        { method: 'POST' }
      );
      return { teamId: res.teamId, teamName: res.teamName };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to accept invite';
      setError(message);
      throw new Error(message);
    } finally { setLoading(false); }
  };

  const getInvitePreview = async (token: string) => {
    setLoading(true); setError(null);
    try {
      const res = await apiCall<{ invite: any }>(`/teams/invite/${token}`);
      return res.invite;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invite not found or expired');
      return null;
    } finally { setLoading(false); }
  };

  const updateMemberRole = async (
    teamId: string,
    memberId: string,
    role: 'ADMIN' | 'DEVELOPER' | 'VIEWER'
  ): Promise<boolean> => {
    setLoading(true); setError(null);
    try {
      await apiCall(`/teams/${teamId}/members/${memberId}`, {
        method: 'PATCH',
        body: JSON.stringify({ role }),
      });
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update role');
      return false;
    } finally { setLoading(false); }
  };

  const removeMember = async (teamId: string, memberId: string): Promise<boolean> => {
    setLoading(true); setError(null);
    try {
      await apiCall(`/teams/${teamId}/members/${memberId}`, { method: 'DELETE' });
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove member');
      return false;
    } finally { setLoading(false); }
  };

  const revokeInvite = async (teamId: string, inviteId: string): Promise<boolean> => {
    setLoading(true); setError(null);
    try {
      await apiCall(`/teams/${teamId}/invites/${inviteId}`, { method: 'DELETE' });
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke invite');
      return false;
    } finally { setLoading(false); }
  };

  /**
   * `blockers` is set when the team cannot be deleted because it still owns servers,
   * apps or databases, so the caller can say which, instead of a generic failure.
   */
  const deleteTeam = async (teamId: string): Promise<{ ok: boolean; blockers?: TeamBlockers }> => {
    setLoading(true); setError(null);
    try {
      await apiCall(`/teams/${teamId}`, { method: 'DELETE' });
      return { ok: true };
    } catch (err: any) {
      if (err?.status === 409 && err?.code === 'TEAM_HAS_RESOURCES' && err?.responseData?.resources) {
        return { ok: false, blockers: err.responseData.resources as TeamBlockers };
      }
      setError(err instanceof Error ? err.message : 'Failed to delete team');
      return { ok: false };
    } finally { setLoading(false); }
  };

  return {
    loading, error,
    getMyTeams, getTeam, createTeam,
    inviteMember, acceptInvite, getInvitePreview,
    updateMemberRole, removeMember, revokeInvite, deleteTeam,
  };
}
