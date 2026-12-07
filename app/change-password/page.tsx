'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { showToast } from '@/lib/toast-utils';
import { apiCall } from '@/lib/api';
import { Eye, EyeOff, Loader2, ShieldAlert, Check, LogOut, Lock } from 'lucide-react';
import zxcvbn from 'zxcvbn';

const STRENGTH_COLORS = ['bg-red-500', 'bg-red-400', 'bg-amber-500', 'bg-emerald-500', 'bg-emerald-400'];
const STRENGTH_LABELS = ['Very Weak', 'Weak', 'Fair', 'Good', 'Strong'];

export default function ChangePasswordPage() {
  const { user, loading, logout, updateUser } = useAuth();
  const router = useRouter();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [success, setSuccess] = useState(false);

  useEffect(() => {
    if (!loading) {
      if (!user) {
        router.replace('/login');
      } else if (!user.mustChangePassword) {
        router.replace(user.isAdmin ? '/admin' : '/dashboard');
      }
    }
  }, [user, loading, router]);

  if (loading || !user || !user.mustChangePassword) {
    return (
      <div className="min-h-screen bg-black flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  const strength = newPassword ? zxcvbn(newPassword).score : 0;
  const passwordsMatch = confirmPassword === '' || newPassword === confirmPassword;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (newPassword !== confirmPassword) {
      showToast.error('Validation Error', 'New passwords do not match');
      return;
    }
    if (newPassword.length < 8) {
      showToast.error('Validation Error', 'Password must be at least 8 characters');
      return;
    }
    if (strength < 2) {
      showToast.error('Weak Password', 'Please choose a stronger password.');
      return;
    }

    setUpdating(true);
    try {
      await apiCall('/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });

      setSuccess(true);
      showToast.success('Password Secured', 'Your password has been changed successfully.');
      
      // Update local state to dismiss overlay and redirect to dashboard
      updateUser({ mustChangePassword: false });
      setTimeout(() => {
        router.push(user.isAdmin ? '/admin' : '/dashboard');
      }, 1500);
    } catch (err: any) {
      console.error('[Change Password] Error:', err);
      showToast.error('Change Failed', err.message || 'Failed to update password. Please check your temporary password.');
    } finally {
      setUpdating(false);
    }
  };

  return (
    <div className="min-h-screen bg-black flex items-center justify-center p-4 relative overflow-hidden">
      {/* Decorative Glow */}
      <div className="absolute -top-40 left-1/2 -translate-x-1/2 w-[500px] h-[250px] bg-primary/10 rounded-full blur-3xl pointer-events-none" />
      
      <div className="w-full max-w-md bg-[#131313] border border-white/5 text-white rounded-[24px] p-8 shadow-2xl relative">
        {success ? (
          <div className="py-8 text-center space-y-4">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full border border-emerald-500/20 bg-emerald-500/10 animate-pulse">
              <Check className="h-8 w-8 text-emerald-500" />
            </div>
            <div>
              <h2 className="text-xl font-black uppercase tracking-tight text-white">Password Secured!</h2>
              <p className="mt-2 text-sm text-[#ADAAAA] leading-relaxed px-4">
                Your new password has been successfully configured. Redirecting to your dashboard...
              </p>
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            <div className="text-center space-y-2">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-amber-500/15 border border-amber-500/20 mb-3">
                <ShieldAlert className="h-6 w-6 text-amber-500 animate-[bounce_1.5s_infinite]" />
              </div>
              <h2 className="text-xl font-black uppercase tracking-tight text-white">
                Secure Your Account
              </h2>
              <p className="text-xs text-[#ADAAAA] leading-relaxed">
                You are logging in with a temporary password. You must change your password to continue.
              </p>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <Label className="text-[10px] font-bold text-[#ADAAAA] uppercase tracking-[1.2px]">Temporary Password</Label>
                <div className="relative">
                  <Input
                    type={showCurrent ? 'text' : 'password'}
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder="Enter temporary password"
                    required
                    className="bg-[#262626] border-white/5 text-white rounded-xl h-11 focus:border-primary/50 focus:ring-1 focus:ring-primary/50 placeholder:text-white/20 transition-all font-medium text-sm pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCurrent(!showCurrent)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-white transition-colors"
                  >
                    {showCurrent ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label className="text-[10px] font-bold text-[#ADAAAA] uppercase tracking-[1.2px]">New Password</Label>
                <div className="relative">
                  <Input
                    type={showNew ? 'text' : 'password'}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="At least 8 characters"
                    required
                    className="bg-[#262626] border-white/5 text-white rounded-xl h-11 focus:border-primary/50 focus:ring-1 focus:ring-primary/50 placeholder:text-white/20 transition-all font-medium text-sm pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNew(!showNew)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-white transition-colors"
                  >
                    {showNew ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>

                {newPassword && (
                  <div className="space-y-1 pt-1.5">
                    <div className="flex gap-1.5">
                      {[0, 1, 2, 3].map((i) => (
                        <div
                          key={i}
                          className={`h-1 flex-1 rounded-full transition-all duration-300 ${
                            i < strength ? STRENGTH_COLORS[strength] : 'bg-white/10'
                          }`}
                        />
                      ))}
                    </div>
                    <p className="text-[10px] text-white/50 font-semibold tracking-wide uppercase">
                      Strength: <span className="text-white">{STRENGTH_LABELS[strength]}</span>
                    </p>
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <Label className="text-[10px] font-bold text-[#ADAAAA] uppercase tracking-[1.2px]">Confirm New Password</Label>
                <Input
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Repeat new password"
                  required
                  className={`bg-[#262626] border-white/5 text-white rounded-xl h-11 focus:border-primary/50 focus:ring-1 focus:ring-primary/50 placeholder:text-white/20 transition-all font-medium text-sm ${
                    !passwordsMatch ? 'border-red-500/50 focus:border-red-500/50 focus:ring-red-500/50' : ''
                  }`}
                />
                {!passwordsMatch && (
                  <p className="text-[10px] text-red-400 font-medium">Passwords do not match</p>
                )}
              </div>

              <Button
                type="submit"
                disabled={updating || !currentPassword || !newPassword || !confirmPassword || !passwordsMatch || strength < 2}
                className="w-full bg-primary hover:bg-primary/90 text-white disabled:opacity-50 font-bold text-xs uppercase tracking-[1.2px] h-11 rounded-xl mt-6 shadow-lg flex items-center justify-center gap-2 transition-all"
              >
                {updating ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Lock className="h-4 w-4" />
                )}
                {updating ? 'Securing Account...' : 'Update & Continue'}
              </Button>
            </form>

            <div className="flex justify-center pt-4 border-t border-white/5">
              <button
                type="button"
                onClick={logout}
                className="text-xs text-white/40 hover:text-red-400 font-semibold tracking-wide uppercase transition-colors flex items-center gap-1.5"
              >
                <LogOut className="h-3.5 w-3.5" />
                Log Out
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
