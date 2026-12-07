'use client';

import { useCallback, useEffect, useMemo, useState, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { Icon } from '@iconify/react';
import { engineStyle } from '@/lib/db-engine-icon';
import { getFrameworkStyle } from '@/lib/framework-icon';
import { Check, Loader2, ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Step, type StepState } from '@/components/ui/FlowStep';
import { LabelWithHint } from '@/components/ui/LabelWithHint';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { GitHubRepoSelector } from '@/components/dashboard/GitHubRepoSelector';
import {
  DeploymentSourcePicker,
  type DeploymentSourceKey,
} from '@/components/deployments/DeploymentSourcePicker';
import EnvVarManager from '@/components/apps/EnvVarManager';
import { useDeployments } from '@/hooks/useDeployments';
import { useServers } from '@/hooks/useServers';
import { useInstance } from '@/hooks/useInstance';
import { freeZoneFor } from '@/lib/free-domain';
import { useWorkspace } from '@/context/WorkspaceContext';
import { usePlanGate } from '@/hooks/usePlanGate';
import { showToast } from '@/lib/toast-utils';
import { getOsIcon } from '@/lib/os-icon';
import { AttentionNotice } from '@/components/ui/AttentionNotice';
import { DomainPointingHint } from '@/components/deployments/DomainPointingHint';
import { apiCall } from '@/lib/api';
import { databaseEnvKey } from '@/lib/database-env';

interface LinkableDb {
  id: string;
  name: string;
  engine: string;
  version?: string | null;
  status: string;
  publicAccess?: boolean;
  server?: { id: string; name: string };
}

/** Why a new app on this server could not use the database, or null. One still starting is fine: the first build waits for it. */
function dbUnavailable(d: LinkableDb, serverId: string): string | null {
  if (d.server?.id !== serverId && !d.publicAccess) return `on ${d.server?.name ?? 'another server'}, public access is off`;
  if (d.status === 'stopped') return 'stopped';
  return null;
}

/**
 * The create-a-deployment flow, rendered inside the apps page's drawer.
 *
 * A stepper rather than one long form, because the questions below the fold now
 * change depending on the answer at the top. Once the source itself became a
 * choice, a flat form had to show a container port and a repository picker at
 * the same time and grey out whichever did not apply, which reads as broken.
 *
 * Each step is gated on the one above it, so the form never asks for a
 * container port before knowing an image is what is being deployed, and a step
 * that cannot be answered yet is dimmed rather than absent.
 *
 * Steps stay visible once passed rather than collapsing to a summary line.
 * Going back to change the server should not mean re-deriving where the server
 * question went.
 *
 * Lives in its own component because the drawer's page is already long and this
 * is a self-contained flow with its own state. The drawer supplies the frame.
 */


/**
 * The subdomain the app will actually get, previewed from its name.
 *
 * Mirrors buildSubdomainName in cloudflare.service.ts deliberately, and must
 * keep mirroring it. Showing the raw name would promise something different
 * from what gets registered: "My App!" becomes "my-app", not "My App!".
 *
 * The server appends a short suffix when a subdomain is already taken, which
 * cannot be known here. That makes this a preview of the usual case rather than
 * a guarantee, which is the right trade for a hint under a field.
 */
function previewSubdomain(appName: string): string {
  return appName
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 63);
}

interface Props {
  /** Preselects a source, used when returning from the GitHub App install. */
  initialSource?: DeploymentSourceKey | null;
  /** Lets the drawer refuse to close mid-deploy. */
  onBusyChange?: (busy: boolean) => void;
  /** Fired once the deployment exists, with its id. */
  onCreated?: (deploymentId: string) => void;
  /** Closes the drawer from the Cancel button. */
  onCancel?: () => void;
}

