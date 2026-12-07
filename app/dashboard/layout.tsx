'use client';

import CreateTeamSheet from '@/components/team/CreateTeamSheet';
import { useAuth } from '@/context/AuthContext';
import ForcePasswordChangeOverlay from '@/components/auth/ForcePasswordChangeOverlay';
import { PurchaseModal, WalletBalanceChip } from '@/cloud';
import { useVpsPurchaseModal } from '@/context/VpsPurchaseModalContext';
import { usePlanGate } from '@/hooks/usePlanGate';
import { UpgradeModal } from '@/components/ui/UpgradeModal';
import { usePathname, useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  LogOut,
  User,
  Sun,
  Moon,
  ExternalLink,
  Rocket,
  MessageSquare,
  ChevronsUpDown,
  Plus,
  Check,
  Search,
  Bell,
  CheckCircle,
  AlertTriangle,
  HardDrive,
  XCircle,
  Menu,
  HelpCircle,
  BookOpen,
  Settings,
  ArrowRight,
} from 'lucide-react';
import { useNotifications } from '@/hooks/useNotifications';
import { useSocket } from '@/context/SocketContext';
import type { Notification } from '@/lib/api-types';
import { apiCall } from '@/lib/api';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { useState, useEffect } from 'react';
import { useDeployments } from '@/hooks/useDeployments';
import { WorkspaceProvider, useWorkspace } from '@/context/WorkspaceContext';
import { showToast } from '@/lib/toast-utils';
import { GitHubPopover } from '@/components/dashboard/GitHubPopover';
import { useInstance } from '@/hooks/useInstance';
import { Icon } from '@iconify/react';
import { useTheme } from 'next-themes';
import { Skeleton } from '@/components/ui/skeleton';

const VerifiedBadge = ({ plan }: { plan: string }) => {
  if (plan === 'FREE') return null;
  const isTeam = plan === 'TEAM';
  return (
    <svg 
      viewBox="0 0 24 24" 
      aria-label="Verified account" 
      className={`h-3.5 w-3.5 shrink-0 -mt-0.5 ${isTeam ? 'fill-amber-400' : 'fill-emerald-500'}`}
    >
      <g>
        <path d="M22.5 12.5c0-1.58-.88-2.95-2.18-3.66.54-1.27.43-2.76-.36-3.92-1.16-1.16-2.65-1.27-3.92-.36C15.45 3.38 14.08 2.5 12.5 2.5c-1.58 0-2.95.88-3.66 2.18-1.27-.54-2.76-.43-3.92.36-1.16 1.16-1.27 2.65-.36 3.92C3.38 9.55 2.5 10.92 2.5 12.5c0 1.58.88 2.95 2.18 3.66-.54 1.27-.43 2.76.36 3.92 1.16 1.16 2.65 1.27 3.92.36C9.55 21.62 10.92 22.5 12.5 22.5c1.58 0 2.95-.88 3.66-2.18 1.27.54 2.76.43 3.92-.36 1.16-1.16 1.27-2.65.36-3.92 1.3-1.07 2.18-2.44 2.18-4.02zM17.74 8.74l-6.12 6.12-3.1-3.1 1.41-1.41 1.69 1.69 4.71-4.71 1.41 1.41z"></path>
      </g>
    </svg>
  );
};

