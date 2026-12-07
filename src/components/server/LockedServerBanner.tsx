'use client';

import { Lock } from 'lucide-react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';

export default function LockedServerBanner() {
  return (
    <div className="flex items-center justify-between gap-4 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3">
      <div className="flex items-center gap-3 min-w-0">
        <Lock className="h-4 w-4 shrink-0 text-destructive" />
        <p className="text-sm font-medium text-destructive">
          This server is locked. You're on the Free plan which allows 1 active server. Upgrade to Pro to unlock all servers.
        </p>
      </div>
      <Button asChild size="sm" variant="destructive" className="shrink-0 h-8 text-xs">
        <Link href="/dashboard/settings?tab=billing">Upgrade to Pro</Link>
      </Button>
    </div>
  );
}
