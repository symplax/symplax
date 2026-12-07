'use client';

/* The scenes are components and the file also exports their list, which only matters to hot reloading in development. */
/* eslint-disable react-refresh/only-export-components */

import { useEffect, useState, type ReactNode } from 'react';
import { Icon } from '@iconify/react';
import { CheckCircle2, ChevronDown, GitBranch, RotateCcw } from 'lucide-react';
import EnvVarManager from '@/components/apps/EnvVarManager';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ENV_MASK } from '@/lib/env-mask';
import { getFrameworkStyle } from '@/lib/framework-icon';
import { getOsIcon } from '@/lib/os-icon';
import { Line, type SceneDef } from './product-scenes';

/**
 * The screens behind the Security section, as in product-scenes.tsx. The variables list is the dashboard's own
 * component; the invite form and the activity rows are copied from Settings and the Activity page; the setup log is
 * the agent's own wording.
 */

// ---- Secrets: the app's variables, every value masked (src/components/apps/EnvVarManager.tsx, used as it is) ----

const SECRETS = { DATABASE_URL: ENV_MASK, STRIPE_KEY: ENV_MASK, SESSION_KEY: ENV_MASK };

function Secrets() {
  return (
    <Line n={0} className="w-full rounded-2xl border border-border bg-card p-5">
      <EnvVarManager initialVars={SECRETS} valuesMasked onChange={() => {}} />
    </Line>
  );
}

// ---- Hardening: what the agent writes to the log when a server is connected (server/src/lib/agent-template.ts) ----

function Hardening() {
  return (
    <div className="mx-auto w-full overflow-hidden rounded-lg border border-border bg-black px-4 py-4 font-mono text-[11.5px] leading-[1.7] text-neutral-300 shadow-[0_8px_30px_rgba(0,0,0,0.3)]">
      <Line n={0}>--- Initializing Infrastructure ---</Line>
      <Line n={1.2}>--- Hardening Firewall ---</Line>
      <Line n={2.2} className="text-neutral-500">Left open, already in use before Symplax: 5432/tcp</Line>
      <Line n={3.4}>--- Installing Fail2Ban Protection ---</Line>
    </div>
  );
}

// ---- Roles: the invite form in Settings, and what each role can do (app/dashboard/settings/page.tsx) ----

const ROLES = [
  { label: 'Admin', hint: 'Manages everything and everyone except the team itself. Sees secrets and the server console.' },
  { label: 'Developer', hint: 'Deploys and manages apps and databases. Secrets stay masked, and every reveal is logged.' },
  { label: 'Viewer', hint: 'Read-only. Sees apps, servers and logs, changes nothing.' },
];

/** The role cycling through the three, with its line, as someone choosing would see. */
function Roles({ live }: { live: boolean }) {
  const [i, setI] = useState(1);
  useEffect(() => {
    if (!live || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const next = setInterval(() => setI((n) => (n + 1) % ROLES.length), 2800);
    return () => clearInterval(next);
  }, [live]);
  const role = ROLES[i];
  return (
    <Line n={0} className="w-full rounded-2xl border border-border bg-card p-4 sm:p-6">
      <h3 className="text-sm font-semibold text-foreground">Invite someone</h3>
      <p className="mt-0.5 text-xs text-muted-foreground">They get an email with a link to join Acme.</p>
      <div className="mt-4 flex flex-col gap-3">
        <Input readOnly tabIndex={-1} value="grace@example.com" className="h-10" />
        <div className="flex gap-3">
          <div className="flex h-10 w-40 items-center justify-between rounded-md border border-input bg-background px-3 py-2 text-sm">
            <span>{role.label}</span>
            <ChevronDown className="h-4 w-4 opacity-50" />
          </div>
          <Button tabIndex={-1} className="h-10">Send Invite</Button>
        </div>
      </div>
      <p className="mt-3 min-h-[2.5rem] text-xs text-muted-foreground">
        <span className="font-medium text-foreground">{role.label}:</span> {role.hint}
      </p>
    </Line>
  );
}

// ---- Activity: rows of the Activity page, each with who did it (app/dashboard/activity/page.tsx) ----

type Entry = {
  label: string;
  text: string;
  when: string;
  who: string;
  branch?: string;
  tile: ReactNode;
  bg: string;
};

function ActivityRow({ e }: { e: Entry }) {
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <div className="flex items-start gap-3">
        <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${e.bg}`}>{e.tile}</div>
        <div className="min-w-0 flex-1">
          <div className="mb-0.5 flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold text-foreground">{e.label}</span>
            <Badge variant="outline" className="border-emerald-500/20 bg-emerald-500/10 p-1 text-[10px] text-emerald-500">
              <CheckCircle2 className="h-3.5 w-3.5" />
            </Badge>
            {e.branch && (
              <span className="flex items-center gap-0.5 text-[10px] text-muted-foreground">
                <GitBranch className="h-2.5 w-2.5" />
                {e.branch}
              </span>
            )}
          </div>
          <p className="text-sm text-muted-foreground">{e.text}</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground/60 sm:gap-x-3">
            <span className="flex min-w-0 items-center gap-1">
              <Icon icon={getOsIcon('Ubuntu 24.04')} className="h-3 w-3 shrink-0" />
              <span className="truncate">web-1</span>
            </span>
            <span>·</span>
            <span>{e.when}</span>
            <span>·</span>
            <span className="flex items-center gap-1">
              <span className="flex h-3.5 w-3.5 items-center justify-center rounded-full bg-primary/20 text-[8px] font-bold text-primary">
                {e.who[0]}
              </span>
              {e.who}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

function Activity() {
  const fw = getFrameworkStyle('Next.js', 'web', 'https://github.com/acme/web');
  const entries: Entry[] = [
    {
      label: 'Deploy',
      text: 'web deployed successfully from main',
      when: '2h ago',
      who: 'Alan Turing',
      branch: 'main',
      bg: 'bg-muted',
      tile: fw.icon ? <Icon icon={fw.icon} className="h-4 w-4" /> : null,
    },
    {
      label: 'Rollback',
      text: 'web rolled back to previous version',
      when: '1d ago',
      who: 'Grace Hopper',
      bg: 'bg-amber-500/10',
      tile: <RotateCcw className="h-4 w-4 text-amber-500" />,
    },
    {
      label: 'Backup',
      text: 'Backup created for web',
      when: '1d ago',
      who: 'Alan Turing',
      bg: 'bg-emerald-500/10',
      tile: <Icon icon="tabler:database-export" className="h-4 w-4 text-emerald-500" />,
    },
  ];
  return (
    <div className="w-full space-y-3">
      {entries.map((e, i) => (
        <Line key={e.label} n={i * 1.1}>
          <ActivityRow e={e} />
        </Line>
      ))}
    </div>
  );
}

export const SECURITY_SCENES: Record<'secrets' | 'hardening' | 'roles' | 'activity', SceneDef> = {
  secrets: { align: 'center', render: () => <Secrets /> },
  hardening: { align: 'center', render: () => <Hardening /> },
  roles: { align: 'center', render: ({ live }) => <Roles live={live} /> },
  activity: { align: 'top', render: () => <Activity /> },
};
