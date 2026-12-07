'use client';

import { createContext, useContext, useState, ReactNode, useEffect } from 'react';
import { useAuth as useApiAuth } from '@/hooks/useAuth';
import { clearToken, getToken, apiCall, ApiErrorWithDetails } from '@/lib/api';
import type { User } from '@/lib/api-types';

interface AuthContextType {
  isAuthenticated: boolean;
  user: User | null;
  loading: boolean;
  error: string | null;
  login: (email: string, password: string) => Promise<User | null>;
  signup: (email: string, password: string, name: string) => Promise<boolean>;
  logout: () => void;
  updateUser: (partial: Partial<User>) => void;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | null>(null);

const USER_CACHE_KEY = 'symplax_user_cache';

function getCachedUser(): User | null {
  if (typeof window === 'undefined') return null;
  try {
    const cached = localStorage.getItem(USER_CACHE_KEY);
    return cached ? (JSON.parse(cached) as User) : null;
  } catch {
    return null;
  }
}

function setCachedUser(user: User | null) {
  if (typeof window === 'undefined') return;
  if (user) {
    localStorage.setItem(USER_CACHE_KEY, JSON.stringify(user));
  } else {
    localStorage.removeItem(USER_CACHE_KEY);
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  // Always start null/true so server and client render the same initial tree (no hydration mismatch).
  // Cache is applied synchronously inside the useEffect before the API call fires.
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const {
    login: apiLogin,
    register: apiRegister,
    logout: apiLogout,
  } = useApiAuth();

  useEffect(() => {
    const initAuth = async () => {
      // /verify manages its own verification state directly (it doesn't use
      // this context at all) - running our independent /auth/me fetch here
      // races against its verify-email call. If ours resolves after /verify
      // clears the cache on success, we'd silently re-write a stale
      // emailVerified:false snapshot, which then wrongly redirects the next
      // full page load (e.g. "Go to dashboard") to /check-email. Skip
      // entirely and let /verify own its page.
      if (window.location.pathname.startsWith('/verify')) {
        setLoading(false);
        return;
      }
      const token = getToken();
      if (!token) {
        setCachedUser(null);
        setUser(null);
        setLoading(false);
        return;
      }
      // Apply cache immediately so the dashboard renders without waiting for the API
      const cached = getCachedUser();
      if (cached) {
        // Don't flash the dashboard for unverified users - redirect before rendering
        if (
          cached.emailVerified === false &&
          !window.location.pathname.startsWith('/check-email') &&
          !window.location.pathname.startsWith('/verify')
        ) {
          window.location.replace(`/check-email?email=${encodeURIComponent(cached.email)}`);
          return;
        }
        // Even when already sitting on /check-email or /verify (to avoid a
        // redirect loop above), never authenticate an unverified account -
        // that would let e.g. clicking "Back to login" carry a stale
        // isAuthenticated=true into the login page's own redirect.
        if (cached.emailVerified !== false) {
          setUser(cached);
        }
        setLoading(false);
      }
      try {
        const response = await apiCall<{ user: User }>('/auth/me');
        setCachedUser(response.user);
        if (response.user.mustChangePassword && !window.location.pathname.startsWith('/change-password')) {
          setUser(response.user);
          window.location.replace('/change-password');
          return;
        } else if (
          response.user.emailVerified === false &&
          !window.location.pathname.startsWith('/check-email') &&
          !window.location.pathname.startsWith('/verify')
        ) {
          // Don't setUser - keeps isAuthenticated false so login page won't redirect to dashboard
          window.location.replace(`/check-email?email=${encodeURIComponent(response.user.email)}`);
          return;
        }
        if (response.user.emailVerified !== false) {
          setUser(response.user);
        }
      } catch (err) {
        const is401 =
          err instanceof ApiErrorWithDetails &&
          (err.message.toLowerCase().includes('unauthorized') ||
            err.message.toLowerCase().includes('invalid token') ||
            err.message.toLowerCase().includes('expired'));
        if (is401) {
          // Token is definitively rejected by the server - clear auth state.
          // Only redirect to /login when on a protected route; public pages
          // (landing, docs, pricing…) should stay where they are and just
          // silently become unauthenticated.
          clearToken();
          setCachedUser(null);
          setUser(null);
          const protectedPaths = ['/dashboard', '/admin', '/onboarding', '/invite', '/change-password'];
          const onProtected = protectedPaths.some((p) => window.location.pathname.startsWith(p));
          if (onProtected) {
            window.location.replace('/login');
          }
          return;
        }
        // Network error / server down - keep cached user, stay on page
      }
      setLoading(false);
    };

    initAuth();
  }, []);

  const login = async (email: string, password: string): Promise<User | null> => {
    setLoading(true);
    setError(null);

    const response = await apiLogin(email, password);
    if (response) {
      setCachedUser(response.user);
      setLoading(false);
      if (response.user.emailVerified === false) {
        window.location.replace(`/check-email?email=${encodeURIComponent(response.user.email)}`);
        return response.user;
      }
      setUser(response.user);
      if (response.user.mustChangePassword) {
        window.location.replace('/change-password');
      }
      return response.user;
    } else {
      setError('Login failed');
      setLoading(false);
      return null;
    }
  };

  const signup = async (email: string, password: string, name: string): Promise<boolean> => {
    setLoading(true);
    setError(null);

    const response = await apiRegister(email, password, name);
    if (response) {
      setCachedUser(response.user);
      setLoading(false);
      if (response.user.emailVerified === false) {
        // Don't set user into context - that would trigger dashboard routing before redirect
        window.location.replace(`/check-email?email=${encodeURIComponent(response.user.email)}`);
      } else {
        setUser(response.user);
      }
      return true;
    } else {
      setError('Registration failed');
      setLoading(false);
      return false;
    }
  };

  const logout = () => {
    // Buddy's chats can hold tool output (logs, variables), so they go when the
    // person logs out. Only then: an expired session is the same person coming
    // back, and clearing on every rejected token wiped their history.
    try { for (const k of Object.keys(localStorage)) if (k.startsWith('symplax:agent:chats:')) localStorage.removeItem(k); } catch { /* storage blocked */ }
    apiLogout();
    setCachedUser(null);
    setUser(null);
    window.location.replace('/login');
  };

  /** Update local user state and cache */
  const updateUser = (partial: Partial<User>) => {
    setUser((prev) => {
      const next = prev ? { ...prev, ...partial } : prev;
      setCachedUser(next);
      return next;
    });
  };

  // Re-fetches the full user record from the server - needed for fields that
  // change as a side effect of an action elsewhere (e.g. effectivePlan
  // flipping to PRO/TEAM right after a VPS purchase/test), where the caller
  // doesn't have the new value on hand to hand to updateUser directly.
  const refreshUser = async () => {
    try {
      const response = await apiCall<{ user: User }>('/auth/me');
      setCachedUser(response.user);
      setUser(response.user);
    } catch {
      // Best-effort - whatever triggered this already succeeded on its own
    }
  };

  return (
    <AuthContext.Provider
      value={{
        isAuthenticated: !!user,
        user,
        loading,
        error,
        login,
        signup,
        logout,
        updateUser,
        refreshUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
