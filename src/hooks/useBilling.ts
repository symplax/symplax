import { useState, useEffect, useCallback } from 'react';
import { apiCall } from '@/lib/api';
import { BillingUsage } from '@/lib/api-types';

/** What this account is using and may use. */
export function useBilling() {
  const [usage, setUsage] = useState<BillingUsage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchUsage = useCallback(async () => {
    try {
      setLoading(true);
      const data = await apiCall<BillingUsage>('/billing/usage');
      setUsage(data);
    } catch (err: any) {
      setError(err.message || 'Failed to fetch usage');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchUsage();
  }, [fetchUsage]);

  return { usage, loading, error, fetchUsage };
}
