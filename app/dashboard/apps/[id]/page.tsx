'use client';

import { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import {
  RefreshCw,
  Globe,
  Trash2,
  Activity,
  Calendar,
  ExternalLink,
  Info,
  HardDrive,
  Box,
  ShieldCheck,
  Zap,
  Network,
  Cpu,
  Lock,
  Loader2,
} from 'lucide-react';
import { Icon } from '@iconify/react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { StatusDot } from '@/components/ui/StatusDot';
import Link from 'next/link';
import { AppVariables } from '@/components/apps/AppVariables';
import { ConnectDatabase } from '@/components/apps/ConnectDatabase';
import { marketplaceStyleFor } from '@/lib/marketplace-apps';
import { getFrameworkStyle, inferFrameworkLabel } from '@/lib/framework-icon';
import { BackupsList } from '@/components/dashboard/BackupsList';
import { AppCICD } from '@/components/apps/AppCICD';
import { AppSettingsTab, type UpdateStatus } from '@/components/apps/AppSettingsTab';
import { CronJobsTab } from '@/components/apps/CronJobsTab';
import { WorkersTab } from '@/components/apps/WorkersTab';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { useDeployments } from '@/hooks/useDeployments';
import { useStatusFavicon, StatusFaviconState } from '@/hooks/useStatusFavicon';
import { useSocket } from '@/context/SocketContext';
import { apiCall } from '@/lib/api';

const API_BASE = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api').replace(
  /\/api\/?$/,
  ''
);
import type {
  Deployment,
  DeploymentLog,
  DeploymentHistory,
  ServerMetric,
} from '@/lib/api-types';
import { DeploymentNarrator } from '@/components/deployments/DeploymentNarrator';
import { showToast } from '@/lib/toast-utils';
import { usePlanGate } from '@/hooks/usePlanGate';
import { UpgradeModal } from '@/components/ui/UpgradeModal';
import ConversionModal from '@/components/server/ConversionModal';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import AppRuntimeLogs from '@/components/apps/AppRuntimeLogs';
import { Buddy } from '@/components/mascot';

// ── Background log prefetch ───────────────────────────────────────────────────
// Queues a logs agent action silently and writes the result to the same
// localStorage cache key that AppRuntimeLogs reads on mount. This means
// when the user switches to the Logs tab, the viewer shows immediately.

const LOGS_CACHE_TTL = 5 * 60 * 1000;
const LOGS_TAIL = 500;

function logsCacheKey(container: string) {
  return `symplax:logs:${container}:${LOGS_TAIL}`;
}

function isLogsCacheFresh(container: string): boolean {
  try {
    const raw = localStorage.getItem(logsCacheKey(container));
    if (!raw) return false;
    const { savedAt } = JSON.parse(raw);
    return Date.now() - savedAt < LOGS_CACHE_TTL;
  } catch {
    return false;
  }
}

async function prefetchLogsCache(serverId: string, deploymentId: string) {
  const container = `symplax_app_${deploymentId}`;
  // Skip if we already have a fresh cache entry
  if (isLogsCacheFresh(container)) return;

  try {
    const token = localStorage.getItem('token');
    const headers = { Authorization: `Bearer ${token}` };

    // Queue the agent action
    const queueRes = await fetch(
      `${API_BASE}/api/servers/${serverId}/logs?type=docker&container=${encodeURIComponent(container)}&tail=${LOGS_TAIL}`,
      { headers }
    );
    const queueData = await queueRes.json();
    if (!queueData.success || !queueData.actionId) return;

    const { actionId } = queueData;
    const deadline = Date.now() + 60000; // give up after 60s

    // Poll silently until done
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 2000));
      try {
        const pollRes = await fetch(`${API_BASE}/api/servers/${serverId}/actions/${actionId}`, {
          headers,
        });
        const pollData = await pollRes.json();
        const status = pollData.action?.status;
        if (status === 'completed') {
          const raw: string = pollData.action.result?.logs || '';
          if (raw) {
            localStorage.setItem(
              logsCacheKey(container),
              JSON.stringify({ raw, savedAt: Date.now() })
            );
          }
          return;
        }
        if (status === 'failed') return;
      } catch {
        /* keep polling */
      }
    }
  } catch {
    /* non-critical , user will see spinner as before */
  }
}

// ── Environment Variables Tab ─────────────────────────────────────────────────
function EnvVarsTab({ deploymentId, serverId, isBuilding, onRedeploy, protectedKeys, buildTimeKeys: initialBuildTimeKeys }: { deploymentId: string; serverId: string; isBuilding: boolean; onRedeploy: () => void; protectedKeys: { key: string; kind: 'secret' | 'database' | 'mail' }[]; buildTimeKeys: string[] }) {
  const [envVars, setEnvVars] = useState<Record<string, string>>({});
  // What the server holds, so "unsaved" is a real comparison and discarding has something to return to.
  const [savedVars, setSavedVars] = useState<Record<string, string>>({});
  // True when the server withheld the values because this viewer is not an owner or
  // admin. They then read one at a time, and each read is recorded.
  const [valuesMasked, setValuesMasked] = useState(false);
  // Which variables this app has said its build needs. Saved alongside the
  // values, since the two are only ever changed together.
  const [buildTimeKeys, setBuildTimeKeys] = useState<string[]>(initialBuildTimeKeys);
  const [savedBuildTimeKeys, setSavedBuildTimeKeys] = useState<string[]>(initialBuildTimeKeys);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const dirty = JSON.stringify(envVars) !== JSON.stringify(savedVars)
    || JSON.stringify([...buildTimeKeys].sort()) !== JSON.stringify([...savedBuildTimeKeys].sort());

  const loadVars = useCallback(
    () => apiCall<{ envVars: Record<string, string>; masked?: boolean }>(`/deployments/${deploymentId}/env-vars`)
      .then((r) => { setEnvVars(r.envVars || {}); setSavedVars(r.envVars || {}); setValuesMasked(!!r.masked); }),
    [deploymentId],
  );

  useEffect(() => {
    loadVars().catch(() => {}).finally(() => setLoading(false));
  }, [loadVars]);

  const handleSave = async (quiet = false): Promise<boolean> => {
    setSaving(true);
    try {
      await apiCall(`/deployments/${deploymentId}`, {
        method: 'PATCH',
        body: JSON.stringify({ envVars, buildTimeKeys }),
      });
      if (!quiet) showToast.success('Saved', 'Environment variables updated');
      setSavedVars(envVars);
      setSavedBuildTimeKeys(buildTimeKeys);
      return true;
    } catch {
      showToast.error('Error', 'Failed to save environment variables');
      return false;
    } finally {
      setSaving(false);
    }
  };

  if (loading) return (
    <div className="flex h-48 items-center justify-center">
      <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
    </div>
  );

  return (
    <div className="p-1">
      <AppVariables
        vars={envVars}
        savedVars={savedVars}
        onChange={setEnvVars}
        buildTimeKeys={buildTimeKeys}
        onBuildTimeKeysChange={setBuildTimeKeys}
        protectedKeys={protectedKeys}
        valuesMasked={valuesMasked}
        onRevealValue={async (name) => {
          try {
            const r = await apiCall<{ value: string }>(`/deployments/${deploymentId}/env-vars/reveal`, { method: 'POST', body: JSON.stringify({ key: name }) });
            return r.value;
          } catch (e: any) {
            showToast.error('Could not reveal', e?.message || 'The value could not be read.');
            throw e;
          }
        }}
        saving={saving}
        isBuilding={isBuilding}
        dirty={dirty}
        onSave={() => handleSave()}
        onSaveAndRedeploy={async () => { if (await handleSave()) onRedeploy(); }}
        onDiscard={() => { setEnvVars(savedVars); setBuildTimeKeys(savedBuildTimeKeys); }}
        connectDatabase={(
          <ConnectDatabase
            deploymentId={deploymentId}
            serverId={serverId}
            existingKeys={Object.keys(envVars)}
            isBuilding={isBuilding}
            beforeConnect={() => (dirty ? handleSave(true) : Promise.resolve(true))}
            onConnected={loadVars}
            onRedeploy={onRedeploy}
          />
        )}
      />
    </div>
  );
}

