'use client';

/* The scenes are components and SCENES is the list of them, which only matters to hot reloading in development. */
/* eslint-disable react-refresh/only-export-components */

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Icon } from '@iconify/react';
import { Check, CheckCircle2, ChevronDown, Folder, GitBranch, Plus, Search } from 'lucide-react';
import AppCard from '@/components/apps/AppCard';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { Deployment } from '@/lib/api-types';
import { INSTALL_COMMAND, type ModeId } from './modes';

/**
 * What each step looks like in the product. These are the product's own screens, not drawings of them: the
 * sign-up form, the New Server menu, the app card, the repository picker and the domains list are copied from
 * the dashboard's markup (the app card, buttons and inputs are the dashboard's own components), filled with
 * sample data. The one that is not a screen is the terminal, and its lines are the installer's own.
 *
 * Self-Hosted and Cloud show screens that exist today. The Apps scenes use the nearest real screens, because
 * Apps itself is not built.
 */

export type SceneDef = {
  /** Short screens sit in the middle; long ones start at the top and fade out at the bottom, as if cropped. */
  align: 'top' | 'center';
  render: (props: { live: boolean }) => ReactNode;
};

/** One part of a scene; parts appear in order, by `n` (the section sets how fast). */
export function Line({ n, className = '', children }: { n: number; className?: string; children: ReactNode }) {
  return (
    <div className={`step-line ${className}`} style={{ '--i': n } as CSSProperties}>
      {children}
    </div>
  );
}

/**
 * When a group of scenes should play. "static": everything shown (server render, no JavaScript). "armed": waiting
 * to be seen. "live": playing. Put `ref` and `data-phase={phase}` on the element that holds the scenes.
 */
export function useSceneStage() {
  const ref = useRef<HTMLDivElement>(null);
  const [phase, setPhase] = useState<'static' | 'armed' | 'live'>('static');

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (el.getBoundingClientRect().top < window.innerHeight * 0.75) {
      setPhase('live');
      return;
    }
    setPhase('armed');
    const seen = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setPhase('live');
          seen.disconnect();
        }
      },
      { threshold: 0.3 },
    );
    seen.observe(el);
    return () => seen.disconnect();
  }, []);

  return { ref, phase };
}

/** One cell whose scene plays when that cell is scrolled into view (each cell has its own, so a tall page works). */
export function Staged({ className = '', children }: { className?: string; children: (live: boolean) => ReactNode }) {
  const { ref, phase } = useSceneStage();
  return (
    <div ref={ref} data-phase={phase} className={className}>
      {children(phase === 'live')}
    </div>
  );
}

/**
 * The frame a scene is shown in: the app's own page colour with a faint dot grid behind it. A tall screen starts
 * at the top and fades out at the bottom, as if cropped. Nothing in it can be clicked or tabbed to.
 */
export function SceneBox({
  scene,
  live,
  className = '',
  height = 'h-[22rem]',
  narrow = false,
}: {
  scene: SceneDef;
  live: boolean;
  className?: string;
  /** A Tailwind height class; scenes that are short can have a shorter frame. */
  height?: string;
  /** Keep the scene as wide as it was drawn for, in the middle of a wider frame. */
  narrow?: boolean;
}) {
  return (
    <div className={`relative ${height} overflow-hidden bg-background ${className}`}>
      <div
        aria-hidden
        className="depth-back pointer-events-none absolute inset-0 opacity-70 [background-image:radial-gradient(hsl(var(--foreground)/0.14)_1px,transparent_1px)] [background-size:16px_16px] [mask-image:radial-gradient(ellipse_at_center,black_30%,transparent_80%)]"
      />
      <div
        aria-hidden
        inert
        className={`depth-mid pointer-events-none absolute inset-0 select-none px-5 ${
          scene.align === 'top' ? 'pt-8 [mask-image:linear-gradient(to_bottom,black_66%,transparent_100%)]' : 'flex items-center'
        }`}
      >
        {narrow ? <div className="mx-auto w-full max-w-[26rem]">{scene.render({ live })}</div> : scene.render({ live })}
      </div>
    </div>
  );
}

// ---- Sign up, and the admin account (app/signup/page.tsx) ----

function Field({ label, value, type = 'text' }: { label: string; value: string; type?: string }) {
  return (
    <div className="space-y-2">
      <Label className="text-sm font-semibold text-foreground">{label}</Label>
      <Input readOnly tabIndex={-1} type={type} value={value} />
    </div>
  );
}

