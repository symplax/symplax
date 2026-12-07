'use client';

/* The scenes are components and the file also exports their list, which only matters to hot reloading in development. */
/* eslint-disable react-refresh/only-export-components */

import { useEffect, useState, type ReactNode } from 'react';
import { Icon } from '@iconify/react';
import { Activity, Cpu, Download, HardDrive, MoreHorizontal, RotateCcw, Trash2 } from 'lucide-react';
import MetricsCircles from '@/components/server/MetricsCircles';
import ServerAvatar from '@/components/server/ServerAvatar';
import { Button } from '@/components/ui/button';
import { StatusDot } from '@/components/ui/StatusDot';
import { engineStyle } from '@/lib/db-engine-icon';
import { getOsIcon } from '@/lib/os-icon';
import type { Server, ServerMetric } from '@/lib/api-types';
import { Domains, Line, type SceneDef } from './product-scenes';

/**
 * What each feature looks like in the dashboard, as in product-scenes.tsx: the product's own components where they
 * can stand alone (the live gauges, the server avatar and status dot), and markup copied from the app's pages
 * where they cannot (the deployment history, the server card, the backups list, the team list), filled with
 * sample data.
 */

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const reduced = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---- Deployments: the app page's history, with Live and Rollback (app/dashboard/apps/[id]/page.tsx) ----

type Release = { hash: string; when: string; message: string; took: string; by: string; live?: boolean };

const RELEASES: Release[] = [
  { hash: 'a1b2c3d', when: 'Dec 1, 9:41 AM', message: 'Add pricing page', took: '48s', by: 'alan', live: true },
  { hash: '9f8e7d6', when: 'Nov 30, 4:12 PM', message: 'Fix the sign-up redirect', took: '51s', by: 'alan' },
  { hash: '5c4d3e2', when: 'Nov 28, 11:03 AM', message: 'Update dependencies', took: '1m 2s', by: 'grace' },
];

function Meta({ icon, children }: { icon: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-1 text-[11px] text-muted-foreground/60">
      <Icon icon={icon} className="h-3 w-3" />
      {children}
    </div>
  );
}

