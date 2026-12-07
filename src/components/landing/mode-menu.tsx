'use client';

import { useEffect, useState } from 'react';
import { Check, SlidersHorizontal } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useAuth } from '@/context/AuthContext';
import { useMode } from './mode-context';
import { MODE_ICONS } from './mode-icons';
import { zipTo } from './zipper';
import { MODES, MODE_IDS, MODE_SEEN_KEY, type ModeId } from './modes';

const ICONS = MODE_ICONS;
const SEEN_KEY = MODE_SEEN_KEY;

export type Profile = { name: string; email: string; avatar?: string } | null;

function Avatar({ profile, className }: { profile: Profile; className: string }) {
  if (profile?.avatar) {
    return <img src={profile.avatar} alt="" className={`${className} rounded-full object-cover ring-1 ring-border`} />;
  }
  return (
    <span className={`${className} flex items-center justify-center rounded-full bg-primary/10 text-sm font-medium text-primary`}>
      {profile ? (profile.name?.[0] ?? 'U').toUpperCase() : <SlidersHorizontal className="h-4 w-4" />}
    </span>
  );
}

type ViewProps = {
  profile: Profile;
  mode: ModeId;
  onMode: (mode: ModeId) => void;
  hint?: boolean;
  onOpen?: () => void;
  defaultOpen?: boolean;
};

/** The menu itself, with no hooks of its own, so it can be shown with any profile. */
export function ProfileMenu({ profile, mode, onMode, hint, onOpen, defaultOpen }: ViewProps) {
  return (
    <div className="relative">
      <DropdownMenu modal={false} defaultOpen={defaultOpen} onOpenChange={(open) => open && onOpen?.()}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`Account menu. Showing Symplax ${MODES[mode].name}`}
            className="relative rounded-full outline-none transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring"
          >
            {hint && <span aria-hidden className="absolute inset-0 animate-ping rounded-full border border-primary/60 motion-reduce:animate-none" />}
            <Avatar profile={profile} className="h-9 w-9" />
          </button>
        </DropdownMenuTrigger>

        <DropdownMenuContent align="end" sideOffset={10} className="w-64 rounded-xl">
          <div className="flex items-center gap-3 px-2 py-2">
            <Avatar profile={profile} className="h-9 w-9 shrink-0" />
            <div className="min-w-0">
              <div className="truncate text-sm font-medium text-foreground">{profile?.name ?? 'Guest'}</div>
              <div className="truncate text-xs text-muted-foreground">{profile?.email ?? 'Not signed in'}</div>
            </div>
          </div>
          <DropdownMenuSeparator />

          <DropdownMenuLabel className="px-2 py-1.5 text-xs font-semibold text-muted-foreground">View Symplax as</DropdownMenuLabel>
          {MODE_IDS.map((id) => {
            const Icon = ICONS[id];
            const on = id === mode;
            return (
              <DropdownMenuItem key={id} className="cursor-pointer gap-2" onSelect={() => onMode(id)}>
                <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md ${on ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground'}`}>
                  <Icon className="h-3.5 w-3.5" />
                </span>
                <span className="flex-1">{MODES[id].name}</span>
                {on ? <Check className="h-4 w-4 text-primary" /> : <span className="text-xs text-muted-foreground">{MODES[id].badge}</span>}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>

      {hint && (
        <div role="status" className="pointer-events-none absolute right-0 top-12 hidden w-max rounded-lg border border-border bg-card px-3 py-2 text-xs text-foreground shadow-xl md:block">
          Pick how you will use Symplax
        </div>
      )}
    </div>
  );
}

/**
 * The page's one switch between the three ways in, shaped like the account menu in the dashboard: a
 * round avatar in the corner, the visitor's own name and email when signed in. It is the only control
 * for this, so a first-time visitor gets a pulse and a short hint until they have opened it once.
 * Nothing renders off the landing page, where there is no choice to make.
 */
export function ModeMenu() {
  const { mode, setMode, available } = useMode();
  const { user } = useAuth();
  const [hint, setHint] = useState(false);

  useEffect(() => {
    try {
      if (window.localStorage.getItem(SEEN_KEY)) return;
    } catch {
      return; // storage blocked: no way to remember it was shown, so never nag
    }
    setHint(true);
    const timer = setTimeout(() => setHint(false), 12000);
    return () => clearTimeout(timer);
  }, []);

  if (!available) return null;

  const seen = () => {
    setHint(false);
    try { window.localStorage.setItem(SEEN_KEY, '1'); } catch { /* storage blocked */ }
  };
  const profile: Profile = user ? { name: user.name, email: user.email, avatar: user.avatar } : null;

  // Choosing another way opens it with a zipper; choosing the one already showing changes nothing. The menu is
  // given a moment to close first, so it is not in the picture of the page that gets cut open.
  const choose = (next: ModeId) => {
    if (next !== mode) setTimeout(() => zipTo(() => setMode(next, 'menu')), 180);
  };

  return <ProfileMenu profile={profile} mode={mode} onMode={choose} hint={hint} onOpen={seen} />;
}
