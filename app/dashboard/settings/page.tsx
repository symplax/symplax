'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { Buddy } from '@/components/mascot';
import { createPortal } from 'react-dom';
import Image from 'next/image';
import { useSearchParams, useRouter } from 'next/navigation';
import { User, Lock, ShieldAlert, Save, Eye, EyeOff, LogOut, ShieldCheck, Monitor, KeyRound, Plus, Copy, Trash2, Wallet, Camera, Loader2, MoreHorizontal, RefreshCw, HardDrive, Link2 } from 'lucide-react';
import { Icon as IconifyIcon } from '@iconify/react';
import { StatusDot } from '@/components/ui/StatusDot';
import { useTeam } from '@/hooks/useTeam';
import type { Team, TeamBlockers } from '@/hooks/useTeam';
import { usePlanGate } from '@/hooks/usePlanGate';
import { UpgradeModal } from '@/components/ui/UpgradeModal';
import CreateTeamSheet from '@/components/team/CreateTeamSheet';
import { useInstance } from '@/hooks/useInstance';
import ApiKeysTab from '@/components/settings/ApiKeysTab';
import GitHubSetupTab from '@/components/settings/GitHubSetupTab';
import StorageTab from '@/components/settings/StorageTab';
import UpdatesTab from '@/components/settings/UpdatesTab';
import { showToast } from '@/lib/toast-utils';
import { useAuth } from '@/context/AuthContext';
import { useSocket } from '@/context/SocketContext';
import { apiCall, ApiErrorWithDetails } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetFooter } from '@/components/ui/sheet';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import zxcvbn from 'zxcvbn';
import { BillingTab } from '@/cloud';

// ── Tab config ─────────────────────────────────────────────
const TeamIcon = ({ className }: { className?: string }) => (
  <IconifyIcon icon="ri:team-line" className={className} />
);
const GitHubIcon = ({ className }: { className?: string }) => (
  <IconifyIcon icon="mdi:github" className={className} />
);
type TabDef = { id: string; label: string; icon: typeof User; danger?: boolean };
const TABS: readonly TabDef[] = [
  { id: 'profile', label: 'Profile', icon: User },
  { id: 'security', label: 'Security', icon: Lock },
  { id: 'ssh', label: 'SSH Keys', icon: KeyRound },
  { id: 'api-keys', label: 'API Keys', icon: KeyRound },
  { id: 'billing', label: 'Billing', icon: Wallet },
  { id: 'team', label: 'Team', icon: TeamIcon as typeof User },
  // A self-hosted install's own GitHub App, for its admin only.
  { id: 'github', label: 'GitHub', icon: GitHubIcon as typeof User },
  // What a self-hosted install reports to Symplax, and the switch to stop it. Admin only.
  // Updating this install and the agents on its servers. Admin only.
  { id: 'storage', label: 'Storage', icon: HardDrive },
  { id: 'updates', label: 'Updates', icon: RefreshCw },
  { id: 'danger', label: 'Danger Zone', icon: ShieldAlert, danger: true },
];
type TabId = 'profile' | 'security' | 'ssh' | 'api-keys' | 'billing' | 'team' | 'github' | 'storage' | 'updates' | 'danger';

// ── Avatar ─────────────────────────────────────────────────

function Avatar({
  name,
  src,
  uploading,
  onClick,
}: {
  name: string;
  src?: string | null;
  uploading?: boolean;
  onClick?: () => void;
}) {
  const initials = name
    .split(' ')
    .slice(0, 2)
    .map((w) => w[0])
    .join('')
    .toUpperCase();

  return (
    <button
      type="button"
      onClick={onClick}
      title="Click to change avatar"
      className="group relative h-16 w-16 flex-shrink-0 cursor-pointer rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
    >
      {src ? (
        <Image src={src} alt={name} fill className="rounded-full object-cover" sizes="64px" />
      ) : (
        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-gradient-to-br from-emerald-400 to-teal-600 text-xl font-bold text-white shadow-md">
          {initials}
        </div>
      )}

      {/* Overlay */}
      <span className="absolute inset-0 flex items-center justify-center rounded-full bg-black/40 opacity-0 transition-opacity group-hover:opacity-100">
        {uploading ? (
          <Loader2 className="h-5 w-5 animate-spin text-white" />
        ) : (
          <Camera className="h-5 w-5 text-white" />
        )}
      </span>
    </button>
  );
}