function History() {
  return (
    <div className="relative w-full space-y-6">
      <div className="absolute bottom-0 left-5 top-0 w-px border-l border-dashed border-border" />
      {RELEASES.map((r, i) => (
        <Line key={r.hash} n={i * 1.2} className="group relative flex gap-6">
          <div className="relative z-10 flex flex-col items-center">
            <div
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full border-2 border-background ${
                r.live ? 'bg-emerald-500' : 'bg-muted'
              }`}
            >
              <Icon icon="tabler:check" className={`h-4 w-4 ${r.live ? 'text-white' : 'text-muted-foreground'}`} />
            </div>
          </div>
          <div
            className={`relative flex-1 overflow-hidden rounded-2xl border ${
              r.live ? 'border-emerald-500/20 bg-emerald-500/[0.03]' : 'border-border bg-card'
            }`}
          >
            <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center">
              <div className="flex min-w-[100px] flex-col gap-0.5">
                <span
                  className={`text-[10px] font-semibold uppercase tracking-wider ${
                    r.live ? 'text-emerald-500' : 'text-muted-foreground'
                  }`}
                >
                  {r.live ? 'Live' : 'Deploy'}
                </span>
                <span className="font-mono text-xs font-medium text-foreground">{r.hash}</span>
                <span className="text-[10px] tabular-nums text-muted-foreground/50">{r.when}</span>
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-foreground">{r.message}</p>
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <Meta icon="tabler:git-branch">main</Meta>
                  <Meta icon="tabler:clock">{r.took}</Meta>
                  <Meta icon="tabler:user">Pushed by {r.by}</Meta>
                </div>
              </div>
              <div className="flex shrink-0 items-center justify-end sm:border-l sm:border-border sm:pl-4">
                {r.live ? (
                  <span className="inline-flex items-center rounded-full border border-emerald-500/25 bg-emerald-500/10 px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-emerald-500">
                    Live
                  </span>
                ) : (
                  <Button variant="outline" size="sm" tabIndex={-1} className="h-8 px-4 text-xs">
                    Rollback
                  </Button>
                )}
              </div>
            </div>
          </div>
        </Line>
      ))}
    </div>
  );
}

// ---- Monitoring: the server page's live gauges (src/components/server/MetricsCircles.tsx, used as it is) ----

function sampleMetric(cpu: number, mem: number, disk: number): ServerMetric {
  return { id: 'sample', serverId: 'sample-server', cpuUsage: cpu, memoryUsage: mem, diskUsage: disk, timestamp: '2026-12-01T09:00:00.000Z' };
}

/** The gauges drifting a little every couple of seconds, as a server's do. */
function Monitoring({ live }: { live: boolean }) {
  const [v, setV] = useState({ cpu: 23, mem: 61, disk: 38 });
  useEffect(() => {
    if (!live || reduced()) return;
    const tick = setInterval(() => {
      setV((p) => ({ cpu: clamp(p.cpu + (Math.random() * 18 - 9), 8, 72), mem: clamp(p.mem + (Math.random() * 6 - 3), 52, 72), disk: p.disk }));
    }, 1800);
    return () => clearInterval(tick);
  }, [live]);
  return (
    <Line n={0} className="w-full">
      <MetricsCircles metrics={[sampleMetric(v.cpu, v.mem, v.disk)]} cpuCores={2} status="online" />
    </Line>
  );
}

// ---- Servers: the Servers page's cards (app/dashboard/servers/page.tsx), wider than the scene, so they run off the edge ----

type Box = { name: string; os: string; ip: string; cpu: number; ram: number; disk: number };

const BOXES: Box[] = [
  { name: 'web-1', os: 'Ubuntu 24.04', ip: '203.0.113.10', cpu: 23, ram: 61, disk: 38 },
  { name: 'db-1', os: 'Debian 12', ip: '198.51.100.24', cpu: 9, ram: 44, disk: 52 },
  { name: 'staging', os: 'Ubuntu 22.04', ip: '192.0.2.77', cpu: 4, ram: 28, disk: 19 },
];

function Reading({ icon, tint, value, label }: { icon: ReactNode; tint: string; value: number; label: string }) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1.5">
      <span className={tint}>{icon}</span>
      <span className="font-mono text-[11px] text-muted-foreground">{value}%</span>
      <span className="text-[10px] uppercase tracking-wider text-muted-foreground/40">{label}</span>
    </div>
  );
}

function ServerCard({ box }: { box: Box }) {
  return (
    <div className="relative flex w-[17.5rem] shrink-0 flex-col overflow-hidden rounded-2xl border border-border bg-card p-5 shadow-sm backdrop-blur-sm dark:bg-card/60">
      <div className="relative z-10 mb-4 flex items-start justify-between">
        <ServerAvatar server={{ name: box.name, os: box.os } as Server} className="h-12 w-12 flex-shrink-0 rounded-xl" />
        <div className="flex flex-col items-end gap-1">
          <StatusDot status="online" label="Healthy" />
        </div>
      </div>
      <div className="relative z-10 mb-4 flex-1">
        <h3 className="mb-2 truncate text-base font-bold tracking-tight text-foreground">{box.name}</h3>
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Icon icon={getOsIcon(box.os)} className="h-3 w-3 shrink-0 opacity-60" />
            <span className="truncate">{box.os}</span>
          </div>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Icon icon="tabler:server-2" className="h-3 w-3 shrink-0 opacity-50" />
            <span className="truncate font-mono">{box.ip}</span>
          </div>
        </div>
      </div>
      <div className="relative z-10 mb-4 flex items-center gap-3 rounded-xl border border-border/30 bg-muted/20 px-3 py-2">
        <Reading icon={<Cpu className="h-3 w-3 shrink-0" />} tint="text-primary/60" value={box.cpu} label="cpu" />
        <div className="h-3 w-px bg-border/50" />
        <Reading icon={<HardDrive className="h-3 w-3 shrink-0" />} tint="text-indigo-400/60" value={box.ram} label="ram" />
        <div className="h-3 w-px bg-border/50" />
        <Reading icon={<Activity className="h-3 w-3 shrink-0" />} tint="text-emerald-400/60" value={box.disk} label="disk" />
      </div>
      <div className="relative z-10">
        <Button variant="outline" tabIndex={-1} className="h-9 w-full rounded-xl bg-transparent text-[11px] font-bold uppercase tracking-widest">
          Manage
        </Button>
      </div>
    </div>
  );
}

function Servers() {
  return (
    <div className="flex w-max gap-4 [mask-image:linear-gradient(to_right,black_58%,transparent_96%)]">
      {BOXES.map((box, i) => (
        <Line key={box.name} n={i * 1.2}>
          <ServerCard box={box} />
        </Line>
      ))}
    </div>
  );
}

// ---- Backups: the list on the backups page, with its menu open (src/components/dashboard/BackupsList.tsx) ----

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-2xl border border-border bg-card p-4">
      <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="mt-1.5 truncate text-xl font-bold tracking-tight text-foreground">{value}</p>
    </div>
  );
}

function BackupRow({ date, ago, size, tile }: { date: string; ago: string; size: string; tile: { icon: string | null; bg: string } }) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3">
      <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${tile.bg}`}>
        {tile.icon && <Icon icon={tile.icon} className="h-4 w-4" />}
      </div>
      <div className="min-w-0 flex-1">
        <span className="font-mono text-sm font-medium text-foreground">{date}</span>
        <div className="mt-0.5 flex items-center gap-2.5 text-[11px] text-muted-foreground/60">
          <span>{ago}</span>
          <span className="opacity-40">·</span>
          <span className="flex items-center gap-1">
            <HardDrive className="h-2.5 w-2.5" />
            {size}
          </span>
        </div>
      </div>
      <div className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" />
      <div className="flex shrink-0 items-center gap-1">
        <Button variant="ghost" size="icon" tabIndex={-1} className="h-8 w-8 rounded-lg text-muted-foreground">
          <Download className="h-3.5 w-3.5" />
        </Button>
        <Button variant="ghost" size="icon" tabIndex={-1} className="h-8 w-8 rounded-lg text-muted-foreground">
          <MoreHorizontal className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}

function Backups() {
  // A database's backups: the engine's own icon, on the tint the databases page gives it.
  const tile = { icon: engineStyle('POSTGRES').icon, bg: 'bg-blue-500/10' };
  return (
    <div className="relative w-full space-y-3">
      <Line n={0} className="grid grid-cols-3 gap-3">
        <Stat label="Total Backups" value="14" />
        <Stat label="Storage Used" value="98 MB" />
        <Stat label="Last Backup" value="2h ago" />
      </Line>
      <div className="space-y-2">
        <Line n={1}><BackupRow date="Dec 1, 03:30 AM" ago="2h ago" size="7.1 MB" tile={tile} /></Line>
        <Line n={1.8}><BackupRow date="Nov 30, 03:30 AM" ago="1d ago" size="7.0 MB" tile={tile} /></Line>
      </div>
      {/* The menu of the first row, open, with Restore under the pointer. */}
      <Line n={2.8} className="absolute right-4 top-[10.4rem] z-10 w-40 rounded-md border bg-popover p-1 text-popover-foreground shadow-md">
        <div className="flex items-center rounded-sm bg-accent px-2 py-1.5 text-sm text-accent-foreground">
          <RotateCcw className="mr-2 h-4 w-4" /> Restore
        </div>
        <div className="-mx-1 my-1 h-px bg-muted" />
        <div className="flex items-center rounded-sm px-2 py-1.5 text-sm text-red-600">
          <Trash2 className="mr-2 h-4 w-4" /> Delete
        </div>
      </Line>
    </div>
  );
}

// ---- Team: the members list in Settings (app/dashboard/settings/page.tsx) ----

type Person = { name: string; email: string; role: 'OWNER' | 'ADMIN' | 'DEVELOPER' | 'VIEWER'; you?: boolean };

const ROLE_LABELS = { OWNER: 'Owner', ADMIN: 'Admin', DEVELOPER: 'Developer', VIEWER: 'Viewer' };
const ROLE_COLORS = {
  OWNER: 'bg-amber-500/10 text-amber-500 border-amber-500/20',
  ADMIN: 'bg-blue-500/10 text-blue-500 border-blue-500/20',
  DEVELOPER: 'bg-emerald-500/10 text-emerald-500 border-emerald-500/20',
  VIEWER: 'bg-muted text-muted-foreground border-border',
};

const PEOPLE: Person[] = [
  { name: 'Alan Turing', email: 'alan.turing@example.com', role: 'OWNER', you: true },
  { name: 'Grace Hopper', email: 'grace@example.com', role: 'ADMIN' },
  { name: 'Linus Torvalds', email: 'linus@example.com', role: 'DEVELOPER' },
  { name: 'Ada Lovelace', email: 'ada@example.com', role: 'VIEWER' },
];

function Team() {
  return (
    <Line n={0} className="w-full overflow-hidden rounded-2xl border border-border bg-card">
      <div className="border-b border-border px-4 py-4 sm:px-6">
        <h3 className="text-sm font-semibold text-foreground">
          Members <span className="ml-1.5 font-normal text-muted-foreground">{PEOPLE.length}</span>
        </h3>
      </div>
      <div className="divide-y divide-border">
        {PEOPLE.map((p) => (
          <div key={p.email} className="flex items-center gap-3 px-4 py-4 sm:gap-4 sm:px-6">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/10 text-sm font-bold text-primary">
              {p.name[0]}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-foreground">
                {p.name} {p.you && <span className="font-normal text-muted-foreground">(you)</span>}
              </p>
              <p className="truncate text-xs text-muted-foreground">{p.email}</p>
            </div>
            <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${ROLE_COLORS[p.role]}`}>
              {ROLE_LABELS[p.role]}
            </span>
          </div>
        ))}
      </div>
    </Line>
  );
}

// ---- The scenes by feature ----

export const FEATURE_SCENES: Record<'deploy' | 'monitor' | 'servers' | 'domains' | 'backups' | 'team', SceneDef> = {
  deploy: { align: 'top', render: () => <History /> },
  monitor: { align: 'top', render: ({ live }) => <Monitoring live={live} /> },
  servers: { align: 'center', render: () => <Servers /> },
  domains: { align: 'center', render: () => <Domains /> },
  backups: { align: 'top', render: () => <Backups /> },
  team: { align: 'top', render: () => <Team /> },
};