export function NewDeploymentFlow({
  initialSource = null,
  onBusyChange,
  onCreated,
  onCancel,
}: Props) {
  const router = useRouter();
  const { activeTeamId } = useWorkspace();
  const { createDeployment, createImageDeployment, previewCompose, createComposeDeployment } =
    useDeployments(activeTeamId);
  const { getServers, loading: serversLoading } = useServers(activeTeamId);
  const selfHosted = useInstance().mode === 'selfhosted';
  // Hitting a plan ceiling opens the upgrade prompt rather than surfacing a raw
  // error, which is how the drawer behaved before this flow replaced it.
  const { intercept } = usePlanGate();

  const [servers, setServers] = useState<any[]>([]);
  const [isDeploying, setIsDeploying] = useState(false);

  // Null rather than a default, so step 1 is a real question. Defaulting to a
  // repository would mark the first step complete before the page had asked
  // anything, which is exactly the confusion the stepper exists to remove.
  const [source, setSource] = useState<DeploymentSourceKey | null>(initialSource);
  const [manualGitEntry, setManualGitEntry] = useState(false);

  // What Symplax made of the repo's compose file. Three distinct states, and
  // the step renders each differently: not looked yet, looked and can do it,
  // looked and cannot.
  type ComposePreview = Awaited<ReturnType<typeof previewCompose>>;
  const [compose, setCompose] = useState<ComposePreview | null>(null);
  const [composeError, setComposeError] = useState<string | null>(null);
  // The second line of a not-found answer: what to do about it. Kept apart from
  // the headline so the step can show the fact and the instruction at different
  // weights instead of one long red sentence.
  const [composeDetail, setComposeDetail] = useState<string | null>(null);
  // "No compose file here" is not a failure, it is the normal first answer for
  // a repository whose compose file lives in a subfolder. Tracked separately so
  // the step can prompt rather than accuse, and keep red for the cases that
  // really are wrong: a bad URL, no access, invalid YAML.
  const [composeNotFound, setComposeNotFound] = useState(false);
  const [composeLoading, setComposeLoading] = useState(false);
  // Folders that do contain a compose file, offered when the one we looked in
  // did not. Empty for an anonymous caller, which cannot list a repository.
  const [composeCandidates, setComposeCandidates] = useState<{ path: string; language: string | null }[]>([]);
  // The repository the current candidate list belongs to. Picking a folder
  // changes rootPath, which re-runs the preview, and clearing the list on every
  // run would delete the choices the moment one was made. They only go stale
  // when the repository itself changes.
  const lastScannedRepo = useRef('');
  // Long folder lists are truncated the same way the repo browser truncates
  // its app list, so a monorepo does not push the plan off the screen.
  const [showAllComposeFolders, setShowAllComposeFolders] = useState(false);

  const [form, setForm] = useState({
    name: '',
    gitUrl: '',
    branch: 'main',
    rootPath: '',
    image: '',
    serverId: '',
    domain: '',
    port: 3000,
    envVars: {} as Record<string, string>,
    framework: '',
    releaseCommand: '',
    databaseId: '',
    // A bot, a queue worker: no website, so no domain and no port.
    background: false,
  });
  const [databases, setDatabases] = useState<LinkableDb[]>([]);

  useEffect(() => {
    apiCall<{ databases: LinkableDb[] }>('/databases')
      .then((r) => setDatabases((r.databases || []).filter((d) => d.status !== 'error')))
      .catch(() => setDatabases([]));
  }, []);

  useEffect(() => {
    getServers()
      .then(setServers)
      .catch(() => setServers([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Kept in sync so reopening the drawer after the GitHub App redirect lands on
  // step 2 rather than asking again for an answer just given.
  useEffect(() => {
    if (initialSource) setSource(initialSource);
  }, [initialSource]);

  useEffect(() => {
    onBusyChange?.(isDeploying);
  }, [isDeploying, onBusyChange]);

  // Signature must match GitHubRepoSelector's prop exactly:
  //   onSelect(repo, branch, rootPath, meta)
  //
  // It was declared as (repo, meta), so `meta` was receiving the branch string
  // and every field read off it came back undefined. The visible consequence
  // was on the compose path: rootPath stayed empty however deep a folder you
  // picked, so the preview looked at the top of the repository, found no
  // compose file, and never showed a plan. The branch was being dropped too.
  const handleRepoSelect = useCallback((repo: any, branch?: string, rootPath?: string, meta?: any) => {
    const rPath = rootPath || '';
    setForm((prev) => ({
      ...prev,
      gitUrl: repo.clone_url || repo.html_url || '',
      branch: branch || prev.branch,
      rootPath: rPath,
      name: prev.name || (rPath ? rPath.split('/').filter(Boolean).pop() || repo.name : repo.name),
      port: meta?.port ?? prev.port,
      releaseCommand: prev.releaseCommand || (meta?.suggestedReleaseCommand ?? ''),
      framework: meta?.language ?? prev.framework,
    }));
  }, []);

  // Re-read whenever the repo or folder changes. The preview is the whole
  // point of this source: a compose file is translated, not executed, and the
  // user has to see what that translation produced before anything exists.
  useEffect(() => {
    if (source !== 'compose' || !form.gitUrl.trim()) {
      setCompose(null);
      setComposeError(null);
      // Both of these have to be cleared here too, and forgetting the spinner
      // was the "it is still loading" bug: clearing the URL mid-request took
      // this path, which left composeLoading true forever. Every other branch
      // of the step renders only when it is false, so the step could never show
      // anything again, not even the error that would explain it.
      setComposeCandidates([]);
      lastScannedRepo.current = '';
      setComposeDetail(null);
      setComposeNotFound(false);
      setComposeLoading(false);
      return;
    }
    let cancelled = false;
    setComposeLoading(true);
    setComposeError(null);
    setComposeDetail(null);
    setComposeNotFound(false);
    if (lastScannedRepo.current !== form.gitUrl.trim()) {
      setComposeCandidates([]);
      lastScannedRepo.current = form.gitUrl.trim();
    }

    // Debounced, because gitUrl is a text field once "Paste a Git URL" is on.
    // Without this every keystroke would be a request to this API and a request
    // from it to GitHub, and the unauthenticated rate limit there is 60 an hour.
    // Aborted rather than just ignored. The previous version let a superseded
    // request run to completion and dropped the result, which on a repo with
    // several compose files meant every keystroke's worth of GitHub calls still
    // happened against a 60-an-hour limit.
    const controller = new AbortController();

    const timer = setTimeout(() => {
      // A ceiling on the whole thing. apiCall has no timeout of its own, so a
      // stalled connection would otherwise leave the spinner up with no error
      // and no way back. Generous, because the server may make several GitHub
      // requests before it can answer.
      const ceiling = setTimeout(() => controller.abort(), 20_000);

      previewCompose({ gitUrl: form.gitUrl.trim(), rootPath: form.rootPath || undefined }, controller.signal)
        .then((res) => {
          if (!cancelled) setCompose(res);
        })
        .catch((err) => {
          // A cleanup abort is this effect superseding itself, not a failure,
          // and the run that replaced it owns the state from here.
          if (cancelled) return;
          setCompose(null);
          const data = (err as any)?.responseData;
          setComposeNotFound(data?.code === 'COMPOSE_NOT_FOUND');
          setComposeDetail(typeof data?.detail === 'string' ? data.detail : null);
          setComposeError(
            err?.name === 'AbortError'
              ? 'GitHub did not answer in time. Check the URL and try again.'
              : err instanceof Error
                ? err.message
                : 'Could not read that compose file.'
          );
          const offered = data?.candidates;
          if (Array.isArray(offered) && offered.length > 0) setComposeCandidates(offered);
        })
        .finally(() => {
          clearTimeout(ceiling);
          if (!cancelled) setComposeLoading(false);
        });
    }, 600);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, form.gitUrl, form.rootPath]);

  const handleEnvVarsChange = useCallback((vars: Record<string, string>) => {
    setForm((prev) =>
      JSON.stringify(prev.envVars) === JSON.stringify(vars) ? prev : { ...prev, envVars: vars }
    );
  }, []);

  // Each step is answerable only once the one above it has an answer. Step 2 is
  // the only one whose completeness depends on which source was picked.
  const sourceConfigured = useMemo(() => {
    if (source === 'repo') return Boolean(form.gitUrl.trim());
    // Port deliberately not required: left empty, the agent reads it off the
    // image's EXPOSE after pulling and reports back what it used.
    if (source === 'image') return Boolean(form.image.trim());
    // A compose file that was read but cannot be handled is not configured, no
    // matter that a repository was chosen.
    if (source === 'compose') return Boolean(compose?.plan);
    return false;
  }, [source, form.gitUrl, form.image, form.port, compose]);

  // The server rejects a malformed domain too, but catching it here means the
  // error arrives while the field is still on screen rather than after a round
  // trip.
  const domainError =
    form.domain &&
    !(form.background && source !== 'compose') &&
    !/^(?=.{1,253}$)([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$/i.test(
      form.domain
    )
      ? 'Enter a valid domain, for example api.myapp.com'
      : '';

  // Doubles as the disabled button's label, which is where the old drawer put
  // it: the explanation belongs on the control that will not work, not in a
  // separate line of prose beside it.
  const deployBlockedReason = !source
    ? 'Pick a source'
    : !sourceConfigured
      ? source === 'image'
        ? 'Name an image'
        : source === 'compose'
          ? compose?.unsupported
            ? 'Compose file not supported'
            : 'Choose a repository'
          : 'Choose a repository'
      : !form.name.trim()
        ? 'Enter an app name'
        : !form.serverId
          ? 'Select a server'
          : domainError
            ? 'Fix the domain'
            : '';

  const canDeploy = !deployBlockedReason && !isDeploying;

  const stepState = (done: boolean, enabled: boolean): StepState =>
    done ? 'done' : enabled ? 'active' : 'todo';

  const handleDeploy = async () => {
    if (!canDeploy) return;
    setIsDeploying(true);
    try {
      const result =
        source === 'compose'
          ? await createComposeDeployment({
              name: form.name.trim(),
              gitUrl: form.gitUrl.trim(),
              branch: form.branch,
              serverId: form.serverId,
              rootPath: form.rootPath || undefined,
              domain: form.domain || undefined,
              // The compose file's own environment is read server-side; this is
              // only what the user added or corrected, which wins over it.
              envVars: form.envVars,
            })
        : source === 'image'
          ? await createImageDeployment({
              name: form.name.trim(),
              serverId: form.serverId,
              image: form.image.trim(),
              port: form.background ? undefined : form.port || undefined,
              domain: form.background ? undefined : form.domain || undefined,
              envVars: form.envVars,
              background: form.background || undefined,
            })
          : await createDeployment({
              name: form.name.trim(),
              gitUrl: form.gitUrl.trim(),
              branch: form.branch,
              serverId: form.serverId,
              domain: form.background ? undefined : form.domain || undefined,
              rootPath: form.rootPath || undefined,
              port: form.background ? undefined : form.port,
              background: form.background || undefined,
              envVars: form.envVars,
              releaseCommand: form.releaseCommand || undefined,
              framework: form.framework || undefined,
              databaseId: form.databaseId || undefined,
            });

      if (result.deployment) {
        const resolved = result as { image?: string; taggedByDefault?: boolean };
        // Navigate first. Creating the deployment emits a status event, which
        // makes the apps list refetch, so the new card appeared behind the
        // still-open sheet while its button was mid-spin. Routing before the
        // toast means the user is already on the app's page by the time the
        // list would have shown it.
        onCreated?.(result.deployment.id);
        router.push(`/dashboard/apps/${result.deployment.id}`);

        const dbCount = compose?.plan?.databases.length ?? 0;
        showToast.success(
          'Deployment triggered',
          resolved.taggedByDefault && resolved.image
            ? `No tag given, so Symplax is pulling ${resolved.image}.`
            : source === 'compose' && dbCount > 0
              ? `Provisioning ${dbCount} database${dbCount === 1 ? '' : 's'} first, then deploying.`
              : 'Your app will be live soon.'
        );
      } else {
        showToast.error('Deployment failed', result.error || 'Could not start the deployment.');
        setIsDeploying(false);
      }
    } catch (err: any) {
      if (!intercept(err)) {
        showToast.error('Deployment failed', err?.message || 'Could not start the deployment.');
      }
      setIsDeploying(false);
    }
  };

  return (
    // flex-1 with min-h-0, not h-full. The sheet is a flex column with a header
    // above this, so h-full resolved to the whole sheet and pushed the footer
    // past the bottom edge. min-h-0 is what lets the scrolling region below
    // shrink instead of growing to fit its content.
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6 pt-6">
        <Step index={1} total={4} title="Deployment source" state={stepState(Boolean(source), true)}>
          <DeploymentSourcePicker
            value={source}
            onChange={(k) => {
              setSource(k);
              setManualGitEntry(false);
              // Nothing can know what an arbitrary image listens on, so it has
              // to be asked rather than assumed. Switching back to a repository
              // restores the default the detector will usually overwrite.
              setForm((prev) => ({ ...prev, port: k === 'image' ? 0 : 3000 }));
            }}
            disabled={isDeploying}
          />
        </Step>

        <Step
          index={2}
          total={4}
          title="Configure source"
          description={
            source
              // No description for any source: the fields and the plan below
              // say what to do, and a line restating it is noise.
              ? undefined
              : 'Pick a source above first.'
          }
          state={stepState(sourceConfigured, Boolean(source))}
        >
          {source === 'repo' && (
            <div className="space-y-4">
              {!manualGitEntry ? (
                <div className="space-y-4 rounded-xl border border-border bg-muted/10 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <Label className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
                      Import repository
                    </Label>
                    <button
                      type="button"
                      onClick={() => setManualGitEntry(true)}
                      className="flex shrink-0 items-center gap-1.5 text-xs font-semibold text-primary hover:underline"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      Paste a Git URL instead
                    </button>
                  </div>
                  <GitHubRepoSelector onSelect={handleRepoSelect} />
                </div>
              ) : (
                <div className="grid gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor="git">Git repository URL</Label>
                    <button
                      type="button"
                      onClick={() => setManualGitEntry(false)}
                      className="text-[11px] font-medium text-muted-foreground hover:text-foreground hover:underline"
                    >
                      Browse repositories instead
                    </button>
                  </div>
                  <Input
                    id="git"
                    placeholder="https://github.com/user/repo"
                    value={form.gitUrl}
                    onChange={(e) => setForm({ ...form, gitUrl: e.target.value })}
                  />
                  <div className="mt-2 grid gap-2">
                    <Label htmlFor="rootPath">Root directory (optional)</Label>
                    <Input
                      id="rootPath"
                      placeholder="apps/server"
                      value={form.rootPath}
                      onChange={(e) => setForm({ ...form, rootPath: e.target.value })}
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {source === 'compose' && (
            <div className="space-y-4">
              <div className="space-y-4 rounded-xl border border-border bg-muted/10 p-4">
                <div className="flex items-center justify-between gap-2">
                  <Label className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
                    Repository with the compose file
                  </Label>
                  {/* The same escape hatch the repository source has, and it
                      matters more here: a public repo needs no GitHub
                      connection at all to read one file out of, so pasting a
                      URL works when the App is not installed on this account. */}
                  <button
                    type="button"
                    onClick={() => setManualGitEntry((v) => !v)}
                    className="flex shrink-0 items-center gap-1.5 text-xs font-semibold text-primary hover:underline"
                  >
                    {manualGitEntry ? (
                      'Browse repositories instead'
                    ) : (
                      <>
                        <ExternalLink className="h-3.5 w-3.5" />
                        Paste a Git URL instead
                      </>
                    )}
                  </button>
                </div>

                {manualGitEntry ? (
                  <Input
                    id="composeGit"
                    placeholder="https://github.com/user/repo"
                    value={form.gitUrl}
                    onChange={(e) => setForm({ ...form, gitUrl: e.target.value })}
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                  />
                ) : (
                  // Its folder scan answers "which folders hold app code",
                  // which is the wrong question here: a folder containing only
                  // a docker-compose.yml never appeared in it, so those could
                  // not be selected at all. The compose folder picker below
                  // replaces it on both paths.
                  <GitHubRepoSelector onSelect={handleRepoSelect} hideRootPath />
                )}

                {/* Shown on both paths now. The repo browser carries its
                    own root directory field with a folder picker of its own, so
                    rendering this one alongside it put two inputs for the same
                    value on screen, disagreeing with each other by default. */}
                {(
                <div className="grid gap-2">
                  <LabelWithHint
                    htmlFor="composeRoot"
                    hint="The folder holding docker-compose.yml, if it is not at the top of the repo."
                  >
                    {/* Not optional once the scan has proved the root has no
                        compose file: at that point the field is the only way to
                        answer, and calling it optional invites skipping it. */}
                    {composeCandidates.length > 0 ? 'Root directory' : 'Root directory (optional)'}
                  </LabelWithHint>
                  <Input
                    id="composeRoot"
                    placeholder="services/api"
                    value={form.rootPath}
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    onChange={(e) => setForm({ ...form, rootPath: e.target.value })}
                  />

                  {/* The same scanning line the repo browser shows under this
                      field, for the same reason: picking a repo starts a look
                      through it, and without a word of feedback the field just
                      sits there. Only while there is nothing to show yet, so it
                      does not flicker over a list that is already on screen. */}
                  {composeLoading && composeCandidates.length === 0 && !compose?.plan && (
                    <div className="flex items-center gap-2 py-1 text-[11px] text-muted-foreground">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      Scanning your repo for compose files…
                    </div>
                  )}

                  {/* Same chip grid the repo browser uses, so the two paths into
                      this step look like one product. It replaced a dropdown
                      inside the input: compact, but nothing else in the flow
                      looked like that, and having seen both side by side the
                      chips read as the obvious control. The input stays, because
                      a repository the scan cannot read still needs a path typed
                      by hand. */}
                  {composeCandidates.length > 0 && (
                    <div className="space-y-2 pt-1">
                      <p className="text-[11px] font-medium text-muted-foreground">
                        {composeCandidates.length} folder{composeCandidates.length === 1 ? '' : 's'} with a compose file, pick one:
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {(showAllComposeFolders ? composeCandidates : composeCandidates.slice(0, 12)).map((folder) => {
                          const selected = form.rootPath === folder.path;
                          // The language comes free with the folder scan, read
                          // off the same tree, so the chip shows what the app is
                          // rather than a generic folder glyph. Falls back to a
                          // folder when nothing recognisable sits beside the
                          // compose file.
                          const style = folder.language ? getFrameworkStyle(folder.language) : null;
                          return (
                            <button
                              type="button"
                              key={folder.path}
                              onClick={() => setForm((prev) => ({ ...prev, rootPath: folder.path }))}
                              title={folder.language ?? undefined}
                              className={`flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-left transition-colors ${
                                selected ? 'border-emerald-500 bg-emerald-500/10' : 'border-border hover:bg-accent'
                              }`}
                            >
                              {style?.icon ? (
                                <Icon icon={style.icon} className={`h-3.5 w-3.5 shrink-0 ${style.color}`} />
                              ) : (
                                <Icon
                                  icon="tabler:folder"
                                  className={`h-3.5 w-3.5 shrink-0 ${selected ? 'text-emerald-500' : 'text-muted-foreground'}`}
                                />
                              )}
                              <span className="text-[11px] font-medium">{folder.path}</span>
                              {selected && <Check className="h-3 w-3 shrink-0 text-emerald-500" />}
                            </button>
                          );
                        })}
                        {!showAllComposeFolders && composeCandidates.length > 12 && (
                          <button
                            type="button"
                            onClick={() => setShowAllComposeFolders(true)}
                            className="rounded-lg border border-dashed border-border px-2 py-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent"
                          >
                            +{composeCandidates.length - 12} more
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
                )}
              </div>

              {/* A skeleton of the card it turns into, not a second spinner.
                  The repo browser already runs one while it scans, and two
                  spinners stacked read as two things going wrong.
                  Held back until there is something to be reading: picking a
                  repo fires a preview against its root, and showing the
                  skeleton for that promised a plan before the user had chosen a
                  folder. The request still runs, so a compose file that really
                  is at the top still appears on its own. */}
              {composeLoading && (manualGitEntry || Boolean(form.rootPath)) && (
                <div className="space-y-3 rounded-xl border border-border bg-muted/10 p-4">
                  <Skeleton className="h-2.5 w-40" />
                  <div className="space-y-2">
                    {[0, 1].map((i) => (
                      <div key={i} className="flex items-center gap-3 rounded-lg border border-border/50 bg-background p-3">
                        <Skeleton className="h-4 w-4 shrink-0 rounded" />
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <Skeleton className="h-3 w-24" />
                          <Skeleton className="h-2.5 w-48" />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {composeError && !composeLoading && (
                <div className="space-y-2 px-1">
                  {/* Not finding a file at the top level is where most imports
                      start, so it reads as a prompt. Red is kept for answers
                      that mean something is actually wrong. */}
                  <p className={composeNotFound ? 'text-xs text-foreground' : 'text-xs text-destructive'}>
                    {composeError}
                  </p>
                  {/* Once there are folders to choose from, the instruction to
                      type a path is noise: picking one is the faster answer and
                      cannot be mistyped. The detail line stays for the case
                      where the scan found nothing. */}
                  {composeDetail && composeCandidates.length === 0 && (
                    <p className="text-[11px] leading-relaxed text-muted-foreground">{composeDetail}</p>
                  )}
                </div>
              )}

              {compose?.unsupported && !composeLoading && (
                <AttentionNotice
                  title="This compose file needs a different approach"
                  message={compose.unsupported}
                />
              )}

              {compose?.plan && !composeLoading && (
                <div className="space-y-3 rounded-xl border border-border bg-muted/10 p-4">
                  <p className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
                    What Symplax will create
                  </p>
                  {compose.foundIn && (
                    <p className="-mt-1 text-[11px] text-muted-foreground">
                      Found the compose file in{' '}
                      <span className="font-mono text-foreground">{compose.foundIn}</span>
                    </p>
                  )}

                  <div className="flex items-center gap-3 rounded-lg border border-border/50 bg-background p-3">
                    {/* The language the deploy will detect, through the same
                        helper the app's own page uses, so the icon promised
                        here is the icon that appears afterwards. Detection is
                        free for a public repo now, which is what made showing
                        it possible; before that this was a Docker glyph and
                        changed to a language the moment the app deployed.
                        Docker remains the fallback for a repo whose language
                        cannot be read. */}
                    {(() => {
                      const fw = compose.framework
                        ? getFrameworkStyle(compose.framework, form.name, form.gitUrl)
                        : null;
                      return fw?.icon ? (
                        <Icon icon={fw.icon} className={`h-4 w-4 shrink-0 ${fw.color}`} />
                      ) : (
                        <Icon icon="logos:docker-icon" className="h-4 w-4 shrink-0" />
                      );
                    })()}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-semibold text-foreground">
                        {compose.plan.app.serviceName}
                      </span>
                      <span className="block text-[11px] text-muted-foreground">
                        Deployed from this repository
                        {compose.plan.app.port ? ` on port ${compose.plan.app.port}` : ''}
                      </span>
                    </span>
                  </div>

                  {compose.plan.databases.map((db) => {
                    // The same icon and name the databases page uses, so what
                    // is promised here looks like what gets created.
                    const style = engineStyle(db.engine);
                    return (
                      <div
                        key={db.serviceName}
                        className="flex items-center gap-3 rounded-lg border border-border/50 bg-background p-3"
                      >
                        <Icon icon={style.icon} className={`h-4 w-4 shrink-0 ${style.color}`} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-xs font-semibold text-foreground">
                            {db.serviceName}
                          </span>
                          <span className="block text-[11px] text-muted-foreground">
                            Managed {style.label}, with its connection details wired in
                          </span>
                        </span>
                      </div>
                    );
                  })}

                </div>
              )}
            </div>
          )}

          {source === 'image' && (
            <div className="space-y-4 rounded-xl border border-border bg-muted/10 p-4">
              <div className="grid gap-2">
                <LabelWithHint
                  htmlFor="image"
                  hint="Docker Hub unless you give a full reference. No tag means :latest."
                >
                  Image
                </LabelWithHint>
                <Input
                  id="image"
                  placeholder="nginx:latest"
                  value={form.image}
                  onChange={(e) => setForm({ ...form, image: e.target.value })}
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  className="font-mono text-sm"
                />
              </div>

              {!form.background && <div className="grid gap-2">
                <LabelWithHint
                  htmlFor="imagePort"
                  hint="Most images say which port they use, and Symplax reads it. Set one only if yours does not."
                >
                  Port (optional)
                </LabelWithHint>
                <Input
                  id="imagePort"
                  type="number"
                  min={1}
                  max={65535}
                  placeholder="Detected from the image"
                  value={form.port || ''}
                  onChange={(e) => setForm({ ...form, port: parseInt(e.target.value) || 0 })}
                />
              </div>}

              <p className="border-t border-border/60 pt-3 text-[11px] text-muted-foreground">
                Private registries are not supported yet, so the image must be one anyone
                can pull.
              </p>
            </div>
          )}
        </Step>

        <Step
          index={3}
          total={4}
          title="Name and server"
          state={stepState(Boolean(form.name.trim() && form.serverId), sourceConfigured)}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-2">
              <Label htmlFor="name">App name</Label>
              <Input
                id="name"
                placeholder="backend-api"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                disabled={!sourceConfigured}
              />
            </div>

            <div className="grid gap-2">
              <Label htmlFor="server">Target server</Label>
              <Select
                value={form.serverId}
                onValueChange={(v) => {
                  if (v === '__connect_server__') {
                    router.push('/dashboard/servers');
                    return;
                  }
                  // A database picked for one server may not be reachable from the next.
                  setForm({ ...form, serverId: v, databaseId: '' });
                }}
                disabled={!sourceConfigured}
              >
                <SelectTrigger id="server">
                  <SelectValue placeholder="Select server" />
                </SelectTrigger>
                <SelectContent>
                  {servers.map((s: any) => (
                    <SelectItem key={s.id} value={s.id} disabled={!s.setupReady}>
                      <span className="flex items-center gap-2">
                        <Icon icon={getOsIcon(s.os)} className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">
                          {s.name}
                          {!s.setupReady ? ' (setting up…)' : ''}
                        </span>
                      </span>
                    </SelectItem>
                  ))}
                  {!serversLoading && servers.length === 0 && (
                    <SelectItem value="__connect_server__" className="cursor-pointer">
                      <span className="flex items-center gap-2">
                        <Icon icon="tabler:server-2" className="h-3.5 w-3.5" />
                        Connect or buy a server
                      </span>
                    </SelectItem>
                  )}
                </SelectContent>
              </Select>
            </div>

            {/* "No website" lives under the domain, where the question comes up:
                someone deploying a bot reaches this field with nothing to put in it. */}
            {form.background && source !== 'compose' ? (
              <div className="grid gap-2 sm:col-span-2">
                <Label>Domain</Label>
                <div className="flex items-center gap-3 rounded-md border border-border bg-muted/30 px-3 py-2.5">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10">
                    <Icon icon="tabler:world-off" className="h-4 w-4 text-primary" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-medium text-foreground">Runs in the background</p>
                    <p className="text-[11px] text-muted-foreground">
                      No website, like a bot or a queue worker. Symplax checks that it keeps running.
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 shrink-0 px-2.5 text-[10px] bg-emerald-500/10 text-emerald-600 hover:bg-emerald-500/20 hover:text-emerald-600 dark:text-emerald-400 dark:hover:text-emerald-400"
                    onClick={() => setForm({ ...form, background: false })}
                  >
                    Add a domain
                  </Button>
                </div>
              </div>
            ) : (
              <div className="grid gap-2 sm:col-span-2">
                <div className="flex items-baseline justify-between gap-3">
                  <Label htmlFor="domain">Domain (optional)</Label>
                  {source !== 'compose' && sourceConfigured && (
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 text-[12px] font-medium text-primary underline-offset-2 hover:underline"
                      onClick={() => setForm({ ...form, background: true, domain: '' })}
                    >
                      <Icon icon="tabler:world-off" className="h-3.5 w-3.5" />
                      No website?
                    </button>
                  )}
                </div>
                <Input
                  id="domain"
                  placeholder="app.example.com"
                  value={form.domain}
                  onChange={(e) => setForm({ ...form, domain: e.target.value })}
                  disabled={!sourceConfigured}
                />
                {/* Once a domain is typed, the hint below it says what matters about it. */}
                {(domainError || !form.domain) && (
                  <p
                    className={`text-[11px] ${
                      domainError ? 'text-destructive' : 'text-muted-foreground'
                    }`}
                  >
                    {domainError || (
                      <>
                        Leave blank for a {selfHosted ? 'temporary' : 'free'}{' '}
                        <span className="font-medium text-emerald-600 dark:text-emerald-400">
                          {previewSubdomain(form.name) || 'yourapp'}.
                          {freeZoneFor(selfHosted, servers.find((s: any) => s.id === form.serverId)?.ipAddress) ?? '<server-ip>.sslip.io'}
                        </span>
                        {selfHosted && ' address'}
                      </>
                    )}
                  </p>
                )}
                {form.domain && !domainError && (
                  <DomainPointingHint domain={form.domain.trim().toLowerCase()} serverId={form.serverId} />
                )}
              </div>
            )}
          </div>
        </Step>

        <Step
          index={4}
          total={4}
          title="Environment"
          state={stepState(false, Boolean(form.serverId))}
          isLast
        >
          <div className="space-y-4">
            {source === 'repo' && (
              <div className="grid gap-2">
                <Label>
                  Database <span className="font-normal text-muted-foreground">(optional)</span>
                </Label>
                <Select value={form.databaseId || 'none'} onValueChange={(v) => setForm({ ...form, databaseId: v === 'none' ? '' : v })}>
                  <SelectTrigger className="h-10">
                    <SelectValue placeholder="None" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">None</SelectItem>
                    {[...databases]
                      .sort((a, b) => Number(!!dbUnavailable(a, form.serverId)) - Number(!!dbUnavailable(b, form.serverId)))
                      .map((d) => {
                        const style = engineStyle(d.engine);
                        const reason = dbUnavailable(d, form.serverId);
                        return (
                          <SelectItem key={d.id} value={d.id} disabled={!!reason}>
                            <span className="flex items-center gap-2">
                              <Icon icon={style.icon} className={`h-4 w-4 shrink-0 ${style.color}`} />
                              <span>{d.name}</span>
                              <span className="text-xs text-muted-foreground">
                                {reason ?? [style.label, d.version, d.server?.id !== form.serverId ? `on ${d.server?.name}` : ''].filter(Boolean).join(' ')}
                              </span>
                            </span>
                          </SelectItem>
                        );
                      })}
                  </SelectContent>
                </Select>
                {(() => {
                  const picked = databases.find((d) => d.id === form.databaseId);
                  if (!picked) return null;
                  const key = databaseEnvKey(picked.engine);
                  return (
                    <p className={`text-[11px] ${key in form.envVars ? 'text-warning' : 'text-muted-foreground'}`}>
                      {key in form.envVars
                        ? `Replaces the ${key} you added below with this database's address.`
                        : `Sets ${key} for you, with the address that works from this server.`}
                    </p>
                  );
                })()}
              </div>
            )}

            <EnvVarManager initialVars={form.envVars} onChange={handleEnvVarsChange} />

            {/* Always offered for a repo, not only when one was suggested. The
                release command runs before the new version starts, so an app that
                cannot boot without its migrations needs it set on the very first
                deploy, and it used to appear here only after Symplax had guessed
                one, with settings (after a deploy) as the only other place. */}
            {source === 'repo' && (
              <div className="grid gap-2">
                <Label htmlFor="release">
                  Release command <span className="font-normal text-muted-foreground">(optional)</span>
                </Label>
                <Input
                  id="release"
                  value={form.releaseCommand}
                  onChange={(e) => setForm({ ...form, releaseCommand: e.target.value })}
                  placeholder="e.g. npx prisma migrate deploy"
                  className="font-mono text-sm"
                />
              </div>
            )}
          </div>
        </Step>
      </div>

      <div className="z-10 flex w-full shrink-0 flex-row items-center gap-4 border-t bg-card p-6">
        <Button variant="outline" className="flex-1" type="button" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          className="flex-1 focus-ring-pulse"
          type="button"
          onClick={handleDeploy}
          disabled={!canDeploy}
          title={deployBlockedReason || undefined}
        >
          {isDeploying ? (
            <>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Deploying...
            </>
          ) : (
            deployBlockedReason || 'Start Deployment'
          )}
        </Button>
      </div>
    </div>
  );
}
