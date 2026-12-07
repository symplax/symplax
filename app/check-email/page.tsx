'use client';

import { useState, useEffect, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import Image from 'next/image';
import { ArrowLeft, CheckCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { apiCall } from '@/lib/api';

function CheckEmailContent() {
  const searchParams = useSearchParams();
  const email = searchParams.get('email') ?? '';

  const [cooldown, setCooldown] = useState(0);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  const resend = async () => {
    setSending(true);
    setError('');
    setSent(false);
    try {
      await apiCall('/auth/resend-verification', { method: 'POST' });
      setSent(true);
      setCooldown(60);
    } catch (err: any) {
      setError(err?.message ?? 'Failed to resend. Please try again.');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="min-h-screen w-full overflow-x-hidden bg-background flex flex-col items-center justify-center px-4 py-12">
      {/* Back link */}
      <div className="w-full max-w-sm mb-4">
        <Link
          href="/login"
          className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to login
        </Link>
      </div>

      <div className="w-full max-w-sm rounded-2xl border border-border bg-card shadow-sm overflow-hidden">
        {/* Buddy banner */}
        <div className="flex items-center justify-center bg-muted/40 h-40 overflow-hidden">
          <Image
            src="/buddy/email-verify.webp"
            alt="Buddy holding an envelope"
            width={140}
            height={140}
            className="object-contain object-bottom drop-shadow-md"
            priority
          />
        </div>

        {/* Content */}
        <div className="px-6 py-6 space-y-5">
          {/* Heading */}
          <div>
            <h1 className="text-xl font-bold text-foreground leading-tight">Check your inbox</h1>
            <p className="text-xs text-muted-foreground mt-0.5">Verification email sent</p>
          </div>

          <p className="text-sm text-muted-foreground leading-relaxed">
            We sent a link to{' '}
            {email ? (
              <span className="font-semibold text-foreground break-all">{email}</span>
            ) : (
              'your email address'
            )}
            . Click it to activate your account.
          </p>

          {/* Steps */}
          <div className="rounded-xl bg-muted/50 border border-border/60 px-4 py-4 space-y-3">
            {[
              'Open the email from Symplax',
              'Click "Verify my email"',
              "You're in. Start building",
            ].map((step, i) => (
              <div key={i} className="flex items-start gap-3">
                <div className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary text-xs font-bold">
                  {i + 1}
                </div>
                <span className="text-sm text-foreground">{step}</span>
              </div>
            ))}
          </div>

          {/* Success */}
          {sent && (
            <div className="flex items-center gap-2 rounded-lg border border-green-500/30 bg-green-500/10 px-4 py-3 text-sm text-green-700 dark:text-green-400">
              <CheckCircle className="h-4 w-4 shrink-0" />
              Email resent. Check your inbox (and spam folder).
            </div>
          )}

          {/* Error */}
          {error && (
            <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
              {error}
            </div>
          )}

          {/* Resend */}
          <div className="space-y-2">
            <Button
              onClick={resend}
              disabled={sending || cooldown > 0}
              variant="outline"
              className="w-full h-10"
            >
              {cooldown > 0 ? `Resend in ${cooldown}s` : sending ? 'Sending…' : 'Resend verification email'}
            </Button>
            <p className="text-xs text-muted-foreground text-center">
              Didn&apos;t get it? Check your spam folder first, then resend.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function CheckEmailPage() {
  return (
    <Suspense>
      <CheckEmailContent />
    </Suspense>
  );
}
