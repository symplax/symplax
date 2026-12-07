'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import { identifyForAnalytics } from '@/lib/analytics';

/** Ties analytics to the signed-in person, and turns replays on and off by page. */
export function AnalyticsIdentity() {
  const { user } = useAuth();
  const pathname = usePathname();

  useEffect(() => {
    identifyForAnalytics(user ? { id: user.id, plan: user.plan, isAdmin: user.isAdmin } : null, pathname ?? '');
  }, [user, pathname]);

  return null;
}
