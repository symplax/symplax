'use client';

import { createContext, useContext, useState, useEffect, useCallback, useRef, ReactNode } from 'react';
import { useTeam } from '@/hooks/useTeam';
import type { Team } from '@/hooks/useTeam';

export type WorkspaceRole = 'OWNER' | 'ADMIN' | 'DEVELOPER' | 'VIEWER' | null;

interface WorkspaceContextValue {
  teams: Team[];
  activeTeamId: string | null;
  activeTeam: Team | null;
  myRole: WorkspaceRole;
  setActiveTeamId: (id: string | null) => void;
  loadTeams: () => Promise<void>;
  /** The user lost a team (removed, or it was deleted): leave it if it is the open workspace. */
  forgetTeam: (teamId: string) => void;
  // Role helpers
  canManageServers: boolean;  // OWNER | ADMIN
  canDeploy: boolean;         // OWNER | ADMIN | DEVELOPER
  isReadOnly: boolean;        // VIEWER or personal workspace doesn't restrict
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

function storageKey(userId: string) {
  return `symplax_workspace_${userId}`;
}

export function WorkspaceProvider({ userId, children }: { userId: string; children: ReactNode }) {
  const { getMyTeams } = useTeam();
  const [teams, setTeams] = useState<Team[]>([]);
  const teamsLoaded = useRef(false);

  // Read persisted workspace on mount - will be validated once teams load
  const [activeTeamId, setActiveTeamIdState] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    return localStorage.getItem(storageKey(userId)) ?? null;
  });

  const setActiveTeamId = useCallback((id: string | null) => {
    setActiveTeamIdState(id);
    if (id === null) {
      localStorage.removeItem(storageKey(userId));
    } else {
      localStorage.setItem(storageKey(userId), id);
    }
  }, [userId]);

  // Reads the current workspace, not one captured when a socket handler was set
  // up: the handlers in the layout are registered once, and compared against the
  // workspace open at that moment they missed a switch made afterwards.
  const forgetTeam = useCallback((teamId: string) => {
    setActiveTeamIdState((current) => {
      if (current !== teamId) return current;
      localStorage.removeItem(storageKey(userId));
      return null;
    });
  }, [userId]);

  const loadTeams = useCallback(async () => {
    const list = await getMyTeams();
    setTeams(list);

    // Validate the stored teamId against the actual team list.
    // If the team no longer exists (removed, deleted), fall back to personal.
    if (!teamsLoaded.current) {
      teamsLoaded.current = true;
      const stored = localStorage.getItem(storageKey(userId));
      if (stored && !list.find((t) => t.id === stored)) {
        setActiveTeamId(null);
      }
    }
  }, [userId, setActiveTeamId]);

  useEffect(() => { loadTeams(); }, [userId]);

  const activeTeam = activeTeamId ? teams.find(t => t.id === activeTeamId) ?? null : null;

  // Derive role: personal workspace = no team = full access.
  // /teams/me returns `role` as a top-level field on the team object.
  const myRole: WorkspaceRole = (() => {
    if (!activeTeam) return null;
    if (activeTeam.ownerId === userId) return 'OWNER';
    return ((activeTeam as any).role as WorkspaceRole) ?? 'VIEWER';
  })();

  const RANK: Record<string, number> = { VIEWER: 1, DEVELOPER: 2, ADMIN: 3, OWNER: 4 };
  const rank = myRole ? (RANK[myRole] ?? 0) : 4;

  const canManageServers = rank >= RANK.ADMIN;
  const canDeploy        = rank >= RANK.DEVELOPER;
  const isReadOnly       = rank < RANK.DEVELOPER;

  return (
    <WorkspaceContext.Provider value={{
      teams, activeTeamId, activeTeam, myRole,
      setActiveTeamId, loadTeams, forgetTeam,
      canManageServers, canDeploy, isReadOnly,
    }}>
      {children}
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace() {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error('useWorkspace must be used inside WorkspaceProvider');
  return ctx;
}