// ── Profile Tab ────────────────────────────────────────────
function ProfileTab({
  currentName,
  currentEmail,
  currentAvatar,
  securityScore,
  createdAt,
  activeSessions,
  plan,
  initialNotifPrefs,
  onNameChange,
  onAvatarChange,
}: {
  currentName: string;
  currentEmail: string;
  currentAvatar?: string | null;
  securityScore?: 'Weak' | 'Good' | 'Strong';
  createdAt?: string;
  activeSessions: number;
  plan?: string;
  initialNotifPrefs?: { server: boolean; deployments: boolean; billing: boolean; marketing: boolean } | null;
  onNameChange: (n: string) => void;
  onAvatarChange: (url: string) => void;
}) {
  const [name, setName] = useState(currentName);
  const [saving, setSaving] = useState(false);
  const [avatarSrc, setAvatarSrc] = useState<string | null>(currentAvatar ?? null);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const [highlightNotifPrefs, setHighlightNotifPrefs] = useState(false);
  const searchParams = useSearchParams();
  const [notifications, setNotifications] = useState({
    server: initialNotifPrefs?.server ?? true,
    deployments: initialNotifPrefs?.deployments ?? true,
    billing: initialNotifPrefs?.billing ?? true,
    // Must match DEFAULTS.marketing in user-prefs.ts. If the toggle showed off
    // while the server treated unset as on, the settings page would be lying
    // about what we send.
    marketing: initialNotifPrefs?.marketing ?? true,
  });
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Scroll to and highlight notification prefs when routed via ?highlight=notifications
  useEffect(() => {
    if (searchParams.get('highlight') !== 'notifications') return;
    const t1 = setTimeout(() => {
      const el = document.getElementById('notification-preferences');
      if (!el) return;
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const t2 = setTimeout(() => {
        setHighlightNotifPrefs(true);
        const t3 = setTimeout(() => setHighlightNotifPrefs(false), 3000);
        return () => clearTimeout(t3);
      }, 400);
      return () => clearTimeout(t2);
    }, 150);
    return () => clearTimeout(t1);
  }, [searchParams]);

  const saveNotifPrefs = useCallback((prefs: typeof notifications) => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(async () => {
      try {
        await apiCall('/auth/me', {
          method: 'PATCH',
          body: JSON.stringify({ notificationPrefs: prefs }),
        });
      } catch {
        showToast.error('Error', 'Failed to save notification preferences');
      }
    }, 600);
  }, []);

  const toggleNotif = (key: keyof typeof notifications) => {
    setNotifications((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      saveNotifPrefs(next);
      return next;
    });
  };

  const handleSave = async () => {
    if (name.trim().length < 2) {
      showToast.error('Validation Error', 'Name must be at least 2 characters');
      return;
    }
    setSaving(true);
    try {
      const res = await apiCall<{ user: { name: string } }>('/auth/me', {
        method: 'PATCH',
        body: JSON.stringify({ name: name.trim() }),
      });
      onNameChange(res.user.name);
      showToast.success('Success', 'Profile updated');
    } catch (err) {
      showToast.error(
        'Update Failed',
        err instanceof ApiErrorWithDetails ? err.message : 'Update failed'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // Show local preview immediately
    const localUrl = URL.createObjectURL(file);
    setAvatarSrc(localUrl);

    setUploading(true);
    try {
      const formData = new FormData();
      formData.append('avatar', file);

      const token = localStorage.getItem('token');
      const res = await fetch(
        `${process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001/api'}/auth/avatar`,
        {
          method: 'POST',
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          body: formData,
        }
      );

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error((err as { error?: string }).error ?? 'Upload failed');
      }

      const data = (await res.json()) as { user: { avatar: string } };
      const cloudinaryUrl = data.user.avatar;

      // Revoke the local blob URL now that we have the real one
      URL.revokeObjectURL(localUrl);
      setAvatarSrc(cloudinaryUrl);
      onAvatarChange(cloudinaryUrl);
      showToast.success('Success', 'Avatar updated');
    } catch (err) {
      // Revert preview on error
      setAvatarSrc(currentAvatar ?? null);
      showToast.error('Upload Failed', err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
      // Reset file input so the same file can be re-selected if needed
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const memberSince = createdAt
    ? new Date(createdAt).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
    : '—';

  return (
    <div className="space-y-6">
      {/* Your Profile */}
      <div className="rounded-2xl border border-border bg-card p-4 sm:p-6">
        <h2 className="text-base font-semibold text-foreground">Your Profile</h2>
        <p className="mt-0.5 text-sm text-muted-foreground">
          Manage how others see you on the platform.
        </p>

        <div className="mt-6 flex items-center gap-4">
          {/* Hidden file input */}
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={handleFileChange}
            disabled={uploading}
          />
          <Avatar
            name={name || currentName}
            src={avatarSrc}
            uploading={uploading}
            onClick={() => !uploading && fileRef.current?.click()}
          />
          <div>
            <p className="text-sm font-medium text-foreground">Profile Picture</p>
            <p className="text-xs text-muted-foreground">
              {avatarSrc ? 'Click the avatar to change it' : 'Click the avatar to upload a photo'}
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground/60">JPG, PNG or GIF · max 5 MB</p>
          </div>
        </div>
        <div className="mt-6 grid gap-5 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="display-name">Display Name</Label>
            <Input
              id="display-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Your name"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="email">Email Address</Label>
            <Input
              id="email"
              value={currentEmail}
              disabled
              className="cursor-not-allowed opacity-60"
            />
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <LogOut className="h-3 w-3" />
              <span>{activeSessions} Active Sessions</span>
            </div>
          </div>
        </div>

        <div className="mt-5 flex justify-end">
          <Button
            onClick={handleSave}
            disabled={saving || name.trim() === currentName}
            className="h-11 w-full gap-2 sm:h-10 sm:w-auto"
          >
            <Save className="h-4 w-4" />
            {saving ? 'Saving…' : 'Save Changes'}
          </Button>
        </div>
      </div>

      {/* Notification Preferences */}
      <div id="notification-preferences" className={`rounded-2xl border bg-card p-4 transition-all duration-700 sm:p-6 ${highlightNotifPrefs ? 'border-primary ring-4 ring-primary/20 bg-primary/5' : 'border-border ring-0'}`}>
        <h2 className="text-base font-semibold text-foreground">Notification Preferences</h2>
        <p className="mt-0.5 text-sm text-muted-foreground">
          Choose what you want to be notified about via email.
        </p>

        <div className="mt-6 space-y-4">
          <div className="flex items-center justify-between py-2">
            <div>
              <p className="text-sm font-medium text-foreground">Server Alerts</p>
              <p className="text-xs text-muted-foreground">
                Get notified about downtime or performance issues.
              </p>
            </div>
            <button
              onClick={() => toggleNotif('server')}
              className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                notifications.server ? 'bg-primary' : 'bg-muted'
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                  notifications.server ? 'translate-x-5' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          <div className="flex items-center justify-between py-2">
            <div>
              <p className="text-sm font-medium text-foreground">Deployment Updates</p>
              <p className="text-xs text-muted-foreground">
                Get notified when deployments succeed or fail.
              </p>
            </div>
            <button
              onClick={() => toggleNotif('deployments')}
              className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                notifications.deployments ? 'bg-primary' : 'bg-muted'
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                  notifications.deployments ? 'translate-x-5' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          <div className="flex items-center justify-between py-2">
            <div>
              <p className="text-sm font-medium text-foreground">Billing Receipts</p>
              <p className="text-xs text-muted-foreground">
                Receive invoices and payment confirmations.
              </p>
            </div>
            <button
              onClick={() => toggleNotif('billing')}
              className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                notifications.billing ? 'bg-primary' : 'bg-muted'
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                  notifications.billing ? 'translate-x-5' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          <div className="flex items-center justify-between py-2">
            <div>
              <p className="text-sm font-medium text-foreground">Marketing & Updates</p>
              <p className="text-xs text-muted-foreground">
                Stay informed about new features and discounts.
              </p>
            </div>
            <button
              onClick={() => toggleNotif('marketing')}
              className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                notifications.marketing ? 'bg-primary' : 'bg-muted'
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                  notifications.marketing ? 'translate-x-5' : 'translate-x-1'
                }`}
              />
            </button>
          </div>
        </div>
      </div>

      {/* Account Details */}
      <div className="rounded-2xl border border-border bg-card p-4 sm:p-6">
        <h2 className="text-base font-semibold text-foreground">Account Details</h2>
        <div className="mt-5 space-y-4">
          <div className="flex items-center justify-between border-b border-border pb-4 text-sm">
            <span className="text-muted-foreground">Subscription Plan</span>
            <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
              plan === 'PRO' ? 'bg-emerald-500/15 text-emerald-400' :
              plan === 'TEAM' ? 'bg-amber-500/15 text-amber-400' :
              'bg-muted text-muted-foreground'
            }`}>
              {plan || 'FREE'}
            </span>
          </div>
          <div className="flex items-center justify-between border-b border-border pb-4 text-sm">
            <span className="text-muted-foreground">Member Since</span>
            <span className="font-medium text-foreground">{memberSince}</span>
          </div>
          <div className="flex min-w-0 items-center justify-between gap-4 text-sm">
            <span className="text-muted-foreground">Email</span>
            <span className="min-w-0 truncate font-mono text-xs text-foreground">{currentEmail}</span>
          </div>
        </div>
      </div>

      {/* Stat cards */}
      <div className="grid gap-4 sm:grid-cols-2">
        {/* Security Score */}
        {(() => {
          const score = securityScore ?? 'Good';
          const colors = {
            Weak: {
              border: 'border-red-500/20',
              bg: 'bg-red-500/5',
              iconBg: 'bg-red-500/15',
              icon: 'text-red-500',
              label: 'text-red-400',
            },
            Good: {
              border: 'border-amber-500/20',
              bg: 'bg-amber-500/5',
              iconBg: 'bg-amber-500/15',
              icon: 'text-amber-500',
              label: 'text-amber-400',
            },
            Strong: {
              border: 'border-emerald-500/20',
              bg: 'bg-emerald-500/5',
              iconBg: 'bg-emerald-500/15',
              icon: 'text-emerald-500',
              label: 'text-emerald-400',
            },
          }[score];
          return (
            <div
              className={`flex items-center gap-4 rounded-2xl border ${colors.border} ${colors.bg} p-5`}
            >
              <div
                className={`flex h-11 w-11 items-center justify-center rounded-xl ${colors.iconBg}`}
              >
                <ShieldCheck className="h-5 w-5" />
              </div>
              <div>
                <p className={`text-[11px] font-semibold uppercase tracking-wider ${colors.label}`}>
                  Security Score
                </p>
                <p className="text-lg font-bold text-foreground">{score}</p>
                {score !== 'Strong' && (
                  <p className="mt-0.5 text-[10px] text-muted-foreground">
                    {score === 'Weak'
                      ? 'Change your password to improve'
                      : 'Change password regularly to reach Strong'}
                  </p>
                )}
              </div>
            </div>
          );
        })()}
        <div className="flex items-center gap-4 rounded-2xl border border-border bg-card p-5">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-muted">
            <Monitor className="h-5 w-5 text-muted-foreground" />
          </div>
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              Active Sessions
            </p>
            <p className="text-lg font-bold text-foreground">{activeSessions} {activeSessions === 1 ? 'Device' : 'Devices'}</p>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Security Tab ───────────────────────────────────────────
function SecurityTab() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [sessions, setSessions] = useState<any[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  // Fetch sessions
  useEffect(() => {
    const fetchSessions = async () => {
      try {
        const data = await apiCall<any[]>('/auth/sessions');
        setSessions(data);
      } catch (err) {
        console.error('Failed to fetch sessions', err);
      } finally {
        setLoadingSessions(false);
      }
    };
    fetchSessions();
  }, []);

  const handleRevokeSession = async (sessionId: string) => {
    if (revokingId) return;
    setRevokingId(sessionId);
    try {
      await apiCall(`/auth/sessions/${sessionId}`, {
        method: 'DELETE',
      });
      setSessions(sessions.filter((s) => s.id !== sessionId));
      showToast.success('Success', 'Session revoked');
    } catch (err) {
      showToast.error('Error', 'Failed to revoke session');
    } finally {
      setRevokingId(null);
    }
  };

  const getDeviceInfo = (ua: string) => {
    if (!ua) return 'Unknown Device';
    if (ua.includes('iPhone')) return 'iPhone';
    if (ua.includes('iPad')) return 'iPad';
    if (ua.includes('Android')) return 'Android Device';
    if (ua.includes('Macintosh')) return 'MacBook / iMac';
    if (ua.includes('Windows')) return 'Windows PC';
    return 'Desktop / Laptop';
  };

  const getBrowserInfo = (ua: string) => {
    if (!ua) return 'Unknown Browser';
    if (ua.includes('Chrome')) return 'Google Chrome';
    if (ua.includes('Firefox')) return 'Mozilla Firefox';
    if (ua.includes('Safari') && !ua.includes('Chrome')) return 'Apple Safari';
    if (ua.includes('Edge')) return 'Microsoft Edge';
    return 'Web Browser';
  };
  const [show, setShow] = useState({ current: false, next: false });
  const [saving, setSaving] = useState(false);

  const strengthResult = zxcvbn(next);
  const strength = next.length === 0 ? 0 : strengthResult.score;
  const strengthLabel = ['', 'Weak', 'Fair', 'Good', 'Strong'];
  const strengthColor = ['', 'bg-red-500', 'bg-yellow-500', 'bg-blue-500', 'bg-emerald-500'];

  const handleChange = async () => {
    if (next !== confirm) {
      showToast.error('Validation Error', 'New passwords do not match');
      return;
    }
    if (next.length < 8) {
      showToast.error('Validation Error', 'Password must be at least 8 characters');
      return;
    }
    setSaving(true);
    try {
      await apiCall('/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword: current, newPassword: next }),
      });
      showToast.success('Success', 'Password changed successfully');
      setCurrent('');
      setNext('');
      setConfirm('');
    } catch (err) {
      showToast.error(
        'Error',
        err instanceof ApiErrorWithDetails ? err.message : 'Failed to change password'
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-border bg-card p-4 sm:p-6">
        <h2 className="text-base font-semibold text-foreground">Change Password</h2>
        <p className="mt-0.5 text-sm text-muted-foreground">
          Use a strong password you haven&apos;t used elsewhere.
        </p>

        <div className="mt-6 space-y-5">
          <div className="space-y-2">
            <Label htmlFor="pw-current">Current Password</Label>
            <div className="relative">
              <Input
                id="pw-current"
                type={show.current ? 'text' : 'password'}
                value={current}
                onChange={(e) => setCurrent(e.target.value)}
                placeholder="Enter current password"
                className="pr-10"
              />
              <button
                type="button"
                onClick={() => setShow((s) => ({ ...s, current: !s.current }))}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                {show.current ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="pw-new">New Password</Label>
            <div className="relative">
              <Input
                id="pw-new"
                type={show.next ? 'text' : 'password'}
                value={next}
                onChange={(e) => setNext(e.target.value)}
                placeholder="Min. 8 characters"
                className="pr-10"
              />
              <button
                type="button"
                onClick={() => setShow((s) => ({ ...s, next: !s.next }))}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                {show.next ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {next.length > 0 && (
              <div className="space-y-1">
                <div className="flex gap-1">
                  {[1, 2, 3, 4].map((i) => (
                    <div
                      key={i}
                      className={`h-1 flex-1 rounded-full transition-all ${i <= strength ? strengthColor[strength] : 'bg-muted'}`}
                    />
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">
                  Strength:{' '}
                  <span className="font-medium text-foreground">{strengthLabel[strength]}</span>
                </p>
              </div>
            )}
          </div>

          <div className="space-y-2">
            <Label htmlFor="pw-confirm">Confirm New Password</Label>
            <Input
              id="pw-confirm"
              type="password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              placeholder="Re-enter new password"
            />
            {confirm && next !== confirm && (
              <p className="text-xs text-destructive">Passwords do not match</p>
            )}
          </div>

          <Button
            onClick={handleChange}
            disabled={saving || !current || !next || !confirm}
            className="h-11 w-full gap-2 sm:h-10 sm:w-auto"
          >
            <Lock className="h-4 w-4" />
            {saving ? 'Changing…' : 'Change Password'}
          </Button>
        </div>
      </div>

      <div className="rounded-2xl border border-border bg-card p-4 sm:p-6">
        <h2 className="text-base font-semibold text-foreground">Active Sessions</h2>
        <p className="mt-0.5 text-sm text-muted-foreground">
          Manage and revoke your active sessions across different devices.
        </p>

        <div className="mt-5 space-y-3">
          {loadingSessions ? (
            <div className="space-y-3">
              {[1, 2].map((i) => (
                <div key={i} className="flex items-center justify-between rounded-xl border border-border p-4">
                  <div className="flex items-center gap-3.5">
                    <Skeleton className="h-10 w-10 rounded-lg" />
                    <div className="space-y-2">
                      <div className="flex gap-2">
                        <Skeleton className="h-4 w-24" />
                        <Skeleton className="h-4 w-20 rounded-full" />
                      </div>
                      <Skeleton className="h-3 w-48" />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : sessions.length === 0 ? (
            <div className="rounded-xl py-8 text-center">
              <p className="text-sm text-muted-foreground">No active sessions found.</p>
            </div>
          ) : (
            sessions.map((session) => {
              const isCurrent = session.isCurrent;
              const device = getDeviceInfo(session.ua);
              const browser = getBrowserInfo(session.ua);
              return (
                <div
                  key={session.id}
                  className={`flex flex-col items-stretch gap-3 rounded-xl border p-4 transition-all sm:flex-row sm:items-center sm:justify-between ${
                    isCurrent
                      ? 'border-primary/20 bg-primary/[.02]'
                      : 'border-border hover:border-border/80'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-3.5">
                    <div
                      className={`flex h-10 w-10 items-center justify-center rounded-lg ${
                        isCurrent ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground'
                      }`}
                    >
                      <Monitor className="h-4.5 w-4.5" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <p className="truncate text-sm font-medium text-foreground">{device}</p>
                        {isCurrent && (
                          <StatusDot status="online" label="Current Session" />
                        )}
                      </div>
                      <p className="mt-0.5 break-words text-xs text-muted-foreground">
                        {browser} · {session.ip} · Last seen{' '}
                        {new Date(session.lastSeenAt).toLocaleDateString()}
                      </p>
                    </div>
                  </div>
                  {!isCurrent && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleRevokeSession(session.id)}
                      disabled={revokingId === session.id}
                      className="h-10 w-full text-xs text-muted-foreground hover:bg-red-500/10 hover:text-red-400 disabled:opacity-50 sm:h-8 sm:w-auto"
                    >
                      {revokingId === session.id ? 'Revoking...' : 'Revoke'}
                    </Button>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* 2FA Section */}
      <div className="rounded-2xl border border-border bg-card p-4 sm:p-6">
        <div className="flex items-start justify-between">
          <div>
            <h2 className="text-base font-semibold text-foreground">Two-Factor Authentication</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              Add an extra layer of security to your account.
            </p>
          </div>
          <div className="flex h-6 items-center">
            <div className="relative inline-flex h-5 w-9 shrink-0 cursor-not-allowed items-center rounded-full bg-muted transition-colors">
              <span className="inline-block h-3.5 w-3.5 translate-x-1 rounded-full bg-white transition-transform" />
            </div>
          </div>
        </div>

        <div className="mt-6 flex flex-col items-center gap-4 rounded-xl p-5 text-center">
          <div>
            <p className="text-sm font-medium text-foreground">2FA is currently disabled</p>
            <p className="mt-1 max-w-[280px] text-xs text-muted-foreground">
              Protect your account by requiring both a password and a secondary verification code.
            </p>
          </div>
          <Button size="sm" variant="outline" className="mt-2" disabled>
            Configure 2FA
          </Button>
          <p className="text-[10px] italic text-muted-foreground/60">2FA module is coming soon</p>
        </div>
      </div>
    </div>
  );
}

interface SSHKey {
  id: string;
  name: string;
  publicKey: string;
  createdAt: string;
}

function SSHKeysTab() {
  const [keys, setKeys] = useState<SSHKey[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [newName, setNewName] = useState('');
  const [newKey, setNewKey] = useState('');
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    fetchKeys();
  }, []);

  const fetchKeys = async () => {
    try {
      const data = await apiCall('/ssh-keys');
      setKeys(data as SSHKey[]);
    } catch (err) {
      showToast.error('Error', 'Failed to fetch SSH keys');
    } finally {
      setIsLoading(false);
    }
  };

  const handleAdd = async () => {
    if (!newName.trim() || !newKey.trim()) {
      showToast.error('Validation Error', 'Please fill in both fields');
      return;
    }

    setAdding(true);
    try {
      const data = await apiCall('/ssh-keys', {
        method: 'POST',
        body: JSON.stringify({ name: newName.trim(), publicKey: newKey.trim() }),
      });
      setKeys((prev) => [data as SSHKey, ...prev]);
      setNewName('');
      setNewKey('');
      setShowAdd(false);
      showToast.success('Success', 'SSH key added');
    } catch (err) {
      showToast.error(
        'Error',
        err instanceof ApiErrorWithDetails ? err.message : 'Failed to add SSH key'
      );
    } finally {
      setAdding(false);
    }
  };

  const [isDeleteKeyModalOpen, setIsDeleteKeyModalOpen] = useState(false);
  const [keyToDelete, setKeyToDelete] = useState<string | null>(null);

  const requestDelete = (id: string) => {
    setKeyToDelete(id);
    setIsDeleteKeyModalOpen(true);
  };

  const handleConfirmDelete = async () => {
    if (!keyToDelete) return;
    try {
      await apiCall(`/ssh-keys/${keyToDelete}`, { method: 'DELETE' });
      setKeys((prev) => prev.filter((k) => k.id !== keyToDelete));
      showToast.success('Success', 'SSH key removed');
    } catch (err) {
      showToast.error('Error', 'Failed to remove SSH key');
    } finally {
      setKeyToDelete(null);
    }
  };

  const handleRemove = async (id: string) => {
    requestDelete(id);
  };

  const handleCopy = (publicKey: string) => {
    navigator.clipboard.writeText(publicKey);
    showToast.success('Success', 'Copied to clipboard');
  };

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-border bg-card p-4 sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-foreground">SSH Keys</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              Manage SSH keys used for direct access to your instances.
            </p>
          </div>
          <Button size="sm" onClick={() => setShowAdd(true)} className="h-11 w-full shrink-0 gap-1.5 sm:h-9 sm:w-auto">
            <Plus className="h-4 w-4" />
            Add New Key
          </Button>
        </div>

        {/* Key list */}
        <div className="mt-5 space-y-3">
          {isLoading ? (
            <SSHKeysSkeleton />
          ) : keys.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl py-4 text-center">
              <Buddy pose="ssh-key" size={140} className="-mb-2" />
              <p className="mx-auto max-w-xs text-xs text-muted-foreground">
                Add your first SSH key to enable secure access to your servers.
              </p>
            </div>
          ) : (
            keys.map((key) => {
              const parts = key.publicKey.split(' ');
              const type = parts[0] || 'ssh-rsa';
              const fingerprint = parts[1]
                ? parts[1].slice(0, 10) + '...' + parts[1].slice(-4)
                : 'key...data';
              const date = new Date(key.createdAt).toLocaleDateString('en-US', {
                month: 'short',
                day: 'numeric',
                year: 'numeric',
              });

              return (
                <div
                  key={key.id}
                  className="group flex flex-col items-stretch gap-3 rounded-xl border border-border p-4 transition-all hover:border-border/80 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex min-w-0 items-center gap-3.5">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-muted">
                      <KeyRound className="h-4.5 w-4.5 text-muted-foreground" />
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">{key.name}</p>
                      <p className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                        <span className="min-w-0 truncate font-mono">
                          {type} {fingerprint}
                        </span>
                        <span>·</span>
                        <span>Added {date}</span>
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center justify-end gap-1 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100">
                    <button
                      onClick={() => handleCopy(key.publicKey)}
                      className="rounded-xl p-2.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground sm:rounded-md sm:p-1.5"
                      title="Copy"
                    >
                      <Copy className="h-4 w-4" />
                    </button>
                    <button
                      onClick={() => handleRemove(key.id)}
                      className="rounded-xl p-2.5 text-muted-foreground transition-colors hover:bg-red-500/10 hover:text-red-400 sm:rounded-md sm:p-1.5"
                      title="Remove"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      <ConfirmModal
        open={isDeleteKeyModalOpen}
        onOpenChange={setIsDeleteKeyModalOpen}
        variant="danger"
        title="Remove SSH Key?"
        description={
          <>
            Are you sure you want to remove <strong>{keys.find(k => k.id === keyToDelete)?.name}</strong>? This will revoke its access to all servers managed by Symplax.
          </>
        }
        confirmText="Remove Key"
        onConfirm={handleConfirmDelete}
      />

      <Sheet open={showAdd} onOpenChange={(open) => { setShowAdd(open); if (!open) { setNewName(''); setNewKey(''); } }}>
        <SheetContent side="right" className="flex w-full flex-col sm:max-w-md">
          <SheetHeader className="border-b border-border pb-4">
            <SheetTitle className="text-base font-bold tracking-tight">Add SSH Key</SheetTitle>
            <p className="text-xs text-muted-foreground">Grant a public key direct access to your instances.</p>
          </SheetHeader>
          <div className="flex-1 overflow-y-auto px-1 py-4">
            <div className="grid gap-4">
              <div className="space-y-2">
                <Label htmlFor="key-name">Key Name</Label>
                <Input
                  id="key-name"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g. MacBook-Work"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="key-content">Public Key</Label>
                <textarea
                  id="key-content"
                  value={newKey}
                  onChange={(e) => setNewKey(e.target.value)}
                  placeholder="ssh-ed25519 AAAA..."
                  rows={5}
                  className="flex w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                />
              </div>
            </div>
          </div>
          <SheetFooter className="border-t border-border pt-4">
            <Button className="w-full font-bold gap-1.5" onClick={handleAdd} disabled={adding || !newName.trim() || !newKey.trim()}>
              {adding ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              Add Key
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </div>
  );
}
function ProfileSkeleton() {
  return (
    <div className="space-y-6">
      {/* Profile Card */}
      <div className="rounded-2xl border border-border bg-card p-6">
        <div className="space-y-2">
          <Skeleton className="h-5 w-32" />
          <Skeleton className="h-4 w-64" />
        </div>
        <div className="mt-6 flex items-center gap-4">
          <Skeleton className="h-16 w-16 rounded-full" />
          <div className="space-y-2">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-3 w-48" />
            <Skeleton className="h-3 w-32" />
          </div>
        </div>
        <div className="mt-6 grid gap-5 sm:grid-cols-2">
          <div className="space-y-2">
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-10 w-full" />
          </div>
          <div className="space-y-2">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-10 w-full" />
            <div className="flex gap-2">
              <Skeleton className="h-3 w-3" />
              <Skeleton className="h-3 w-20" />
            </div>
          </div>
        </div>
        <div className="mt-5 flex justify-end">
          <Skeleton className="h-10 w-32" />
        </div>
      </div>

      {/* Notifications Card */}
      <div className="rounded-2xl border border-border bg-card p-6">
        <Skeleton className="h-5 w-48" />
        <Skeleton className="h-4 w-72 mt-2" />
        <div className="mt-6 space-y-4">
          {[1, 2, 3].map((i) => (
            <div key={i} className="flex items-center justify-between py-2">
              <div className="space-y-2">
                <Skeleton className="h-4 w-24" />
                <Skeleton className="h-3 w-48" />
              </div>
              <Skeleton className="h-5 w-9 rounded-full" />
            </div>
          ))}
        </div>
      </div>

      {/* Account Details Card */}
      <div className="rounded-2xl border border-border bg-card p-6">
        <Skeleton className="h-5 w-32" />
        <div className="mt-6 space-y-4">
          {[1, 2, 3].map((i) => (
            <div key={i} className="flex items-center justify-between border-b border-border pb-4 last:border-0 last:pb-0">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-4 w-16" />
            </div>
          ))}
        </div>
      </div>

      {/* Stat Cards */}
      <div className="grid gap-4 sm:grid-cols-2">
        <Skeleton className="h-24 w-full rounded-2xl" />
        <Skeleton className="h-24 w-full rounded-2xl" />
      </div>
    </div>
  );
}

function SecuritySkeleton() {
  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-border bg-card p-6">
        <div className="space-y-2">
          <Skeleton className="h-5 w-36" />
          <Skeleton className="h-4 w-72" />
        </div>
        <div className="mt-6 space-y-5">
          {[1, 2, 3].map((i) => (
            <div key={i} className="space-y-2">
              <Skeleton className="h-4 w-32" />
              <Skeleton className="h-10 w-full" />
            </div>
          ))}
          <Skeleton className="h-10 w-36" />
        </div>
      </div>

      <div className="rounded-2xl border border-border bg-card p-6">
        <Skeleton className="h-5 w-32" />
        <Skeleton className="h-4 w-80 mt-2" />
        <div className="mt-5 space-y-3">
          {[1, 2].map((i) => (
            <div key={i} className="flex items-center justify-between rounded-xl border p-4">
              <div className="flex items-center gap-3.5">
                <Skeleton className="h-10 w-10 rounded-lg" />
                <div className="space-y-2">
                  <div className="flex gap-2">
                    <Skeleton className="h-4 w-24" />
                    <Skeleton className="h-4 w-20 rounded-full" />
                  </div>
                  <Skeleton className="h-3 w-48" />
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function SSHKeysSkeleton() {
  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-border bg-card p-6">
        <div className="flex items-start justify-between">
          <div className="space-y-2">
            <Skeleton className="h-5 w-24" />
            <Skeleton className="h-4 w-64" />
          </div>
          <Skeleton className="h-9 w-32" />
        </div>
        <div className="mt-5 space-y-3">
          {[1, 2].map((i) => (
            <div key={i} className="flex items-center justify-between rounded-xl border border-border p-4">
              <div className="flex items-center gap-3.5">
                <Skeleton className="h-10 w-10 rounded-lg" />
                <div className="space-y-2">
                  <Skeleton className="h-4 w-28" />
                  <Skeleton className="h-3 w-56" />
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}


// ── Delete Account Modal ───────────────────────────────────
function DeleteAccountButton({ onLogout }: { onLogout: () => void }) {
  const [isOpen, setIsOpen] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [emailInput, setEmailInput] = useState('');
  const [deleting, setDeleting] = useState(false);
  const { user } = useAuth();

  const canDelete = acknowledged && emailInput === user?.email;

  const handleClose = () => {
    setIsOpen(false);
    setAcknowledged(false);
    setEmailInput('');
  };

  const handleDelete = async () => {
    setDeleting(true);
    try {
      await apiCall('/auth/me', { method: 'DELETE' });
      showToast.success('Account Deleted', 'Your account has been permanently removed');
      onLogout();
    } catch (err) {
      showToast.error(
        'Deletion Failed',
        err instanceof ApiErrorWithDetails ? err.message : 'Deletion failed'
      );
      setDeleting(false);
    }
  };

  return (
    <>
      <Button variant="destructive" size="sm" onClick={() => setIsOpen(true)} className="h-11 w-full shrink-0 sm:h-9 sm:w-auto">
        Delete Account
      </Button>

      {isOpen && createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4">
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={handleClose} />
          <div className="relative max-h-[calc(100dvh-1.5rem)] w-full max-w-md overflow-y-auto rounded-2xl border border-red-500/20 bg-card shadow-2xl">

            {/* Header */}
            <div className="flex items-center justify-between border-b border-border px-4 py-4 sm:px-6">
              <h2 className="text-base font-semibold text-foreground">Delete Account</h2>
              <button onClick={handleClose} className="text-muted-foreground hover:text-foreground transition-colors">
                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            <div className="space-y-4 px-4 py-5 sm:px-6">
              {/* Warning banner */}
              <div className="flex items-start gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3">
                <svg className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
                </svg>
                <p className="text-sm font-medium text-amber-400">
                  Unexpected bad things will happen if you don&apos;t read this.
                </p>
              </div>

              {/* Consequences list */}
              <div className="rounded-lg border border-border bg-muted/20 px-4 py-3">
                <p className="text-sm text-muted-foreground leading-relaxed">
                  This will permanently delete your account, all{' '}
                  <strong className="text-foreground">deployed applications</strong>,{' '}
                  <strong className="text-foreground">connected VPS servers</strong>,{' '}
                  <strong className="text-foreground">SSH keys</strong>,{' '}
                  <strong className="text-foreground">projects and build history</strong>,{' '}
                  <strong className="text-foreground">billing records</strong>, and remove all data
                  associated with your profile.
                </p>
              </div>

              {/* Acknowledge button - step 1 */}
              {!acknowledged ? (
                <button
                  onClick={() => setAcknowledged(true)}
                  className="w-full rounded-lg border border-border bg-muted/30 px-4 py-2.5 text-sm font-medium text-foreground transition-colors hover:bg-muted/60"
                >
                  I have read and understand these effects
                </button>
              ) : (
                /* Email confirmation - step 2 */
                <div className="space-y-2">
                  <p className="text-xs text-muted-foreground">
                    To confirm, type{' '}
                    <span className="font-mono font-semibold text-foreground">{user?.email}</span>
                  </p>
                  <Input
                    autoFocus
                    value={emailInput}
                    onChange={(e) => setEmailInput(e.target.value)}
                    placeholder="Enter your email"
                    className="font-mono text-sm"
                  />
                </div>
              )}
            </div>

            {/* Footer */}
            {acknowledged && (
              <div className="flex flex-col-reverse items-stretch gap-3 border-t border-border px-4 py-4 sm:flex-row sm:items-center sm:justify-end sm:px-6">
                <Button variant="outline" size="sm" onClick={handleClose}>
                  Cancel
                </Button>
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={!canDelete || deleting}
                  onClick={handleDelete}
                  className="gap-2"
                >
                  {deleting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Permanently Delete Account
                </Button>
              </div>
            )}
          </div>
        </div>,
        document.body
      )}
    </>
  );
}

// ── Team Tab ────────────────────────────────────────────────
const ROLE_LABELS: Record<string, string> = { OWNER: 'Owner', ADMIN: 'Admin', DEVELOPER: 'Developer', VIEWER: 'Viewer' };
const ROLE_COLORS: Record<string, string> = {
  OWNER:     'bg-amber-500/10 text-amber-500 border-amber-500/20',
  ADMIN:     'bg-blue-500/10 text-blue-500 border-blue-500/20',
  DEVELOPER: 'bg-emerald-500/10 text-emerald-500 border-emerald-500/20',
  VIEWER:    'bg-muted text-muted-foreground border-border',
};

// One line each, in the words of what the person can do. Matches the access rules in
// server/src/lib/team-access.ts and secret-access.ts.
const ROLE_HINTS: Record<string, string> = {
  ADMIN: 'Manages everything and everyone except the team itself. Sees secrets and the server console.',
  DEVELOPER: 'Deploys and manages apps and databases. Secrets stay masked, and every reveal is logged.',
  VIEWER: 'Read-only. Sees apps, servers and logs, changes nothing.',
};
const INVITABLE_ROLES = ['ADMIN', 'DEVELOPER', 'VIEWER'] as const;

function TeamTab() {
  const instance = useInstance();
  const { user } = useAuth();
  const { socket } = useSocket();
  const { getMyTeams, getTeam, inviteMember, updateMemberRole, removeMember, revokeInvite, deleteTeam, loading } = useTeam();
  const { limitData, clearLimit, openLimit, intercept } = usePlanGate();

  const [teams, setTeams] = useState<Team[]>([]);
  const [activeTeam, setActiveTeam] = useState<Team | null>(null);
  const [deleteBlockers, setDeleteBlockers] = useState<TeamBlockers | null>(null);
  const [loadingTeam, setLoadingTeam] = useState(false);
  const [isCreateOpen, setIsCreateOpen] = useState(false);

  // Invite form
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'ADMIN' | 'DEVELOPER' | 'VIEWER'>('DEVELOPER');
  const [inviting, setInviting] = useState(false);

  // Rename
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState('');

  // Delete
  const [isDeleting, setIsDeleting] = useState(false);

  // Removing a member or revoking an invite asks first: both used to happen on one click.
  const [memberToRemove, setMemberToRemove] = useState<{ id: string; name: string } | null>(null);
  const [inviteToRevoke, setInviteToRevoke] = useState<{ id: string; email: string } | null>(null);

  const load = useCallback(async (forceFirst = false) => {
    const list = await getMyTeams();
    setTeams(list);
    if (list.length > 0 && (forceFirst || !activeTeam)) {
      loadTeam(list[0].id);
    } else if (list.length === 0) {
      setActiveTeam(null);
    }
    return list;
  }, []);

  const loadTeam = async (id: string) => {
    setLoadingTeam(true);
    const t = await getTeam(id);
    setActiveTeam(t);
    setLoadingTeam(false);
  };

  useEffect(() => { load(); }, []);

  // Real-time: re-fetch when role changes or members join/leave
  useEffect(() => {
    if (!socket) return;

    const onRoleUpdated = ({ teamId }: { teamId: string }) => {
      if (activeTeam?.id === teamId) loadTeam(teamId);
    };
    const onMemberLeft = ({ teamId }: { teamId: string }) => {
      if (activeTeam?.id === teamId) loadTeam(teamId);
    };
    const onRemoved = ({ teamId, teamName }: { teamId: string; teamName: string }) => {
      // The toast is the layout's, shown on every page.
      load(true);
    };

    socket.on('team:role-updated', onRoleUpdated);
    socket.on('team:member-left',  onMemberLeft);
    socket.on('team:removed',      onRemoved);

    return () => {
      socket.off('team:role-updated', onRoleUpdated);
      socket.off('team:member-left',  onMemberLeft);
      socket.off('team:removed',      onRemoved);
    };
  }, [socket, activeTeam?.id]);

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeTeam || !inviteEmail) return;
    setInviting(true);
    try {
      const ok = await inviteMember(activeTeam.id, inviteEmail, inviteRole);
      if (ok) {
        if (ok.emailSent === false && ok.inviteUrl) {
          // No mail on this install: nothing was sent, so the link is the invitation.
          const copied = await navigator.clipboard?.writeText(ok.inviteUrl).then(() => true, () => false);
          showToast.success('Invite created', copied
            ? `No email is set up here, so the link is copied. Send it to ${inviteEmail}.`
            : `No email is set up here. Copy the link below and send it to ${inviteEmail}.`);
        } else {
          showToast.success('Invite Sent', `Invitation sent to ${inviteEmail}`);
        }
        setInviteEmail('');
        loadTeam(activeTeam.id);
      }
    } catch (err) {
      if (!intercept(err)) showToast.error('Error', 'Failed to send invite');
    } finally {
      setInviting(false);
    }
  };

  // Held while the change is saving, so a second pick cannot race the first.
  const [changingRoleOf, setChangingRoleOf] = useState<string | null>(null);
  const handleRoleChange = async (memberId: string, role: 'ADMIN' | 'DEVELOPER' | 'VIEWER') => {
    if (!activeTeam || changingRoleOf) return;
    setChangingRoleOf(memberId);
    try {
      const ok = await updateMemberRole(activeTeam.id, memberId, role);
      if (ok) await loadTeam(activeTeam.id);
    } finally {
      setChangingRoleOf(null);
    }
  };

  const handleRemove = async (memberId: string, memberName: string) => {
    if (!activeTeam) return;
    const ok = await removeMember(activeTeam.id, memberId);
    if (ok) { showToast.success('Removed', `${memberName} removed from team`); loadTeam(activeTeam.id); }
  };

  const copyInviteLink = async (link: string, email: string) => {
    const copied = await navigator.clipboard?.writeText(link).then(() => true, () => false);
    if (copied) showToast.success('Link copied', `Send it to ${email}. It works until it expires.`);
    else showToast.error('Could not copy', link);
  };

  const handleRevokeInvite = async (inviteId: string, email: string) => {
    if (!activeTeam) return;
    const ok = await revokeInvite(activeTeam.id, inviteId);
    if (ok) { showToast.success('Revoked', `Invite to ${email} revoked`); loadTeam(activeTeam.id); }
  };

  const handleRenameOpen = () => {
    setRenameValue(activeTeam?.name ?? '');
    setIsRenaming(true);
  };

  const handleRenameSave = async () => {
    if (!activeTeam || !renameValue.trim()) return;
    const teamId = activeTeam.id;
    const res = await apiCall(`/teams/${teamId}`, { method: 'PATCH', body: JSON.stringify({ name: renameValue.trim() }) });
    if (!res) throw new Error('rename failed');
    showToast.success('Renamed', `Team renamed to "${renameValue.trim()}"`);
    await load();
    loadTeam(teamId);
  };

  const handleDeleteConfirm = async () => {
    if (!activeTeam) return;
    const result = await deleteTeam(activeTeam.id);
    if (!result.ok && result.blockers) {
      // Refused, not failed: say what is in the way instead of a generic error.
      setIsDeleting(false);
      setDeleteBlockers(result.blockers);
      return;
    }
    if (!result.ok) throw new Error('delete failed');
    showToast.success('Deleted', `Team "${activeTeam.name}" deleted`);
    setActiveTeam(null);
    load(true);
  };

  const isOwner = activeTeam?.ownerId === user?.id;
  const myMember = activeTeam?.members?.find(m => m.user.id === user?.id);
  const canManage = isOwner || myMember?.role === 'ADMIN';

  if (teams.length === 0 && !loading) {
    return (
      <div className="space-y-6 pb-10">
        <div className="rounded-2xl border border-border bg-card p-4 sm:p-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-foreground">Team</h2>
              <p className="mt-0.5 text-sm text-muted-foreground">Work on your infrastructure together.</p>
            </div>
            <Button size="sm" onClick={() => setIsCreateOpen(true)} className="h-11 w-full shrink-0 gap-1.5 sm:h-9 sm:w-auto">
              <Plus className="h-4 w-4" />
              Create Team
            </Button>
          </div>
          <div className="mt-5 flex flex-col items-center justify-center rounded-xl py-4 text-center">
            <Buddy pose="team" size={180} className="mb-4" />
            <p className="mx-auto max-w-xs text-xs text-muted-foreground">
              Create a team to invite people and choose what each of them can do.
            </p>
          </div>
        </div>
        <CreateTeamSheet open={isCreateOpen} onOpenChange={setIsCreateOpen} onSuccess={(t) => { setIsCreateOpen(false); load(); }} />
        <UpgradeModal data={limitData} onClose={clearLimit} />
      </div>
    );
  }

  const myRole = isOwner ? 'OWNER' : myMember?.role;
  const memberCount = activeTeam?.members?.length ?? 0;

  return (
    <div className="space-y-6 pb-10">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-xl font-bold text-foreground">Team</h2>
          <p className="mt-1 text-sm text-muted-foreground">Who can work on your infrastructure, and what they can do.</p>
        </div>
        <Button size="sm" onClick={() => setIsCreateOpen(true)} variant="outline" className="h-10 shrink-0 gap-1.5 px-3 sm:h-9">
          <Plus className="h-4 w-4" /> New Team
        </Button>
      </div>

      {/* The team being managed: everything below is about this one. */}
      <div className="rounded-2xl border border-border bg-card p-4 sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-3.5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-base font-bold text-primary">
              {(activeTeam?.name ?? teams[0]?.name ?? '?')[0]?.toUpperCase()}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1">
                <h3 className="truncate text-base font-semibold text-foreground">{activeTeam?.name ?? '\u00a0'}</h3>
                {isOwner && activeTeam && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" title="Team options">
                        <MoreHorizontal className="h-4 w-4" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start">
                      <DropdownMenuItem onClick={handleRenameOpen}>
                        <IconifyIcon icon="tabler:pencil" className="mr-2 h-3.5 w-3.5" /> Rename team
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onClick={() => setIsDeleting(true)} className="text-red-500 focus:text-red-500">
                        <Trash2 className="mr-2 h-3.5 w-3.5" /> Delete team
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {myRole ? <>You are {myRole === 'OWNER' ? 'the owner' : `${myRole === 'ADMIN' ? 'an' : 'a'} ${ROLE_LABELS[myRole].toLowerCase()}`} · </> : null}
                {memberCount} member{memberCount === 1 ? '' : 's'}
              </p>
            </div>
          </div>
          {teams.length > 1 && (
            <Select value={activeTeam?.id} onValueChange={(id) => loadTeam(id)}>
              <SelectTrigger className="h-10 w-full sm:w-56">
                <SelectValue placeholder="Switch team" />
              </SelectTrigger>
              <SelectContent>
                {teams.map((t) => <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
        </div>
      </div>

      {loadingTeam || !activeTeam ? (
        <div className="space-y-3">{[...Array(3)].map((_, i) => <Skeleton key={i} className="h-16 w-full rounded-xl" />)}</div>
      ) : (
        <>
          {/* Invite form */}
          {canManage ? (
            <div className="rounded-2xl border border-border bg-card p-4 sm:p-6">
              <h3 className="text-sm font-semibold text-foreground">Invite someone</h3>
              <p className="mt-0.5 text-xs text-muted-foreground">They get an email with a link to join {activeTeam.name}.</p>
              <form onSubmit={handleInvite} className="mt-4 flex flex-col gap-3 sm:flex-row">
                <Input
                  type="email"
                  placeholder="colleague@company.com"
                  value={inviteEmail}
                  onChange={e => setInviteEmail(e.target.value)}
                  className="h-11 min-w-0 flex-1 sm:h-10"
                  required
                />
                <Select value={inviteRole} onValueChange={(v) => setInviteRole(v as typeof inviteRole)}>
                  <SelectTrigger className="h-11 w-full sm:h-10 sm:w-40">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {INVITABLE_ROLES.map((r) => <SelectItem key={r} value={r}>{ROLE_LABELS[r]}</SelectItem>)}
                  </SelectContent>
                </Select>
                <Button type="submit" disabled={inviting || !inviteEmail} className="h-11 w-full gap-2 sm:h-10 sm:w-auto">
                  {inviting && <Loader2 className="h-4 w-4 animate-spin" />}
                  Send Invite
                </Button>
              </form>
              <p className="mt-3 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">{ROLE_LABELS[inviteRole]}:</span> {ROLE_HINTS[inviteRole]}
              </p>
              {instance.mode === 'selfhosted' && !instance.email && (
                <p className="text-xs text-muted-foreground">
                  No email is set up on this install, so invites are not sent. After inviting, copy the link and send it yourself.
                </p>
              )}
            </div>
          ) : (
            <p className="rounded-xl border border-dashed border-border px-4 py-3 text-xs text-muted-foreground">
              Only the owner and admins can invite people or change roles.
            </p>
          )}

          {/* Members list */}
          <div className="overflow-hidden rounded-2xl border border-border bg-card">
            <div className="border-b border-border px-4 py-4 sm:px-6">
              <h3 className="text-sm font-semibold text-foreground">
                Members <span className="ml-1.5 font-normal text-muted-foreground">{memberCount}</span>
              </h3>
            </div>
            <div className="divide-y divide-border">
              {activeTeam.members?.map(member => {
                const isSelf = member.user.id === user?.id;
                const isTeamOwner = member.user.id === activeTeam.ownerId;
                const effectiveRole = isTeamOwner ? 'OWNER' : member.role;
                const editable = canManage && !isTeamOwner && !isSelf;
                return (
                  <div key={member.id} className="group flex items-center gap-3 px-4 py-4 sm:gap-4 sm:px-6">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/10 text-sm font-bold text-primary">
                      {member.user.avatar
                        ? <img src={member.user.avatar} alt="" className="h-9 w-9 rounded-full object-cover" />
                        : member.user.name[0].toUpperCase()}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-foreground">
                        {member.user.name} {isSelf && <span className="font-normal text-muted-foreground">(you)</span>}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">{member.user.email}</p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {editable ? (
                        <Select value={member.role} disabled={changingRoleOf !== null} onValueChange={(v) => handleRoleChange(member.id, v as typeof inviteRole)}>
                          <SelectTrigger className="h-8 w-[118px] text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent align="end">
                            {INVITABLE_ROLES.map((r) => <SelectItem key={r} value={r} className="text-xs">{ROLE_LABELS[r]}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      ) : (
                        <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${ROLE_COLORS[effectiveRole]}`}>
                          {ROLE_LABELS[effectiveRole]}
                        </span>
                      )}
                      {editable && (
                        <button
                          onClick={() => setMemberToRemove({ id: member.id, name: member.user.name })}
                          className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-red-500/10 hover:text-red-500 sm:opacity-0 sm:group-hover:opacity-100"
                          title="Remove from team"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Pending invites */}
          {canManage && activeTeam.invites && activeTeam.invites.length > 0 && (
            <div className="overflow-hidden rounded-2xl border border-border bg-card">
              <div className="border-b border-border px-4 py-4 sm:px-6">
                <h3 className="text-sm font-semibold text-foreground">
                  Waiting to join <span className="ml-1.5 font-normal text-muted-foreground">{activeTeam.invites.length}</span>
                </h3>
              </div>
              <div className="divide-y divide-border">
                {activeTeam.invites.map(invite => (
                  <div key={invite.id} className="group flex items-center gap-3 px-4 py-4 sm:gap-4 sm:px-6">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-dashed border-border text-sm font-bold text-muted-foreground">
                      {invite.email[0].toUpperCase()}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-foreground">{invite.email}</p>
                      <p className="text-xs text-muted-foreground">
                        Invited as {ROLE_LABELS[invite.role].toLowerCase()} · link expires {new Date(invite.expiresAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {invite.link && (
                        <button
                          type="button"
                          onClick={() => copyInviteLink(invite.link!, invite.email)}
                          className="rounded-xl p-2.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground sm:rounded-md sm:p-1.5"
                          title="Copy invite link"
                          aria-label={`Copy the invite link for ${invite.email}`}
                        >
                          <Link2 className="h-4 w-4" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setInviteToRevoke({ id: invite.id, email: invite.email })}
                        className="rounded-xl p-2.5 text-muted-foreground transition-colors hover:bg-red-500/10 hover:text-red-400 sm:rounded-md sm:p-1.5"
                        title="Revoke invite"
                        aria-label={`Revoke the invite for ${invite.email}`}
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      <ConfirmModal
        open={!!memberToRemove}
        onOpenChange={(o) => { if (!o) setMemberToRemove(null); }}
        variant="danger"
        title={`Remove ${memberToRemove?.name}?`}
        description={`They lose access to ${activeTeam?.name} straight away, including any API keys they made for it.`}
        confirmText="Remove"
        onConfirm={async () => { if (memberToRemove) await handleRemove(memberToRemove.id, memberToRemove.name); setMemberToRemove(null); }}
      />

      <ConfirmModal
        open={!!inviteToRevoke}
        onOpenChange={(o) => { if (!o) setInviteToRevoke(null); }}
        variant="danger"
        title="Revoke this invite?"
        description={`The link sent to ${inviteToRevoke?.email} stops working. You can invite them again later.`}
        confirmText="Revoke"
        onConfirm={async () => { if (inviteToRevoke) await handleRevokeInvite(inviteToRevoke.id, inviteToRevoke.email); setInviteToRevoke(null); }}
      />

      <CreateTeamSheet open={isCreateOpen} onOpenChange={setIsCreateOpen} onSuccess={(t) => { setIsCreateOpen(false); load(); }} />
      <UpgradeModal data={limitData} onClose={clearLimit} />

      {/* Rename modal */}
      <ConfirmModal
        open={isRenaming}
        onOpenChange={setIsRenaming}
        title="Rename Team"
        variant="info"
        confirmText="Save"
        description={
          <Input
            autoFocus
            value={renameValue}
            onChange={e => setRenameValue(e.target.value)}
            placeholder="Team name"
            className="mt-2"
          />
        }
        onConfirm={handleRenameSave}
      />

      {/* Shown when a delete is refused because the team still owns things */}
      <ConfirmModal
        open={!!deleteBlockers}
        onOpenChange={(o) => { if (!o) setDeleteBlockers(null); }}
        title={`"${activeTeam?.name}" still has resources`}
        variant="warning"
        confirmText="Got it"
        description={
          <div className="space-y-3 text-left">
            <p>Remove these first, then delete the team.</p>
            {([
              ['Servers', (deleteBlockers?.servers ?? []).map((x) => x.name), deleteBlockers?.counts.servers ?? 0],
              ['Apps', (deleteBlockers?.apps ?? []).map((x) => `${x.name} (on ${x.server})`), deleteBlockers?.counts.apps ?? 0],
              ['Databases', (deleteBlockers?.databases ?? []).map((x) => `${x.name} (${x.engine.toLowerCase()}, on ${x.server})`), deleteBlockers?.counts.databases ?? 0],
            ] as [string, string[], number][]).filter(([, , n]) => n > 0).map(([label, names, n]) => (
              <div key={label}>
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label} ({n})</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-foreground">
                  {names.map((name) => <li key={name}>{name}</li>)}
                  {n > names.length && <li className="list-none text-muted-foreground">and {n - names.length} more</li>}
                </ul>
              </div>
            ))}
          </div>
        }
        onConfirm={() => setDeleteBlockers(null)}
      />

      {/* Delete confirmation modal */}
      <ConfirmModal
        open={isDeleting}
        onOpenChange={setIsDeleting}
        title={`Delete "${activeTeam?.name}"?`}
        description="This will remove all members and pending invites permanently."
        variant="danger"
        confirmText="Delete Team"
        requireTyped={activeTeam?.name}
        onConfirm={handleDeleteConfirm}
      />
    </div>
  );
}

// ── Danger Zone Tab ────────────────────────────────────────
function DangerTab({ onLogout }: { onLogout: () => void }) {
  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-red-500/20 bg-red-500/[.02] p-4 sm:p-6">
        <h2 className="flex items-center gap-2 text-base font-semibold text-red-400">
          <ShieldAlert className="h-5 w-5" />
          Danger Zone
        </h2>
        <p className="mt-0.5 text-sm text-muted-foreground">
          Actions in this area are irreversible and will result in permanent loss of data and cloud
          apps.
        </p>

        <div className="mt-6 space-y-3">
          <div className="flex flex-col items-stretch gap-4 rounded-xl border border-border p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">Sign Out</p>
              <p className="text-xs text-muted-foreground">
                Logs you out from all current sessions on this device.
              </p>
            </div>
            <Button variant="outline" size="sm" onClick={onLogout} className="h-11 w-full shrink-0 gap-2 sm:h-9 sm:w-auto">
              <LogOut className="h-4 w-4" />
              Sign Out
            </Button>
          </div>

          <div className="flex flex-col items-stretch gap-4 rounded-xl border border-red-500/20 bg-red-500/5 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="text-sm font-medium text-red-400">Delete Account</p>
              <p className="text-xs text-muted-foreground">
                Permanently delete your profile and all VPS instances.
              </p>
            </div>
            <DeleteAccountButton onLogout={onLogout} />
          </div>
        </div>
      </div>
    </div>
  );
}

export default function SettingsPage() {
  const { user, logout, updateUser } = useAuth();
  const searchParams = useSearchParams();
  const router = useRouter();
  const instance = useInstance();
  const requestedTab = (searchParams.get('tab') as TabId) || 'profile';
  // A self-hosted install has no billing, so no Billing tab, even by link.
  const showGithub = instance.mode === 'selfhosted' && !!user?.isAdmin;
  const activeTab: TabId = (requestedTab === 'billing' && !instance.billing) || ((requestedTab === 'github' || requestedTab === 'storage' || requestedTab === 'updates') && !showGithub) ? 'profile' : requestedTab;
  const [sessionCount, setSessionCount] = useState(1);

  // Fetch session count
  useEffect(() => {
    const fetchSessionCount = async () => {
      try {
        const data = await apiCall<any[]>('/auth/sessions');
        setSessionCount(data.length);
      } catch (err) {
        console.error('Failed to fetch session count', err);
      }
    };
    fetchSessionCount();
  }, []);

  // Sync tab with URL
  const setActiveTab = (tab: TabId) => {
    router.push(`/dashboard/settings?tab=${tab}`, { scroll: false });
  };

  const updateFields = (fields: Partial<typeof user>) => {
    if (user) {
      updateUser({ ...user, ...fields });
    }
  };

  const handleLogout = () => {
    logout();
    window.location.href = '/login';
  };

  if (!user) {
    return (
      <div className="space-y-5 sm:space-y-8">
        <div>
          <Skeleton className="h-8 w-48" />
        </div>
        <div className="grid gap-5 sm:gap-8 lg:grid-cols-[200px_1fr]">
          <div className="grid grid-cols-3 gap-2 lg:block lg:space-y-1">
            {[1, 2, 3, 4, 5].map((i) => (
              <Skeleton key={i} className="h-9 w-full" />
            ))}
          </div>
          <ProfileSkeleton />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5 sm:space-y-8">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-foreground">Account Settings</h1>
      </div>

      <div className="grid gap-5 sm:gap-8 lg:grid-cols-[200px_1fr]">
        {/* Sidebar */}
        <nav className="grid grid-cols-3 gap-2 lg:sticky lg:top-6 lg:h-fit lg:flex lg:flex-col lg:gap-0.5">
          {TABS.filter(({ id }) => (instance.billing || id !== 'billing') && (showGithub || (id !== 'github' && id !== 'storage' && id !== 'updates'))).map(({ id, label, icon: Icon, danger }) => (
            <button
              key={id}
              onClick={() => setActiveTab(id as TabId)}
              className={`flex min-w-0 items-center justify-center gap-1.5 rounded-xl px-2 py-2.5 text-center text-xs font-medium transition-all sm:gap-2 sm:text-sm lg:justify-start lg:rounded-lg lg:px-3 lg:py-2 lg:text-left ${
                activeTab === id
                  ? danger
                    ? 'bg-red-500/10 text-red-400'
                    : 'bg-primary/10 text-primary'
                  : danger
                    ? 'text-red-400/60 hover:bg-red-500/5 hover:text-red-400'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground'
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span className="truncate">{danger ? <><span className="lg:hidden">Danger</span><span className="hidden lg:inline">{label}</span></> : label}</span>
            </button>
          ))}
        </nav>

        {/* Content */}
        <div className="min-w-0">
          <div className="duration-500 animate-in fade-in slide-in-from-left-4 fill-mode-both">
            {activeTab === 'profile' && (
              <ProfileTab
                currentName={user.name}
                currentEmail={user.email}
                currentAvatar={user.avatar}
                securityScore={user.securityScore as any}
                createdAt={user.createdAt}
                activeSessions={sessionCount}
                plan={user.effectivePlan || user.plan || 'FREE'}
                initialNotifPrefs={user.notificationPrefs}
                onNameChange={(name) => updateFields({ name })}
                onAvatarChange={(avatar) => updateFields({ avatar })}
              />
            )}
            {activeTab === 'security' && <SecurityTab />}
            {activeTab === 'ssh' && <SSHKeysTab />}
            {activeTab === 'api-keys' && <ApiKeysTab />}
            {activeTab === 'billing' && <BillingTab />}
            {activeTab === 'team' && <TeamTab />}
            {activeTab === 'github' && <GitHubSetupTab />}
            {activeTab === 'storage' && <StorageTab />}
            {activeTab === 'updates' && <UpdatesTab />}
            {activeTab === 'danger' && <DangerTab onLogout={handleLogout} />}
          </div>
        </div>
      </div>
    </div>
  );
}
