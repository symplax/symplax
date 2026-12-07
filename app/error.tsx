'use client';

import { useEffect } from 'react';
import * as Sentry from '@sentry/nextjs';
import Link from 'next/link';
import { Buddy } from '@/components/mascot';

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-6 bg-background px-4 text-center">
      <Buddy pose="error" size={200} />
      <div className="space-y-2">
        <h1 className="text-xl font-semibold text-foreground">This page stopped working</h1>
        <p className="mx-auto max-w-sm text-sm text-muted-foreground">
          Your servers and apps are not affected. Try again, and if it keeps happening, email support@symplax.com.
        </p>
      </div>
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={reset}
          className="inline-flex items-center rounded-lg bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground shadow-sm transition-opacity hover:opacity-90"
        >
          Try again
        </button>
        <Link href="/dashboard" className="text-sm font-medium text-muted-foreground hover:text-foreground">
          Back to Dashboard
        </Link>
      </div>
    </div>
  );
}
