'use client';

import { useEffect, useState, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import Image from 'next/image';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { apiCall } from '@/lib/api';

type State = 'loading' | 'success' | 'expired' | 'not_found' | 'error';

const STATE_CONFIG: Record<State, { buddy: string | null; title: string; body: string }> = {
  loading: {
    buddy: null,
    title: 'Verifying your email…',
    body: 'Hang on a second.',
  },
  success: {
    buddy: '/buddy/email-verified.webp',
    title: 'Email verified!',
    body: 'Your account is now active. You can log in to Symplax.',
  },
  expired: {
    buddy: '/buddy/thinking.webp',
    title: 'Link expired',
    body: 'Verification links expire after 24 hours. Request a new one from the login page.',
  },
  not_found: {
    buddy: '/buddy/thinking.webp',
    title: 'Invalid link',
    body: 'This verification link is invalid or has already been used.',
  },
  error: {
    buddy: '/buddy/thinking.webp',
    title: 'Something went wrong',
    body: "We couldn't verify your email. Please try again or contact support.",
  },
};

function VerifyContent() {
  const searchParams = useSearchParams();
  const token = searchParams.get('token') ?? '';
  const [state, setState] = useState<State>('loading');

  useEffect(() => {
    if (!token) { setState('not_found'); return; }
    apiCall(`/auth/verify-email?token=${encodeURIComponent(token)}`)
      .then(() => {
        // Clear stale cache so initAuth re-fetches /me with emailVerified:true
        localStorage.removeItem('symplax_user_cache');
        setState('success');
      })
      .catch((err: any) => {
        const code = err?.error ?? err?.message ?? '';
        if (code === 'expired') setState('expired');
        else if (code === 'not_found') setState('not_found');
        else setState('error');
      });
  }, [token]);

  const { buddy, title, body } = STATE_CONFIG[state];

  return (
    <div className="min-h-screen w-full overflow-x-hidden bg-background flex flex-col items-center justify-center px-4 py-12">
      <div className="w-full max-w-sm rounded-2xl border border-border bg-card shadow-sm overflow-hidden">
        {/* Buddy banner */}
        <div className="flex items-center justify-center bg-muted/40 h-40 overflow-hidden">
          {buddy ? (
            <Image
              src={buddy}
              alt="Buddy"
              width={140}
              height={140}
              className="object-contain drop-shadow-md mt-6"
              priority
            />
          ) : (
            <Loader2 className="h-10 w-10 text-primary animate-spin" />
          )}
        </div>

        {/* Content */}
        <div className="px-6 py-6 space-y-5">
          <div>
            <h1 className="text-xl font-bold text-foreground leading-tight">{title}</h1>
            <p className="text-sm text-muted-foreground mt-2 leading-relaxed">{body}</p>
          </div>

          {state === 'success' && (
            // Full navigation, not a client-side Link - AuthProvider is
            // mounted once at the root and won't re-fetch /auth/me on a
            // client nav, so it'd still see the pre-verification cache.
            <Button className="w-full h-10" onClick={() => { window.location.href = '/dashboard'; }}>
              Go to dashboard
            </Button>
          )}

          {(state === 'expired' || state === 'not_found') && (
            <Button asChild variant="outline" className="w-full h-10">
              <Link href="/login">Back to login</Link>
            </Button>
          )}

          {state === 'error' && (
            <Button onClick={() => window.location.reload()} variant="outline" className="w-full h-10">
              Try again
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

export default function VerifyPage() {
  return (
    <Suspense>
      <VerifyContent />
    </Suspense>
  );
}
