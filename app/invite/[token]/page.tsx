'use client';

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useTeam } from '@/hooks/useTeam';
import { useAuth } from '@/context/AuthContext';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Icon } from '@iconify/react';
import { CheckCircle, XCircle, Loader2 } from 'lucide-react';
import Link from 'next/link';

const ROLE_LABELS: Record<string, string> = { ADMIN: 'Admin', DEVELOPER: 'Developer', VIEWER: 'Viewer' };
const ROLE_DESCRIPTIONS: Record<string, string> = {
  ADMIN:     'Can manage servers, invite members, and deploy apps.',
  DEVELOPER: 'Can deploy apps, view logs, and run backups.',
  VIEWER:    'Read-only access to dashboards and logs.',
};
const ROLE_ICONS: Record<string, string> = {
  ADMIN:     'tabler:shield-bolt',
  DEVELOPER: 'tabler:code',
  VIEWER:    'tabler:eye',
};

export default function InviteAcceptPage() {
  const { token } = useParams<{ token: string }>();
  const router = useRouter();
  const { isAuthenticated, loading: authLoading } = useAuth();
  const { getInvitePreview, acceptInvite, loading } = useTeam();

  const [invite, setInvite] = useState<any>(null);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [accepting, setAccepting] = useState(false);
  const [acceptError, setAcceptError] = useState<string | null>(null);

  useEffect(() => {
    if (authLoading) return;
    if (typeof window !== 'undefined') {
      sessionStorage.setItem('pendingInviteToken', token);
    }
    loadPreview();
  }, [token, authLoading]);

  const loadPreview = async () => {
    const data = await getInvitePreview(token);
    if (data) {
      setInvite(data);
    } else {
      setFetchError('This invite link is invalid or has expired.');
    }
  };

  const handleAccept = async () => {
    if (!isAuthenticated) {
      router.push(`/login?redirect=/invite/${token}`);
      return;
    }
    setAccepting(true);
    setAcceptError(null);
    try {
      await acceptInvite(token);
      setAccepted(true);
      sessionStorage.removeItem('pendingInviteToken');
      setTimeout(() => router.push('/dashboard'), 2000);
    } catch (err) {
      setAcceptError(err instanceof Error ? err.message : 'Failed to accept invite.');
    } finally {
      setAccepting(false);
    }
  };

  if (authLoading || (!invite && !fetchError)) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center p-4">
        <div className="w-full max-w-md space-y-4">
          <Skeleton className="h-12 w-12 rounded-2xl mx-auto" />
          <Skeleton className="h-6 w-48 mx-auto" />
          <Skeleton className="h-4 w-64 mx-auto" />
          <Skeleton className="h-32 w-full rounded-xl" />
          <Skeleton className="h-10 w-full rounded-lg" />
        </div>
      </div>
    );
  }

  if (fetchError) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center p-4">
        <div className="w-full max-w-md text-center space-y-4">
          <div className="flex justify-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-destructive/10">
              <XCircle className="h-8 w-8 text-destructive" />
            </div>
          </div>
          <h1 className="text-2xl font-bold text-foreground">Invite Invalid</h1>
          <p className="text-muted-foreground">{fetchError}</p>
          <Button asChild variant="outline">
            <Link href="/dashboard">Go to Dashboard</Link>
          </Button>
        </div>
      </div>
    );
  }

  if (accepted) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center p-4">
        <div className="w-full max-w-md text-center space-y-4">
          <div className="flex justify-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-primary/10">
              <CheckCircle className="h-8 w-8 text-primary" />
            </div>
          </div>
          <h1 className="text-2xl font-bold text-foreground">You're in!</h1>
          <p className="text-muted-foreground">You've joined <strong>{invite.teamName}</strong>. Redirecting to your dashboard...</p>
        </div>
      </div>
    );
  }

  const roleIcon = ROLE_ICONS[invite.role] ?? 'tabler:user';

  return (
    <div className="min-h-screen bg-background flex items-center justify-center p-4">
      <div className="w-full max-w-md space-y-6">

        {/* Brand */}
        <div className="text-center">
          <Icon icon="tabler:brand-symplax" className="mx-auto h-8 w-8 text-primary" />
        </div>

        {/* Card */}
        <div className="rounded-2xl border border-border bg-card shadow-xl overflow-hidden">

          {/* Header */}
          <div className="bg-primary/5 border-b border-border px-8 py-6 text-center">
            <div className="flex justify-center mb-4">
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                <Icon icon="tabler:users-group" className="h-7 w-7" />
              </div>
            </div>
            <h1 className="text-xl font-bold text-foreground">You're invited to join</h1>
            <p className="mt-1 text-2xl font-bold text-primary">{invite.teamName}</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Invited by <strong className="text-foreground">{invite.inviterName}</strong>
            </p>
          </div>

          {/* Role info */}
          <div className="px-8 py-6 space-y-4">
            <div className="rounded-xl bg-muted/30 border border-border p-4">
              <div className="flex items-center gap-3">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary/10">
                  <Icon icon={roleIcon} className="h-5 w-5 text-primary" />
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Your role</p>
                  <p className="text-sm font-semibold text-foreground">{ROLE_LABELS[invite.role] ?? invite.role}</p>
                </div>
              </div>
              <p className="mt-3 text-xs text-muted-foreground leading-relaxed">
                {ROLE_DESCRIPTIONS[invite.role]}
              </p>
            </div>

            <p className="text-xs text-center text-muted-foreground">
              Expires {new Date(invite.expiresAt).toLocaleDateString()}
            </p>

            {acceptError && (
              <div className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive text-center">
                {acceptError}
              </div>
            )}

            <Button
              className="w-full font-semibold"
              onClick={handleAccept}
              disabled={accepting || loading}
            >
              {accepting ? (
                <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Joining...</>
              ) : isAuthenticated ? (
                'Accept Invitation'
              ) : (
                'Sign in to Accept'
              )}
            </Button>

            {!isAuthenticated && (
              <p className="text-center text-xs text-muted-foreground">
                Don't have an account?{' '}
                <Link href={`/signup?redirect=/invite/${token}`} className="text-primary underline underline-offset-2">
                  Sign up free
                </Link>
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
