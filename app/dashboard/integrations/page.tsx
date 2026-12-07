'use client';

import { useEffect, useState } from 'react';
import { Icon } from '@iconify/react';
import { motion } from 'framer-motion';
import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StatusDot } from '@/components/ui/StatusDot';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle,
} from '@/components/ui/sheet';
import { RailwayImportSheet } from '@/components/integrations/RailwayImportSheet';
import { DigitalOceanImportSheet } from '@/components/integrations/DigitalOceanImportSheet';
import { VercelImportSheet } from '@/components/integrations/VercelImportSheet';
import { apiCall } from '@/lib/api';

/**
 * Where an app comes from, when it does not come from a repo.
 *
 * Laid out like the marketplace, down to the card geometry, because it is the
 * same kind of question: here is a shelf of things you can bring in, pick one.
 * Matching it exactly matters more than it sounds. A page that is almost but
 * not quite the house style reads as unfinished even when every pixel of it was
 * deliberate, and the first version of this one did.
 *
 * Each card opens a sheet with its own flow, the way deploying a new app does,
 * so nothing here is a shape the product does not already use.
 */

interface Source {
  key: string;
  name: string;
  publisher: string;
  tagline: string;
  icon: string;
  iconBg: string;
  iconColor: string;
  brings: string[];
  available: boolean;
}

const SOURCES: Source[] = [
  {
    key: 'railway',
    name: 'Railway',
    publisher: 'railway.com',
    tagline: 'Bring the apps and databases in a Railway project across to your own server.',
    icon: 'simple-icons:railway',
    iconBg: 'bg-foreground/10',
    iconColor: 'text-foreground',
    brings: ['Apps', 'Databases', 'Variables'],
    available: true,
  },
  // Listed as unavailable rather than hidden. The question people arrive with
  // is "can I move off X", and a page that silently omits X answers no.
  {
    key: 'vercel', name: 'Vercel', publisher: 'vercel.com',
    // No "Databases" chip on purpose. Vercel runs functions, not containers,
    // so there is no running thing to carry over: an import is the repo, its
    // variables and its domains, rebuilt here as a container. Promising
    // databases would be promising something that was never there.
    tagline: 'Rebuild a Vercel project as a container, with its variables and domains.',
    icon: 'simple-icons:vercel', iconBg: 'bg-foreground/10', iconColor: 'text-foreground',
    brings: ['Projects', 'Variables'], available: true,
  },
  {
    key: 'digitalocean', name: 'DigitalOcean', publisher: 'App Platform',
    tagline: 'Import services, workers and databases from a DigitalOcean app.',
    icon: 'simple-icons:digitalocean', iconBg: 'bg-sky-500/10', iconColor: 'text-sky-400',
    brings: ['Apps', 'Databases', 'Variables'], available: true,
  },
  {
    key: 'render', name: 'Render', publisher: 'render.com',
    tagline: 'Import web services, workers and managed Postgres from a Render account.',
    icon: 'simple-icons:render', iconBg: 'bg-emerald-500/10', iconColor: 'text-emerald-500',
    brings: ['Services', 'Databases'], available: false,
  },
  {
    key: 'heroku', name: 'Heroku', publisher: 'heroku.com',
    tagline: 'Import dynos, config vars and Postgres add-ons from a Heroku app.',
    icon: 'simple-icons:heroku', iconBg: 'bg-violet-500/10', iconColor: 'text-violet-400',
    brings: ['Dynos', 'Add-ons'], available: false,
  },
  {
    key: 'fly', name: 'Fly.io', publisher: 'fly.io',
    tagline: 'Import machines, secrets and volumes from a Fly organisation.',
    icon: 'simple-icons:flydotio', iconBg: 'bg-indigo-500/10', iconColor: 'text-indigo-400',
    brings: ['Machines', 'Volumes'], available: false,
  },
];

