'use client';

import { useState, useEffect, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import Image from 'next/image';
import AuthHeroAnimation from '@/components/AuthHeroAnimation';
import { useRouter } from 'next/navigation';
import { Eye, EyeOff, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { apiCall } from '@/lib/api';
import { showToast } from '@/lib/toast-utils';

type Step = 'email' | 'otp';


function ForgotPasswordContent() {
  const searchParams = useSearchParams();
  const [step, setStep]               = useState<Step>('email');
  const [email, setEmail]             = useState(() => searchParams.get('email') ?? '');
  const [otp, setOtp]                 = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading]     = useState(false);
  const [cooldown, setCooldown]       = useState(0);
  const [touched, setTouched]         = useState(false);
  const router = useRouter();

  useEffect(() => {
    let timer: NodeJS.Timeout;
    if (cooldown > 0) timer = setTimeout(() => setCooldown(cooldown - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  const handleSendOTP = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (cooldown > 0) return;
    setIsLoading(true);
    try {
      await apiCall('/auth/forgot-password', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
      setCooldown(60);
      if (step === 'email') {
        setStep('otp');
      } else {
        showToast.success('Email Sent', 'A fresh verification code has been sent to your inbox.');
      }
      setTouched(false);
    } catch (err: any) {
      if (err.error === 'TOO_MANY_REQUESTS') {
        const retryAfter = err.details?.retryAfter || 60;
        setCooldown(retryAfter);
        showToast.error('Cooldown Active', err.message);
      } else if (step === 'email') {
        showToast.error('Account not found', 'No user found with this email address.');
      } else {
        showToast.error('Failed to Resend', 'Could not send a new code. Please try again later.');
      }
    } finally {
      setIsLoading(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    try {
      const cleanOtp = otp.replace('-', '').trim();
      await apiCall('/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ email, otp: cleanOtp, newPassword }),
      });
      showToast.success('Password reset!', 'You can now log in with your new password.');
      router.push('/login');
    } catch (err: any) {
      const message = err.message || 'The code you entered is invalid or has expired.';
      showToast.error('Invalid OTP', message);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-background">
      <div className="flex min-h-screen relative">

        {/* Desktop logo */}
        <div className="absolute left-8 top-8 z-50 hidden lg:block">
          <Link href="/" className="flex items-center gap-2.5 group">
            <div className="relative w-7 h-7 transition-transform duration-300 group-hover:scale-105">
              <Image src="/symplax-icon.png" alt="Symplax" fill className="object-contain" priority />
            </div>
          </Link>
        </div>

        {/* ── Left side - form ── */}
        <div className="flex w-full items-center justify-center overflow-y-auto bg-background px-4 py-12 sm:px-8 lg:w-1/2">
          <div className="w-full max-w-[420px] lg:max-w-sm space-y-8">

            {/* Mobile logo */}
            <div className="mb-6 flex justify-center lg:hidden">
              <div className="relative flex h-14 w-14 items-center justify-center rounded-2xl border border-border/50 bg-card shadow-sm">
                <Image src="/symplax-icon.png" alt="Symplax" fill className="object-contain p-2.5 drop-shadow-sm" priority />
              </div>
            </div>

            {/* ── Email step ── */}
            {step === 'email' && (
              <>
                <div className="space-y-2">
                  <h1 className="text-2xl sm:text-3xl font-bold text-foreground">Brain freeze?</h1>
                  <p className="text-sm text-muted-foreground">
                    We'll send a 6-digit code to your inbox.
                  </p>
                </div>

                <form onSubmit={handleSendOTP} className="space-y-4">
                  <div className="space-y-2">
                    <Label htmlFor="email" className="text-sm font-semibold">Email address</Label>
                    <Input
                      id="email"
                      type="email"
                      placeholder="name@example.com"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      required
                    />
                  </div>
                  <Button type="submit" disabled={!email || isLoading} className="w-full h-11">
                    {isLoading ? 'Sending…' : 'Send OTP'}
                  </Button>
                </form>

                <p className="text-center text-sm text-muted-foreground">
                  Remember your password?{' '}
                  <Link href="/login" className="font-semibold text-primary hover:underline">Log in</Link>
                </p>
              </>
            )}

            {/* ── OTP step ── */}
            {step === 'otp' && (
              <>
                <div className="space-y-2">
                  <h1 className="text-2xl sm:text-3xl font-bold text-foreground">Check your email</h1>
                  <p className="text-sm text-muted-foreground">
                    Code sent to <span className="font-medium text-foreground">{email}</span>.
                  </p>
                </div>

                <form onSubmit={handleResetPassword} className="space-y-4">
                  <div className="space-y-2">
                    <Label htmlFor="otp" className="text-sm font-semibold">6-Digit Code</Label>
                    <Input
                      id="otp"
                      type="text"
                      maxLength={15}
                      placeholder="XJ-4921"
                      value={otp}
                      onChange={(e) => {
                        let val = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
                        val = val.slice(0, 6);
                        if (val.length > 2) val = val.slice(0, 2) + '-' + val.slice(2);
                        setOtp(val);
                      }}
                      className="text-center text-2xl tracking-[0.2em] font-bold h-14"
                      required
                    />
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="password" className="text-sm font-semibold">New Password</Label>
                    <div className="relative">
                      <Input
                        id="password"
                        type={showPassword ? 'text' : 'password'}
                        placeholder="••••••••"
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        required
                        min={8}
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                      >
                        {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                    <p className="text-[10px] text-muted-foreground">Minimum 8 characters</p>
                  </div>

                  <Button
                    type="submit"
                    disabled={otp.length < 7 || newPassword.length < 8 || isLoading}
                    className="w-full h-11"
                  >
                    {isLoading ? 'Resetting…' : 'Reset Password'}
                  </Button>
                </form>

                <div className="flex justify-center">
                  <button
                    onClick={() => handleSendOTP()}
                    disabled={isLoading || cooldown > 0}
                    className="text-sm text-primary hover:underline font-medium disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
                  >
                    {isLoading ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : cooldown > 0 ? (
                      <span className="text-muted-foreground">Resend in {cooldown}s</span>
                    ) : (
                      'Resend OTP'
                    )}
                  </button>
                </div>
              </>
            )}


          </div>
        </div>

        {/* ── Right side - hero animation ── */}
        <div className="fixed right-0 top-0 hidden h-screen w-1/2 lg:block border-l border-border">
          <AuthHeroAnimation />
        </div>

      </div>
    </div>
  );
}

export default function ForgotPasswordPage() {
  return (
    <Suspense>
      <ForgotPasswordContent />
    </Suspense>
  );
}