function SignUp({ admin = false }: { admin?: boolean }) {
  return (
    <div className="w-full space-y-8">
      <Line n={0} className="space-y-2">
        <div className="text-3xl font-bold text-foreground">{admin ? 'Create the admin account' : 'Create account'}</div>
        <p className="text-muted-foreground">
          {admin ? (
            'You will be the admin. Everyone else joins by invite.'
          ) : (
            <>
              Already have an account? <span className="font-semibold text-primary">Log in</span>
            </>
          )}
        </p>
      </Line>

      {!admin && (
        <>
          <Line n={1}>
            <Button
              type="button"
              variant="outline"
              tabIndex={-1}
              className="flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-border bg-background text-foreground"
            >
              <Icon icon="mdi:github" className="h-5 w-5" />
              <span className="text-sm font-medium">Continue with GitHub</span>
            </Button>
          </Line>
          <Line n={2} className="relative">
            <div className="absolute inset-0 flex items-center">
              <div className="w-full border-t border-border" />
            </div>
            <div className="relative flex justify-center text-sm">
              <span className="bg-background px-2 text-xs uppercase text-muted-foreground">or use email</span>
            </div>
          </Line>
        </>
      )}

      <div className="space-y-4">
        <Line n={admin ? 1 : 3}><Field label="Full Name" value="Alan Turing" /></Line>
        <Line n={admin ? 2 : 4}><Field label="Email" value="alan.turing@example.com" type="email" /></Line>
        <Line n={admin ? 3 : 5}><Field label="Password" value="correct horse" type="password" /></Line>
      </div>
    </div>
  );
}

// ---- The Servers page's New Server menu (app/dashboard/servers/page.tsx) ----

function NewServer() {
  return (
    <div className="w-full">
      <Line n={0} className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input readOnly tabIndex={-1} placeholder="Search servers..." className="h-9 pl-10" />
        </div>
        <Button tabIndex={-1} className="h-9 gap-1.5 rounded-xl px-4 shadow-sm">
          <Plus className="h-4 w-4" /> New Server
          <ChevronDown className="h-3.5 w-3.5 opacity-70" />
        </Button>
      </Line>
      <Line n={1} className="ml-auto mt-1.5 w-64 rounded-md border bg-popover p-1 text-popover-foreground shadow-md">
        <div className="flex flex-col items-start gap-0.5 rounded-sm bg-accent px-2 py-2.5 text-accent-foreground">
          <span className="text-sm font-medium">Buy a VPS</span>
          <span className="text-xs text-muted-foreground">Launch a new cloud server</span>
        </div>
        <div className="flex flex-col items-start gap-0.5 rounded-sm px-2 py-2.5">
          <span className="text-sm font-medium">Connect existing server</span>
          <span className="text-xs text-muted-foreground">Use a server you already own</span>
        </div>
      </Line>
    </div>
  );
}

// ---- The installer's output (selfhost/install.sh) ----

const [INSTALL_FETCH, INSTALL_PIPE] = INSTALL_COMMAND.split(' | ');

function Done({ children }: { children: ReactNode }) {
  return (
    <>
      <span className="text-emerald-400">✓</span> {children}
    </>
  );
}

function Terminal() {
  return (
    <div className="mx-auto w-full overflow-hidden rounded-lg border border-border bg-black px-3.5 py-3.5 font-mono text-[11px] leading-[1.65] text-neutral-300 shadow-[0_8px_30px_rgba(0,0,0,0.3)]">
      <Line n={0} className="text-white">
        <span className="select-none text-neutral-500">$ </span>
        {INSTALL_FETCH} <span className="inline-block">| {INSTALL_PIPE}</span>
      </Line>
      <Line n={1.5} className="mt-2">
        <span className="font-bold text-white">Symplax</span> <span className="text-neutral-500">self-hosted installer</span>
      </Line>
      <div className="mt-2 space-y-0.5">
        <Line n={2.4}><Done>Server: Debian 12, 2048 MB memory, 40 GB free</Done></Line>
        <Line n={3}><Done>Address: 203.0.113.10</Done></Line>
        <Line n={3.6}><Done>Docker 27.3.1, nginx and certbot</Done></Line>
        <Line n={4.2}><Done>Downloaded Symplax v0.1.10</Done></Line>
        <Line n={4.8}><Done>Symplax is running</Done></Line>
        <Line n={5.4}><Done>Certificate issued</Done></Line>
      </div>
      <Line n={6.4} className="mt-2 font-bold text-emerald-400">Symplax is ready.</Line>
      <Line n={6.8} className="mt-1">
        Open <span className="font-bold text-cyan-400">https://symplax.203-0-113-10.sslip.io</span>
      </Line>
    </div>
  );
}

// ---- The app card (src/components/apps/AppCard.tsx, used as it is) ----

function sampleApp(status: Deployment['status']): Deployment {
  return {
    id: 'sample-web',
    name: 'web',
    gitUrl: 'https://github.com/acme/web',
    branch: 'main',
    framework: 'Next.js',
    status,
    domain: 'app.example.com',
    serverId: 'sample-server',
    createdAt: '2026-12-01T09:00:00.000Z',
    updatedAt: '2026-12-01T09:00:00.000Z',
    uptimeStatus: 'up',
  };
}

