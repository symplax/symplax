'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { lastAuthMethod, rememberAuthMethod, type AuthMethod } from '@/lib/last-auth';
import { useAuth } from '@/context/AuthContext';
import { useInstance } from '@/hooks/useInstance';
import { rememberReturnTo, takeReturnTo } from '@/lib/return-to';
import { Eye, EyeOff, ArrowLeft } from 'lucide-react';
import { Icon } from '@iconify/react';
import Image from 'next/image';
import AuthHeroAnimation from '@/components/AuthHeroAnimation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export default function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isSocialLoading, setIsSocialLoading] = useState(false);
  const [touchedFields, setTouchedFields] = useState({ email: false, password: false });
  const [lastUsed, setLastUsed] = useState<AuthMethod | null>(null);
  const { login, isAuthenticated, user } = useAuth();
  const router = useRouter();
  const instance = useInstance();
  // Signing in with GitHub is hosted only. A self-hosted install's GitHub App cannot be given
  // permission to read people's email (GitHub refuses it in a manifest), so it could not tell
  // who was signing in. GitHub there is for deploying from repositories, set up in Settings.
  const showGithub = instance.mode === 'hosted';
  // Hosted: admins land in the company back-office, everyone else in Buddy. Self-hosted has no
  // back-office (revenue, plans), and Buddy needs the person's own Anthropic key, so it opens
  // on the Overview.
  const landingFor = (isAdmin: boolean) =>
    instance.mode === 'selfhosted' ? '/dashboard' : isAdmin ? '/admin' : '/dashboard/buddy';

  useEffect(() => {
    setLastUsed(lastAuthMethod());
  }, []);

  // A fresh self-hosted install has nobody to sign in yet: its first visit
  // makes the admin account.
  useEffect(() => {
    if (instance.needsSetup) router.replace('/signup');
  }, [instance.needsSetup, router]);

  useEffect(() => {
    rememberReturnTo();
    // Check for token in URL (from social login)
    const params = new URLSearchParams(window.location.search);
    const token = params.get('token');
    const error = params.get('error');

    if (token) {
      import('@/lib/api').then(({ setToken }) => {
        setToken(token);
        rememberAuthMethod('github');
        // Refresh page to trigger initAuth in AuthContext
        window.location.href = takeReturnTo() ?? '/dashboard/buddy';
      });
      return;
    }

    if (error) {
      import('@/lib/toast-utils').then(({ showToast }) => {
        showToast.error('Auth Failed', 'Could not sign in with GitHub.');
      });
    }

    if (isAuthenticated) {
      router.replace(takeReturnTo() ?? landingFor(!!user?.isAdmin));
    }
  }, [isAuthenticated, user, router]);

  if (isAuthenticated) {
    return null;
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);

    try {
      const loggedInUser = await login(email, password);
      if (loggedInUser) {
        rememberAuthMethod('email');
        router.push(takeReturnTo() ?? landingFor(!!loggedInUser.isAdmin));
      }
    } catch (err) {
      console.error('Login error:', err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleFieldBlur = (field: 'email' | 'password') => {
    setTouchedFields((prev) => ({ ...prev, [field]: true }));
  };

  const isEmailInvalid = touchedFields.email && !email;
  const isPasswordInvalid = touchedFields.password && !password;

  return (
    <div className="min-h-screen bg-background">
      <div className="flex min-h-screen relative">
        {/* Desktop Logo (Fixed Top Left) */}
        <div className="absolute left-8 top-8 z-50 hidden lg:block">
          <Link href="/" className="flex items-center gap-2.5 group">
            <div className="relative w-7 h-7 transition-transform duration-300 group-hover:scale-105">
              <Image
                src="/symplax-icon.png"
                alt="Symplax Logo"
                fill
                className="object-contain"
                priority
              />
            </div>
          </Link>
        </div>

        {/* Left Side - Form (Scrollable) */}
        <div className="flex w-full items-center justify-center overflow-y-auto bg-background px-4 py-12 sm:px-8 lg:w-1/2">
          <div className="w-full max-w-[420px] lg:max-w-sm space-y-8">
            {/* Mobile Top Navigation */}
            <div className="mb-8 flex w-full pb-2 lg:hidden">
              <Link href="/" className="flex items-center gap-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground">
                <ArrowLeft className="h-4 w-4" />
                Home
              </Link>
            </div>

            {/* Header */}
            <div className="space-y-2">
              {/* Resend-style Logo for Mobile */}
              <div className="mb-6 flex justify-center lg:hidden">
                <div className="relative flex h-14 w-14 items-center justify-center rounded-2xl border border-border/50 bg-card shadow-sm">
                  <Image src="/symplax-icon.png" alt="Symplax Logo" fill className="object-contain p-2.5 drop-shadow-sm" priority />
                </div>
              </div>

              <h1 className="text-2xl sm:text-3xl font-bold text-foreground text-center lg:text-left">
                Log in <span className="lg:hidden">to Symplax</span>
              </h1>
              {/* On an invite-only self-hosted install there is nothing to sign up for from
                  here, so the link would dead-end in a closed-signup page. Show it only when
                  registration is actually open (hosted, open-signup, or a fresh install). */}
              {(instance.openSignup || instance.needsSetup) && (
                <p className="text-muted-foreground text-center lg:text-left">
                  Don't have an account?{' '}
                  <Link href="/signup" className="font-semibold text-primary hover:underline">
                    Sign up
                  </Link>
                </p>
              )}
            </div>

            {showGithub && (
              <>
              {/* Social Buttons */}
              <div className="flex flex-col gap-3">
                <Button
                  type="button"
                  variant="outline"
                  disabled={isSocialLoading || isLoading}
                  onClick={() => {
                    setIsSocialLoading(true);
                    window.location.href = `${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001'}/github/login`;
                  }}
                  className={`relative flex h-11 w-full items-center justify-center gap-2 rounded-lg border bg-background text-foreground transition-all hover:bg-muted active:scale-[0.98] ${lastUsed === 'github' ? 'border-primary/60' : 'border-border'}`}
                >
                  {lastUsed === 'github' && <LastUsedBadge />}
                  {isSocialLoading ? (
                    <div className="h-4 w-4 animate-spin rounded-full border-2 border-foreground border-t-transparent" />
                  ) : (
                    <Icon icon="mdi:github" className="h-5 w-5" />
                  )}
                  <span className="text-sm font-medium">Continue with GitHub</span>
                </Button>
              </div>

              {/* Divider */}
              <div className="relative">
                <div className="absolute inset-0 flex items-center">
                  <div className="w-full border-t border-border" />
                </div>
                <div className="relative flex justify-center text-sm">
                  <span className="bg-background px-2 text-xs uppercase text-muted-foreground">
                    or use email
                  </span>
                </div>
              </div>
              </>
            )}

            {/* Form */}
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="email" className="text-sm font-semibold text-foreground">
                  Email
                </Label>
                <Input
                  id="email"
                  type="email"
                  placeholder="alan.turing@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  onBlur={() => handleFieldBlur('email')}
                  required
                  className={isEmailInvalid ? 'border-destructive' : ''}
                />
                {isEmailInvalid && <p className="text-xs text-destructive">Email is required</p>}
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Label htmlFor="password" className="text-sm font-semibold text-foreground">
                    Password
                  </Label>
                  <Link
                    href={email ? `/forgot-password?email=${encodeURIComponent(email)}` : '/forgot-password'}
                    className="text-xs font-medium text-primary hover:underline"
                  >
                    Forgot password?
                  </Link>
                </div>
                <div className="relative">
                  <Input
                    id="password"
                    type={showPw ? 'text' : 'password'}
                    placeholder="••••••••"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    onBlur={() => handleFieldBlur('password')}
                    required
                    className={isPasswordInvalid ? 'border-destructive' : ''}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPw(!showPw)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                {isPasswordInvalid && (
                  <p className="text-xs text-destructive">Password is required</p>
                )}
              </div>

              <Button
                type="submit"
                disabled={!email || !password || isLoading}
                className="relative h-11 w-full rounded-md border-0 bg-primary font-semibold text-white hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {lastUsed === 'email' && <LastUsedBadge />}
                {isLoading ? 'Logging in...' : 'Log in'}
              </Button>
            </form>

            {/* Footer: the terms of Symplax Cloud, which do not cover someone else's install */}
            {instance.billing && (
              <p className="text-center text-xs text-muted-foreground">
                By signing in, you agree to our{' '}
                <Link href="/terms" className="font-medium text-primary hover:underline">
                  Terms
                </Link>{' '}
                and{' '}
                <Link href="/privacy" className="font-medium text-primary hover:underline">
                  Privacy Policy
                </Link>
                .
              </p>
            )}
          </div>
        </div>

        {/* Right Side - Hero Animation (Fixed) */}
        <div className="fixed right-0 top-0 hidden h-screen w-1/2 lg:block border-l border-border">
          <AuthHeroAnimation />
        </div>
      </div>
    </div>
  );
}

function LastUsedBadge() {
  return (
    <span className="pointer-events-none absolute -top-2.5 right-3 rounded-full border border-background bg-foreground px-2 py-0.5 text-[10px] font-semibold leading-none text-background shadow-sm">
      Last used
    </span>
  );
}