/** A sidebar icon, or for the Agent, Buddy's face cropped round like Ask Buddy. */
function NavIcon({ item, className }: { item: { icon: string; image?: string }; className?: string }) {
  if (item.image) {
    return (
      <span className={`inline-block shrink-0 overflow-hidden rounded-full ${className ?? ''}`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={item.image} alt="" className="h-full w-full translate-y-[10%] scale-[2] object-cover" />
      </span>
    );
  }
  return <Icon icon={item.icon} className={className} />;
}

const NAV: { label: string; icon: string; path: string; image?: string }[] = [
  { label: 'Overview',  icon: 'tabler:layout-dashboard', path: '/dashboard' },
  { label: 'Servers',   icon: 'tabler:server-2',         path: '/dashboard/servers' },
  { label: 'Apps',      icon: 'tabler:apps',             path: '/dashboard/apps' },
  { label: 'Databases', icon: 'tabler:database',         path: '/dashboard/databases' },
  { label: 'Marketplace', icon: 'tabler:building-store',  path: '/dashboard/marketplace' },
  { label: 'Integrations', icon: 'tabler:plug-connected', path: '/dashboard/integrations' },
  // Buddy, the AI: the same face as next to every answer and on Ask Buddy.
  { label: 'Buddy',     icon: 'tabler:message-chatbot',   path: '/dashboard/buddy', image: '/buddy-avatar.webp' },
  { label: 'Backups',   icon: 'tabler:archive',           path: '/dashboard/backups' },
  { label: 'Activity',  icon: 'tabler:activity',         path: '/dashboard/activity' },
  { label: 'Settings',  icon: 'tabler:settings-2',       path: '/dashboard/settings' },
];

function DashboardLayoutInner({ children }: { children: React.ReactNode }) {
  const { user, logout, isAuthenticated, loading } = useAuth();
  const pathname = usePathname();
  const router = useRouter();
  const { theme, setTheme } = useTheme();
  const { isOpen: vpsModalOpen, billingMode: vpsModalBillingMode, closePurchaseModal } = useVpsPurchaseModal();
  const { limitData, clearLimit, openLimit } = usePlanGate();
  

  const [mounted, setMounted] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [feedbackSending, setFeedbackSending] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [isCreateTeamOpen, setIsCreateTeamOpen] = useState(false);
  const { teams, activeTeamId, activeTeam, setActiveTeamId, loadTeams, forgetTeam } = useWorkspace();
  const instance = useInstance();
  const [searchQuery, setSearchQuery] = useState('');
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const { getNotifications, markAsRead, markAllAsRead } = useNotifications();
  const { getDeployment } = useDeployments();
  const { socket } = useSocket();
  const [linkedRepo, setLinkedRepo] = useState<{ name: string; url: string } | undefined>();

  // Close mobile menu on route change
  useEffect(() => {
    setMobileMenuOpen(false);
  }, [pathname]);

  const unreadCount = notifications.filter((n) => !n.isRead).length;

  const loadNotifications = async () => {
    const res = await getNotifications(1, 20);
    if (res) setNotifications(res.notifications);
  };


  const handleMarkAllAsRead = async () => {
    await markAllAsRead();
    setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
  };

  const getNotifIcon = (type: Notification['type']) => {
    switch (type) {
      case 'success':
        return <CheckCircle className="h-5 w-5 text-emerald-500" />;
      case 'warning':
        return <AlertTriangle className="h-5 w-5 text-amber-500" />;
      case 'error':
        return <XCircle className="h-5 w-5 text-red-500" />;
      case 'info':
        return <HardDrive className="h-5 w-5 text-blue-500" />;
    }
  };

  const getNotifBg = (type: Notification['type']) => {
    switch (type) {
      case 'success':
        return 'bg-emerald-500/10';
      case 'warning':
        return 'bg-amber-500/10';
      case 'error':
        return 'bg-red-500/10';
      case 'info':
        return 'bg-blue-500/10';
    }
  };

  const timeAgo = (dateStr: string) => {
    const diff = Date.now() - new Date(dateStr).getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return 'Just now';
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    return `${Math.floor(hours / 24)}d ago`;
  };

  useEffect(() => {
    setMounted(true);

    // Cmd+K / Ctrl+K shortcut
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        setCommandOpen(true);
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Load notifications when authenticated and handle real-time via sockets
  useEffect(() => {
    if (isAuthenticated && user?.id) {
      loadNotifications();

      if (!socket) return;
      // Socket.IO room membership doesn't survive a reconnect - a fresh
      // server-side socket starts in zero rooms even though it's the same
      // client-side `socket` object, so a one-time emit here only covers the
      // very first connection. Re-subscribing on every 'connect' (including
      // reconnects) is what actually keeps this room joined for the life of
      // the session - confirmed missing via a real multi-minute VPS
      // provisioning wait where a mid-session reconnect silently dropped the
      // user out of their own room, and the eventual server:created event
      // never arrived.
      const resubscribe = () => socket.emit('subscribe', `user-${user.id}`);
      resubscribe();
      socket.on('connect', resubscribe);

      const onNew     = (n: Notification) => {
        setNotifications((prev) => [n, ...prev]);
        if (n.type === 'error' || n.type === 'warning') showToast.info(n.title, n.message);
      };
      const onRead    = ({ id }: { id: string }) =>
        setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, isRead: true } : n)));
      const onReadAll = () =>
        setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
      const onDeleted = ({ id }: { id: string }) =>
        setNotifications((prev) => prev.filter((n) => n.id !== id));

      const onRoleUpdated = ({ teamId, teamName, role }: { teamId: string; teamName: string; role: string }) => {
        const fmt = (r: string) => r.charAt(0) + r.slice(1).toLowerCase();
        showToast.info('Role updated', `Your role in ${teamName} is now ${fmt(role)}`);
        loadTeams();
      };

      const onTeamRenamed = () => { loadTeams(); };

      const onTeamDeleted = ({ teamId, teamName }: { teamId: string; teamName: string }) => {
        showToast.info('Team removed', `${teamName} was deleted by the owner`);
        forgetTeam(teamId);
        loadTeams();
      };

      // Removed from a team while it was the open workspace: back to personal,
      // or every page went on asking for that team's data and was refused.
      const onRemovedFromTeam = ({ teamId, teamName }: { teamId: string; teamName?: string }) => {
        showToast.info('Removed from team', `You were removed from ${teamName || 'a team'}`);
        forgetTeam(teamId);
        loadTeams();
      };

      socket.on('notification',           onNew);
      socket.on('notification-read',      onRead);
      socket.on('notifications-read-all', onReadAll);
      socket.on('notification-deleted',   onDeleted);
      socket.on('team:role-updated',      onRoleUpdated);
      socket.on('team:renamed',           onTeamRenamed);
      socket.on('team:deleted',           onTeamDeleted);
      socket.on('team:removed',           onRemovedFromTeam);

      return () => {
        socket.off('connect',                resubscribe);
        socket.off('notification',           onNew);
        socket.off('notification-read',      onRead);
        socket.off('notifications-read-all', onReadAll);
        socket.off('notification-deleted',   onDeleted);
        socket.off('team:role-updated',      onRoleUpdated);
        socket.off('team:renamed',           onTeamRenamed);
        socket.off('team:deleted',           onTeamDeleted);
        socket.off('team:removed',           onRemovedFromTeam);
      };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated, user?.id, socket]);

  // Auto-mark all as read when popover opens (after short delay so unread state is visible)
  useEffect(() => {
    if (notificationsOpen && isAuthenticated) {
      loadNotifications();
      const t = setTimeout(() => handleMarkAllAsRead(), 2000);
      return () => clearTimeout(t);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notificationsOpen]);

  // Load linked repo if on an app page
  useEffect(() => {
    const appId = pathname?.startsWith('/dashboard/apps/') ? pathname.split('/').pop() : null;
    if (appId && appId !== 'new' && isAuthenticated) {
      getDeployment(appId).then((data) => {
        if (data?.deployment?.gitUrl) {
          const url = data.deployment.gitUrl;
          const name = url.split('/').slice(-2).join('/');
          setLinkedRepo({ name, url });
        }
      });
    } else {
      setLinkedRepo(undefined);
    }
  }, [pathname, isAuthenticated]);

  const toggleTheme = () => {
    setTheme(theme === 'dark' ? 'light' : 'dark');
  };

  const workspaceFallback = user?.email ? user.email.split('@')[0] : (user?.name || 'My Workspace');
  const displayName = activeTeam?.name ?? workspaceFallback;

  return (
    <div className="flex h-dvh overflow-hidden bg-background">
      {/* Mobile Sidebar Overlay */}
      {mobileMenuOpen && (
        <div 
          className="fixed inset-0 z-40 bg-black/40 backdrop-blur-sm md:hidden" 
          onClick={() => setMobileMenuOpen(false)} 
        />
      )}

      {/* Sidebar */}
      <aside className={`fixed z-50 flex h-dvh w-[min(86vw,20rem)] flex-col border-r border-border bg-background shadow-2xl transition-transform duration-300 ease-out md:w-56 md:translate-x-0 md:shadow-none ${mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'}`}>
        {/* Team Switcher */}
        <div className="border-b border-border">
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <button className="flex h-14 w-full items-center gap-2 px-5 pr-14 outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring md:pr-5">
                <div className="flex h-7 w-7 items-center justify-center rounded-md bg-primary text-xs font-semibold text-primary-foreground">
                  {displayName[0].toUpperCase()}
                </div>
                <span className="flex-1 truncate text-left text-sm font-semibold text-foreground">
                  {displayName}
                </span>
                <ChevronsUpDown className="hidden h-4 w-4 text-muted-foreground md:block" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" sideOffset={8} alignOffset={-8} className="w-56">
              <div className="px-2 py-1.5 text-xs font-semibold text-muted-foreground">Workspace</div>
              <DropdownMenuItem className="gap-2" onSelect={() => setActiveTeamId(null)}>
                <div className="flex h-6 w-6 items-center justify-center rounded-md bg-muted text-xs font-semibold text-muted-foreground">
                  {workspaceFallback[0].toUpperCase()}
                </div>
                <span className="flex-1">{workspaceFallback}</span>
                {activeTeamId === null && <Check className="h-4 w-4" />}
              </DropdownMenuItem>
              {teams.length > 0 && (
                <>
                  <DropdownMenuSeparator />
                  <div className="px-2 py-1.5 text-xs font-semibold text-muted-foreground">Teams</div>
                  {teams.map((team) => (
                    <DropdownMenuItem key={team.id} className="gap-2" onSelect={() => setActiveTeamId(team.id)}>
                      <div className="flex h-6 w-6 items-center justify-center rounded-md bg-primary text-xs font-semibold text-primary-foreground">
                        {team.name[0].toUpperCase()}
                      </div>
                      <span className="flex-1">{team.name}</span>
                      {team.id === activeTeamId && <Check className="h-4 w-4" />}
                    </DropdownMenuItem>
                  ))}
                </>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="gap-2 focus:bg-primary focus:text-primary-foreground cursor-pointer"
                onSelect={() => setIsCreateTeamOpen(true)}
              >
                <Plus className="h-4 w-4" />
                Create Team
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="absolute right-3 top-2.5 flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground md:hidden"
            aria-label="Close navigation"
          >
            <Icon icon="tabler:x" className="h-5 w-5" />
          </button>
        </div>

        <nav className="flex-1 space-y-0.5 p-3">
          {NAV.map((item) => {
            const active =
              item.path === '/dashboard'
                ? pathname === '/dashboard'
                : pathname?.startsWith(item.path);
            return (
              <Link
                key={item.path}
                href={item.path}
                className={`group flex items-center gap-2.5 rounded-md px-3 py-2 text-sm transition-colors ${
                  active
                    ? 'bg-primary/10 font-medium text-primary'
                    : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground'
                }`}
              >
                <NavIcon
                  item={item}
                  className={`h-4 w-4 shrink-0 transition-transform duration-200 ${
                    active ? '' : 'group-hover:scale-110'
                  }`}
                />
                {item.label}
              </Link>
            );
          })}
        </nav>

        {/* User Menu at Bottom */}
        <div className="border-t border-border p-3">
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <button className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-sm outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring">
                {user?.avatar ? (
                  <img
                    src={user.avatar}
                    alt={user.name ?? 'User'}
                    className="h-8 w-8 rounded-full object-cover ring-1 ring-border"
                  />
                ) : (
                  <div className="flex h-8 w-8 items-center justify-center rounded-full bg-primary/10 text-xs font-medium text-primary">
                    {(user?.name?.[0] ?? 'U').toUpperCase()}
                  </div>
                )}
                <div className="flex-1 overflow-hidden text-left">
                  <div className="flex items-center gap-1 text-sm font-medium text-foreground">
                    <span className="min-w-0 truncate">{user?.name ?? 'User'}</span>
                    <VerifiedBadge plan={user?.effectivePlan || user?.plan || 'FREE'} />
                  </div>
                  <div className="truncate text-xs text-muted-foreground">
                    {user?.email ?? 'user@example.com'}
                  </div>
                </div>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              side="top"
              sideOffset={8}
              className="w-[var(--radix-dropdown-menu-trigger-width)] rounded-xl md:w-52"
            >
              <DropdownMenuItem className="cursor-pointer gap-2" asChild>
                <Link href="/dashboard/settings">
                  <User className="h-4 w-4" /> My profile
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem className="cursor-pointer gap-2" onClick={toggleTheme}>
                {mounted && (
                  <>
                    {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
                    Toggle theme
                    <span className="ml-auto text-xs text-muted-foreground">{theme === 'dark' ? 'L' : 'D'}</span>
                  </>
                )}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="cursor-pointer gap-2" asChild>
                <Link href="/">
                  <ExternalLink className="h-4 w-4" /> Homepage
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem className="cursor-pointer gap-2" asChild>
                <Link href="/docs">
                  <BookOpen className="h-4 w-4" /> Docs
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem className="cursor-pointer gap-2" asChild>
                <Link href="/help">
                  <HelpCircle className="h-4 w-4" /> Help
                </Link>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="cursor-pointer gap-2 text-destructive" onClick={() => logout()}>
                <LogOut className="h-4 w-4" /> Log out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </aside>

      {/* Main */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden md:ml-56">
        <header className="fixed left-0 right-0 top-0 z-30 flex h-14 items-center justify-between border-b border-border bg-background/95 px-4 backdrop-blur supports-[backdrop-filter]:bg-background/60 md:left-56 md:px-6">
          
          <div className="flex items-center gap-1 sm:gap-2">
            {/* Mobile Menu Toggle */}
            <button 
              onClick={() => setMobileMenuOpen(true)}
              className="flex h-9 w-9 items-center justify-center rounded-lg hover:bg-accent text-foreground md:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>

            {/* Command Palette Trigger */}
            <button
              onClick={() => setCommandOpen(true)}
              className="group flex h-9 w-9 sm:h-auto sm:w-[200px] md:w-64 items-center justify-center sm:justify-start gap-2 rounded-lg border border-transparent sm:border-border sm:px-3 sm:py-1.5 text-sm text-muted-foreground transition-colors hover:bg-accent"
            >
              <Search className="h-5 w-5 sm:h-4 sm:w-4 shrink-0 text-foreground sm:text-muted-foreground" />
              <span className="hidden sm:inline-block truncate">Search...</span>
              <kbd className="pointer-events-none ml-auto hidden h-5 select-none items-center gap-1 rounded border bg-muted px-1.5 font-mono text-[10px] font-medium text-muted-foreground opacity-100 sm:inline-flex">
                <span className="text-xs">⌘</span>K
              </kbd>
            </button>
          </div>

          {linkedRepo && (
            <Link
              href={linkedRepo.url}
              target="_blank"
              className="hidden items-center gap-1.5 rounded-md border border-border bg-muted/30 px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground lg:flex"
            >
              <Icon icon="mdi:github" className="h-3.5 w-3.5" />
              {linkedRepo.name}
            </Link>
          )}

          <div className="flex items-center gap-1 sm:gap-3">
            {/* No wallet on a self-hosted install: it has no Symplax billing. */}
            {instance.billing && <WalletBalanceChip />}
            <div className="hidden sm:block"><GitHubPopover /></div>
            {/* Notifications */}
            <Popover open={notificationsOpen} onOpenChange={setNotificationsOpen}>
              <PopoverTrigger asChild>
                <button className="relative flex h-9 w-9 items-center justify-center rounded-lg transition-colors hover:bg-accent">
                  <Bell className={`h-4 w-4 ${unreadCount > 0 ? 'text-foreground' : 'text-muted-foreground'}`} />
                  {unreadCount > 0 && (
                    <span className="absolute -right-0.5 -top-0.5 flex min-w-[18px] h-[18px] items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground leading-none">
                      {unreadCount > 99 ? '99+' : unreadCount}
                    </span>
                  )}
                </button>
              </PopoverTrigger>
              <PopoverContent className="w-[calc(100vw-2rem)] overflow-hidden p-0 sm:w-[380px]" align="end" sideOffset={8} showOverlay>
                {/* Header */}
                <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-muted/20">
                  <div className="flex items-center gap-2">
                    <Bell className="h-4 w-4 text-muted-foreground" />
                    <h3 className="text-sm font-semibold text-foreground">Notifications</h3>
                    {unreadCount > 0 && (
                      <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-[10px] font-bold text-primary-foreground">
                        {unreadCount > 99 ? '99+' : unreadCount}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    {unreadCount > 0 && (
                      <span className="text-[10px] text-muted-foreground/50">Marks read in 2s</span>
                    )}
                    <Link
                      href="/dashboard/settings?highlight=notifications"
                      onClick={() => setNotificationsOpen(false)}
                      className="flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                      title="Notification preferences"
                    >
                      <Settings className="h-3.5 w-3.5" />
                    </Link>
                  </div>
                </div>

                {/* List */}
                <div className="max-h-[380px] overflow-y-auto divide-y divide-border/60 scroll-smooth [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none]">
                  {notifications.length === 0 ? (
                    <div className="flex flex-col items-center justify-center py-14 text-center">
                      <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-muted/50">
                        <Bell className="h-5 w-5 text-muted-foreground/40" />
                      </div>
                      <p className="text-sm font-medium text-foreground">All caught up</p>
                      <p className="mt-0.5 text-xs text-muted-foreground">No notifications yet</p>
                    </div>
                  ) : (
                    notifications.slice(0, 8).map((n) => (
                      <div
                        key={n.id}
                        className={`flex items-start gap-3 px-4 py-3 transition-colors hover:bg-accent/40 ${!n.isRead ? 'bg-accent/20' : ''}`}
                      >
                        <div className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg mt-0.5 ${getNotifBg(n.type)}`}>
                          {getNotifIcon(n.type)}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 mb-0.5">
                            <p className="text-sm font-medium text-foreground leading-snug truncate">{n.title}</p>
                            {!n.isRead && <span className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />}
                          </div>
                          <p className="line-clamp-1 text-xs text-muted-foreground">{n.message}</p>
                          <p className="mt-1 text-[10px] text-muted-foreground/60">{timeAgo(n.createdAt)}</p>
                        </div>
                      </div>
                    ))
                  )}
                </div>

                {/* Footer */}
                <div className="border-t border-border bg-muted/10 px-4 py-2">
                  <Link
                    href="/dashboard/notifications"
                    onClick={() => setNotificationsOpen(false)}
                    className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    <span>View all notifications</span>
                    <ArrowRight className="h-3 w-3" />
                  </Link>
                </div>
              </PopoverContent>
            </Popover>

            {instance.feedback !== false && (
              <Popover open={feedbackOpen} onOpenChange={setFeedbackOpen}>
                <PopoverTrigger asChild>
                  <button className="hidden sm:flex items-center gap-2 rounded-lg border border-border px-3 py-1.5 text-sm font-medium text-foreground transition-colors hover:bg-accent">
                    <MessageSquare className="h-4 w-4" />
                    Feedback
                    <span className="ml-1 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                      F
                    </span>
                  </button>
                </PopoverTrigger>
                <PopoverContent className="w-96 p-4" align="end" sideOffset={8} showOverlay>
                  <div className="space-y-4">
                    <Textarea
                      placeholder="Ideas to improve this page..."
                      value={feedback}
                      onChange={(e) => setFeedback(e.target.value)}
                      className="min-h-[150px] resize-none text-sm"
                    />
                    <div className="flex items-center justify-between">
                      <p className="text-xs text-muted-foreground">
                        Need help?{' '}
                        <Link href="/contact" className="text-primary hover:underline">
                          Contact us
                        </Link>{' '}
                        or{' '}
                        <Link href="/docs" className="text-primary hover:underline">
                          see docs
                        </Link>
                        .
                      </p>
                      <Button
                        size="sm"
                        disabled={feedbackSending || !feedback.trim()}
                        onClick={async () => {
                          setFeedbackSending(true);
                          try {
                            await apiCall('/feedback', {
                              method: 'POST',
                              body: JSON.stringify({ message: feedback, page: pathname }),
                            });
                            showToast.success('Thanks!', 'Your feedback has been sent');
                            setFeedback('');
                            setFeedbackOpen(false);
                          } catch (e) {
                            showToast.error('Could not send feedback', e instanceof Error ? e.message : 'Try again.');
                          } finally {
                            setFeedbackSending(false);
                          }
                        }}
                      >
                        {feedbackSending ? 'Sending...' : 'Send'}
                      </Button>
                    </div>
                  </div>
                </PopoverContent>
              </Popover>
            )}
          </div>
        </header>

        <main className="min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-4 pb-[calc(1.5rem+env(safe-area-inset-bottom))] pt-20 sm:px-6 md:pb-6">{children}</main>
      </div>

      <ForcePasswordChangeOverlay />
      {instance.billing && <PurchaseModal
        forceOpen={vpsModalOpen}
        onForceOpenChange={(open) => {
          if (!open) closePurchaseModal();
        }}
        initialBillingMode={vpsModalBillingMode}
        onPlanLimit={openLimit}
      />}
      <UpgradeModal data={limitData} onClose={clearLimit} />

      {/* Command Palette Dialog */}
      <Dialog open={commandOpen} onOpenChange={setCommandOpen}>
        <DialogContent className="gap-0 p-0 sm:max-w-2xl">
          <DialogTitle className="sr-only">Command Palette</DialogTitle>
          <DialogDescription className="sr-only">
            Search for pages and quick actions
          </DialogDescription>
          <div className="flex items-center border-b border-border px-4">
            <Search className="mr-2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search for pages, actions, help..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="h-12 border-0 text-base focus-visible:ring-0 focus-visible:ring-offset-0 sm:text-sm"
              autoFocus
            />
          </div>
          <div className="max-h-[400px] overflow-y-auto p-2">
            {/* Pages Section */}
            <div className="px-2 py-1.5 text-xs font-semibold text-muted-foreground">Pages</div>
            {NAV.filter((item) => item.label.toLowerCase().includes(searchQuery.toLowerCase())).map(
              (item) => (
                <button
                  key={item.path}
                  onClick={() => {
                    router.push(item.path);
                    setCommandOpen(false);
                    setSearchQuery('');
                  }}
                  className="flex w-full items-center gap-3 rounded-md px-3 py-2 text-left transition-colors hover:bg-accent"
                >
                  <NavIcon item={item} className="h-4 w-4 text-muted-foreground" />
                  <span className="text-sm">{item.label}</span>
                </button>
              )
            )}

            {/* Quick Actions Section */}
            {searchQuery.length === 0 && (
              <>
                <div className="mt-4 px-2 py-1.5 text-xs font-semibold text-muted-foreground">
                  Quick Actions
                </div>
                <button
                  onClick={() => {
                    router.push('/dashboard/servers?add=true');
                    setCommandOpen(false);
                  }}
                  className="flex w-full items-center gap-3 rounded-md px-3 py-2 text-left transition-colors hover:bg-accent"
                >
                  <Plus className="h-4 w-4 text-muted-foreground" />
                  <span className="text-sm">Add New Server</span>
                </button>
                <button
                  onClick={() => {
                    router.push('/dashboard/apps?new=true');
                    setCommandOpen(false);
                  }}
                  className="flex w-full items-center gap-3 rounded-md px-3 py-2 text-left transition-colors hover:bg-accent"
                >
                  <Rocket className="h-4 w-4 text-muted-foreground" />
                  <span className="text-sm">Deploy New App</span>
                </button>
              </>
            )}

            {searchQuery &&
              NAV.filter((item) => item.label.toLowerCase().includes(searchQuery.toLowerCase()))
                .length === 0 && (
                <div className="px-3 py-8 text-center text-sm text-muted-foreground">
                  No results found for "{searchQuery}"
                </div>
              )}
          </div>
        </DialogContent>
      </Dialog>

      <CreateTeamSheet
        open={isCreateTeamOpen}
        onOpenChange={setIsCreateTeamOpen}
        onSuccess={(team) => {
          loadTeams();
          setActiveTeamId(team.id);
          setIsCreateTeamOpen(false);
        }}
      />
    </div>
  );
}

function DashboardLoadingSkeleton() {
  return (
    <div className="flex h-dvh overflow-hidden bg-background">
      <aside className="hidden md:flex h-screen w-56 flex-col border-r border-border bg-background">
        <div className="border-b border-border px-5 py-4">
          <Skeleton className="h-7 w-full rounded-md" />
        </div>
        <nav className="flex-1 space-y-0.5 p-3">
          {[...Array(6)].map((_, i) => (
            <Skeleton key={i} className="h-9 w-full rounded-md" />
          ))}
        </nav>
        <div className="border-t border-border p-3">
          <Skeleton className="h-10 w-full rounded-md" />
        </div>
      </aside>
      <div className="flex flex-1 flex-col md:ml-56">
        <div className="h-14 border-b border-border" />
        <div className="flex-1 space-y-8 p-6 pt-20">
          <div className="space-y-2">
            <Skeleton className="h-9 w-56 rounded-lg" />
            <Skeleton className="h-4 w-72 rounded-md" />
          </div>
          <div className="grid grid-cols-2 gap-3 sm:gap-5 lg:grid-cols-4">
            {[...Array(4)].map((_, i) => (
              <Skeleton key={i} className="h-[120px] rounded-2xl" />
            ))}
          </div>
          <Skeleton className="h-[320px] w-full rounded-2xl" />
        </div>
      </div>
    </div>
  );
}

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();

  // The actual auth gate for every /dashboard/* route - DashboardLayoutInner
  // below never even mounts when logged out (the `if (!user) return null`
  // a few lines down stops it first), so a redirect placed inside that
  // child was unreachable dead code. Confirmed live: a logged-out visit to
  // a dashboard URL (e.g. clicking a link from an email) got stuck on a
  // permanently blank page instead of ever reaching /login.
  // window.location.replace, not router.push - this can fire on a cold,
  // fresh page load where the Next.js router isn't guaranteed ready yet.
  useEffect(() => {
    if (!loading && !user) {
      window.location.replace('/login');
    }
  }, [loading, user]);

  // Show skeleton only on true first load (no cached user yet).
  // Returning users have a cached user so we render immediately while
  // the background /auth/me validation completes.
  if (loading && !user) return <DashboardLoadingSkeleton />;
  if (!user) return null;
  return (
    <WorkspaceProvider userId={user.id}>
      <DashboardLayoutInner>{children}</DashboardLayoutInner>
    </WorkspaceProvider>
  );
}