/** The card going from Building to Running, which is what pushing code looks like. */
function DeployCard({ live, serverName, serverOs }: { live: boolean; serverName: string; serverOs?: string }) {
  const [status, setStatus] = useState<Deployment['status']>('deployed');
  useEffect(() => {
    if (!live || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    setStatus('building');
    const done = setTimeout(() => setStatus('deployed'), 2600);
    return () => clearTimeout(done);
  }, [live]);
  return (
    <Line n={0} className="mx-auto w-full max-w-[20rem]">
      <AppCard app={sampleApp(status)} serverName={serverName} serverOs={serverOs} serverStatus="online" variant="grid" />
    </Line>
  );
}

// ---- The repository picker, once a repository is chosen (src/components/dashboard/GitHubRepoSelector.tsx) ----

const labelClass = 'text-[10px] font-medium uppercase tracking-wider text-muted-foreground';

function Repository() {
  return (
    <div className="w-full space-y-6">
      <Line n={0} className="flex items-center gap-3 rounded-lg border border-border bg-muted/30 p-4">
        <div className="rounded-full bg-background p-2">
          <Icon icon="mdi:github" className="h-5 w-5" />
        </div>
        <div className="flex-1 overflow-hidden">
          <h4 className="truncate text-sm font-semibold">acme/web</h4>
          <span className="text-[10px] font-medium uppercase tracking-wider text-emerald-500">Change Repository</span>
        </div>
      </Line>
      <div className="grid gap-4">
        <Line n={1} className="space-y-2">
          <Label className={labelClass}>Deployment Branch</Label>
          <div className="flex h-10 w-full items-center justify-between rounded-md border border-input bg-background px-3 py-2 text-sm">
            <div className="flex items-center">
              <GitBranch className="mr-2 h-4 w-4" />
              main
            </div>
            <ChevronDown className="h-4 w-4 opacity-50" />
          </div>
        </Line>
        <Line n={2} className="space-y-2">
          <Label className={labelClass}>Root Directory</Label>
          <div className="relative">
            <Folder className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input readOnly tabIndex={-1} placeholder="./" className="pl-9" />
          </div>
          <div className="space-y-2 pt-1">
            <p className="text-[11px] font-medium text-muted-foreground">1 deployable app found, pick one:</p>
            <div className="flex flex-wrap gap-1.5">
              <span className="flex items-center gap-1.5 rounded-lg border border-emerald-500 bg-emerald-500/10 px-2 py-1.5">
                <Icon icon="logos:nextjs-icon" className="h-3.5 w-3.5 shrink-0" />
                <span className="text-[11px] font-medium">Repository Root</span>
                <Check className="h-3 w-3 shrink-0 text-emerald-500" />
              </span>
            </div>
            <div className="flex items-center gap-2 rounded-md border border-border bg-muted/30 px-2.5 py-1.5 text-[11px]">
              <Icon icon="logos:nextjs-icon" className="h-3.5 w-3.5 shrink-0" />
              <span className="text-muted-foreground">
                Detected <strong className="text-foreground">Next.js</strong> · auto-build
              </span>
            </div>
          </div>
        </Line>
      </div>
    </div>
  );
}

// ---- The domains list (src/components/apps/DomainsCard.tsx), wider than the scene, so it runs off the edge ----

function DomainRow({ name, label, tag }: { name: string; label: string; tag: ReactNode }) {
  return (
    <div className="flex items-center gap-4 px-5 py-4">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <CheckCircle2 className="h-5 w-5 shrink-0 text-primary" />
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-foreground">{name}</p>
          <p className="text-xs text-muted-foreground">{label}</p>
        </div>
      </div>
      <span className="inline-flex w-56 items-center gap-1.5 font-mono text-xs text-muted-foreground">{tag}</span>
      <div className="flex w-[9.5rem] shrink-0 justify-end gap-2">
        <Button variant="outline" size="sm" tabIndex={-1} className="h-8 text-xs">Refresh</Button>
        <Button variant="outline" size="sm" tabIndex={-1} className="h-8 text-xs">Edit</Button>
      </div>
    </div>
  );
}

export function Domains() {
  return (
    <div className="w-[40rem] shrink-0 [mask-image:linear-gradient(to_right,black_55%,transparent_88%)]">
      <Line n={0} className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
        <div className="flex items-center justify-between gap-3 border-b border-border/60 px-5 py-3.5">
          <p className="text-sm font-semibold text-foreground">Domains</p>
        </div>
        <div className="divide-y divide-border/60">
          <DomainRow name="myapp.com" label="Valid Configuration" tag="Serves this app" />
          <DomainRow
            name="www.myapp.com"
            label="Valid Configuration"
            tag={
              <>
                → myapp.com <span className="text-muted-foreground/60">301</span>
              </>
            }
          />
        </div>
      </Line>
    </div>
  );
}

// ---- The three scenes for each way in ----

export const SCENES: Record<ModeId, SceneDef[]> = {
  'self-hosted': [
    { align: 'center', render: () => <Terminal /> },
    { align: 'top', render: () => <SignUp admin /> },
    { align: 'center', render: ({ live }) => <DeployCard live={live} serverName="web-1" serverOs="Debian 12" /> },
  ],
  cloud: [
    { align: 'top', render: () => <SignUp /> },
    { align: 'center', render: () => <NewServer /> },
    { align: 'center', render: ({ live }) => <DeployCard live={live} serverName="my-vps" serverOs="Ubuntu 24.04" /> },
  ],
  apps: [
    { align: 'top', render: () => <Repository /> },
    { align: 'center', render: ({ live }) => <DeployCard live={live} serverName="Symplax" /> },
    { align: 'center', render: () => <Domains /> },
  ],
};
