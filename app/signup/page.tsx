'use client';

import { useState, useEffect } from 'react';
import { useInstance, useInstanceReady } from '@/hooks/useInstance';
import { rememberReturnTo, takeReturnTo } from '@/lib/return-to';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { rememberAuthMethod } from '@/lib/last-auth';
import { useAuth } from '@/context/AuthContext';
import { Eye, EyeOff, ArrowLeft } from 'lucide-react';
import { Icon } from '@iconify/react';
import Image from 'next/image';
import AuthHeroAnimation from '@/components/AuthHeroAnimation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export default function SignUpPage() {
  const instance = useInstance();
  // Signing in with GitHub is hosted only. A self-hosted install's GitHub App cannot be given
  // permission to read people's email (GitHub refuses it in a manifest), so it could not tell
  // who was signing in. GitHub there is for deploying from repositories, set up in Settings.
  const showGithub = instance.mode === 'hosted';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isSocialLoading, setIsSocialLoading] = useState(false);
  const [touchedFields, setTouchedFields] = useState({
    name: false,
    email: false,
    password: false,
  });
  const { signup, isAuthenticated } = useAuth();
  const router = useRouter();
  const ready = useInstanceReady();

  // An invited person is sent here as /signup?redirect=/invite/<token>, and the
  // server still checks their email against a real invite on submit. Everyone else
  // on an invite-only install has nothing to sign up for, so we show that plainly
  // rather than a form that would 403. needsSetup (fresh install) and openSignup
  // are always allowed through.
  const [fromInvite, setFromInvite] = useState(false);
  useEffect(() => {
    const r = new URLSearchParams(window.location.search).get('redirect');
    setFromInvite(!!r && r.startsWith('/invite/'));
  }, []);
  const signupClosed = ready && !instance.needsSetup && !instance.openSignup && !fromInvite;

  // Sent here from somewhere specific (a team invite): remember it, and go back there once signed up.
  useEffect(() => { rememberReturnTo(); }, []);

  useEffect(() => {
    if (isAuthenticated) {
      router.replace(takeReturnTo() ?? (instance.mode === 'selfhosted' ? '/dashboard' : '/dashboard/buddy'));
    }
  }, [isAuthenticated, router, instance.mode]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);

    try {
      const success = await signup(email, password, name);
      if (success) {
        rememberAuthMethod('email');
        router.push(takeReturnTo() ?? (instance.mode === 'selfhosted' ? '/dashboard' : '/dashboard/buddy'));
      }
    } catch (err) {
      console.error('Signup error:', err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleFieldBlur = (field: 'name' | 'email' | 'password') => {
    setTouchedFields((prev) => ({ ...prev, [field]: true }));
  };

  const isNameInvalid = touchedFields.name && !name;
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

            {!ready ? (
              <div className="flex justify-center py-12">
                <div className="h-5 w-5 animate-spin rounded-full border-2 border-muted-foreground border-t-transparent" />
              </div>
            ) : signupClosed ? (
              <div className="space-y-3 text-center lg:text-left">
                <h1 className="text-2xl sm:text-3xl font-bold text-foreground">Sign-up is closed</h1>
                <p className="text-muted-foreground">
                  New accounts on this Symplax are by invite only. Ask its admin to invite you to a team.
                </p>
                <p className="text-sm text-muted-foreground">
                  Already have an account?{' '}
                  <Link href="/login" className="font-semibold text-primary hover:underline">Log in</Link>
                </p>
              </div>
            ) : (
            <>
            {/* Header */}
            <div className="space-y-2">
              {/* Resend-style Logo for Mobile */}
              <div className="mb-6 flex justify-center lg:hidden">
                <div className="relative flex h-14 w-14 items-center justify-center rounded-2xl border border-border/50 bg-card shadow-sm">
                  <Image src="/symplax-icon.png" alt="Symplax Logo" fill className="object-contain p-2.5 drop-shadow-sm" priority />
                </div>
              </div>

              <h1 className="text-2xl sm:text-3xl font-bold text-foreground text-center lg:text-left">
                {instance.needsSetup ? 'Create the admin account' : 'Create account'}
              </h1>
              {instance.needsSetup ? (
                <p className="text-muted-foreground text-center lg:text-left">
                  You will be the admin. Everyone else joins by invite.
                </p>
              ) : (
                <p className="text-muted-foreground text-center lg:text-left">
                  Already have an account?{' '}
                  <Link href="/login" className="font-semibold text-primary hover:underline">
                    Log in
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
                  className="flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-border bg-background text-foreground transition-all hover:bg-muted active:scale-[0.98]"
                >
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
                <Label htmlFor="name" className="text-sm font-semibold text-foreground">
                  Full Name
                </Label>
                <Input
                  id="name"
                  type="text"
                  placeholder="Alan Turing"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  onBlur={() => handleFieldBlur('name')}
                  required
                  className={isNameInvalid ? 'border-destructive' : ''}
                />
                {isNameInvalid && <p className="text-xs text-destructive">Full name is required</p>}
              </div>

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
                <Label htmlFor="password" className="text-sm font-semibold text-foreground">
                  Password
                </Label>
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
                disabled={!email || !password || !name || isLoading}
                className="h-11 w-full rounded-md border-0 bg-primary font-semibold text-white hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isLoading ? 'Creating account...' : 'Create Account'}
              </Button>
            </form>

            {/* Footer: the terms of Symplax Cloud, which do not cover someone else's install */}
            {instance.billing && (
              <p className="text-center text-xs text-muted-foreground">
                By signing up, you agree to our{' '}
                <Link href="/terms" className="font-medium text-primary hover:underline">
                  Terms
                </Link>
                ,{' '}
                <Link href="/terms" className="font-medium text-primary hover:underline">
                  Acceptable Use
                </Link>
                , and{' '}
                <Link href="/privacy" className="font-medium text-primary hover:underline">
                  Privacy Policy
                </Link>
                .
              </p>
            )}
            </>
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
