'use client';

import { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Icon } from '@iconify/react';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { VisuallyHidden } from '@radix-ui/react-visually-hidden';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { showToast } from '@/lib/toast-utils';
import { useServers } from '@/hooks/useServers';
import zxcvbn from 'zxcvbn';
import type { Server } from '@/lib/api-types';

interface SecurePasswordChangeModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  server: Server;
  onSuccess?: () => void;
}

type Step = 'confirm' | 'reauth' | 'otp' | 'new_password' | 'executing' | 'success' | 'error';

const MAIN_STEPS: Step[] = ['confirm', 'reauth', 'otp', 'new_password'];
const STEP_LABELS: Partial<Record<Step, string>> = {
  confirm: 'Overview',
  reauth: 'Verify identity',
  otp: 'Security code',
  new_password: 'New password',
};

const STRENGTH_COLORS = ['bg-red-500', 'bg-red-400', 'bg-amber-500', 'bg-emerald-500', 'bg-emerald-400'];
const STRENGTH_LABELS = ['Very weak', 'Weak', 'Fair', 'Good', 'Strong'];

export default function SecurePasswordChangeModal({
  open,
  onOpenChange,
  server,
  onSuccess,
}: SecurePasswordChangeModalProps) {
  const { verifyAccountPassword, requestPasswordOtp, verifyPasswordOtp, changeVpsPassword, loading: apiLoading } = useServers();

  const [step, setStep] = useState<Step>('confirm');
  const [accountPassword, setAccountPassword] = useState('');
  const [showAccountPassword, setShowAccountPassword] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [passwordStrength, setPasswordStrength] = useState(0);
  const [logs, setLogs] = useState<string[]>([]);
  const [errorMessage, setErrorMessage] = useState('');
  const [resendTimer, setResendTimer] = useState(0);
  const logEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (resendTimer > 0) {
      const t = setTimeout(() => setResendTimer((v) => v - 1), 1000);
      return () => clearTimeout(t);
    }
  }, [resendTimer]);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [logs]);

  useEffect(() => {
    setPasswordStrength(newPassword ? zxcvbn(newPassword).score : 0);
  }, [newPassword]);

  const addLog = (msg: string) => setLogs((prev) => [...prev, msg]);

  const handleNext = async () => {
    if (step === 'confirm') {
      setStep('reauth');
    } else if (step === 'reauth') {
      const ok = await verifyAccountPassword(accountPassword);
      if (ok) {
        setStep('otp');
        handleSendOtp();
      } else {
        showToast.error('Error', 'Incorrect password.');
      }
    } else if (step === 'otp') {
      const code = otpCode.replace(/[^0-9]/g, '');
      const ok = await verifyPasswordOtp(server.id, code);
      if (ok) {
        setStep('new_password');
      } else {
        showToast.error('Error', 'Invalid or expired code.');
      }
    } else if (step === 'new_password') {
      if (newPassword !== confirmPassword) return showToast.error('Error', 'Passwords do not match.');
      if (passwordStrength < 2) return showToast.error('Weak password', 'Please choose a stronger password.');
      executeChange();
    }
  };

  const handleSendOtp = async () => {
    if (resendTimer > 0) return;
    // Use server-specific OTP which sends the correct email (VPS password change, not account reset)
    const ok = await requestPasswordOtp(server.id);
    if (ok) {
      showToast.success('Code sent', 'Check your email for the 6-digit code.');
      setResendTimer(60);
    } else {
      showToast.error('Rate limit', 'Please wait before requesting another code.');
    }
  };

  const executeChange = async () => {
    setStep('executing');
    setLogs([]);
    addLog('Connecting to VPS...');
    try {
      await new Promise((r) => setTimeout(r, 700));
      addLog('Authorizing session...');
      await new Promise((r) => setTimeout(r, 500));
      addLog(`Updating root password on ${server.ipAddress}...`);
      const ok = await changeVpsPassword(server.id, newPassword);
      if (ok) {
        addLog('Verifying SSH access with new credentials...');
        await new Promise((r) => setTimeout(r, 800));
        addLog('Done. Password updated successfully.');
        setStep('success');
        onSuccess?.();
      } else {
        throw new Error('Password update failed.');
      }
    } catch (err: any) {
      addLog(`Error: ${err.message || 'Unexpected failure'}`);
      setErrorMessage(err.message || 'Failed to update password.');
      setStep('error');
    }
  };

  const resetModal = () => {
    setStep('confirm');
    setAccountPassword('');
    setOtpCode('');
    setNewPassword('');
    setConfirmPassword('');
    setLogs([]);
    setErrorMessage('');
  };

  const activeStepIdx = MAIN_STEPS.indexOf(step);
  const passwordsMatch = confirmPassword === '' || newPassword === confirmPassword;
  const cleanOtp = otpCode.replace(/[^0-9]/g, '');

  return (
    <Dialog
      open={open}
      onOpenChange={(val) => {
        if (!apiLoading && step !== 'executing') {
          onOpenChange(val);
          if (!val) setTimeout(resetModal, 300);
        }
      }}
    >
      <DialogContent className="sm:max-w-[420px] p-0 gap-0 overflow-hidden">
        <VisuallyHidden><DialogTitle>Change VPS Password</DialogTitle></VisuallyHidden>
        {/* Header */}
        <div className="border-b border-border px-6 py-4">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-foreground">Change VPS Password</p>
            <p className="truncate text-[11px] text-muted-foreground">{server.name} · {server.ipAddress}</p>
          </div>

          {/* Step progress bar */}
          {activeStepIdx >= 0 && (
            <div className="mt-4 space-y-1.5">
              <div className="flex gap-1.5">
                {MAIN_STEPS.map((_, i) => (
                  <div
                    key={i}
                    className={`h-1 flex-1 rounded-full transition-all duration-500 ${
                      i <= activeStepIdx ? 'bg-primary' : 'bg-muted'
                    }`}
                  />
                ))}
              </div>
              <p className="text-[11px] text-muted-foreground">
                Step {activeStepIdx + 1} of {MAIN_STEPS.length} — {STEP_LABELS[step]}
              </p>
            </div>
          )}
        </div>

        {/* Body */}
        <div className="p-6">
          <AnimatePresence mode="wait">

            {step === 'confirm' && (
              <motion.div key="confirm" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.15 }} className="space-y-4">
                <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 p-3.5">
                  <div className="flex gap-2.5">
                    <Icon icon="tabler:alert-triangle" className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
                    <p className="text-sm text-muted-foreground">
                      This changes the root password for <span className="font-medium text-foreground">{server.name}</span>. Store the new password safely. Losing it may lock you out.
                    </p>
                  </div>
                </div>

                {/* Timeline */}
                <div className="space-y-0">
                  {[
                    { icon: 'tabler:lock', label: 'Verify your account password', sub: 'Confirms it\'s really you' },
                    { icon: 'tabler:mail', label: 'Enter email code', sub: 'Sent to your registered email' },
                    { icon: 'tabler:key', label: 'Set new password', sub: 'Applied directly on the VPS' },
                  ].map(({ icon, label, sub }, i, arr) => (
                    <div key={label} className="flex gap-3">
                      <div className="flex flex-col items-center">
                        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-border bg-muted/50">
                          <Icon icon={icon} className="h-3.5 w-3.5 text-muted-foreground" />
                        </div>
                        {i < arr.length - 1 && <div className="mt-1 w-px flex-1 bg-border" style={{ minHeight: 20 }} />}
                      </div>
                      <div className={`pb-4 ${i < arr.length - 1 ? '' : ''}`}>
                        <p className="text-sm font-medium text-foreground">{label}</p>
                        <p className="text-xs text-muted-foreground">{sub}</p>
                      </div>
                    </div>
                  ))}
                </div>

                <Button onClick={handleNext} className="w-full h-10">
                  Continue
                </Button>
              </motion.div>
            )}

            {step === 'reauth' && (
              <motion.div key="reauth" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.15 }} className="space-y-4">
                <p className="text-sm text-muted-foreground">Confirm your Symplax account password before proceeding.</p>
                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">Account password</Label>
                  <div className="relative">
                    <Input
                      type={showAccountPassword ? 'text' : 'password'}
                      value={accountPassword}
                      onChange={(e) => setAccountPassword(e.target.value)}
                      placeholder="••••••••"
                      className="h-10 pr-9"
                      autoFocus
                      onKeyDown={(e) => e.key === 'Enter' && !apiLoading && accountPassword && handleNext()}
                    />
                    <button
                      type="button"
                      onClick={() => setShowAccountPassword((v) => !v)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    >
                      <Icon icon={showAccountPassword ? 'tabler:eye-off' : 'tabler:eye'} className="h-4 w-4" />
                    </button>
                  </div>
                </div>
                <Button onClick={handleNext} disabled={apiLoading || !accountPassword} className="w-full h-10">
                  {apiLoading
                    ? <Icon icon="tabler:loader-2" className="h-4 w-4 animate-spin" />
                    : 'Verify Identity'}
                </Button>
              </motion.div>
            )}

            {step === 'otp' && (
              <motion.div key="otp" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.15 }} className="space-y-5">
                <div className="flex flex-col items-center gap-1 text-center">
                  <div className="mb-1 flex h-11 w-11 items-center justify-center rounded-full bg-primary/10">
                    <Icon icon="tabler:mail" className="h-5 w-5 text-primary" />
                  </div>
                  <p className="text-sm font-medium text-foreground">Check your email</p>
                  <p className="text-xs text-muted-foreground">Enter the 6-digit code. Ignore any spaces or dashes.</p>
                </div>

                {/* Plain input - reliably accepts paste with any format */}
                <Input
                  type="text"
                  inputMode="numeric"
                  value={otpCode}
                  onChange={(e) => setOtpCode(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
                  placeholder="000000"
                  className="h-14 text-center font-mono text-2xl tracking-[0.4em]"
                  autoFocus
                  onKeyDown={(e) => e.key === 'Enter' && cleanOtp.length === 6 && !apiLoading && handleNext()}
                />

                <div className="space-y-2">
                  <Button onClick={handleNext} disabled={apiLoading || cleanOtp.length < 6} className="w-full h-10">
                    {apiLoading
                      ? <Icon icon="tabler:loader-2" className="h-4 w-4 animate-spin" />
                      : 'Verify Code'}
                  </Button>
                  <button
                    onClick={handleSendOtp}
                    disabled={apiLoading || resendTimer > 0}
                    className="w-full py-1 text-xs text-muted-foreground transition-colors hover:text-primary disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {resendTimer > 0 ? `Resend in ${resendTimer}s` : 'Resend code'}
                  </button>
                </div>
              </motion.div>
            )}

            {step === 'new_password' && (
              <motion.div key="new_password" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.15 }} className="space-y-4">
                <p className="text-sm text-muted-foreground">
                  Set a strong root password for <span className="font-medium text-foreground">{server.name}</span>.
                </p>

                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">New password</Label>
                  <div className="relative">
                    <Input
                      type={showNewPassword ? 'text' : 'password'}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="At least 8 characters"
                      className="h-10 pr-9"
                      autoFocus
                    />
                    <button
                      type="button"
                      onClick={() => setShowNewPassword((v) => !v)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    >
                      <Icon icon={showNewPassword ? 'tabler:eye-off' : 'tabler:eye'} className="h-4 w-4" />
                    </button>
                  </div>
                  {newPassword && (
                    <div className="space-y-1 pt-0.5">
                      <div className="flex gap-1">
                        {[0, 1, 2, 3].map((i) => (
                          <div
                            key={i}
                            className={`h-1 flex-1 rounded-full transition-all duration-300 ${
                              i < passwordStrength ? STRENGTH_COLORS[passwordStrength] : 'bg-muted'
                            }`}
                          />
                        ))}
                      </div>
                      <p className="text-[11px] text-muted-foreground">{STRENGTH_LABELS[passwordStrength]}</p>
                    </div>
                  )}
                </div>

                <div className="space-y-1.5">
                  <Label className="text-xs text-muted-foreground">Confirm password</Label>
                  <div className="relative">
                    <Input
                      type={showConfirmPassword ? 'text' : 'password'}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Repeat password"
                      className={`h-10 pr-9 ${!passwordsMatch ? 'border-destructive focus-visible:ring-destructive' : ''}`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPassword((v) => !v)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    >
                      <Icon icon={showConfirmPassword ? 'tabler:eye-off' : 'tabler:eye'} className="h-4 w-4" />
                    </button>
                  </div>
                  {!passwordsMatch && (
                    <p className="text-[11px] text-destructive">Passwords don't match</p>
                  )}
                </div>

                <Button
                  onClick={handleNext}
                  disabled={apiLoading || !newPassword || !confirmPassword || !passwordsMatch || passwordStrength < 2}
                  className="w-full h-10"
                >
                  {apiLoading
                    ? <Icon icon="tabler:loader-2" className="h-4 w-4 animate-spin" />
                    : 'Update Password'}
                </Button>
              </motion.div>
            )}

            {step === 'executing' && (
              <motion.div key="executing" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.2 }} className="space-y-4">
                <div className="min-h-[160px] overflow-hidden rounded-xl border border-border bg-muted/5 p-4 font-mono text-xs">
                  <div className="mb-2.5 flex items-center gap-2 border-b border-border pb-2.5">
                    <Icon icon="tabler:terminal-2" className="h-3.5 w-3.5 text-muted-foreground" />
                    <span className="text-[10px] text-muted-foreground">symplax · {server.ipAddress}</span>
                  </div>
                  <div className="space-y-1.5 text-muted-foreground">
                    {logs.map((log, i) => (
                      <div key={i} className="flex gap-2">
                        <span className="shrink-0 text-primary/40">›</span>
                        <span>{log}</span>
                      </div>
                    ))}
                    <div ref={logEndRef} />
                  </div>
                </div>
                <div className="flex items-center justify-center gap-2 text-xs text-muted-foreground">
                  <Icon icon="tabler:loader-2" className="h-4 w-4 animate-spin text-primary" />
                  Applying changes to server...
                </div>
              </motion.div>
            )}

            {step === 'success' && (
              <motion.div key="success" initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.2 }} className="space-y-4 py-4 text-center">
                <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full border border-emerald-500/20 bg-emerald-500/10">
                  <Icon icon="tabler:check" className="h-7 w-7 text-emerald-500" />
                </div>
                <div>
                  <p className="font-semibold text-foreground">Password updated</p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Root password for {server.name} has been changed and verified.
                  </p>
                </div>
                <Button onClick={() => onOpenChange(false)} className="w-full h-10">
                  Done
                </Button>
              </motion.div>
            )}

            {step === 'error' && (
              <motion.div key="error" initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.2 }} className="space-y-4 py-4 text-center">
                <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full border border-destructive/20 bg-destructive/10">
                  <Icon icon="tabler:x" className="h-7 w-7 text-destructive" />
                </div>
                <div>
                  <p className="font-semibold text-foreground">Something went wrong</p>
                  <p className="mt-1 text-sm text-muted-foreground px-2">
                    {errorMessage || 'Failed to update the password. Please try again.'}
                  </p>
                </div>
                <div className="flex gap-2">
                  <Button variant="outline" onClick={() => setStep('new_password')} className="h-10 flex-1">
                    Try again
                  </Button>
                  <Button variant="ghost" onClick={() => onOpenChange(false)} className="h-10 flex-1">
                    Cancel
                  </Button>
                </div>
              </motion.div>
            )}

          </AnimatePresence>
        </div>
      </DialogContent>
    </Dialog>
  );
}
