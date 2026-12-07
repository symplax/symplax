'use client';

import { useState } from 'react';
import { apiCall } from '@/lib/api';
import type { Notification } from '@/lib/api-types';

export interface NotificationPage {
  notifications: Notification[];
  pagination: { page: number; limit: number; total: number; hasMore: boolean };
}

export function useNotifications() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const getNotifications = async (page = 1, limit = 20): Promise<NotificationPage | null> => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiCall<NotificationPage>(`/notifications?page=${page}&limit=${limit}`);
      return res;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to fetch notifications');
      return null;
    } finally {
      setLoading(false);
    }
  };

  const markAsRead = async (id: string): Promise<boolean> => {
    try {
      await apiCall(`/notifications/${id}/read`, { method: 'PATCH' });
      return true;
    } catch {
      return false;
    }
  };

  const markAllAsRead = async (): Promise<boolean> => {
    try {
      await apiCall('/notifications/read-all', { method: 'POST' });
      return true;
    } catch {
      return false;
    }
  };

  const deleteNotification = async (id: string): Promise<boolean> => {
    try {
      await apiCall(`/notifications/${id}`, { method: 'DELETE' });
      return true;
    } catch {
      return false;
    }
  };

  return { getNotifications, markAsRead, markAllAsRead, deleteNotification, loading, error };
}