export default function IntegrationsPage() {
  const [open, setOpen] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<Record<string, string | null>>({});
  const [refreshing, setRefreshing] = useState(false);
  /**
   * Whether the connection state is still unknown.
   *
   * Separate from railwayAccount being null, because those mean different
   * things and conflating them is what made this page lie on load: null read
   * as "not connected", so a connected account was shown a Connect button for
   * as long as the request took, then watched it change under them.
   *
   * Only true for the first read. A manual refresh spins its own icon and
   * leaves the card alone, since blanking a card to re-fetch something that is
   * almost certainly unchanged is its own kind of wrong.
   */
  const [statusUnknown, setStatusUnknown] = useState(true);

  // Read here for the card's badge. The sheet reads it again for itself rather
  // than taking a prop, so it stays right if someone disconnects inside it.
  const refreshStatus = async () => {
    setRefreshing(true);
    try {
      // Asked in parallel and settled individually: one provider being
      // unreachable is not a reason to leave the other card unknown.
      const connectable = SOURCES.filter((s) => s.available);
      const results = await Promise.allSettled(
        connectable.map((s) =>
          apiCall<{ connected: boolean; account: string | null }>(`/integrations/${s.key}/status`)),
      );
      setAccounts((prev) => {
        const next = { ...prev };
        results.forEach((r, i) => {
          if (r.status === 'fulfilled') {
            next[connectable[i].key] = r.value.connected ? r.value.account : null;
          }
        });
        return next;
      });
      setStatusUnknown(false);
    } catch {
      // A failed status read says nothing about whether the token is still
      // good, so the badge is left as it was rather than flipped to
      // disconnected on what may be a dropped connection.
    } finally {
      setRefreshing(false);
    }
  };

  useEffect(() => { void refreshStatus(); }, []);

  return (
    <div className="space-y-5 duration-500 animate-in fade-in slide-in-from-left-4 fill-mode-both sm:space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight">Integrations</h1>
        </div>
        <Button
          variant="outline"
          size="icon"
          className="h-10 w-10 shrink-0 rounded-xl sm:h-9 sm:w-9"
          onClick={() => void refreshStatus()}
          disabled={refreshing}
          title="Refresh"
        >
          <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
        </Button>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {SOURCES.map((s, i) => (
          <motion.div
            key={s.key}
            initial={{ opacity: 0, scale: 0.98 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ delay: i * 0.04 }}
            className={`group relative flex flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-sm transition-all ${
              s.available ? 'hover:border-primary/30 hover:shadow-md' : ''
            }`}
          >
            <div className="flex flex-1 flex-col p-5">
              <div className="mb-4 flex items-start justify-between">
                <div className={`flex h-11 w-11 items-center justify-center rounded-xl ${s.iconBg}`}>
                  <Icon icon={s.icon} className={`h-6 w-6 ${s.iconColor}`} />
                </div>
                {/* Only the connectable card has anything to wait for. The
                    catalog itself is a constant, so skeletoning the whole grid
                    would claim the cards were loading when they never are. */}
                {s.available && (
                  statusUnknown
                    ? <Skeleton className="h-5 w-[5.5rem] rounded-md" />
                    : accounts[s.key]
                      ? <StatusDot status="online" label="Connected" />
                      : null
                )}
              </div>

              <h3 className="truncate font-bold tracking-tight text-foreground transition-colors group-hover:text-primary">
                {s.name}
              </h3>
              <p className="mt-0.5 text-xs text-muted-foreground">{s.publisher}</p>

              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {/* Neutral, like the marketplace's category chips. Colour in
                    this product means state, and "brings databases across" is
                    not a state. */}
                {s.brings.map((b) => (
                  <span key={b}
                    className="inline-flex items-center rounded-md border border-border bg-muted/50 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                    {b}
                  </span>
                ))}
              </div>

              <p className="mt-3 line-clamp-2 flex-1 text-xs leading-relaxed text-muted-foreground">
                {s.tagline}
              </p>

              {/* Pinned to the bottom by flex-1 above, so a card with a button
                  and one without still line up across the row. */}
              <div className="mt-4">
                {s.available ? (
                  // Skeletoned rather than guessed. The label is a statement
                  // about whether this account is connected, and there is no
                  // neutral wording that is true either way.
                  statusUnknown ? (
                    <Skeleton className="h-8 w-full rounded-md" />
                  ) : (
                    <Button size="sm" className="w-full" onClick={() => setOpen(s.key)}>
                      {accounts[s.key] ? 'Import a project' : 'Connect and import'}
                    </Button>
                  )
                ) : (
                  <Button size="sm" variant="outline" className="w-full" disabled>
                    Not available yet
                  </Button>
                )}
              </div>
            </div>
          </motion.div>
        ))}
      </div>

      <Sheet open={open !== null} onOpenChange={(o) => { if (!o) { setOpen(null); void refreshStatus(); } }}>
        <SheetContent className="flex flex-col gap-0 p-0 sm:max-w-[600px]">
          <SheetHeader className="shrink-0 border-b bg-muted/20 p-6">
            <SheetTitle>
              Import from {
                open === 'digitalocean' ? 'DigitalOcean' : open === 'vercel' ? 'Vercel' : 'Railway'
              }
            </SheetTitle>
            <SheetDescription className="sr-only">
              Connect the account, choose what to bring across, review what will be created,
              then import.
            </SheetDescription>
          </SheetHeader>
          {open === 'railway' && <RailwayImportSheet onDone={() => setOpen(null)} />}
          {open === 'digitalocean' && <DigitalOceanImportSheet onDone={() => setOpen(null)} />}
          {open === 'vercel' && <VercelImportSheet onDone={() => setOpen(null)} />}
        </SheetContent>
      </Sheet>
    </div>
  );
}