function LogsTabContent({
  app,
  isBuilding,
  logs,
  deployStartTime,
  narratorState,
  isEnablingSsl,
  healthCheck,
  failureInsight,
  runtimeLogs,
  deploymentId,
  onPlanLimit,
  autoLive,
  restartSignal,
}: {
  app: any;
  isBuilding: boolean;
  logs: any[];
  deployStartTime: string | null;
  narratorState: string | null;
  isEnablingSsl: boolean;
  healthCheck: any;
  failureInsight: any;
  runtimeLogs: any;
  deploymentId: string;
  onPlanLimit?: (data: any) => void;
  autoLive?: boolean;
  restartSignal?: number;
}) {
  const isDeployed = ['deployed', 'failed'].includes(app?.status?.toLowerCase() ?? '');
  const isFailed = app?.status?.toLowerCase() === 'failed';
  // Failed deployments default to deploy view so crash logs are immediately visible
  const [view, setView] = useState<'runtime' | 'deploy'>(
    isDeployed && !isFailed ? 'runtime' : 'deploy'
  );

  // Tracks whether the user has manually picked a view - once they have,
  // the automatic switches below must not override their choice.
  const userSelectedViewRef = useRef(false);

  // Switch to deploy view automatically when a build starts - also resets
  // the manual-override flag so the post-success auto-switch below gets a
  // fresh chance on this new deploy cycle.
  useEffect(() => {
    if (isBuilding) {
      userSelectedViewRef.current = false;
      setView('deploy');
    }
  }, [isBuilding]);

  // Switch to runtime view when deployment succeeds - small delay to let agent
  // finish cleanup so AppRuntimeLogs doesn't briefly show a docker error.
  // Do NOT switch on failure - keep deploy view so crash logs are visible.
  // Skip entirely if the user already manually chose a view in the meantime
  // (checked at fire-time, not just schedule-time, since they can click
  // between when this effect runs and when the timeout actually fires).
  useEffect(() => {
    if (isDeployed && !isBuilding && !isFailed) {
      const t = setTimeout(() => {
        if (!userSelectedViewRef.current) setView('runtime');
      }, 3000);
      return () => clearTimeout(t);
    }
  }, [isDeployed, isBuilding, isFailed]);

  return (
    <div className="space-y-3">
      {/* Toggle , only show after deployment has completed at least once */}
      {isDeployed && !isBuilding && (
        <div className="flex w-fit items-center gap-1 rounded-xl border border-border bg-muted/30 p-1">
          {(['runtime', 'deploy'] as const).map((v) => (
            <button
              key={v}
              onClick={() => { userSelectedViewRef.current = true; setView(v); }}
              className={`rounded-lg px-4 py-1.5 text-xs font-medium transition-all ${
                view === v
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {v === 'runtime' ? 'Runtime Logs' : 'Deploy Logs'}
            </button>
          ))}
        </div>
      )}

      {view === 'runtime' ? (
        <AppRuntimeLogs
          serverId={app.serverId}
          deploymentId={deploymentId}
          appStatus={app.status}
          crashLogs={runtimeLogs}
          autoLive={autoLive}
          restartSignal={restartSignal}
        />
      ) : (
        <DeploymentNarrator
          deploymentId={deploymentId}
          status={app.status}
          logs={logs}
          startedAt={deployStartTime || app.createdAt}
          narratorState={narratorState}
          healthCheck={healthCheck}
          failureInsight={failureInsight}
          runtimeLogs={runtimeLogs}
          onPlanLimit={onPlanLimit}
        />
      )}
    </div>
  );
}

const statusConfig: Record<string, { label: string; dotClass: string; badgeClass: string }> = {
  pending: {
    label: 'Pending',
    dotClass: 'bg-zinc-500',
    badgeClass: 'text-zinc-500 bg-zinc-500/10 border-zinc-500/20',
  },
  deploying: {
    label: 'Deploying',
    dotClass: 'bg-amber-500',
    badgeClass: 'text-amber-500 bg-amber-500/10 border-amber-500/20',
  },
  building: {
    label: 'Building',
    dotClass: 'bg-amber-500',
    badgeClass: 'text-amber-500 bg-amber-500/10 border-amber-500/20',
  },
  preparing: {
    label: 'Preparing',
    dotClass: 'bg-amber-500',
    badgeClass: 'text-amber-500 bg-amber-500/10 border-amber-500/20',
  },
  rolling_back: {
    label: 'Rolling Back',
    dotClass: 'bg-amber-500',
    badgeClass: 'text-amber-500 bg-amber-500/10 border-amber-500/20',
  },
  deployed: {
    label: 'Healthy',
    dotClass: 'bg-emerald-500',
    badgeClass: 'text-emerald-500 bg-emerald-500/10 border-emerald-500/20',
  },
  // A deployed app that the uptime monitor cannot reach. Measured from
  // outside against the public URL, so it can disagree with `status`, and the
  // disagreement is the whole point: a container that started cleanly and
  // then 500s on every request is "deployed" and is not healthy. This page
  // was calling that Healthy while the monitor was emailing the owner that it
  // was down.
  unreachable: {
    label: 'Not responding',
    dotClass: 'bg-destructive',
    badgeClass: 'text-destructive bg-destructive/10 border-destructive/20',
  },
  failed: {
    label: 'Failed',
    dotClass: 'bg-destructive',
    badgeClass: 'text-destructive bg-destructive/10 border-destructive/20',
  },
};

function AppAvatar({ app, className = '' }: { app: Deployment; className?: string }) {
  // A marketplace install has neither `framework` nor `gitUrl`, so framework
  // detection can only return null and the avatar falls back to the first letter
  // of the name. Its catalog entry is the real identity.
  const mkt =
    (app as any).originType === 'marketplace'
      ? marketplaceStyleFor((app as any).marketplaceApp)
      : null;
  const fw = getFrameworkStyle(app.framework, app.name, app.gitUrl);
  // No framework means Symplax has not built this yet, or never will: an
  // adopted container it only ever saw running, or an app in the minutes
  // between being created and its first build finishing. Both used to get a
  // letter avatar, which is the one identity an app definitely does not have,
  // and which then changed under you once the build landed. The Docker mark
  // is true of every app here and is what discovery and the import preview
  // already draw.
  const unbuilt = !fw.icon;
  const icon = mkt?.icon ?? fw.icon ?? 'logos:docker-icon';
  const bg = mkt?.bgFill ?? (unbuilt ? 'bg-sky-500/10' : fw.bgFill);
  return (
    <div className={`relative flex items-center justify-center overflow-hidden rounded-xl ${bg} shadow-sm ${className}`}>
      <Icon icon={icon} className={`h-8 w-8 ${mkt?.color ?? ''}`} />
    </div>
  );
}

// ─── Premium Container Detail View ───────────────────────────────────────────
function ContainerDetailView({
  app,
  onDelete,
  onConversionDone,
}: {
  app: Deployment;
  onDelete: () => void;
  onConversionDone: () => void;
}) {
  const [conversionOpen, setConversionOpen] = useState(false);
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [domain, setDomain] = useState(app.domain || '');
  const [isSaving, setIsSaving] = useState(false);
  const { updateDeployment, restartDeployment } = useDeployments();

  /**
   * Only what the agent can actually do to a container it did not build.
   *
   * Restart, logs and stats have real actions behind them (`app_restart`,
   * `logs`, `get_docker_stats`). A file browser and an app stop do not exist at
   * all, and ports and environment cannot be changed on a running container
   * without recreating it, which is exactly what converting does. Offering
   * those here would promise edits that silently cannot happen.
   */
  const [tab, setTab] = useState<'overview' | 'logs'>('overview');
  const [isRestarting, setIsRestarting] = useState(false);

  const isConverted = app.originType === 'converted';
  const adoptionData = app.adoptionData as any;
  const isRunning = adoptionData?.running ?? true;

  const handleRestart = async () => {
    setIsRestarting(true);
    try {
      await restartDeployment(app.id);
      showToast.success('Restarting', 'The container is being restarted on your server.');
    } catch {
      showToast.error('Restart failed', 'Could not restart the container.');
    } finally {
      setIsRestarting(false);
    }
  };

  const saveDomain = async () => {
    setIsSaving(true);
    try {
      await updateDeployment(app.id, { domain });
      showToast.success('Saved', 'Domain updated.');
      setIsEditOpen(false);
    } catch {
      showToast.error('Error', 'Failed to update domain.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Tabs
      value={tab}
      onValueChange={(v) => setTab(v as 'overview' | 'logs')}
      className="space-y-5 sm:space-y-8 duration-500 animate-in fade-in slide-in-from-bottom-4 fill-mode-both"
    >
      {/* ── Header ──────────────────────────────────────────────────
          The same shape a managed app's page uses: avatar, name, status, then
          a row of chips. It used to be a 3rem-radius panel with a gradient
          mesh, a 100px amber blur and hardcoded hex backgrounds, so an adopted
          app announced itself as a different product. Managed or external now
          reads from the chip, which is the actual difference. */}
      <div className="flex flex-col gap-4 sm:gap-6 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 items-center gap-3 sm:gap-4">
            <AppAvatar app={app} className="h-14 w-14 shrink-0 sm:h-16 sm:w-16" />

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-3">
                <h1 className="truncate text-xl font-bold tracking-tight text-foreground sm:text-2xl">{app.name}</h1>
                <StatusDot
                  status={isRunning ? 'online' : 'offline'}
                  label={isRunning ? 'Running' : 'Stopped'}
                />
              </div>

              {/* A chip row, the same slot a managed app uses for its framework
                  and server. Managed or external is a chip here rather than a
                  full-width coloured panel, because it is one fact about the
                  app and not the headline. */}
              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                    isConverted
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-500'
                      : 'border-amber-500/30 bg-amber-500/10 text-amber-500'
                  }`}
                >
                  {isConverted ? <ShieldCheck className="h-3 w-3" /> : <Box className="h-3 w-3" />}
                  {isConverted ? 'Managed' : 'External'}
                </span>
                {app.domain && (
                  <span className="inline-flex items-center gap-1.5 rounded-md border border-border/60 bg-muted/50 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                    <Globe className="h-3 w-3" />
                    {app.domain}
                  </span>
                )}
              </div>

              <p className="mt-1.5 truncate font-mono text-[11px] text-muted-foreground/70">
                {adoptionData?.image || 'External container process'}
              </p>
            </div>
          </div>

          {/* Action buttons */}
          <div className="grid grid-cols-2 items-center gap-2 sm:flex sm:flex-wrap sm:gap-3">
            {app.domain && (
              <Button
                size="sm"
                variant="outline"
                asChild
                className="h-11 w-full gap-2 px-4 sm:h-9 sm:w-auto"
              >
                <a href={`http://${app.domain}`} target="_blank" rel="noopener noreferrer">
                  <Globe className="h-4 w-4 text-primary" />
                  <span className="text-xs font-semibold">Live Site</span>
                </a>
              </Button>
            )}
            {/* Restart is the only action Symplax can take on a container it
                did not build. There is no app-stop action at all, and ports and
                environment cannot change without recreating the container,
                which is what converting does. */}
            <Button
              size="sm"
              variant="outline"
              className="h-11 w-full gap-2 px-4 sm:h-9 sm:w-auto"
              onClick={handleRestart}
              disabled={isRestarting}
            >
              <RefreshCw className={`h-4 w-4 ${isRestarting ? 'animate-spin' : ''}`} />
              <span className="text-xs font-semibold">{isRestarting ? 'Restarting…' : 'Restart'}</span>
            </Button>
          </div>
      </div>

      {/* The same Tabs primitive and styling a managed app's page uses, rather
          than a second tab bar that looks almost but not quite like it. Two
          tabs, because two is what this container honestly supports: its facts
          and its output. */}
      <div className="rounded-2xl border border-border bg-card p-1.5 shadow-sm">
        <TabsList className="grid h-auto w-full grid-cols-2 items-center gap-0.5 rounded-xl bg-muted/50 p-1 sm:inline-flex sm:w-max">
          {[
            { value: 'overview', label: 'Overview' },
            { value: 'logs', label: 'Logs' },
          ].map((t) => (
            <TabsTrigger
              key={t.value}
              value={t.value}
              className="rounded-lg px-4 py-2 text-sm font-medium text-muted-foreground transition-all duration-150 hover:text-foreground data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-sm sm:py-1.5"
            >
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>

      {tab === 'logs' ? (
        /* The component a managed app already uses, given the adopted
           container's real name. Nothing bespoke: the logs of a container
           Symplax built and one it adopted are the same docker logs. */
        <AppRuntimeLogs
          serverId={app.serverId}
          deploymentId={app.id}
          containerName={(app as any).adoptionData?.name || app.name}
          appStatus={isRunning ? 'deployed' : 'stopped'}
          autoLive
        />
      ) : (
      <>
      {/* Facts about the container, as its own card now that the header is a
          plain page header rather than a panel to hang things off. */}
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-border bg-border md:grid-cols-5">
          {[
            {
              label: 'Network',
              value: adoptionData?.networkMode || 'bridge',
              icon: <Network className="h-3.5 w-3.5" />,
            },
            {
              label: 'Volumes',
              value: String(adoptionData?.mounts?.length ?? 0),
              icon: <HardDrive className="h-3.5 w-3.5" />,
            },
            {
              label: 'Port',
              value: adoptionData?.ports?.[0]?.host || '—',
              icon: <Activity className="h-3.5 w-3.5" />,
            },
            {
              label: 'Restart',
              value: adoptionData?.restartPolicy || 'no',
              icon: <RefreshCw className="h-3.5 w-3.5" />,
            },
            {
              label: 'Adopted',
              value: new Date(app.createdAt).toLocaleDateString(),
              icon: <Calendar className="h-3.5 w-3.5" />,
            },
          ].map((s) => (
            <div key={s.label} className="flex flex-col gap-1 bg-muted/20 px-5 py-4">
              <div className="flex items-center gap-2 text-muted-foreground">
                {s.icon}
                <span className="text-[10px] font-medium uppercase tracking-wider">{s.label}</span>
              </div>
              <span className="font-mono text-sm font-semibold text-foreground">{s.value}</span>
            </div>
          ))}
      </div>

      {/* ── Convert CTA ─────────────────────────────────────────────── */}
      {!isConverted && (
        <div className="relative overflow-hidden rounded-2xl border border-primary/20 bg-gradient-to-r from-primary/5 via-primary/[0.03] to-transparent p-5">
          <div className="pointer-events-none absolute right-0 top-0 h-full w-1/2 bg-gradient-to-l from-primary/5 to-transparent" />
          <div className="relative flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-4">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20">
                <Zap className="h-5 w-5" />
              </div>
              <div>
                <p className="font-semibold">Let Symplax manage this app?</p>
                <p className="mt-0.5 text-sm text-muted-foreground">
                  You get deploys, rollbacks and backups. It stays up throughout,
                  keeps its data, and can be rolled back if anything goes wrong.
                </p>
              </div>
            </div>
            <Button
              className="shrink-0 gap-2 shadow-lg shadow-primary/25"
              onClick={() => setConversionOpen(true)}
            >
              <Zap className="h-4 w-4" /> Convert to Managed
            </Button>
          </div>
        </div>
      )}

      {/* ── Main Grid ──────────────────────────────────────────────── */}
      <div className="grid gap-6 lg:grid-cols-3">
        {/* Left: Container config */}
        <div className="space-y-5 lg:col-span-2">
          {/* Ports */}
          {adoptionData?.ports?.length > 0 && (
            <div className="overflow-hidden rounded-2xl border border-border bg-card">
              <div className="flex items-center gap-2 border-b border-border/50 bg-muted/20 px-5 py-3">
                <Activity className="h-4 w-4 text-primary" />
                <h3 className="text-sm font-semibold">Port Bindings</h3>
                {/* Read-only, and said plainly. A running container's ports
                    cannot be changed without recreating it, which is what
                    converting does, so an Add Port button here would offer an
                    edit that cannot happen. */}
                <span className="ml-auto text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                  read only
                </span>
              </div>
              <div className="flex flex-wrap gap-3 p-5">
                {adoptionData.ports.map((p: any, i: number) => (
                  <div
                    key={i}
                    className="flex items-center gap-2 rounded-xl border border-border bg-muted/20 px-4 py-2.5"
                  >
                    <span className="font-mono text-sm font-bold">{p.host}</span>
                    <span className="text-muted-foreground">→</span>
                    <span className="font-mono text-sm text-muted-foreground">{p.container}</span>
                    <Badge variant="outline" className="ml-1 text-[9px]">
                      HOST
                    </Badge>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Volumes */}
          {adoptionData?.mounts?.length > 0 && (
            <div className="overflow-hidden rounded-2xl border border-border bg-card">
              <div className="flex items-center gap-2 border-b border-border/50 bg-muted/20 px-5 py-3">
                <HardDrive className="h-4 w-4 text-primary" />
                <h3 className="text-sm font-semibold">Volumes & Mounts</h3>
                <Badge variant="secondary" className="ml-auto text-[10px]">
                  {adoptionData.mounts.length}
                </Badge>
              </div>
              <div className="divide-y divide-border/40">
                {adoptionData.mounts.map((m: any, i: number) => (
                  <div
                    key={i}
                    className="flex items-center gap-3 px-5 py-3 transition-colors hover:bg-muted/20"
                  >
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                      <HardDrive className="h-3.5 w-3.5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-mono text-xs font-medium">{m.destination}</p>
                      {m.source && (
                        <p className="truncate font-mono text-[10px] text-muted-foreground/60">
                          {m.source}
                        </p>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <Badge variant="outline" className="text-[9px] uppercase">
                        {m.type || 'bind'}
                      </Badge>
                      <Badge variant={m.rw ? 'default' : 'secondary'} className="text-[9px]">
                        {m.rw ? 'rw' : 'ro'}
                      </Badge>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Env Keys */}
          {adoptionData?.envKeys?.length > 0 && (
            <div className="overflow-hidden rounded-2xl border border-border bg-card">
              <div className="flex items-center gap-2 border-b border-border/50 bg-muted/20 px-5 py-3">
                <Cpu className="h-4 w-4 text-primary" />
                <h3 className="text-sm font-semibold">Environment Variables</h3>
                <span className="ml-auto text-[10px] text-muted-foreground/60">
                  values hidden for security
                </span>
              </div>
              <div className="flex flex-wrap gap-2 p-5">
                {adoptionData.envKeys.map((k: string, i: number) => (
                  <span
                    key={i}
                    className="inline-flex items-center rounded-lg border border-border bg-muted/30 px-3 py-1.5 font-mono text-[11px] font-medium text-muted-foreground"
                  >
                    {k}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Nothing published, mounted or configured.
              This used to be a large dashed void reading "No container
              configuration available", which is both a non-answer and the
              biggest element on the page. A container with no ports, mounts or
              env is a perfectly ordinary thing, usually a worker, and saying so
              is more useful than an empty box. */}
          {!adoptionData?.ports?.length &&
            !adoptionData?.mounts?.length &&
            !adoptionData?.envKeys?.length && (
              <div className="overflow-hidden rounded-2xl border border-border bg-card">
                <div className="flex items-center gap-2 border-b border-border/50 bg-muted/20 px-5 py-3">
                  <Box className="h-4 w-4 text-muted-foreground" />
                  <span className="text-sm font-semibold">Container</span>
                </div>
                <div className="space-y-4 p-5">
                  <p className="text-sm leading-relaxed text-muted-foreground">
                    Nothing was published or configured on this container when it
                    was adopted. That is normal for a worker or a background job.
                  </p>
                  <div className="grid gap-3 sm:grid-cols-3">
                    {[
                      { label: 'Published ports', value: 'None' },
                      {
                        label: 'Mounted volumes',
                        // The count is known, the paths are not, so this says
                        // how many rather than claiming there are none.
                        value: adoptionData?.mountCount
                          ? `${adoptionData.mountCount} (paths not recorded)`
                          : 'None',
                      },
                      { label: 'Environment', value: 'None set' },
                    ].map((f) => (
                      <div key={f.label} className="rounded-xl border border-border/50 bg-muted/20 p-3">
                        <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                          {f.label}
                        </p>
                        <p className="mt-1 text-sm font-semibold text-foreground">{f.value}</p>
                      </div>
                    ))}
                  </div>
                  <p className="border-t border-border/50 pt-3 text-[11px] leading-relaxed text-muted-foreground">
                    Symplax is watching this container, not running it. Convert it
                    above to deploy, roll back and back it up from here.
                  </p>
                </div>
              </div>
            )}
        </div>

        {/* Right: Domain + Info + Danger */}
        <div className="space-y-5">
          {/* Domain */}
          <div className="overflow-hidden rounded-2xl border border-border bg-card">
            <div className="flex items-center gap-2 border-b border-border/50 bg-muted/20 px-5 py-3">
              <Globe className="h-4 w-4 text-success" />
              <h3 className="text-sm font-semibold">Domain</h3>
            </div>
            <div className="p-5">
              {app.domain ? (
                <div className="space-y-3">
                  <a
                    href={`http://${app.domain}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="group flex items-center justify-between rounded-xl border border-success/20 bg-success/5 px-4 py-3 transition-colors hover:bg-success/10"
                  >
                    <span className="text-sm font-semibold text-success">{app.domain}</span>
                    <ExternalLink className="h-3.5 w-3.5 text-success/60 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />
                  </a>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="w-full text-xs"
                    onClick={() => setIsEditOpen(true)}
                  >
                    Change Domain
                  </Button>
                </div>
              ) : (
                <div className="flex flex-col items-center py-4 text-center">
                  <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-muted/50">
                    <Globe className="h-4 w-4 text-muted-foreground/40" />
                  </div>
                  <p className="text-xs text-muted-foreground">No domain configured</p>
                  <Button size="sm" className="mt-3" onClick={() => setIsEditOpen(true)}>
                    <Globe className="mr-1.5 h-3.5 w-3.5" /> Add Domain
                  </Button>
                </div>
              )}
            </div>
          </div>

          {/* Container Info */}
          <div className="overflow-hidden rounded-2xl border border-border bg-card">
            <div className="flex items-center gap-2 border-b border-border/50 bg-muted/20 px-5 py-3">
              <Info className="h-4 w-4 text-primary" />
              <h3 className="text-sm font-semibold">Container Info</h3>
            </div>
            <div className="divide-y divide-border/40">
              {[
                { label: 'Image', value: adoptionData?.image || '—' },
                { label: 'Network', value: adoptionData?.networkMode || 'bridge' },
                { label: 'Restart', value: adoptionData?.restartPolicy || 'no' },
                { label: 'Server', value: app.serverId.slice(0, 14) + '…' },
                { label: 'ID', value: app.id.slice(0, 14) + '…' },
              ].map((row) => (
                <div key={row.label} className="flex items-center justify-between px-5 py-2.5">
                  <span className="text-xs text-muted-foreground">{row.label}</span>
                  <span className="max-w-[58%] truncate text-right font-mono text-xs font-medium">
                    {row.value}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Danger Zone */}
          <div className="overflow-hidden rounded-2xl border border-destructive/20 bg-destructive/5">
            <div className="flex items-center gap-2 border-b border-destructive/20 bg-destructive/10 px-5 py-3">
              <Trash2 className="h-4 w-4 text-destructive" />
              <h3 className="text-sm font-semibold text-destructive">Danger Zone</h3>
            </div>
            <div className="p-5">
              <p className="mb-4 text-xs text-muted-foreground">
                This will stop the container on the VPS and permanently remove it from your
                dashboard.
              </p>
              <Button
                size="sm"
                variant="outline"
                className="w-full border-destructive/30 text-destructive hover:bg-destructive/10"
                onClick={onDelete}
              >
                <Trash2 className="mr-1.5 h-3.5 w-3.5" /> Remove App
              </Button>
            </div>
          </div>
        </div>
      </div>
      </>
      )}

      {/* ── Settings Dialog ─────────────────────────────────────────── */}
      <Dialog open={isEditOpen} onOpenChange={setIsEditOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Container Settings</DialogTitle>
            <DialogDescription>Configure domain routing for this container.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <div className="grid gap-2">
              <Label htmlFor="container-domain">Domain Name</Label>
              <Input
                id="container-domain"
                placeholder="api.myapp.com"
                value={domain}
                onChange={(e) => setDomain(e.target.value)}
              />
              <p className="text-[10px] text-muted-foreground">
                Point an A Record to your server IP, then save here.
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setIsEditOpen(false)}>
              Cancel
            </Button>
            <Button onClick={saveDomain} disabled={isSaving}>
              {isSaving ? 'Saving…' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Conversion Modal ────────────────────────────────────────── */}
      <ConversionModal
        open={conversionOpen}
        onOpenChange={(open) => {
          setConversionOpen(open);
          if (!open) onConversionDone();
        }}
        serverId={app.serverId}
        deploymentId={app.id}
        containerName={adoptionData?.name || app.name}
      />
    </Tabs>
  );
}

// ─── Main Page
/**
 * Statuses that mean nothing is happening. Everything else is treated as a
 * deploy in progress - see isBuilding for why the check is this way round.
 *
 * '' covers the initial render before the app has loaded, where the page is a
 * skeleton and there is nothing to disable anyway.
 */
const SETTLED_APP_STATUSES = ['', 'deployed', 'failed', 'stopped', 'error'];

/** Tab values with a real TabsContent panel, for validating ?tab=. */
const APP_TABS = ['overview', 'logs', 'history', 'env', 'backups', 'workers', 'cron', 'cicd', 'settings'];

export default function AppDetailsPage() {
  const { id } = useParams();
  const router = useRouter();
  const searchParams = useSearchParams();
  const {
    getDeployment,
    deleteDeployment,
    getLinkedDatabases,
    redeployDeployment,
    rollbackDeployment,
    restartDeployment,
    updateDeployment,
    loading,
  } = useDeployments();
  const { socket, isConnected } = useSocket();

  const [app, setApp] = useState<Deployment | null>(null);
  const [serverMetric, setServerMetric] = useState<ServerMetric | null>(null);
  // Normalize status to lowercase so statusConfig keys always match regardless of DB casing
  const appStatus = app?.status?.toLowerCase() ?? '';
  // Same rule the app card uses, so the two cannot disagree. Only applied to a
  // deployed app: mid-deploy and failed states describe themselves better than
  // a stale probe does.
  const headerStatus =
    appStatus === 'deployed' && (app as any)?.uptimeStatus === 'down' ? 'unreachable' : appStatus;
  // Installed from the marketplace rather than built from a repo. Drives what
  // the page hides: anything repository-shaped has nothing to act on.
  const isMarketplaceApp = (app as any)?.originType === 'marketplace';
  // Runs a published image: no repository, branch or commit behind a deploy.
  const isPrebuiltImageApp = isMarketplaceApp || (app as any)?.originType === 'image';
  const [logs, setLogs] = useState<DeploymentLog[]>([]);
  const [history, setHistory] = useState<DeploymentHistory[]>([]);
  // Keys the server says must not be casually deleted - its catalog, its call.
  const [protectedEnvKeys, setProtectedEnvKeys] = useState<{ key: string; kind: 'secret' | 'database' | 'mail' }[]>([]);
  // Non-null when the app's data is split between its volume and a managed DB.
  const [managedDatabaseEngine, setManagedDatabaseEngine] = useState<'mysql' | 'postgres' | null>(null);
  const [linkedDatabase, setLinkedDatabase] = useState<{ id: string; name: string; engine: string; version: string; status: string } | null>(null);
  const [allLinkedDbs, setAllLinkedDbs] = useState<{ id: string; name: string; engine: string }[]>([]);
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null);
  const [adminPath, setAdminPath] = useState<string | null>(null);
  const [requiresMail, setRequiresMail] = useState(false);
  const [hasApiKeys, setHasApiKeys] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [hasAttempted, setHasAttempted] = useState(false);
  // Inverted on purpose: anything that is not settled counts as in flight.
  //
  // This was a list of in-flight phase names, and it kept being wrong. It was
  // missing `pending` (a queued deploy), then `pulling` (what
  // triggerImageDeployment sets while the image downloads), and `triggered`.
  // Every miss re-enabled Redeploy, Delete and Update mid-deploy, and because
  // two sources write this field with different vocabularies - the socket
  // reports agent phases, the database holds its own - the status alternates
  // and the buttons flickered along with it.
  //
  // The row genuinely holds a mix: PREPARING, BUILDING, PULLING, DELIVERING,
  // ROLLING_BACK, pending, deploying, triggered, deployed, failed, in both
  // cases. Enumerating the moving half means a new phase name silently unlocks
  // destructive buttons during a deploy. Enumerating the settled half means a
  // new phase name is treated as busy, which is merely over-cautious.
  //
  // Safe against getting stuck: the watchdog fails a deployment left in
  // BUILDING or DELIVERING after 10 minutes, so the buttons always come back.
  const isBuilding = !SETTLED_APP_STATUSES.includes(appStatus);

  // Badges the browser tab favicon with this deployment's status (amber
  // while in flight, green when deployed, red when failed) so it's visible
  // at a glance even from a background tab - see useStatusFavicon.
  //
  // Deliberately derived by ruling OUT the two terminal states rather than
  // enumerating in-flight ones: a deploy walks through many phase values
  // ('pending', 'packaging', 'replacing', 'cleanup', ...) and any status
  // missing from an allow-list would momentarily resolve to null, tearing
  // the badge down and re-adding it - which is exactly what made the amber
  // dot blink and vanish mid-deploy. `isBuilding` above is intentionally
  // left alone: it drives in-page UI that genuinely wants the narrow list.
  const faviconStatus = useMemo<StatusFaviconState>(() => {
    if (!appStatus) return null; // deployment not loaded yet
    if (appStatus === 'deployed') return 'success';
    if (appStatus === 'failed') return 'failed';
    return 'building';
  }, [appStatus]);
  useStatusFavicon(faviconStatus);

  const { limitData, clearLimit, openLimit, intercept } = usePlanGate();
  // Seeded from the URL so a caller can say where to land. The marketplace
  // install uses it, because the status it would otherwise be inferred from is
  // `pending` at that moment and stays there while a managed database
  // provisions.
  //
  // Validated against the real tabs: an unrecognised ?tab= would otherwise
  // select a panel that does not exist and render an empty page.
  const [activeTab, setActiveTab] = useState<string>(() => {
    const requested = searchParams.get('tab');
    return requested && APP_TABS.includes(requested) ? requested : 'overview';
  });

  // Dropped from the URL once it has been used, so it is an instruction for this
  // navigation rather than a setting. Left in place it would survive every
  // manual tab change and send the user back to logs on any refresh.
  useEffect(() => {
    if (!searchParams.get('tab')) return;
    window.history.replaceState({}, '', window.location.pathname);
  }, []);
  const [narratorState, setNarratorState] = useState<string | null>(null);
  const [phraseIndex, setPhraseIndex] = useState(0);
  const [activeExecutionId, setActiveExecutionId] = useState<string | null>(null);
  const [deployStartTime, setDeployStartTime] = useState<string | null>(null);
  const [healthCheck, setHealthCheck] = useState<any>(null);
  const [failureInsight, setFailureInsight] = useState<any>(null);
  const [runtimeLogs, setRuntimeLogs] = useState<any>(null);
  const [serverStatus, setServerStatus] = useState<string | null>(null);
  const [serverName, setServerName] = useState<string | null>(null);
  const [serverOs, setServerOs] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);

  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  // Same opt-in as the apps list: databases this app's compose import created,
  // offered for removal so they do not outlive the app that asked for them.
  const [linkedDbs, setLinkedDbs] = useState<{ id: string; name: string; engine: string }[] | null>([]);
  const [alsoDeleteDbs, setAlsoDeleteDbs] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isRollbackModalOpen, setIsRollbackModalOpen] = useState(false);
  const [rollbackTargetHistoryId, setRollbackTargetHistoryId] = useState<string | null>(null);
  const [isEnablingSsl, setIsEnablingSsl] = useState(false);
  const [restartLive, setRestartLive] = useState(false);
  const [restartSignal, setRestartSignal] = useState(0);

  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 8;

  const paginatedHistory = useMemo(() => {
    const startIndex = (currentPage - 1) * itemsPerPage;
    return (history || []).slice(startIndex, startIndex + itemsPerPage);
  }, [history, currentPage]);

  const totalPages = Math.ceil((history?.length || 0) / itemsPerPage);

  const deployStats = useMemo(() => {
    const total = history.length;
    const successful = history.filter((h) => h.isSuccessful).length;
    const successRate = total > 0 ? Math.round((successful / total) * 100) : 0;
    const durations = history
      .filter((h) => h.isSuccessful && h.duration)
      .map((h) => h.duration as number);
    const avgDuration =
      durations.length > 0
        ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)
        : 0;
    const rollbacks = history.filter((h) => h.type === 'rollback').length;
    const formatDuration = (s: number) => (s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`);
    return { total, successful, successRate, avgDuration, rollbacks, formatDuration };
  }, [history]);

  const scrollRef = useRef<HTMLDivElement>(null);

  // When the agent says a deploy ended (SUCCESS or FAILED) the page believes it at once, but the
  // database row can take a moment longer to say the same. A refetch in that gap used to bring
  // the old in-flight status back, which put the page back into "building", flipped the log view
  // to Deploy Logs, then back to Runtime Logs when the row caught up: the flicker after a deploy.
  // So for a short while after the agent's word, a refetch may not undo it. A new deploy
  // clears this (its first phase event, or the Redeploy / Retry buttons).
  const settledByEvent = useRef<{ at: number; status: 'deployed' | 'failed' | '' }>({ at: 0, status: '' });

  const fetchApp = useCallback(async () => {
    setRefreshing(true);
    const data = await getDeployment(id as string);
    if (data) {
      const settled = settledByEvent.current;
      const staleInFlight =
        Date.now() - settled.at < 30_000 &&
        !SETTLED_APP_STATUSES.includes((data.deployment?.status ?? '').toLowerCase());
      setApp(staleInFlight && settled.status ? { ...data.deployment, status: settled.status } : data.deployment);
      setLogs(data.logs || []);
      setHistory(data.history || []);
      setProtectedEnvKeys((data as any).protectedEnv || []);
      setManagedDatabaseEngine((data as any).managedDatabaseEngine ?? null);
      setLinkedDatabase((data as any).linkedDatabase ?? null);
      // A compose import can wire several. linkedDatabaseId only holds the
      // first, so the overview was showing one and silently omitting the rest.
      getLinkedDatabases(id as string).then((dbs) => setAllLinkedDbs(dbs ?? [])).catch(() => {});
      setUpdateStatus((data as any).updateStatus ?? null);
      setAdminPath((data as any).adminPath ?? null);
      setRequiresMail(Boolean((data as any).requiresMail));
      setHasApiKeys(Boolean((data as any).hasApiKeys));
      setActiveExecutionId(data.activeExecutionId || null);

      if (data.logs?.length) {
        const lastEventLog = [...data.logs].reverse().find((l) => l.message.startsWith('EVENT:'));
        if (lastEventLog) setNarratorState(lastEventLog.message.split(':')[1]);
      }

      if (data.failureInsight) setFailureInsight(data.failureInsight);
      if (data.runtimeLogs) setRuntimeLogs(data.runtimeLogs);

      // Seed container metrics from the last stored metric so there's no blank period on load
      if (data.deployment.serverId) {
        try {
          const serverRes = await apiCall<{ server: { status: string; name: string; os?: string; metrics: any[] } }>(
            `/servers/${data.deployment.serverId}`
          );
          if (serverRes?.server?.status) setServerStatus(serverRes.server.status);
          if (serverRes?.server?.name) setServerName(serverRes.server.name);
          if (serverRes?.server?.os) setServerOs(serverRes.server.os);
          const lastMetric = serverRes?.server?.metrics?.[0];
          if (lastMetric) {
            setServerMetric({
              ...lastMetric,
              dockerStats: lastMetric.dockerData ?? lastMetric.dockerStats,
            });
          }
        } catch {
          // Non-critical , socket will fill this in shortly
        }

        // Silently prefetch logs into localStorage cache so Logs tab shows instantly
        prefetchLogsCache(data.deployment.serverId, data.deployment.id);
      }
    }
    setHasAttempted(true);
    setRefreshing(false);
  }, [id, getDeployment]);

  // Auto-switch to Logs on first load when something is actually in flight.
  //
  // Relies on isBuilding counting `pending`, which it did not before - a
  // deployment sits there from creation until the agent picks it up, and for a
  // marketplace install with a managed database that is however long
  // provisioning takes. So the one case where a user most wants the logs was
  // the one case this missed.
  //
  // The guard is also only spent on a decision now. It used to latch on the
  // first status it saw, so a `pending` -> `deploying` transition arrived after
  // the ref was already set and the switch never happened at all.
  const tabAutoSwitched = useRef(false);
  useEffect(() => {
    if (tabAutoSwitched.current || !app?.status) return;
    if (isBuilding) {
      tabAutoSwitched.current = true;
      setActiveTab('logs');
      return;
    }
    // Settled, so there is nothing to follow and no reason to move the user.
    // Latch here too, otherwise a later redeploy would yank them to the logs
    // while they were reading something else.
    if (appStatus === 'deployed' || appStatus === 'failed' || appStatus === 'stopped') {
      tabAutoSwitched.current = true;
    }
  }, [app?.status, appStatus, isBuilding]);

  // Stable ref for fetchApp to avoid socket re-subscriptions
  const fetchAppRef = useRef(fetchApp);
  fetchAppRef.current = fetchApp;

  // Stable ref for app status to avoid stale closures in polling interval
  const appStatusRef = useRef(app?.status);
  appStatusRef.current = app?.status;

  // Initial fetch on mount
  useEffect(() => {
    fetchApp();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);


  // Polling interval: always runs, uses ref to check live status (avoids stale closure)
  // Use 2s polling during active deployments so VPS-side phase transitions are caught fast
  useEffect(() => {
    const interval = setInterval(() => {
      const s = appStatusRef.current?.toLowerCase() ?? '';
      if (['deploying', 'pending', 'building', 'preparing', 'rolling_back'].includes(s)) {
        fetchAppRef.current();
      }
    }, 2000);
    return () => clearInterval(interval);
  }, [id]);

  useEffect(() => {
    if (!socket || !id) return;

    // Always subscribe to legacy deployment room for manual events (backups, actions)
    socket.emit('subscribe', `deployment-${id}`);

    // If there is an active build, subscribe to its specific execution room too
    if (activeExecutionId) {
      socket.emit('subscribe', `execution-${activeExecutionId}`);
    }

    const handleNewLog = (newLog: DeploymentLog) => {
      console.log('[Socket] Received deployment log:', newLog.message?.substring(0, 50));
      setLogs((prev) => {
        const fetchedIds = new Set((prev || []).map((l) => l.id));
        if (fetchedIds.has(newLog.id)) return prev;
        return [...prev, newLog].sort(
          (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
        );
      });
    };

    const handleNewEvent = (event: {
      state: string;
      healthCheck?: any;
      runtimeLogs?: any;
      failureInsight?: any;
    }) => {
      setNarratorState(event.state);
      if (event.healthCheck) {
        setHealthCheck(event.healthCheck);
      }
      if (event.runtimeLogs) setRuntimeLogs(event.runtimeLogs);
      if (event.failureInsight) setFailureInsight(event.failureInsight);
      const deployingStates = [
        'PREPARING',
        'BUILDING',
        'PACKAGING',
        'DELIVERING',
        'REPLACING',
        'VERIFYING',
        'ROUTING',
      ];
      if (deployingStates.includes(event.state)) settledByEvent.current = { at: 0, status: '' };
      if (deployingStates.includes(event.state))
        setApp((p) =>
          p
            ? {
                ...p,
                status: p.status?.toLowerCase() === 'rolling_back' ? 'rolling_back' : 'deploying',
              }
            : p
        );
      else if (event.state === 'SUCCESS') {
        settledByEvent.current = { at: Date.now(), status: 'deployed' };
        setApp((p) => (p ? { ...p, status: 'deployed' } : p));
        setHealthCheck(null);
        setFailureInsight(null);
        // Re-fetch to get the new history entry
        fetchAppRef.current();
      } else if (event.state === 'FAILED') {
        settledByEvent.current = { at: Date.now(), status: 'failed' };
        setApp((p) => (p ? { ...p, status: 'failed' } : p));
        fetchAppRef.current();
      }
    };

    const handleBackupUpdate = () => fetchAppRef.current();

    const handleDeploymentUpdated = (updatedDeployment: Deployment) => {
      console.log('[Socket] Received deployment-updated', updatedDeployment.id);
      // Merge rather than replace - some emitters send only partial objects (e.g. { id, status })
      // which would wipe fields like gitUrl, serverId, name, etc. and crash the UI.
      setApp((prev) => (prev ? { ...prev, ...updatedDeployment } : updatedDeployment));
      // Keep activeExecutionId in sync so the socket re-subscribes to the correct execution room
      const newExecId = (updatedDeployment as any).activeExecutionId;
      if (newExecId) setActiveExecutionId(newExecId);
      if (updatedDeployment.sslEnabled) setIsEnablingSsl(false);
    };

    const handleSslUpdated = (data?: { sslEnabled: boolean; error?: string }) => {
      console.log('[Socket] SSL updated, refreshing app', data);
      fetchAppRef.current();
      setIsEnablingSsl(false);

      if (data?.error) {
        showToast.error('SSL Error', data.error);
      } else if (data?.sslEnabled) {
        showToast.success('SSL Success', 'HTTPS has been enabled successfully!');
      }
    };

    // Listen on legacy channels for backward compat
    socket.on(`deployment-log-${id}`, handleNewLog);
    socket.on(`deployment-event-${id}`, handleNewEvent);
    socket.on(`backup-update-${id}`, handleBackupUpdate);
    socket.on('deployment-updated', handleDeploymentUpdated);
    socket.on(`ssl-updated-${id}`, handleSslUpdated);

    if (activeExecutionId) {
      socket.on(`execution-log-${activeExecutionId}`, handleNewLog);
      socket.on(`execution-event-${activeExecutionId}`, handleNewEvent);
    }

    return () => {
      socket.off(`deployment-log-${id}`, handleNewLog);
      socket.off(`deployment-event-${id}`, handleNewEvent);
      socket.off(`backup-update-${id}`, handleBackupUpdate);
      socket.off('deployment-updated', handleDeploymentUpdated);
      socket.off(`ssl-updated-${id}`, handleSslUpdated);

      if (activeExecutionId) {
        socket.off(`execution-log-${activeExecutionId}`, handleNewLog);
        socket.off(`execution-event-${activeExecutionId}`, handleNewEvent);
      }
    };
     
  }, [socket, id, activeExecutionId]);

  // Subscribe to server metrics room once connected and serverId is known
  useEffect(() => {
    if (!socket || !isConnected || !app?.serverId) return;
    const room = `server-${app.serverId}`;
    socket.emit('subscribe', room);
    const handleMetrics = (m: ServerMetric) => setServerMetric(m);
    const handleServerUpdated = (s: any) => {
      if (s?.id !== app?.serverId) return;
      if (s?.status) setServerStatus(s.status);
      if (s?.name) setServerName(s.name);
    };
    socket.on(`server-metrics-${app.serverId}`, handleMetrics);
    socket.on('server:updated', handleServerUpdated);
    return () => {
      socket.off(`server-metrics-${app.serverId}`, handleMetrics);
      socket.off('server:updated', handleServerUpdated);
    };
  }, [socket, isConnected, app?.serverId]);

  useEffect(() => {
    if (isBuilding || appStatus === 'pending') {
      const t = setInterval(() => setPhraseIndex((p) => p + 1), 3000);
      return () => clearInterval(t);
    }
  }, [app?.status]);

  useEffect(() => {
    if (scrollRef.current) {
      const vp =
        scrollRef.current.querySelector('[data-radix-scroll-area-viewport]') || scrollRef.current;
      vp.scrollTop = vp.scrollHeight;
    }
  }, [logs, phraseIndex]);

  const handleDelete = () => {
    setLinkedDbs([]);
    setAlsoDeleteDbs(false);
    getLinkedDatabases(id as string).then(setLinkedDbs);
    setIsDeleteModalOpen(true);
  };

  const confirmDelete = async () => {
    setIsDeleting(true);
    const success = await deleteDeployment(id as string, alsoDeleteDbs);
    setIsDeleting(false);
    if (success) {
      setIsDeleteModalOpen(false);
      // Leave first, then say so. Cleanup on the server continues in the
      // background, and the list no longer returns rows mid-removal, so there
      // is nothing left to watch here.
      router.push('/dashboard/apps');
      showToast.success('App removed', 'Cleaning up on your server in the background.');
    } else {
      showToast.error('Delete Failed', 'Could not remove the app. Try again.');
    }
  };

  const handleEnableSsl = async () => {
    if (!app?.domain) {
      showToast.error('SSL Error', 'A domain must be configured first');
      return;
    }
    if (app?.sslEnabled) {
      showToast.info('SSL', 'SSL is already enabled for this app');
      return;
    }
    if (isEnablingSsl) {
      return; // Prevent duplicate requests
    }
    setIsEnablingSsl(true);
    try {
      const response = await fetch(
        `${process.env.NEXT_PUBLIC_API_URL}/deployments/${app.id}/enable-ssl`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${localStorage.getItem('token')}`,
          },
          body: JSON.stringify({}),
        }
      );
      const data = await response.json();
      if (response.ok) {
        showToast.success(
          'SSL Activation',
          'Certificate request started. Check logs for progress.'
        );
        // Keep button disabled until SSL status updates via socket
      } else {
        showToast.error('SSL Error', data.error || 'Failed to enable SSL');
        setIsEnablingSsl(false);
      }
    } catch (error) {
      showToast.error('SSL Error', 'Failed to enable SSL');
      setIsEnablingSsl(false);
    }
  };

  useEffect(() => {
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = '';
    };
  }, []);

  if (loading && !app) {
    return (
      <div className="flex h-full flex-col space-y-6">
        {/* Header */}
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-4">
            <Skeleton className="h-14 w-14 shrink-0 rounded-xl" />
            <div className="space-y-2">
              <div className="flex items-center gap-3">
                <Skeleton className="h-7 w-48" />
                <Skeleton className="h-5 w-20 rounded-full" />
              </div>
              <div className="flex items-center gap-2">
                <Skeleton className="h-5 w-24 rounded-md" />
                <Skeleton className="h-5 w-32 rounded-md" />
              </div>
            </div>
          </div>
          <Skeleton className="h-8 w-8 rounded-lg" />
        </div>
        {/* Tabs bar */}
        <div className="rounded-2xl border border-border bg-card p-1.5">
          <div className="flex items-center gap-1 rounded-xl bg-muted/50 p-1">
            {[80, 56, 72, 72, 56].map((w, i) => (
              <Skeleton key={i} className="h-8 rounded-lg" style={{ width: w }} />
            ))}
          </div>
        </div>
        {/* Content */}
        <Skeleton className="h-[420px] w-full rounded-2xl" />
      </div>
    );
  }

  if (!app && !loading && hasAttempted) {
    return (
      <div className="flex min-h-[400px] flex-col items-center justify-center gap-4 p-12 text-center">
        <Buddy pose="confused" size={100} />
        <div>
          <h2 className="text-base font-semibold text-foreground">App not found</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            We couldn't load this app. It may have been removed.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => router.push('/dashboard/apps')}>
            Back to Apps
          </Button>
          <Button variant="outline" size="sm" onClick={() => fetchApp()}>
            Retry
          </Button>
        </div>
      </div>
    );
  }

  if (!app) return null; // Fallback for loading state handled above

  // ── Branch: adopted / converted → container-aware view ──────────────────
  if (app.externalOrigin || app.originType === 'converted') {
    return <ContainerDetailView app={app} onDelete={handleDelete} onConversionDone={fetchApp} />;
  }

  // ── Default: natively deployed app ──────────────────────────────────────
  const handleRedeploy = async () => {
    showToast.info('Redeployment', 'Starting redeployment...');
    settledByEvent.current = { at: 0, status: '' };
    setActiveTab('logs'); // jump to logs immediately
    setLogs([]); // instantly clear old logs
    setNarratorState(null);
    setPhraseIndex(0); // clear narrator phrase
    setDeployStartTime(new Date().toISOString()); // reset timer
    setHealthCheck(null);
    setFailureInsight(null);
    setRuntimeLogs(null);
    setApp((p) => (p ? { ...p, status: 'deploying' } : p)); // force deploying state instantly
    try {
      const { success, executionId: newExecId, error } = await redeployDeployment(id as string);
      if (success) {
        if (newExecId) setActiveExecutionId(newExecId); // switch socket room to new execution
        showToast.success('Redeploy', 'Triggered');
        fetchApp();
      } else showToast.error('Redeploy Failed', error || 'Failed to redeploy');
    } catch (err) {
      // A plan limit opens the upgrade prompt, which explains which limit was
      // hit and what lifts it. Without this the toast showed the raw
      // PLAN_LIMIT_REACHED code and the modal below never opened.
      if (!intercept(err)) {
        showToast.error('Redeploy Failed', err instanceof Error ? err.message : 'Failed to redeploy');
      }
      // The optimistic "deploying" state above never happened, so put the card
      // back rather than leaving it spinning on a deploy that was refused.
      fetchApp();
    }
  };

  const handleRetry = async () => {
    setRetrying(true);
    settledByEvent.current = { at: 0, status: '' };
    setActiveTab('logs');
    setLogs([]);
    setNarratorState(null);
    setPhraseIndex(0);
    setDeployStartTime(new Date().toISOString());
    setHealthCheck(null);
    setFailureInsight(null);
    setRuntimeLogs(null);
    setApp((p) => (p ? { ...p, status: 'deploying' } : p));
    try {
      const token = localStorage.getItem('token');
      const res = await fetch(`${API_BASE}/api/deployments/${id}/retry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (res.ok) {
        if (data.executionId) setActiveExecutionId(data.executionId);
        showToast.success('Retry', data.rebuilding ? 'Rebuilding from source…' : 'Re-deploying existing build…');
        fetchApp();
      } else {
        showToast.error('Retry Failed', data.error || 'Failed to retry');
        setApp((p) => (p ? { ...p, status: 'failed' } : p));
      }
    } catch {
      showToast.error('Retry Failed', 'Network error');
      setApp((p) => (p ? { ...p, status: 'failed' } : p));
    } finally {
      setRetrying(false);
    }
  };

  const handleRestart = async () => {
    const { success, error } = await restartDeployment(id as string);
    if (success) {
      showToast.success('Restarting', 'Container will restart in a few seconds');
    } else {
      showToast.error('Restart Failed', error || 'Failed to restart app');
    }
  };

  const handleRollback = (historyId: string) => {
    setRollbackTargetHistoryId(historyId);
    setIsRollbackModalOpen(true);
  };

  const confirmRollback = async () => {
    if (!rollbackTargetHistoryId) return;
    setLogs([]);
    setNarratorState(null);
    setPhraseIndex(0);
    setDeployStartTime(new Date().toISOString());
    setHealthCheck(null);
    setFailureInsight(null);
    setRuntimeLogs(null);
    setApp((p) => (p ? { ...p, status: 'rolling_back' } : p));
    const { success, executionId: newExecId, error } = await rollbackDeployment(id as string, rollbackTargetHistoryId);
    if (success) {
      if (newExecId) setActiveExecutionId(newExecId);
      showToast.success('Rollback triggered', 'Rolling back to the version you picked');
      fetchApp();
    } else {
      setApp((p) => (p ? { ...p, status: 'deployed' } : p));
      showToast.error('Rollback Failed', error || 'Failed to trigger rollback');
    }
    setIsRollbackModalOpen(false);
  };

  return (
    <div className="flex h-full flex-col duration-500 animate-in fade-in slide-in-from-left-4 fill-mode-both">
      {/* ── Page Header ── */}
      <div className="mb-4 flex flex-shrink-0 items-start justify-between gap-3 sm:mb-6">
        <div className="flex min-w-0 flex-1 items-center gap-3 sm:gap-4">
          <AppAvatar app={app} className="h-14 w-14 shrink-0 sm:h-16 sm:w-16" />
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-2 sm:gap-3">
              <h1 className="truncate text-xl font-bold tracking-tight text-foreground sm:text-2xl">{app.name}</h1>
              {statusConfig[headerStatus] && (
                <StatusDot
                  status={headerStatus}
                  label={statusConfig[headerStatus]?.label}
                  className="mt-1"
                />
              )}
            </div>
            <div className="mt-1.5 flex items-center gap-2 flex-wrap">
              {/* Says what the app *is*, which the user-chosen name does not:
                  "flow" tells you nothing, "n8n" tells you everything. Sits in
                  the same slot a git app's framework chip occupies, and matches
                  the chip on its card in the apps list.

                  No version and no "Marketplace app" label: the version is
                  already on the Overview details row and in the image
                  reference, and the store icon carries the provenance without
                  spending the width to spell it out. */}
              {isMarketplaceApp && (app as any).marketplaceApp && (
                <span className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                  <Icon icon="tabler:building-store" className="h-3 w-3" />
                  {(app as any).marketplaceApp}
                </span>
              )}
              {/* Its own pill, but icon-only. The first version spelled out
                  "Update available" and was the widest thing in an already-busy
                  row; this keeps it a distinct element at roughly a quarter of
                  that width, matching the compact icon buttons at the end of the
                  row rather than the labelled chips before it.

                  Sky, not the primary accent. --primary is hue 160, the same
                  emerald that means "running" everywhere else and that the
                  status dot a few pixels away is already using, so the accent
                  made an informational notice read as a state. Blue sits outside
                  the emerald/amber/red vocabulary entirely, which is what this
                  needs. The Settings tab carries a matching dot, since an icon
                  alone does not say where to act. */}
              {updateStatus?.updateAvailable && (
                <button
                  type="button"
                  onClick={() => setActiveTab('settings')}
                  title="A newer build is available — open Settings to update"
                  aria-label="A newer build is available"
                  className="inline-flex items-center justify-center rounded-md border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 text-sky-400 transition-colors hover:border-sky-500/50 hover:bg-sky-500/15 hover:text-sky-300"
                >
                  <Icon icon="tabler:arrow-up-circle" className="h-3.5 w-3.5" />
                </button>
              )}
              {(() => {
                const icon = getFrameworkStyle(app.framework, app.name, app.gitUrl).icon;
                const label = inferFrameworkLabel(app.framework, app.name, app.gitUrl);
                if (!icon && !label) return null;
                return (
                  <span className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                    <Icon icon={icon ?? 'tabler:stack-2'} className="h-3 w-3" />
                    {label}
                  </span>
                );
              })()}
              {serverName && (
                <span className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                  <Icon icon={(() => {
                    const o = serverOs?.toLowerCase() || '';
                    if (o.includes('ubuntu')) return 'logos:ubuntu';
                    if (o.includes('debian')) return 'logos:debian';
                    if (o.includes('centos')) return 'logos:centos-icon';
                    if (o.includes('fedora')) return 'logos:fedora';
                    if (o.includes('alpine')) return 'simple-icons:alpinelinux';
                    if (o.includes('amazon') || o.includes('amzn')) return 'logos:aws';
                    return 'logos:linux-tux';
                  })()} className="h-3 w-3" />
                  {serverName}
                </span>
              )}
              {/* The app's own admin area, when it lives somewhere other than the
                  root. Separate from the globe rather than replacing it: the
                  globe means "visit your site", which for Ghost is the public
                  blog, and the admin is a genuinely different destination. Only
                  rendered for catalog entries that declare an adminPath, so
                  apps whose root already is the admin - Uptime Kuma, n8n - get
                  no redundant second icon. */}
              {app.domain && adminPath && (appStatus === 'deployed' || (appStatus === 'failed' && history.some((h) => h.isSuccessful))) && (
                <TooltipProvider delayDuration={100}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <a
                        href={`${app.sslEnabled || app.domain?.endsWith('.symplax.app') ? 'https' : 'http'}://${app.domain}${adminPath}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex h-6 w-6 items-center justify-center rounded-md border border-border bg-muted/40 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      >
                        <Icon icon="tabler:settings-2" className="h-3.5 w-3.5" />
                      </a>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" className="max-w-[220px] text-center text-xs">
                      Open the {(app as any).marketplaceApp ?? 'app'} admin at {adminPath}
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              )}
              {app.domain && (
                <TooltipProvider delayDuration={100}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      {appStatus === 'deployed' || (appStatus === 'failed' && history.some((h) => h.isSuccessful)) ? (
                        <a
                          href={`${app.sslEnabled || app.domain?.endsWith('.symplax.app') ? 'https' : 'http'}://${app.domain}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="flex h-6 w-6 items-center justify-center rounded-md border border-emerald-500/30 bg-emerald-500/10 text-emerald-500 hover:bg-emerald-500/20 transition-colors"
                        >
                          <Globe className="h-3.5 w-3.5" />
                        </a>
                      ) : (
                        <span className="flex h-6 w-6 cursor-not-allowed items-center justify-center rounded-md border border-border bg-muted/30 text-muted-foreground/30">
                          <Globe className="h-3.5 w-3.5" />
                        </span>
                      )}
                    </TooltipTrigger>
                    <TooltipContent side="bottom" className="max-w-[200px] text-center text-xs">
                      {appStatus === 'deployed' || (appStatus === 'failed' && history.some((h) => h.isSuccessful))
                        ? app.domain
                        : 'Your domain will be ready once the build completes'}
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              )}
            </div>
          </div>
        </div>
        <Button
          variant="ghost"
          size="icon"
          onClick={fetchApp}
          disabled={refreshing || isBuilding}
          className="mt-0 h-10 w-10 shrink-0 text-muted-foreground hover:text-foreground disabled:opacity-30 sm:mt-1 sm:h-8 sm:w-8"
        >
          <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
        </Button>
      </div>

      {/* ── Tabs + Actions Toolbar ── */}
      <Tabs value={activeTab} onValueChange={setActiveTab} className="flex min-h-0 flex-1 flex-col">
        <div className="mb-4 flex-shrink-0 rounded-2xl border border-border bg-card p-1.5 shadow-sm sm:mb-6">
          <div className="flex flex-col gap-2 xl:flex-row xl:items-center xl:justify-between">
            <div className="w-full xl:w-auto">
            <TabsList className="grid h-auto w-full grid-cols-4 items-center gap-0.5 rounded-xl bg-muted/50 p-1 xl:inline-flex xl:w-max">
              {[
                { value: 'overview', label: 'Overview' },
                { value: 'logs', label: 'Logs' },
                { value: 'history', label: 'History' },
                { value: 'env', label: 'Variables' },
                ...( ((app as any)?.volumes || []).length > 0 ? [{ value: 'backups', label: 'Backups' }] : []),
                { value: 'workers', label: 'Workers' },
                { value: 'cron', label: 'Cron Jobs' },
                // No repository behind a marketplace install or an app deployed
                // from a Docker image, so CI/CD has nothing to configure: no
                // branch to track and no webhook to register.
                ...(isMarketplaceApp || !app?.gitUrl ? [] : [{ value: 'cicd', label: 'CI/CD' }]),
                { value: 'settings', label: 'Settings' },
              ].map((tab) => (
                <TabsTrigger
                  key={tab.value}
                  value={tab.value}
                  className="min-w-0 rounded-lg px-1.5 py-2 text-[11px] font-medium text-muted-foreground transition-all duration-150 hover:text-foreground data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-sm sm:px-3 sm:text-sm xl:px-4 xl:py-1.5"
                >
                  {tab.label}
                  {/* The arrow in the header chip is easy to miss on its own, so
                      this says which tab to open. Same sky as the arrow, and the
                      familiar "something to look at in here" dot. */}
                  {tab.value === 'settings' && updateStatus?.updateAvailable && (
                    <span
                      aria-hidden
                      className="ml-1.5 inline-block h-1.5 w-1.5 rounded-full bg-sky-400 align-middle"
                    />
                  )}
                </TabsTrigger>
              ))}
            </TabsList>
            </div>
            <div className="flex items-center gap-1.5">
              <Tooltip>
                <TooltipTrigger asChild>
                  <span tabIndex={isBuilding ? 0 : -1}>
                    <Button
                      variant="outline"
                      size="icon"
                      onClick={handleDelete}
                      disabled={isBuilding}
                      aria-label="Remove app"
                      className="h-11 w-11 shrink-0 hover:border-destructive/30 hover:bg-destructive/10 hover:text-destructive disabled:opacity-30 sm:h-9 sm:w-9"
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </span>
                </TooltipTrigger>
                <TooltipContent side="top">Remove app</TooltipContent>
              </Tooltip>
              {(() => {
                const serverDown = serverStatus === 'offline' || serverStatus === 'unreachable';
                const isFailed = appStatus === 'failed';
                const label = retrying ? 'Retrying' : isFailed ? 'Retry' : 'Redeploy';
                const tooltipMsg = serverStatus === 'offline'
                  ? `${serverName || 'Your server'} is offline. Connect it to enable this.`
                  : serverStatus === 'unreachable'
                  ? `${serverName || 'Your server'} is not responding. Try again in a moment.`
                  : label;
                return (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span tabIndex={serverDown ? 0 : -1}>
                        <Button
                          size="icon"
                          onClick={isFailed ? handleRetry : handleRedeploy}
                          disabled={loading || isBuilding || retrying || serverDown}
                          aria-label={label}
                          className="h-11 w-11 shrink-0 bg-foreground text-background hover:bg-foreground/90 disabled:opacity-40 sm:h-9 sm:w-9"
                        >
                          <RefreshCw className={`h-4 w-4 ${retrying ? 'animate-spin' : ''}`} />
                        </Button>
                      </span>
                    </TooltipTrigger>
                    <TooltipContent side="top" className="max-w-[260px] text-center">{tooltipMsg}</TooltipContent>
                  </Tooltip>
                );
              })()}
            </div>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto pb-6 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <TabsContent value="overview" className="mt-0 space-y-4">

            {/* ── Previous version still live banner ── */}
            {appStatus === 'failed' && app.domain && history.some(h => h.isSuccessful) && (
              <div className="flex items-start gap-3 rounded-2xl border border-amber-500/20 bg-amber-500/5 px-4 py-3">

                <div>
                  <p className="text-xs font-medium text-amber-600 dark:text-amber-400">
                    Your previous version is still live
                  </p>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    The deployment failed but your app kept running. Visitors on{' '}
                    <span className="font-mono">{app.domain}</span> were not affected.
                  </p>
                </div>
              </div>
            )}

            {/* ── Metrics + Status ── */}
            {(() => {
              const possibleNames = [
                `symplax_app_${id}`,
                `symplax_${id}`,
                app?.adoptionData?.name,
                (app as any)?.originalContainerName,
                app?.name,
              ].filter(Boolean) as string[];
              const containerStat = serverMetric?.dockerStats?.find(
                (s) => possibleNames.includes(s.name) || possibleNames.includes(s.id)
              );
              const cpuVal = containerStat ? parseFloat(containerStat.cpu) : 0;
              const memVal = containerStat ? parseFloat(containerStat.memPerc) : 0;
              const memUsed = containerStat?.mem?.split('/')?.[0]?.trim() ?? null;
              const memTotal = containerStat?.mem?.split('/')?.[1]?.trim() ?? null;
              const hasData = !!containerStat;
              const isRunning = !!containerStat;

              // Parse netIO: "1.2kB / 456B" → { inStr, outStr, pct }
              const parseBytes = (s: string) => {
                const n = parseFloat(s);
                if (s.includes('GB')) return n * 1e9;
                if (s.includes('MB')) return n * 1e6;
                if (s.includes('kB') || s.includes('KB')) return n * 1e3;
                return n;
              };
              const formatBytes = (b: number) => {
                if (b >= 1e9) return `${(b / 1e9).toFixed(1)}GB`;
                if (b >= 1e6) return `${(b / 1e6).toFixed(1)}MB`;
                if (b >= 1e3) return `${(b / 1e3).toFixed(1)}kB`;
                return `${b.toFixed(0)}B`;
              };
              const netRaw = containerStat?.netIO ?? '0B / 0B';
              const [netInStr, netOutStr] = netRaw.split('/').map((s: string) => s.trim());
              const netIn = parseBytes(netInStr || '0B');
              const netOut = parseBytes(netOutStr || '0B');
              const netTotal = netIn + netOut;
              const netSub = netTotal > 0 ? `↓ ${formatBytes(netIn)} / ↑ ${formatBytes(netOut)}` : null;

              const getStroke = (pct: number) => pct < 50 ? '#22c55e' : pct < 75 ? '#f59e0b' : '#ef4444';
              const r = 45;
              const circ = 2 * Math.PI * r;

              /**
               * Network is a volume, not a ratio, so it gets its own readout.
               *
               * It used to render through CircleGauge as `out / (in + out)`,
               * which is the outbound *share* of traffic and not utilisation of
               * anything. Three consequences: it did not move with load (10GB
               * and 1GB both read 50% on an even split), an idle app that had
               * sent one packet and received none read 100%, and it inherited
               * CPU's red-above-75% colouring - so an ordinary web app, which
               * naturally sends more than it receives, sat permanently in the
               * red for no reason.
               *
               * There is no ceiling to be a percentage of here. The tier's
               * monthly traffic allowance would be a real one, but nothing
               * tracks usage against it yet, so the honest thing is the volume
               * itself.
               *
               * Note the volume is docker stats' NET I/O, which counts from when
               * the container started and therefore resets on every redeploy or
               * restart. That is labelled in the UI rather than left implied.
               */
              const ThroughputStat = ({ label, total, sub }: { label: string; total: number; sub?: string | null }) => (
                <div className="flex min-w-0 flex-col items-center gap-2 text-center md:flex-row md:gap-5 md:text-left">
                  <div className="relative flex h-[72px] w-[72px] flex-shrink-0 items-center justify-center sm:h-20 sm:w-20 md:h-24 md:w-24">
                    <div className="flex h-full w-full items-center justify-center rounded-full border-[5px] border-muted/40">
                      <div className="flex flex-col items-center">
                        <span className="text-sm font-bold text-foreground sm:text-base md:text-lg">
                          {hasData ? formatBytes(total) : '—'}
                        </span>
                        <span className="text-[9px] uppercase tracking-wider text-muted-foreground">
                          {label}
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="min-w-0 space-y-1">
                    <div className="hidden text-[10px] uppercase tracking-wide text-muted-foreground md:block">{label}</div>
                    <div className="text-sm font-semibold text-foreground sm:text-base md:text-lg">
                      {hasData ? formatBytes(total) : '—'}
                    </div>
                    {sub && <p className="hidden font-mono text-[10px] text-muted-foreground/40 sm:block">{sub}</p>}
                    {/* docker stats' NET I/O is cumulative for the life of the
                        container, so this resets whenever the app is redeployed
                        or restarted. Said plainly, because the bare figure could
                        just as easily be read as a rate or as monthly usage. */}
                    {hasData && (
                      <p className="hidden text-[10px] text-muted-foreground/40 md:block">since last start</p>
                    )}
                  </div>
                </div>
              );

              const CircleGauge = ({ label, pct, sub }: { label: string; pct: number; sub?: string | null }) => {
                const stroke = hasData ? getStroke(pct) : '#94a3b8';
                const offset = circ - (Math.min(pct, 100) / 100) * circ;
                return (
                  <div className="flex min-w-0 flex-col items-center gap-2 text-center md:flex-row md:gap-5 md:text-left">
                    <div className="relative h-[72px] w-[72px] flex-shrink-0 sm:h-20 sm:w-20 md:h-24 md:w-24">
                      <svg className="h-full w-full -rotate-90" viewBox="0 0 100 100">
                        <circle cx="50" cy="50" r={r} fill="none" stroke="currentColor" strokeWidth="5" className="text-muted/40" />
                        <circle cx="50" cy="50" r={r} fill="none" stroke={stroke} strokeWidth="5" strokeLinecap="round" strokeDasharray={circ} strokeDashoffset={offset} className="transition-all duration-700" />
                      </svg>
                      <div className="absolute inset-0 flex flex-col items-center justify-center">
                        <span className="text-lg font-bold text-foreground sm:text-xl">{hasData ? `${pct.toFixed(0)}%` : '—'}</span>
                        <span className="text-[9px] uppercase tracking-wider text-muted-foreground">{label}</span>
                      </div>
                    </div>
                    <div className="min-w-0 space-y-1">
                      <div className="hidden text-[10px] uppercase tracking-wide text-muted-foreground md:block">{label}</div>
                      <div className="text-sm font-semibold text-foreground sm:text-base md:text-lg">{hasData ? `${pct.toFixed(1)}%` : '—'}</div>
                      <div className="mx-auto h-1.5 w-14 overflow-hidden rounded-full bg-muted/40 sm:w-20 md:mx-0 md:w-28">
                        <div className="h-full rounded-full transition-all duration-700" style={{ width: `${Math.min(pct, 100)}%`, backgroundColor: hasData ? stroke : undefined }} />
                      </div>
                      {sub && <p className="hidden font-mono text-[10px] text-muted-foreground/40 sm:block">{sub}</p>}
                    </div>
                  </div>
                );
              };

              return (
                <div className="flex flex-col gap-4 md:flex-row">
                  {/* Left sidebar - mirrors DB overview */}
                  <div className="flex w-full flex-col gap-3 md:w-[280px] flex-shrink-0">
                    {/* Top stat cards */}
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="rounded-2xl border border-border bg-card px-4 py-3.5 shadow-sm">
                        <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground/60">Status</p>
                        <div className="mt-1.5 flex items-center gap-1.5">
                          <p className="text-base font-bold text-foreground capitalize truncate">
                            {isRunning ? 'Running' : isBuilding ? 'Building' : appStatus || '—'}
                          </p>
                        </div>
                      </div>
                      <div className="rounded-2xl border border-border bg-card px-4 py-3.5 shadow-sm">
                        <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground/60">Deploys</p>
                        <p className="mt-1.5 text-2xl font-bold text-foreground">{deployStats.total}</p>
                      </div>
                    </div>

                    {/* Circular gauges */}
                    <div className={`relative grid flex-1 grid-cols-3 gap-2 overflow-hidden rounded-2xl border border-border bg-card p-4 shadow-sm sm:gap-4 sm:p-5 md:flex md:flex-col md:justify-center md:gap-5 md:p-6 ${!hasData ? 'opacity-60' : ''}`}>
                      {!hasData && (
                        <div className="absolute inset-0 z-10 flex items-center justify-center">
                          <div className="rounded-full bg-muted/80 px-4 py-1.5 text-[10px] font-bold uppercase tracking-widest text-muted-foreground border border-border">
                            {isBuilding ? 'Deploying…' : 'Waiting for data'}
                          </div>
                        </div>
                      )}
                      <CircleGauge label="CPU" pct={cpuVal} />
                      <CircleGauge label="Memory" pct={memVal} sub={memUsed && memTotal ? `${memUsed} / ${memTotal}` : null} />
                      <ThroughputStat label="Network" total={netTotal} sub={netSub} />
                    </div>
                  </div>

                  {/* Right content */}
                  <div className="flex flex-1 flex-col gap-3">
                    {/* Deploy stats row */}
                    <div className="grid grid-cols-3 gap-2 sm:gap-3">
                      {[
                        { label: 'Success Rate', value: `${deployStats.successRate}%` },
                        { label: 'Avg Duration', value: deployStats.avgDuration > 0 ? deployStats.formatDuration(deployStats.avgDuration) : '—' },
                        { label: 'Rollbacks', value: String(deployStats.rollbacks) },
                      ].map(({ label, value }) => (
                        <div key={label} className="min-w-0 rounded-2xl border border-border bg-card px-3 py-3.5 shadow-sm sm:px-4">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground/60">{label}</p>
                          <p className="mt-1.5 break-words text-base font-bold text-foreground sm:text-xl">{value}</p>
                        </div>
                      ))}
                    </div>

                    {/* Source card */}
                    <div className="rounded-2xl border border-border bg-card p-5 shadow-sm">
                      <div className="mb-4 flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          {/* A git-merge glyph over a panel describing an app
                              with no repository is just wrong. */}
                          <Icon
                            icon={isMarketplaceApp ? 'tabler:building-store' : 'tabler:git-merge'}
                            className="h-3.5 w-3.5 text-muted-foreground/50"
                          />
                          <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Source</span>
                        </div>
                        {app.gitUrl && (
                          <a href={app.gitUrl} target="_blank" rel="noopener noreferrer" className="text-muted-foreground/40 transition-colors hover:text-foreground">
                            <ExternalLink className="h-3.5 w-3.5" />
                          </a>
                        )}
                      </div>
                      <div className="divide-y divide-border/50">
                        {[
                          // A marketplace install has no repository and no
                          // branch, so those rows would read "-" and "main"
                          // regardless. Replaced with where it actually came
                          // from.
                          ...(isMarketplaceApp
                            ? [{ label: 'Installed from', value: `Marketplace · ${(app as any).marketplaceApp ?? 'app'}${(app as any).marketplaceVersion ? ` v${(app as any).marketplaceVersion}` : ''}`, mono: false }]
                            : !app.gitUrl && (app as any).lastImageUri
                              ? [{ label: 'Image', value: String((app as any).lastImageUri).replace(/^docker\.io\//, '').replace(/^library\//, ''), mono: true }]
                              : [
                                  { label: 'Repository', value: app.gitUrl?.replace(/^https?:\/\/(github\.com\/)?/, '') ?? '—', mono: true },
                                  { label: 'Branch', value: app.branch || 'main', mono: true },
                                ]),
                          // A background app listens on nothing.
                          ...((app as any).background ? [] : [{ label: 'Port', value: String(app.port || 3000), mono: true }]),
                          // Only for an app that had one provisioned for it. The
                          // link is what makes this useful rather than trivia:
                          // its records live there, and that is where its backups
                          // are taken.
                          // One row per database. A compose import commonly wires
                          // two (an app with Postgres and Redis), and showing
                          // only the primary made the others look like they did
                          // not belong to this app.
                          ...(allLinkedDbs.length > 0
                            ? allLinkedDbs.map((db, i) => ({
                                label: i === 0 ? (allLinkedDbs.length === 1 ? 'Database' : 'Databases') : '',
                                value: `${db.name} · ${db.engine.toLowerCase()}`,
                                mono: false,
                                href: `/dashboard/databases/${db.id}`,
                              }))
                            : linkedDatabase
                              ? [{
                                  label: 'Database',
                                  value: `${linkedDatabase.name} · ${linkedDatabase.engine} ${linkedDatabase.version}`,
                                  mono: false,
                                  href: `/dashboard/databases/${linkedDatabase.id}`,
                                }]
                              : []),
                          // Root Path is where in a repository the app lives, so
                          // it means nothing for an image and would read "/"
                          // forever. Already hidden in Settings for the same
                          // reason; this panel was missed.
                          ...(isMarketplaceApp
                            ? []
                            : [{ label: 'Root Path', value: app.rootPath || '/', mono: true }]),
                          ...(app.framework ? [{ label: 'Framework', value: app.framework, mono: false }] : []),
                          ...(app.healthCheckPath ? [{ label: 'Health Check', value: `${app.healthCheckPath}${app.healthCheckStatus ? ` · HTTP ${app.healthCheckStatus}` : ''}`, mono: true, status: healthCheck?.passed === false ? 'error' : appStatus === 'deployed' ? 'ok' : 'idle' as 'ok' | 'error' | 'idle' }] : []),
                          ...((app as any).releaseCommand ? [{ label: 'Release Cmd', value: (app as any).releaseCommand, mono: true }] : []),
                        ].map(({ label, value, mono, status, href }: any) => (
                          <div key={label} className="flex items-center justify-between py-2.5 first:pt-0 last:pb-0">
                            <span className="text-[11px] text-muted-foreground/60 shrink-0">{label}</span>
                            <div className="flex items-center gap-1.5 min-w-0 ml-4">
                              {status && (
                                <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${status === 'ok' ? 'bg-emerald-500' : status === 'error' ? 'bg-destructive' : 'bg-muted-foreground/30'}`} />
                              )}
                              {href ? (
                                <Link
                                  href={href}
                                  className={`truncate text-xs font-medium text-right text-foreground underline decoration-dotted underline-offset-2 transition-colors hover:text-primary ${mono ? 'font-mono' : ''}`}
                                >
                                  {value}
                                </Link>
                              ) : (
                                <span className={`truncate text-xs font-medium text-foreground text-right ${mono ? 'font-mono' : ''}`}>{value}</span>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Domain + Last Deploy row */}
                    <div className="grid grid-cols-2 gap-3">
                      {/* Domain */}
                      {app.domain ? (
                        <div className="rounded-2xl border border-border bg-card p-4 shadow-sm">
                          <div className="mb-3 flex items-center justify-between">
                            <div className="flex items-center gap-2">
                              <Globe className={`h-3.5 w-3.5 ${appStatus === 'failed' && history.some((h) => h.isSuccessful) ? 'text-emerald-500' : 'text-muted-foreground/50'}`} />
                              <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Domain</span>
                            </div>
                            <a href={`${app.sslEnabled || app.domain?.endsWith('.symplax.app') ? 'https' : 'http'}://${app.domain}`} target="_blank" rel="noopener noreferrer" className="text-muted-foreground/40 hover:text-foreground transition-colors">
                              <ExternalLink className="h-3.5 w-3.5" />
                            </a>
                          </div>
                          <div className="divide-y divide-border/50">
                            <div className="flex items-center justify-between py-2 first:pt-0">
                              <span className="text-[11px] text-muted-foreground/60">URL</span>
                              <span className="font-mono text-xs font-medium text-foreground truncate ml-4 max-w-[120px]">{app.domain}</span>
                            </div>
                            <div className="flex items-center justify-between py-2 last:pb-0">
                              <span className="text-[11px] text-muted-foreground/60">SSL</span>
                              {app.sslEnabled || app.domain?.endsWith('.symplax.app') ? (
                                <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-500">
                                  <Lock className="h-3 w-3" /> Active
                                </span>
                              ) : (
                                <Button size="sm" variant="outline" className="h-5 px-2 text-[10px]" onClick={handleEnableSsl} disabled={isEnablingSsl || isBuilding}>
                                  Enable
                                </Button>
                              )}
                            </div>
                            {app.sslExpiresAt && (
                              <div className="flex items-center justify-between py-2 last:pb-0">
                                <span className="text-[11px] text-muted-foreground/60">Expires</span>
                                <span className="text-[10px] text-muted-foreground/50">{new Date(app.sslExpiresAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}</span>
                              </div>
                            )}
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-border bg-card p-4 text-center">
                          <Globe className="mb-2 h-5 w-5 text-muted-foreground/20" />
                          {app.background ? (
                            <>
                              <p className="text-[11px] font-medium text-foreground">Runs in the background</p>
                              <p className="mt-1 text-[11px] text-muted-foreground/60">No website. Symplax checks that it keeps running.</p>
                            </>
                          ) : (
                            <p className="text-[11px] text-muted-foreground/50">No domain. Add one in Settings.</p>
                          )}
                        </div>
                      )}

                      {/* Last Deploy */}
                      {history.length > 0 ? (
                        <div className="rounded-2xl border border-border bg-card p-4 shadow-sm">
                          <div className="mb-3 flex items-center gap-2">
                            <Icon icon="tabler:history" className="h-3.5 w-3.5 text-muted-foreground/50" />
                            <span className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Last Deploy</span>
                          </div>
                          {(() => {
                            const entry = history[0];
                            return (
                              <div className="space-y-2.5">
                                <div className="flex flex-col items-start gap-2 sm:flex-row sm:items-center sm:justify-between">
                                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                                    <span className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] font-semibold capitalize ${entry.isSuccessful ? 'bg-emerald-500/10 text-emerald-500' : 'bg-destructive/10 text-destructive'}`}>
                                      {entry.type}
                                    </span>
                                    {entry.commitSha && (
                                      <span className="font-mono text-[10px] text-muted-foreground/50 bg-muted/40 px-1.5 py-0.5 rounded">
                                        {entry.commitSha.slice(0, 7)}
                                      </span>
                                    )}
                                  </div>
                                  <span className="shrink-0 text-[10px] text-muted-foreground/40">
                                    {new Date(entry.createdAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                                  </span>
                                </div>
                                {entry.commitMessage && (
                                  <p className="text-[11px] text-muted-foreground/70 leading-relaxed line-clamp-2">{entry.commitMessage}</p>
                                )}
                                {entry.duration && (
                                  <p className="text-[10px] text-muted-foreground/40">Took {deployStats.formatDuration(entry.duration)}</p>
                                )}
                                {history.length > 1 && (
                                  <button onClick={() => setActiveTab('history')} className="text-[10px] font-medium text-muted-foreground/50 hover:text-muted-foreground transition-colors">
                                    View all {history.length} deploys →
                                  </button>
                                )}
                              </div>
                            );
                          })()}
                        </div>
                      ) : (
                        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-border bg-card p-4 text-center">
                          <Icon icon="tabler:history" className="mb-2 h-5 w-5 text-muted-foreground/20" />
                          <p className="text-[11px] text-muted-foreground/50">No deploys yet</p>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })()}

          </TabsContent>

          <TabsContent value="logs" className="mt-0">
            <LogsTabContent
              app={app}
              isBuilding={isBuilding}
              logs={logs}
              deployStartTime={deployStartTime}
              narratorState={narratorState}
              isEnablingSsl={isEnablingSsl}
              healthCheck={healthCheck}
              failureInsight={failureInsight}
              runtimeLogs={runtimeLogs}
              deploymentId={id as string}
              onPlanLimit={openLimit}
              autoLive={restartLive}
              restartSignal={restartSignal}
            />
          </TabsContent>

          <TabsContent value="history" className="mt-0 outline-none">
            <div className="relative pb-8">
              <div className="space-y-6">
                <AnimatePresence mode="wait">
                  <motion.div
                    key={currentPage}
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.25 }}
                    className="relative space-y-6"
                  >
                    {/* Timeline track - scoped only to history items */}
                    <div className="absolute bottom-0 left-5 top-0 w-px border-l border-dashed border-border" />
                    {paginatedHistory.length === 0 ? (
                      <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-border bg-card py-16 text-center">
                        <Icon
                          icon="tabler:history-off"
                          className="mb-3 h-10 w-10 text-muted-foreground/20"
                        />
                        <p className="text-sm font-medium text-muted-foreground">
                          No deployments yet
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground/60">
                          Your build history will appear here.
                        </p>
                      </div>
                    ) : (
                      paginatedHistory.map((entry, index) => {
                        const isCurrent =
                          index === 0 && currentPage === 1 && appStatus === 'deployed';
                        const isRollback = entry.type === 'rollback';
                        const canRollback = !isCurrent && entry.isSuccessful && !isBuilding;
                        const rawTag = entry.imageUri ? (entry.imageUri.split('/').pop() || entry.imageUri) : 'unknown';
                        const buildHash = rawTag.includes(':') ? rawTag.split(':')[1] : rawTag;

                        const durationLabel = entry.duration
                          ? entry.duration < 60
                            ? `${entry.duration}s`
                            : `${Math.floor(entry.duration / 60)}m ${entry.duration % 60}s`
                          : null;

                        return (
                          <motion.div
                            key={entry.id}
                            initial={{ opacity: 0, x: -8 }}
                            whileInView={{ opacity: 1, x: 0 }}
                            viewport={{ once: true }}
                            transition={{ delay: index * 0.04 }}
                            className="group relative flex gap-6"
                          >
                            {/* Node */}
                            <div className="relative z-10 flex flex-col items-center">
                              <div
                                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full border-2 border-background transition-colors ${
                                  isCurrent
                                    ? 'bg-emerald-500'
                                    : entry.isSuccessful
                                      ? 'bg-muted'
                                      : 'bg-destructive'
                                }`}
                              >
                                {isCurrent ? (
                                  <Icon icon="tabler:check" className="h-4 w-4 text-white" />
                                ) : isRollback ? (
                                  <Icon
                                    icon="tabler:history"
                                    className="h-4 w-4 text-muted-foreground"
                                  />
                                ) : entry.isSuccessful ? (
                                  <Icon
                                    icon="tabler:check"
                                    className="h-4 w-4 text-muted-foreground"
                                  />
                                ) : (
                                  <Icon icon="tabler:x" className="h-4 w-4 text-white" />
                                )}
                              </div>
                            </div>

                            {/* Card */}
                            {(() => {
                              const isRollingBackThis =
                                isBuilding && rollbackTargetHistoryId === entry.id;
                              return (
                                <div
                                  className={`relative flex-1 overflow-hidden rounded-2xl border transition-all ${
                                    isCurrent
                                      ? 'border-emerald-500/20 bg-emerald-500/[0.03]'
                                      : isRollingBackThis
                                        ? 'border-amber-500/30 bg-card'
                                        : 'border-border bg-card'
                                  }`}
                                >
                                  {isRollingBackThis && (
                                    <div className="absolute left-0 right-0 top-0 h-[2px] overflow-hidden">
                                      <div className="animate-shimmer absolute inset-y-0 left-0 w-1/2 bg-gradient-to-r from-transparent via-amber-400/60 to-transparent" />
                                    </div>
                                  )}
                                  <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center">
                                    {/* Left: type + hash + time */}
                                    <div className="flex min-w-[100px] flex-col gap-0.5">
                                      <span
                                        className={`text-[10px] font-semibold uppercase tracking-wider ${
                                          isCurrent
                                            ? 'text-emerald-500'
                                            : entry.isSuccessful
                                              ? 'text-muted-foreground'
                                              : 'text-destructive'
                                        }`}
                                      >
                                        {isCurrent
                                          ? 'Live'
                                          : isRollback
                                            ? 'Rollback'
                                            : entry.isSuccessful
                                              ? 'Deploy'
                                              : 'Failed'}
                                      </span>
                                      <span className="font-mono text-xs font-medium text-foreground">
                                        {buildHash.slice(0, 7)}
                                      </span>
                                      <span className="text-[10px] tabular-nums text-muted-foreground/50">
                                        {new Date(entry.createdAt).toLocaleString(undefined, {
                                          month: 'short',
                                          day: 'numeric',
                                          hour: 'numeric',
                                          minute: '2-digit',
                                        })}
                                      </span>
                                    </div>

                                    {/* Middle: what was deployed + meta */}
                                    <div className="min-w-0 flex-1">
                                      {/* No commit message for an image-based
                                          install, so the image itself is what
                                          identifies this deploy - otherwise the
                                          row's headline is a bare dash. */}
                                      <p className="truncate text-sm font-medium text-foreground">
                                        {entry.commitMessage ||
                                          (isPrebuiltImageApp && entry.imageUri
                                            ? entry.imageUri.replace(/^docker\.io\//, '').replace(/^library\//, '')
                                            : '—')}
                                      </p>
                                      <div className="mt-2 flex flex-wrap items-center gap-3">
                                        {/* A branch chip on an app with no
                                            repository is meaningless; `branch`
                                            just carries its 'main' default. */}
                                        {!isPrebuiltImageApp && entry.branch && (
                                          <div className="flex items-center gap-1 text-[11px] text-muted-foreground/60">
                                            <Icon icon="tabler:git-branch" className="h-3 w-3" />
                                            {entry.branch}
                                          </div>
                                        )}
                                        {durationLabel && (
                                          <div className="flex items-center gap-1 text-[11px] text-muted-foreground/60">
                                            <Icon icon="tabler:clock" className="h-3 w-3" />
                                            {durationLabel}
                                          </div>
                                        )}
                                        {entry.triggeredBy &&
                                          (() => {
                                            const triggeredBy = entry.triggeredBy ?? '';
                                            const isAuto =
                                              triggeredBy.startsWith('github-push:');
                                            const username = isAuto
                                              ? triggeredBy.replace('github-push:', '')
                                              : triggeredBy;
                                            return (
                                              <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground/60">
                                                <Icon icon="tabler:user" className="h-3 w-3" />
                                                {isAuto ? `Pushed by ${username}` : username}
                                              </div>
                                            );
                                          })()}
                                      </div>
                                    </div>

                                    {/* Right: action */}
                                    <div className="flex shrink-0 items-center justify-end sm:border-l sm:border-border sm:pl-4">
                                      {isCurrent ? (
                                        <span className="inline-flex items-center rounded-full border border-emerald-500/25 bg-emerald-500/10 px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-emerald-500">
                                          Live
                                        </span>
                                      ) : canRollback ? (
                                        (() => {
                                          const serverDown = serverStatus === 'offline' || serverStatus === 'unreachable';
                                          const btn = (
                                            <Button
                                              variant="outline"
                                              size="sm"
                                              className="h-8 px-4 text-xs disabled:opacity-40"
                                              onClick={() => handleRollback(entry.id)}
                                              disabled={serverDown}
                                            >
                                              Rollback
                                            </Button>
                                          );
                                          if (!serverDown) return btn;
                                          return (
                                            <TooltipProvider>
                                              <Tooltip>
                                                <TooltipTrigger asChild><span>{btn}</span></TooltipTrigger>
                                                <TooltipContent side="top" className="max-w-[220px] text-center text-xs">
                                                  {serverStatus === 'offline'
                                                    ? `${serverName || 'Your server'} is offline — connect your server to enable this`
                                                    : `${serverName || 'Your server'} is not responding — try again in a moment`}
                                                </TooltipContent>
                                              </Tooltip>
                                            </TooltipProvider>
                                          );
                                        })()
                                      ) : !entry.isSuccessful ? (
                                        <Button
                                          variant="outline"
                                          size="sm"
                                          className="h-8 px-4 text-xs"
                                          onClick={() => handleRetry()}
                                        >
                                          Retry
                                        </Button>
                                      ) : null}
                                    </div>
                                  </div>
                                </div>
                              );
                            })()}
                          </motion.div>
                        );
                      })
                    )}
                  </motion.div>
                </AnimatePresence>
              </div>

              {/* Pagination */}
              {totalPages > 1 && (
                <div className="mt-8 flex items-center justify-between rounded-2xl border border-border bg-card px-4 py-3">
                  <span className="text-xs text-muted-foreground">
                    Page {currentPage} of {totalPages}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      disabled={currentPage === 1}
                      onClick={() => setCurrentPage((prev) => prev - 1)}
                      className="flex h-7 w-7 items-center justify-center rounded-lg border border-border transition-colors hover:bg-muted disabled:opacity-30"
                    >
                      <Icon icon="tabler:chevron-left" className="h-3.5 w-3.5" />
                    </button>
                    <span className="min-w-[80px] text-center text-xs text-muted-foreground">
                      Page {currentPage} of {totalPages}
                    </span>
                    <button
                      disabled={currentPage === totalPages}
                      onClick={() => setCurrentPage((prev) => prev + 1)}
                      className="flex h-7 w-7 items-center justify-center rounded-lg border border-border transition-colors hover:bg-muted disabled:opacity-30"
                    >
                      <Icon icon="tabler:chevron-right" className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          </TabsContent>

          <TabsContent value="env" className="mt-0">
            <EnvVarsTab deploymentId={id as string} serverId={app.serverId} isBuilding={isBuilding} onRedeploy={handleRedeploy} protectedKeys={protectedEnvKeys}
              buildTimeKeys={((app as any)?.buildTimeKeys as string[] | undefined) ?? []} />
          </TabsContent>

          <TabsContent value="backups" className="mt-0">
            <div className="min-h-[400px]">
              <BackupsList
                deploymentId={id as string}
                serverName={serverName}
                serverOs={serverOs}
                framework={app.framework}
                appName={app.name}
                gitUrl={app.gitUrl}
                managedDatabaseEngine={managedDatabaseEngine}
                marketplaceApp={isMarketplaceApp ? (app as any).marketplaceApp : null}
                linkedDatabase={linkedDatabase}
              />
            </div>
          </TabsContent>

          <TabsContent value="settings" className="mt-0">
            <div className="min-h-[400px]">
              {app && (
                <AppSettingsTab
                  deploymentId={id as string}
                  app={app}
                  updateStatus={updateStatus}
                  isBuilding={isBuilding}
                  requiresMail={requiresMail}
                  hasApiKeys={hasApiKeys}
                  // Refetch after an update starts, so the badge clears and the
                  // deploy state the header reads picks up immediately.
                  onSaved={() => { fetchApp(); }}
                  onUpdateStarted={() => setActiveTab('logs')}
                />
              )}
            </div>
          </TabsContent>

          <TabsContent value="workers" className="mt-0">
            <div className="min-h-[400px]">
              <WorkersTab deploymentId={id as string} />
            </div>
          </TabsContent>

          <TabsContent value="cron" className="mt-0">
            <div className="min-h-[400px]">
              <CronJobsTab deploymentId={id as string} />
            </div>
          </TabsContent>

          <TabsContent value="cicd" className="mt-0">
            <div className="min-h-[400px]">
              {app?.gitUrl && (
                <AppCICD
                  deploymentId={id as string}
                  branch={app.branch}
                  gitUrl={app.gitUrl}
                  autoDeploy={(app as any).autoDeploy ?? false}
                  webhookId={(app as any).webhookId ?? null}
                  webhookProblem={(app as any).webhookProblem ?? null}
                  rootPath={app.rootPath ?? null}
                  watchPaths={(app as any).watchPaths ?? null}
                  ignoredPaths={(app as any).ignoredPaths ?? null}
                  slackWebhook={(app as any).slackWebhook ?? null}
                  discordWebhook={(app as any).discordWebhook ?? null}
                  concurrentBuilds={(app as any).concurrentBuilds ?? 'queue'}
                  deployOnPr={(app as any).deployOnPr ?? false}
                  deployHookSecret={(app as any).deployHookSecret ?? null}
                  canManageHook={(app as any).viewerCanSeeSecrets ?? true}
                  lastTriggerSource={(app as any).lastTriggerSource ?? null}
                  onUpdate={(patch) => setApp((prev: any) => (prev ? { ...prev, ...patch } : prev))}
                  onPlanLimit={openLimit}
                />
              )}
            </div>
          </TabsContent>
        </div>
      </Tabs>


      <ConfirmModal
        open={isDeleteModalOpen}
        onOpenChange={(open) => {
          if (!isDeleting) setIsDeleteModalOpen(open);
        }}
        variant="danger"
        title="Permanently Delete Application?"
        description={
          <>
            This will stop the container on the VPS and permanently remove it from your
            dashboard. This cannot be undone.
          </>
        }
        requireTyped={app.name}
        confirmText={isDeleting ? 'Removing...' : 'Permanently Delete App'}
        loading={isDeleting}
        onConfirm={confirmDelete}
      >
        {linkedDbs === null ? (
          <p className="rounded-lg border border-amber-500/30 bg-amber-500/[0.07] p-3 text-[11px] leading-relaxed text-amber-800 dark:text-amber-200">
            Could not check whether this app has managed databases. Any it has will keep running
            and stay on your Databases page.
          </p>
        ) : linkedDbs.length > 0 && (
          <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-muted/30 p-3 text-left">
            <input
              type="checkbox"
              checked={alsoDeleteDbs}
              onChange={(e) => setAlsoDeleteDbs(e.target.checked)}
              className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded-[3px] accent-red-500 outline-none focus-visible:ring-2 focus-visible:ring-destructive/50"
            />
            <span className="text-[11px] leading-relaxed text-muted-foreground">
              Also delete {linkedDbs.length === 1 ? 'its database' : `its ${linkedDbs.length} databases`}
              {', '}
              <span className="font-mono text-foreground">
                {/* Deletion matches on id, never on name, so a repeated name is
                    safe. It is not clear, though: "db, db" leaves a person
                    unable to tell which two things they just agreed to erase.
                    The engine is added only where it disambiguates. */}
                {linkedDbs.map((db, _i, all) =>
                  all.filter((o) => o.name === db.name).length > 1
                    ? `${db.name} (${db.engine.toLowerCase()})`
                    : db.name
                ).join(', ')}
              </span>
              {linkedDbs.length === 1
                ? '. The data is erased permanently, and left unchecked it keeps running on your Databases page.'
                : '. The data is erased permanently, and left unchecked they keep running on your Databases page.'}
            </span>
          </label>
        )}
      </ConfirmModal>

      <ConfirmModal
        open={isRollbackModalOpen}
        onOpenChange={setIsRollbackModalOpen}
        variant="warning"
        title="Execute Rollback?"
        description="Are you sure you want to rollback to this version? The app will be atomically swapped without downtime."
        confirmText="Confirm Rollback"
        onConfirm={confirmRollback}
      />
      <UpgradeModal data={limitData} onClose={clearLimit} />
    </div>
  );
}
