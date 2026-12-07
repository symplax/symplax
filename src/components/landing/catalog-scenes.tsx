'use client';

/* The scenes are components and the file also exports their list, which only matters to hot reloading in development. */
/* eslint-disable react-refresh/only-export-components */

import type { CSSProperties } from 'react';
import { Icon } from '@iconify/react';
import { BookOpen } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { StatusDot } from '@/components/ui/StatusDot';
import { getOsIcon } from '@/lib/os-icon';
import { marketplaceStyleFor } from '@/lib/marketplace-apps';
import { Line, type SceneDef } from './product-scenes';

/**
 * Screens for the sections about databases, one-click apps and moving over: the cards of the Databases page, the
 * Marketplace and the Integrations page, copied from the dashboard's markup and filled with sample data. The app
 * names, taglines and categories are the real catalog's; the import sources are the real ones.
 */

// ---- Databases: the Databases page's cards (app/dashboard/databases/page.tsx) ----

type Db = { name: string; icon: string; bg: string; label: string; version: string; port: number };

const DBS: Db[] = [
  { name: 'main', icon: 'logos:postgresql', bg: 'bg-blue-500/10', label: 'PostgreSQL', version: '17', port: 5432 },
  { name: 'cache', icon: 'logos:redis', bg: 'bg-red-500/10', label: 'Redis', version: '7', port: 6379 },
  { name: 'shop', icon: 'logos:mysql-icon', bg: 'bg-sky-600/10', label: 'MySQL', version: '8.4', port: 3306 },
];

function DatabaseCard({ db }: { db: Db }) {
  return (
    <div className="relative flex w-[16.5rem] shrink-0 flex-col overflow-hidden rounded-2xl border border-border bg-card p-5 shadow-sm">
      <div className="mb-4 flex items-start justify-between">
        <div className={`flex h-11 w-11 items-center justify-center rounded-xl ${db.bg}`}>
          <Icon icon={db.icon} className="h-6 w-6" />
        </div>
        <StatusDot status="deployed" label="Running" />
      </div>
      <div className="mb-3 flex-1">
        <h3 className="mb-1 truncate font-bold tracking-tight text-foreground">{db.name}</h3>
        <div className="space-y-1">
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Icon icon={db.icon} className="h-3 w-3 shrink-0 opacity-70" />
            <span>
              {db.label} {db.version}
            </span>
          </div>
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Icon icon={getOsIcon('Ubuntu 24.04')} className="h-3 w-3 shrink-0 opacity-70" />
            <span className="truncate">web-1</span>
            <span className="ml-auto shrink-0 rounded border border-border bg-muted/50 px-1.5 py-px font-mono text-[10px]">:{db.port}</span>
          </div>
        </div>
      </div>
      <Button variant="outline" size="sm" tabIndex={-1} className="h-9 w-full rounded-xl text-[11px] font-bold uppercase tracking-widest">
        Manage
      </Button>
    </div>
  );
}

function Databases() {
  return (
    <div className="flex w-max gap-4 [mask-image:linear-gradient(to_right,black_60%,transparent_96%)]">
      {DBS.map((db, i) => (
        <Line key={db.name} n={i * 1.1}>
          <DatabaseCard db={db} />
        </Line>
      ))}
    </div>
  );
}

// ---- One-click apps: the Marketplace's cards (app/dashboard/marketplace/page.tsx), from the real catalog ----

type CatalogApp = { key: string; name: string; image: string; category: string; tagline: string; needs?: string };

const APPS: CatalogApp[] = [
  { key: 'n8n', name: 'n8n', image: 'n8nio/n8n', category: 'Automation', tagline: 'Workflow automation with hundreds of integrations, self-hosted.' },
  { key: 'ghost', name: 'Ghost', image: 'ghost', category: 'CMS', tagline: 'Publishing platform for blogs, newsletters and paid memberships.', needs: 'MySQL' },
  { key: 'metabase', name: 'Metabase', image: 'metabase/metabase', category: 'Analytics', tagline: 'Dashboards and SQL over your own databases.', needs: 'PostgreSQL' },
];

const publisherOf = (image: string) => (image.includes('/') ? image.split('/')[0] : 'Docker Official');

