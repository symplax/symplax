'use client';

import { useState } from 'react';
import { marketplaceStyleFor } from '@/lib/marketplace-apps';
import { Icon } from '@iconify/react';
import { Loader2, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { apiCall } from '@/lib/api';
import VolumesManager from '@/components/apps/VolumesManager';
import { showToast } from '@/lib/toast-utils';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { AppMailSettings } from '@/components/apps/AppMailSettings';
import { AppApiKeys } from '@/components/apps/AppApiKeys';
import { DomainsCard } from '@/components/apps/DomainsCard';

function suggestReleaseCommand(framework: string | null | undefined): string | null {
  switch (framework?.toLowerCase()) {
    case 'laravel': return 'php artisan migrate --force';
    case 'python':  return 'python manage.py migrate';
    case 'nodejs':  return 'npx prisma migrate deploy';
    default:        return null;
  }
}

export interface UpdateStatus {
  updateAvailable: boolean;
  reason?: string;
  currentDigest?: string | null;
  latestDigest?: string | null;
  lastPushed?: string | null;
}

interface AppSettingsTabProps {
  deploymentId: string;
  app: any;
  onSaved: () => void;
  updateStatus?: UpdateStatus | null;
  /** True while a deploy is in flight, so the update button stays disabled. */
  isBuilding?: boolean;
  /** This app's catalog entry declares that it sends email. */
  requiresMail?: boolean;
  /** This app mints its own API keys, so they can be read and shown. */
  hasApiKeys?: boolean;
  /** Called once the update is accepted, so the page can jump to the logs. */
  onUpdateStarted?: () => void;
}

/** "6 days ago" from an ISO timestamp, for the published date on a new build. */
function relativeDate(iso?: string | null): string | null {
  if (!iso) return null;
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return null;
  const days = Math.floor((Date.now() - then) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 30) return `${days} days ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} month${months === 1 ? '' : 's'} ago`;
  const years = Math.floor(months / 12);
  return `${years} year${years === 1 ? '' : 's'} ago`;
}

export function AppSettingsTab({ deploymentId, app, onSaved, updateStatus, isBuilding, requiresMail, hasApiKeys, onUpdateStarted }: AppSettingsTabProps) {
  const [confirmUpdate, setConfirmUpdate] = useState(false);
  const [updating, setUpdating] = useState(false);

  const canUpdate = Boolean(updateStatus?.updateAvailable);
  const publishedAgo = relativeDate(updateStatus?.lastPushed);
  // `updating` only covers the request, which returns in under a second while
  // the deploy runs for another minute. Without isBuilding the button came back
  // to life mid-update and invited a second swap, which the server would refuse
  // with a 429 - a confusing way to learn you should not have clicked.
  const updateBlocked = updating || Boolean(isBuilding);

  const runUpdate = async () => {
    setUpdating(true);
    try {
      const res = await apiCall<{ backupStarted: boolean }>(`/marketplace/${deploymentId}/update`, {
        method: 'POST',
      });
      setConfirmUpdate(false);
      showToast.success(
        'Update started',
        res?.backupStarted
          ? 'A backup was taken first. Your app keeps running until the new version passes its health check.'
          : 'Your app keeps running until the new version passes its health check.'
      );
      onSaved();
      // Same move as Redeploy: the interesting thing now happens in the logs,
      // and the Settings tab has nothing further to show.
      onUpdateStarted?.();
    } catch (err: any) {
      // Someone else may have updated it, or the page may simply be stale.
      if (err?.code === 'ALREADY_CURRENT') {
        showToast.success('Already up to date', 'This app is running the latest build.');
        onSaved();
      } else if (err?.code === 'UPDATE_UNKNOWN') {
        // Not a failure and not a reassurance: we could not determine it. The
        // server's own message says which of the two reasons applies.
        showToast.info('Could not check for updates', err?.message || '');
      } else {
        showToast.error('Update failed to start', err?.message || 'Please try again.');
      }
    } finally {
      setUpdating(false);
    }
  };
  // Installed from the catalog rather than built from a repo. Root directory,
  // build command and start command are all repo/build concepts, and
  // triggerImageDeployment does not send any of them to the agent - so showing
  // them would offer edits that silently do nothing.
  const isMarketplace = app?.originType === 'marketplace';
  // Anything Symplax pulled rather than built. A root directory, a build
  // command and a start command all describe how a repository becomes an
  // image, so none of them mean anything once the image already exists.
  // Marketplace apps and user-supplied images are the same case here, unlike
  // the health check fields below, which the catalog owns for a marketplace
  // app but the user owns for their own image.
  const isPrebuiltImage = isMarketplace || app?.originType === 'image';

  const [rootPath, setRootPath] = useState<string>(app.rootPath ?? '');
  const [dockerfilePath, setDockerfilePath] = useState<string>(app.dockerfilePath ?? '');
  const [savingDockerfilePath, setSavingDockerfilePath] = useState(false);
  const [savingRootPath, setSavingRootPath] = useState(false);

  // Runtime
  const [startCommand, setStartCommand] = useState<string>(app.startCommand ?? '');
  const [savingStartCommand, setSavingStartCommand] = useState(false);

  const [buildCommand, setBuildCommand] = useState<string>(app.buildCommand ?? '');
  const [savingBuildCommand, setSavingBuildCommand] = useState(false);

  const [port, setPort] = useState<string>(app.port != null ? String(app.port) : '');
  const [savingPort, setSavingPort] = useState(false);

  const [healthCheckPath, setHealthCheckPath] = useState<string>(app.healthCheckPath ?? '');
  const [healthCheckStatus, setHealthCheckStatus] = useState<string>(
    app.healthCheckStatus != null ? String(app.healthCheckStatus) : ''
  );
  const [savingHealthCheck, setSavingHealthCheck] = useState(false);

  // Release
  const [releaseCommand, setReleaseCommand] = useState<string>(app.releaseCommand ?? '');
  const [savingRelease, setSavingRelease] = useState(false);

  // Volumes
  const [volumes, setVolumes] = useState<string[]>(((app as any)?.volumes as string[]) || []);
  const [savingVolumes, setSavingVolumes] = useState(false);

  const patchDeployment = async (data: Record<string, any>) => {
    await apiCall(`/deployments/${deploymentId}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  };

  const patchCICD = async (data: Record<string, any>) => {
    await apiCall(`/deployments/${deploymentId}/cicd`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  };

  const mktStyle = isMarketplace ? marketplaceStyleFor(app?.marketplaceApp) : null;

  return (
    <div className="space-y-4">

      {/* ── Installed from marketplace ───────────────────────────────────── */}
      {isMarketplace && (
        <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
          <div className="border-b border-border/60 px-5 py-4">
            <p className="text-sm font-semibold text-foreground">Installed from marketplace</p>
          </div>
          <div className="flex items-center gap-4 px-5 py-4">
            {mktStyle && (
              <div
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${mktStyle.bgFill}`}
              >
                <Icon icon={mktStyle.icon} className={`h-5 w-5 ${mktStyle.color ?? ''}`} />
              </div>
            )}
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-foreground">
                {app?.marketplaceApp}
                {app?.marketplaceVersion ? ` v${app.marketplaceVersion}` : ''}
              </p>
              <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                {app?.lastImageUri || 'no image deployed yet'}
              </p>
            </div>
          </div>
          {/* Sky, not the primary accent, and not amber either.
              Colour means state here: emerald running, amber warning, red
              failed. --primary is hue 160, which is that same emerald, so
              styling this with the accent made an informational notice read as
              a status - next to a literal emerald status dot in the header. Blue
              sits outside that vocabulary, which is exactly what a "nothing is
              wrong, but you could do this" signal needs. */}
          {canUpdate ? (
            <div className="flex flex-col gap-3 border-t border-border/60 bg-sky-500/5 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                  <Icon icon="tabler:arrow-up-circle" className="h-3.5 w-3.5 text-sky-400" />
                  A newer build is available
                </p>
                <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
                  {publishedAgo
                    ? `Published ${publishedAgo}. A backup is taken first, and this app keeps serving until the new version passes its health check.`
                    : 'A backup is taken first, and this app keeps serving until the new version passes its health check.'}
                </p>
              </div>
              <Button
                size="sm"
                disabled={updateBlocked}
                onClick={() => setConfirmUpdate(true)}
                className="h-9 shrink-0 rounded-xl text-[11px] font-bold uppercase tracking-widest"
              >
                {updateBlocked ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
                {isBuilding && !updating ? 'Updating' : 'Update'}
              </Button>
            </div>
          ) : updateStatus?.reason === 'current' ? null : (
            /* Nothing when the app is up to date - being current is the normal
               state, and confirming it every visit was noise. An app with no
               recorded digest falls through to the general line rather than
               explaining why checks are unavailable; only an unreachable
               registry still says so, since that one is temporary and worth
               knowing. */
            <div className="border-t border-border/60 px-5 py-3">
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                {updateStatus?.reason === 'registry_unavailable'
                  ? 'Could not reach the image registry, so there is no update information right now.'
                  : 'This app runs a published image, so there is no repository, branch or build step.'}
              </p>
            </div>
          )}
        </div>
      )}

      {/* ── Email sending ────────────────────────────────────────────────
          Only for catalog entries that declare requiresMail. Sits directly under
          the provenance card because it is the same kind of fact: what this
          particular install is wired up to. */}
      {isMarketplace && requiresMail && (
        <AppMailSettings
          deploymentId={deploymentId}
          appName={app?.marketplaceApp ?? app?.name ?? 'This app'}
          isBuilding={isBuilding}
        />
      )}

      {/* ── API keys ─────────────────────────────────────────────────────
          For apps that issue their own. Above General because it is the first
          thing someone wants after installing a service they intend to call
          from code. */}
      {isMarketplace && hasApiKeys && (
        <AppApiKeys
          deploymentId={deploymentId}
          appName={app?.marketplaceApp ?? app?.name ?? 'This app'}
          isDeployed={app?.status?.toLowerCase() === 'deployed'}
        />
      )}

      {/* A background app serves no website, so it has no domains, port or health check URL. */}
      {!app?.background && <DomainsCard deploymentId={deploymentId} subdomain={app?.subdomain ?? null} onSaved={onSaved} />}

      {/* ── General ─────────────────────────────────────────────────────── */}
      <div className="rounded-2xl border border-border bg-card shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b border-border/60">
          <p className="text-sm font-semibold text-foreground">General</p>
        </div>
        <div className="divide-y divide-border/60">

          {!isPrebuiltImage && (
            <>
          {/* Root Directory.

              The rows above put the label and input in one column and hang the
              button off the bottom with self-end, which lines up only while the
              input is the last thing in that column. These two rows carry help
              text under the input, so the button is a sibling of the input
              instead and the help text sits beneath both. */}
          <div className="px-5 py-4">
            <p className="text-xs font-medium text-foreground mb-1.5">Root Directory</p>
            <div className="flex items-center gap-4">
              <Input
                value={rootPath}
                onChange={(e) => setRootPath(e.target.value)}
                placeholder="e.g. apps/web"
                className="h-8 text-xs font-mono flex-1 min-w-0"
              />
              <Button
                size="sm"
                variant="outline"
                className="h-8 shrink-0 text-xs"
                disabled={savingRootPath}
                onClick={async () => {
                  setSavingRootPath(true);
                  try {
                    await patchDeployment({ rootPath: rootPath.trim() || null });
                    showToast.success('Saved', 'Root directory updated');
                    onSaved();
                  } catch {
                    showToast.error('Error', 'Failed to save root directory');
                  } finally {
                    setSavingRootPath(false);
                  }
                }}
              >
                {savingRootPath ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : null}
                Save
              </Button>
            </div>
            <p className="text-[11px] text-muted-foreground mt-1.5">
              The folder your app is built from. Everything it can see during the build lives here.
            </p>
          </div>

          {/* Dockerfile Path */}
          <div className="px-5 py-4">
            <p className="text-xs font-medium text-foreground mb-1.5">Dockerfile Path</p>
            <div className="flex items-center gap-4">
              <Input
                value={dockerfilePath}
                onChange={(e) => setDockerfilePath(e.target.value)}
                placeholder="e.g. frontend/Dockerfile"
                className="h-8 text-xs font-mono flex-1 min-w-0"
              />
              <Button
                size="sm"
                variant="outline"
                className="h-8 shrink-0 text-xs"
                disabled={savingDockerfilePath}
                onClick={async () => {
                  setSavingDockerfilePath(true);
                  try {
                    await patchDeployment({ dockerfilePath: dockerfilePath.trim() || null });
                    showToast.success('Saved', 'Dockerfile path updated');
                    onSaved();
                  } catch {
                    showToast.error('Error', 'Failed to save Dockerfile path');
                  } finally {
                    setSavingDockerfilePath(false);
                  }
                }}
              >
                {savingDockerfilePath ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : null}
                Save
              </Button>
            </div>
            <p className="text-[11px] text-muted-foreground mt-1.5">
              Only if your Dockerfile sits outside the root directory above. Counted from the top
              of your repository. Leave it empty and we look for a Dockerfile in the root directory.
            </p>
          </div>
            </>
          )}

        </div>
      </div>

      {/* ── Runtime ──────────────────────────────────────────────────────── */}
      <div className="rounded-2xl border border-border bg-card shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b border-border/60">
          <p className="text-sm font-semibold text-foreground">Runtime</p>
        </div>
        <div className="divide-y divide-border/60">

          {!isPrebuiltImage && (
            <>
          {/* Start Command */}
          <div className="px-5 py-4">
            <p className="text-xs font-medium text-foreground mb-1.5">Start Command</p>
            <div className="flex items-center gap-4">
              <Input
                value={startCommand}
                onChange={(e) => setStartCommand(e.target.value)}
                placeholder={app.detectedStartCommand || 'e.g. node dist/index.js'}
                className="h-8 text-xs font-mono flex-1 min-w-0"
              />
              <Button
                size="sm"
                variant="outline"
                className="h-8 shrink-0 text-xs"
                disabled={savingStartCommand}
                onClick={async () => {
                  setSavingStartCommand(true);
                  try {
                    await patchDeployment({ startCommand: startCommand.trim() || null });
                    showToast.success('Saved', 'Start command updated');
                    onSaved();
                  } catch {
                    showToast.error('Error', 'Failed to save start command');
                  } finally {
                    setSavingStartCommand(false);
                  }
                }}
              >
                {savingStartCommand ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : null}
                Save
              </Button>
            </div>
            {app.detectedStartCommand && !startCommand && (
              <p className="text-[10px] text-muted-foreground/70 mt-1.5">
                Currently running: <span className="font-mono">{app.detectedStartCommand}</span>
              </p>
            )}
          </div>

          {!isPrebuiltImage && (
            <>
          {/* Build Command */}
          <div className="px-5 py-4">
            <p className="text-xs font-medium text-foreground mb-1.5">Build Command</p>
            <div className="flex items-center gap-4">
              <Input
                value={buildCommand}
                onChange={(e) => setBuildCommand(e.target.value)}
                placeholder={app.detectedBuildCommand || 'e.g. npm run build'}
                className="h-8 text-xs font-mono flex-1 min-w-0"
              />
              <Button
                size="sm"
                variant="outline"
                className="h-8 shrink-0 text-xs"
                disabled={savingBuildCommand}
                onClick={async () => {
                  setSavingBuildCommand(true);
                  try {
                    await patchDeployment({ buildCommand: buildCommand.trim() || null });
                    showToast.success('Saved', 'Build command updated');
                    onSaved();
                  } catch {
                    showToast.error('Error', 'Failed to save build command');
                  } finally {
                    setSavingBuildCommand(false);
                  }
                }}
              >
                {savingBuildCommand ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : null}
                Save
              </Button>
            </div>
            {app.detectedBuildCommand && !buildCommand && (
              <p className="text-[10px] text-muted-foreground/70 mt-1.5">
                Currently running: <span className="font-mono">{app.detectedBuildCommand}</span>
              </p>
            )}
          </div>

          {/* Port */}
          {!app.background && <div className="flex items-center gap-4 px-5 py-4">
            <div className="flex-1 min-w-0">
              <p className="text-xs font-medium text-foreground mb-1.5">Port</p>
              <Input
                type="number"
                value={port}
                onChange={(e) => setPort(e.target.value)}
                placeholder="e.g. 3000"
                className="h-8 text-xs"
              />
            </div>
            <Button
              size="sm"
              variant="outline"
              className="h-8 shrink-0 text-xs self-end"
              disabled={savingPort}
              onClick={async () => {
                setSavingPort(true);
                try {
                  await patchDeployment({ port: port ? Number(port) : null });
                  showToast.success('Saved', 'Port updated');
                  onSaved();
                } catch {
                  showToast.error('Error', 'Failed to save port');
                } finally {
                  setSavingPort(false);
                }
              }}
            >
              {savingPort ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : null}
              Save
            </Button>
          </div>}
            </>
          )}
            </>
          )}

          {/* Health Check */}
          {!app.background && <div className="flex items-center gap-4 px-5 py-4">
            <div className="flex-1 min-w-0">
              <p className="text-xs font-medium text-foreground mb-1.5">Health Check</p>
              {/* Read-only for a marketplace app. Deploys are checked strictly
                  against these values, and the catalog's are the tested ones -
                  Uptime Kuma answers 302 on '/', not 200, which is not something
                  a user should have to know. Editing them here could only fail a
                  deploy of an app that works, and the reconciler keeps them in
                  step with the catalog anyway. */}
              <div className="flex items-center gap-2">
                <Input
                  value={healthCheckPath}
                  onChange={(e) => setHealthCheckPath(e.target.value)}
                  placeholder="Path e.g. /health"
                  className="h-8 text-xs font-mono flex-1"
                  readOnly={isMarketplace}
                  disabled={isMarketplace}
                />
                <Input
                  type="number"
                  value={healthCheckStatus}
                  onChange={(e) => setHealthCheckStatus(e.target.value)}
                  placeholder="Status e.g. 200"
                  className="h-8 text-xs w-28 shrink-0"
                  readOnly={isMarketplace}
                  disabled={isMarketplace}
                />
              </div>
              {isMarketplace && (
                <p className="mt-1.5 text-[11px] text-muted-foreground/70">
                  Set by the app's marketplace entry, which is tested against the
                  app's real startup behaviour.
                </p>
              )}
            </div>
            <Button
              size="sm"
              variant="outline"
              className="h-8 shrink-0 text-xs self-end"
              disabled={savingHealthCheck}
              onClick={async () => {
                setSavingHealthCheck(true);
                try {
                  await patchDeployment({
                    healthCheckPath: healthCheckPath.trim() || null,
                    healthCheckStatus: healthCheckStatus ? Number(healthCheckStatus) : null,
                  });
                  showToast.success('Saved', 'Health check updated');
                  onSaved();
                } catch {
                  showToast.error('Error', 'Failed to save health check');
                } finally {
                  setSavingHealthCheck(false);
                }
              }}
            >
              {savingHealthCheck ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" /> : null}
              Save
            </Button>
          </div>}

        </div>
      </div>

      {/* ── Release ──────────────────────────────────────────────────────── */}
      <div className="rounded-2xl border border-border bg-card shadow-sm overflow-hidden">
        <div className="px-5 py-4 border-b border-border/60">
          <p className="text-sm font-semibold text-foreground">Release Command</p>
        </div>
        <div className="flex items-center gap-4 px-5 py-4">
          <div className="flex-1 min-w-0">
            <p className="text-xs text-muted-foreground mb-1.5">
              Runs once from your new image <span className="font-medium text-foreground">before</span> the new version starts, so migrations can run even if the app cannot start without them. Stops the deploy if it exits non-zero.
            </p>
            {/* Kept for marketplace apps, unlike the build fields above, because
                this one genuinely runs: the agent runs it in a one-off
                container from the new image, before the shadow container starts. The framework-based suggestion is
                useless there though - a Prisma command offered on an n8n
                container is worse than no placeholder at all. */}
            {isMarketplace && (
              <p className="text-xs text-muted-foreground/70 mb-1.5">
                Most marketplace apps run their own database migrations when they
                start, so you usually do not need this. Anything you put here runs
                inside an image you did not build, and a non-zero exit will block
                every deploy until you clear it.
              </p>
            )}
            <Input
              value={releaseCommand}
              onChange={(e) => setReleaseCommand(e.target.value)}
              placeholder={
                isMarketplace
                  ? 'Optional, e.g. a maintenance command for this app'
                  : suggestReleaseCommand(app.framework) ?? 'e.g. npx prisma migrate deploy'
              }
              className="h-8 text-xs font-mono"
            />
            {(() => {
              const suggestion = suggestReleaseCommand(app.framework);
              if (!suggestion || releaseCommand.trim()) return null;
              return (
                <button
                  type="button"
                  onClick={() => setReleaseCommand(suggestion)}
                  className="mt-1.5 flex items-center gap-1 text-[11px] text-primary/70 hover:text-primary transition-colors"
                >
                  <Sparkles className="h-3 w-3" />
                  Suggested for {app.framework}: <span className="font-mono">{suggestion}</span>
                </button>
              );
            })()}
          </div>
          <Button
            size="sm"
            variant="outline"
            className="h-8 shrink-0 text-xs self-end gap-1"
            disabled={savingRelease}
            onClick={async () => {
              setSavingRelease(true);
              try {
                await patchCICD({ releaseCommand: releaseCommand.trim() || null });
                showToast.success('Saved', 'Release command updated');
                onSaved();
              } catch {
                showToast.error('Error', 'Failed to save release command');
              } finally {
                setSavingRelease(false);
              }
            }}
          >
            {savingRelease && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Save
          </Button>
        </div>
      </div>

      {/* ── Persistent volumes ─────────────────────────────────────────────
          Shipped in April and then lost on 26 June, when the Settings/CI-CD
          tab split dropped the component and left its import behind. The
          schema, the API and the agent kept working the whole time; only the
          way to reach any of it disappeared, for three months. */}
      <div className="rounded-xl border border-border bg-card p-4">
        <VolumesManager
          initialVolumes={((app as any)?.volumes as string[]) || []}
          onChange={setVolumes}
        />
        <div className="mt-3 flex items-center justify-between gap-3">
          <p className="text-[11px] leading-tight text-muted-foreground">
            Saving restarts the app so the mounts take effect.
          </p>
          <Button
            size="sm"
            variant="outline"
            className="h-8 shrink-0 gap-1 text-xs"
            disabled={savingVolumes}
            onClick={async () => {
              setSavingVolumes(true);
              try {
                await patchDeployment({ volumes });
                showToast.success('Saved', 'Volumes updated. Redeploy to apply them.');
                onSaved();
              } catch {
                showToast.error('Error', 'Failed to save volumes');
              } finally {
                setSavingVolumes(false);
              }
            }}
          >
            {savingVolumes && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Save
          </Button>
        </div>
      </div>

      <ConfirmModal
        open={confirmUpdate}
        onOpenChange={setConfirmUpdate}
        // 'info', not 'danger'. The old container keeps serving until the new
        // one passes its health check, and a backup is taken first, so this is
        // a reversible action dressed honestly rather than a scary one.
        variant="info"
        title={`Update ${app?.marketplaceApp ?? 'this app'}?`}
        description={
          <>
            A backup is taken first, then the new version starts alongside the current
            one. Traffic only moves once it passes its health check, so a bad build
            leaves your app running untouched.
            <br />
            <br />
            The app restarts as part of the swap, so expect a brief interruption. Some
            apps also migrate their data on first boot, which a restart cannot undo,
            which is why the backup happens before anything else.
          </>
        }
        confirmText="Update now"
        loading={updateBlocked}
        onConfirm={runUpdate}
      />

    </div>
  );
}
