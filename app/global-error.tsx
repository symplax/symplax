'use client';

import { useEffect } from 'react';
import * as Sentry from '@sentry/nextjs';

/** Replaces the root layout when that fails, so it has no styles or providers to lean on. */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <html lang="en">
      <body style={{ margin: 0, minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#0a0a0a', color: '#fafafa', fontFamily: 'system-ui, sans-serif', textAlign: 'center', padding: 16 }}>
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 600, margin: '0 0 8px' }}>Symplax stopped working</h1>
          <p style={{ fontSize: 14, color: '#a1a1aa', margin: '0 0 20px' }}>
            Your servers and apps are not affected. Try again, and if it keeps happening, email support@symplax.com.
          </p>
          <button type="button" onClick={reset} style={{ padding: '10px 20px', borderRadius: 8, border: 0, background: '#fafafa', color: '#0a0a0a', fontSize: 14, fontWeight: 500, cursor: 'pointer' }}>
            Try again
          </button>
        </div>
      </body>
    </html>
  );
}