function AppTile({ app }: { app: CatalogApp }) {
  const st = marketplaceStyleFor(app.key);
  return (
    <div className="relative flex w-[16.5rem] shrink-0 flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
      <div className="flex flex-1 flex-col p-5">
        <div className="mb-4 flex items-start justify-between">
          <div className={`flex h-11 w-11 items-center justify-center rounded-xl ${st?.bgFill ?? 'bg-muted'}`}>
            {st && <Icon icon={st.icon} className={`h-6 w-6 ${st.color ?? ''}`} />}
          </div>
        </div>
        <h3 className="truncate font-bold tracking-tight text-foreground">{app.name}</h3>
        <p className="mt-0.5 text-xs text-muted-foreground">by {publisherOf(app.image)}</p>
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center rounded-md border border-border bg-muted/50 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
            {app.category}
          </span>
          {app.needs && (
            <span className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/50 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
              <Icon icon="tabler:database" className="h-3 w-3" />
              {app.needs}
            </span>
          )}
        </div>
        <p className="mt-3 line-clamp-2 flex-1 text-xs leading-relaxed text-muted-foreground">{app.tagline}</p>
        <div className="mt-3 flex min-w-0 items-center gap-1.5">
          <Icon icon="tabler:brand-docker" className="h-3 w-3 shrink-0 text-sky-400/60" />
          <span className="truncate font-mono text-[11px] text-muted-foreground">{app.image}</span>
        </div>
        <div className="mt-4 flex items-center gap-2">
          <Button variant="outline" tabIndex={-1} className="h-9 flex-1 rounded-xl bg-transparent text-[11px] font-bold uppercase tracking-widest">
            Install
          </Button>
          <Button variant="ghost" size="icon" tabIndex={-1} className="h-9 w-9 shrink-0 rounded-xl border border-border text-muted-foreground">
            <BookOpen className="h-4 w-4" />
          </Button>
        </div>
      </div>
    </div>
  );
}

function Apps() {
  return (
    <div className="flex w-max gap-4 [mask-image:linear-gradient(to_right,black_60%,transparent_96%)]">
      {APPS.map((app, i) => (
        <Line key={app.key} n={i * 1.1}>
          <AppTile app={app} />
        </Line>
      ))}
    </div>
  );
}

// ---- Moving over: the Integrations page's shelf of sources (app/dashboard/integrations/page.tsx) ----

type Source = { name: string; publisher: string; tagline: string; icon: string; bg: string; tint: string; brings: string[] };

const SOURCES: Source[] = [
  {
    name: 'Railway',
    publisher: 'railway.com',
    tagline: 'Bring the apps and databases in a Railway project across to your own server.',
    icon: 'simple-icons:railway',
    bg: 'bg-foreground/10',
    tint: 'text-foreground',
    brings: ['Apps', 'Databases', 'Variables'],
  },
  {
    name: 'Vercel',
    publisher: 'vercel.com',
    tagline: 'Rebuild a Vercel project as a container, with its variables and domains.',
    icon: 'simple-icons:vercel',
    bg: 'bg-foreground/10',
    tint: 'text-foreground',
    brings: ['Projects', 'Variables'],
  },
  {
    name: 'DigitalOcean',
    publisher: 'App Platform',
    tagline: 'Import services, workers and databases from a DigitalOcean app.',
    icon: 'simple-icons:digitalocean',
    bg: 'bg-sky-500/10',
    tint: 'text-sky-400',
    brings: ['Apps', 'Databases', 'Variables'],
  },
];

function SourceCard({ s }: { s: Source }) {
  return (
    <div className="relative flex h-full min-w-0 flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
      <div className="flex flex-1 flex-col p-5">
        <div className="mb-4 flex items-start justify-between">
          <div className={`flex h-11 w-11 items-center justify-center rounded-xl ${s.bg}`}>
            <Icon icon={s.icon} className={`h-6 w-6 ${s.tint}`} />
          </div>
        </div>
        <h3 className="truncate font-bold tracking-tight text-foreground">{s.name}</h3>
        <p className="mt-0.5 text-xs text-muted-foreground">{s.publisher}</p>
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          {s.brings.map((b) => (
            <span key={b} className="inline-flex items-center rounded-md border border-border bg-muted/50 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
              {b}
            </span>
          ))}
        </div>
        <p className="mt-3 line-clamp-3 flex-1 text-xs leading-relaxed text-muted-foreground">{s.tagline}</p>
        <div className="mt-4">
          <Button size="sm" tabIndex={-1} className="w-full">Connect and import</Button>
        </div>
      </div>
    </div>
  );
}

function Sources() {
  return (
    <div className="grid w-full grid-cols-1 gap-3 sm:grid-cols-3">
      {SOURCES.map((s, i) => (
        // Each card fans out of the middle one with the scroll (see .fx-fan).
        <div key={s.name} className="fx-fan min-w-0" style={{ '--fan': i - 1 } as CSSProperties}>
          <Line n={i * 1.1} className="min-w-0">
            <SourceCard s={s} />
          </Line>
        </div>
      ))}
    </div>
  );
}

export const CATALOG_SCENES: Record<'databases' | 'apps' | 'sources', SceneDef> = {
  databases: { align: 'center', render: () => <Databases /> },
  apps: { align: 'center', render: () => <Apps /> },
  sources: { align: 'center', render: () => <Sources /> },
};
