'use client';

import React from 'react';
import { Icon } from '@iconify/react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/context/AuthContext';
import { apiCall } from '@/lib/api';
import Link from 'next/link';
import { showToast } from '@/lib/toast-utils';

export function GitHubPopover() {
  const { user, updateUser } = useAuth();
  const [disconnecting, setDisconnecting] = React.useState(false);

  const handleConnect = async () => {
    try {
      const data = await apiCall<{ url: string }>('/github/connect');
      if (data.url) {
        window.location.href = data.url;
      }
    } catch (error) {
      showToast.error('Error', 'Failed to initiate GitHub connection');
    }
  };

  const handleDisconnect = async () => {
    if (disconnecting) return;
    setDisconnecting(true);
    try {
      const res = await apiCall<{ success: boolean }>('/github/disconnect', { method: 'POST' });
      if (res.success) {
        updateUser({ githubConnected: false, githubUsername: undefined });
        showToast.success('Success', 'GitHub disconnected');
      }
    } catch (err: any) {
      showToast.error(
        'Could not disconnect',
        err?.message || 'Failed to disconnect GitHub'
      );
    } finally {
      setDisconnecting(false);
    }
  };

  // Two ways to be connected: signing in or connecting with GitHub itself (an access token),
  // or the GitHub App installed on the person's repositories. A self-hosted install has only the
  // second (it does not offer GitHub sign-in), and deploying from GitHub works on it, so it must
  // not keep asking to "Connect GitHub".
  const connected = !!user?.githubConnected || !!user?.githubHasInstallation;

  if (!connected) {
    return (
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="icon" className="group relative">
            <Icon
              icon="mdi:github"
              className="h-5 w-5 text-muted-foreground transition-colors group-hover:text-primary"
            />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-64 p-4" align="end" showOverlay>
          <div className="space-y-4">
            <div className="space-y-2">
              <h4 className="flex items-center gap-2 font-medium leading-none">
                <Icon icon="mdi:github" className="h-5 w-5" />
                GitHub
              </h4>
              <p className="text-sm text-muted-foreground">
                Connect GitHub to deploy your repositories. Symplax reads your
                repo list and pulls your code on each deploy.
              </p>
            </div>
            <Button
              onClick={handleConnect}
              className="w-full gap-2 border-0 bg-[#24292F] text-white hover:bg-[#24292F]/90"
            >
              <Icon icon="mdi:github" className="h-4 w-4" />
              Connect GitHub
            </Button>
          </div>
        </PopoverContent>
      </Popover>
    );
  }

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" className="group relative">
          <Icon icon="mdi:github" className="h-5 w-5 text-primary" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-0" align="end" showOverlay>
        <div className="border-b bg-muted/30 p-4">
          <div className="flex items-center gap-3">
            <div className="relative h-10 w-10">
              {user?.githubUsername ? (
                <img
                  src={`https://github.com/${user.githubUsername}.png`}
                  alt={user.githubUsername}
                  className="rounded-full border shadow-sm"
                />
              ) : (
                <div className="flex h-10 w-10 items-center justify-center rounded-full border bg-background">
                  <Icon icon="mdi:github" className="h-5 w-5" />
                </div>
              )}
            </div>
            <div className="flex flex-col overflow-hidden">
              <span className="truncate text-sm font-semibold">{user?.githubUsername || 'GitHub connected'}</span>
              <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                {user?.githubUsername ? 'Connected Account' : 'Repositories shared with Symplax'}
              </span>
            </div>
          </div>
        </div>

        <div className="p-1">
          <Link
            href={user?.githubUsername ? `https://github.com/${user.githubUsername}` : 'https://github.com/settings/installations'}
            target="_blank"
            className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
          >
            <Icon icon="mdi:external-link" className="h-4 w-4" />
            {user?.githubUsername ? 'View GitHub Profile' : 'Choose which repositories'}
          </Link>
          {user?.githubUsername && (
          <button
            onClick={handleDisconnect}
            disabled={disconnecting}
            className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm text-red-500 transition-colors hover:bg-red-500/10 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Icon icon={disconnecting ? 'mdi:loading' : 'mdi:logout'} className={`h-4 w-4 ${disconnecting ? 'animate-spin' : ''}`} />
            {disconnecting ? 'Disconnecting…' : 'Disconnect Account'}
          </button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
