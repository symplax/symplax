'use client';

import { useState } from 'react';
import { showToast } from '@/lib/toast-utils';
import { apiCall, setToken, clearToken, ApiErrorWithDetails } from '@/lib/api';
import type { User, AuthResponse } from '@/lib/api-types';
import { browserTimezone } from '@/context/CurrencyContext';

interface ValidationError {
  message: string;
  path: string[];
}

function extractErrorMessage(details: unknown): string {
  if (Array.isArray(details) && details.length > 0) {
    const error = details[0] as ValidationError;
    return error.message || 'Validation error';
  }
  return 'An error occurred';
}

export function useAuth() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const register = async (
    email: string,
    password: string,
    name: string
  ): Promise<AuthResponse | null> => {
    setLoading(true);
    setError(null);

    try {
      const data = await apiCall<AuthResponse>('/auth/register', {
        method: 'POST',
        // The clock goes with the signup so the new account starts on the
        // better currency signal. The server falls back to an IP lookup without
        // it, and an IP cannot see through Starlink, which registers every
        // terminal to a US entity however far from America the dish is.
        body: JSON.stringify({ email, password, name, timezone: browserTimezone() }),
      });

      setToken(data.token);
      return data;
    } catch (err) {
      let message = 'Registration failed';
      if (err instanceof ApiErrorWithDetails) {
        message = err.details ? extractErrorMessage(err.details) : err.message;
      } else if (err instanceof Error) {
        message = err.message;
      }
      setError(message);
      showToast.error('Auth Error', message);
      return null;
    } finally {
      setLoading(false);
    }
  };

  const login = async (email: string, password: string): Promise<AuthResponse | null> => {
    setLoading(true);
    setError(null);

    try {
      const data = await apiCall<AuthResponse>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });

      setToken(data.token);
      return data;
    } catch (err) {
      let message = 'Login failed';
      if (err instanceof ApiErrorWithDetails) {
        message = err.details ? extractErrorMessage(err.details) : err.message;
      } else if (err instanceof Error) {
        message = err.message;
      }
      setError(message);
      showToast.error('Auth Error', message);
      return null;
    } finally {
      setLoading(false);
    }
  };

  const logout = () => {
    clearToken();
  };

  const getCurrentUser = async (): Promise<User | null> => {
    setLoading(true);
    setError(null);

    try {
      const response = await apiCall<{ user: User }>('/auth/me');
      return response.user;
    } catch (err) {
      let message = 'Failed to fetch user';
      if (err instanceof ApiErrorWithDetails) {
        message = err.details ? extractErrorMessage(err.details) : err.message;
      } else if (err instanceof Error) {
        message = err.message;
      }
      setError(message);
      return null;
    } finally {
      setLoading(false);
    }
  };

  return {
    register,
    login,
    logout,
    getCurrentUser,
    loading,
    error,
  };
}
