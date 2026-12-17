import React, { useState, useEffect, useRef } from 'react';
import { Search, ChevronRight, Folder, GitBranch, Loader2, Check, Plus } from 'lucide-react';
import { Icon } from '@iconify/react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import Link from 'next/link';
import { apiCall } from '@/lib/api';
import { useAuth } from '@/context/AuthContext';
import { useInstance } from '@/hooks/useInstance';
import { showToast } from '@/lib/toast-utils';
import { filterDeployablePaths, pathLabel, pathValue } from '@/lib/filter-deployable-paths';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

interface Repo {
  id: number;
  name: string;
  full_name: string;
  html_url: string;
  description: string;
  updated_at: string;
  default_branch: string;
}

interface InstallationOption {
  installationId: string;
  accountLogin: string | null;
  accountType: string | null;
  url: string;
}

interface RepoSelectionMeta {
  language: string | null;
  port?: number;
  suggestedReleaseCommand?: string | null;
}

interface GitHubRepoSelectorProps {
  onSelect: (repo: Repo, branch: string, rootPath: string, meta?: RepoSelectionMeta) => void;
  /**
   * Hides the root directory field and its "deployable apps" suggestions.
   *
   * That scan answers "which folders hold app code", which is the right
   * question for a repository deploy and the wrong one for a compose import,
   * where the folders that matter are the ones holding a compose file. A
   * compose-only folder has no Dockerfile or manifest, so it never appeared in
   * the list and could not be picked at all. The compose step supplies its own
   * folder picker instead.
   */
  hideRootPath?: boolean;
}

// Detected-language -> brand icon for the suggestion chips.
const LANG_ICON: Record<string, string> = {
  Node: 'logos:nodejs-icon',
  React: 'logos:react',
  'Next.js': 'logos:nextjs-icon',
  Nuxt: 'logos:nuxt-icon',
  NestJS: 'logos:nestjs',
  Python: 'logos:python',
  Go: 'logos:go',
  Ruby: 'logos:ruby',
  PHP: 'logos:php',
  Laravel: 'logos:laravel',
  Rust: 'logos:rust',
  Java: 'logos:java',
  Static: 'logos:html-5',
  Docker: 'logos:docker-icon',
};

export function GitHubRepoSelector({ onSelect, hideRootPath }: GitHubRepoSelectorProps) {
  const { user } = useAuth();
  // A fresh self-hosted install has no GitHub app until an admin sets one up in Settings.
  // Asking GitHub to connect before that has nothing to open, so say so instead.
  const instance = useInstance();
  const githubNotSetUp = instance.github === false;
  const [repos, setRepos] = useState<Repo[]>([]);
  const [loading, setLoading] = useState(true);
  const [needsConnection, setNeedsConnection] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [hasInstallation, setHasInstallation] = useState(false);
  const [installationOptions, setInstallationOptions] = useState<InstallationOption[] | null>(null);
  const [loadingInstallations, setLoadingInstallations] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const pickerRef = useRef<HTMLSpanElement>(null);
  const [search, setSearch] = useState('');
  const [selectedRepo, setSelectedRepo] = useState<Repo | null>(null);
  const [branches, setBranches] = useState<any[]>([]);
  const [selectedBranch, setSelectedBranch] = useState('main');
  const [rootPath, setRootPath] = useState('');
  const [scanning, setScanning] = useState(false);
  const [suggestedPaths, setSuggestedPaths] = useState<any[]>([]);
  const [showAllPaths, setShowAllPaths] = useState(false);

  useEffect(() => {
    fetchRepos();
  }, []);

  const fetchRepos = async () => {
    setLoading(true);
    setNeedsConnection(false);
    setFetchError(null);
    try {
      const data = await apiCall('/github/repos') as { repos: Repo[]; source: 'app' | 'oauth'; hasInstallation: boolean };
      setRepos(data.repos || []);
      setHasInstallation(!!data.hasInstallation);
    } catch (error: any) {
      // .code is the machine-readable code (e.g. GITHUB_SCOPE_REQUIRED); .error
      // is just the human-readable message - checking .error first here meant
      // this comparison could never actually match, since apiCall previously
      // didn't even surface .code onto the thrown error at all.
      const code = (error as any)?.code;
      if (error?.status === 401 || code === 'GITHUB_SCOPE_REQUIRED' || code === 'GITHUB_NOT_CONNECTED') {
        setNeedsConnection(true);
      } else if (code === 'GITHUB_UNREACHABLE' || error?.message?.includes('ECONNRESET') || error?.message?.includes('ETIMEDOUT')) {
        setFetchError('Could not reach GitHub. Check your connection and try again.');
      } else {
        setFetchError(error?.message || 'Failed to load repositories.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleConnect = async () => {
    try {
      setLoading(true);
      const data = await apiCall('/github/app/install') as { url: string };
      if (data.url) {
        window.location.href = data.url;
      }
    } catch (error: any) {
      console.error('Failed to initiate GitHub connection:', error);
      showToast.error('Could not open GitHub', error?.message || 'Try again in a moment.');
      setLoading(false);
    }
  };

  // Closes the picker on any click outside it. Deliberately not using Radix
  // Popover here - nested inside the "Deploy New Application" sheet, its own
  // portal/dismiss logic fought with the sheet's focus trap and closed the
  // picker the instant you clicked anything inside it, including its own
  // items. A plain ref-based outside-click check sidesteps that entirely.
  useEffect(() => {
    if (!pickerOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setPickerOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [pickerOpen]);

  // "Can't find your repository?" - sends a not-yet-installed (OAuth-only)
  // user to install the App for the first time (same as "Connect GitHub
  // repos", how an existing OAuth user naturally migrates with no forced
  // re-connect), or shows an already-installed user a picker of every
  // installation they have PLUS "install on another account" - always the
  // picker, even with just one, since auto-redirecting straight through on a
  // single installation would leave no way to ever add a second one.
  const handleAdjustPermissions = async () => {
    if (!hasInstallation) {
      handleConnect();
      return;
    }
    if (pickerOpen) {
      setPickerOpen(false);
      return;
    }
    setPickerOpen(true);
    setLoadingInstallations(true);
    try {
      const data = await apiCall('/github/app/configure') as { installations: InstallationOption[] };
      setInstallationOptions(data.installations);
    } catch (error) {
      console.error('Failed to load GitHub App installations:', error);
      setPickerOpen(false);
    } finally {
      setLoadingInstallations(false);
    }
  };

  const lastReportedRef = useRef<string>('');

  // Reactively notify parent of selection changes safely
  useEffect(() => {
    if (selectedRepo && selectedBranch) {
      // Include the scan size so we re-report once suggestions (with port/release meta) load.
      const currentSelection = `${selectedRepo.id}-${selectedBranch}-${rootPath}-${suggestedPaths.length}`;
      if (lastReportedRef.current !== currentSelection) {
        lastReportedRef.current = currentSelection;
        const match = suggestedPaths.find((p) => (p.path === '.' ? '' : p.path) === rootPath);
        const meta = match
          ? { language: match.language ?? null, port: match.port, suggestedReleaseCommand: match.suggestedReleaseCommand ?? null }
          : undefined;
        // Run in next tick to avoid React state dispatch mid-render issues
        setTimeout(() => {
          onSelect(selectedRepo, selectedBranch, rootPath, meta);
        }, 0);
      }
    }
  }, [selectedRepo, selectedBranch, rootPath, suggestedPaths, onSelect]);

  const handleRepoSelect = async (repo: Repo) => {
    setSelectedRepo(repo);
    setSelectedBranch(repo.default_branch || 'main');
    setScanning(true);
    try {

      const branchesData = await apiCall(`/github/repos/${repo.full_name}/branches`);
      if (Array.isArray(branchesData)) {
        setBranches(branchesData);
      }

      // Scan for backend folders
      // Skipped when the caller hides the suggestions. The scan walks the
      // repository to find folders holding app code, which is real work and a
      // real GitHub request, and compose ignores the answer entirely: it needs
      // folders holding a compose file, which it looks up itself.
      const folders = hideRootPath ? [] : await apiCall(`/github/repos/${repo.full_name}/scan`);
      if (Array.isArray(folders)) {
        setSuggestedPaths(folders);
      }
    } catch (error) {
      console.error('Failed to fetch repo details:', error);
    } finally {
      setScanning(false);
    }
  };

  // The folders live on a branch, so picking another branch asks again. Answers that arrive after a newer pick are
  // dropped, so a slow scan of the old branch cannot overwrite the new one.
  const scanSeq = useRef(0);
  const handleBranchChange = async (branch: string) => {
    setSelectedBranch(branch);
    if (!selectedRepo || hideRootPath || branch === selectedBranch) return;
    const seq = ++scanSeq.current;
    setScanning(true);
    try {
      const folders = await apiCall(`/github/repos/${selectedRepo.full_name}/scan?branch=${encodeURIComponent(branch)}`);
      if (seq !== scanSeq.current || !Array.isArray(folders)) return;
      // A folder taken from the old list that this branch does not have is no longer a choice.
      const value = (p: any) => (p.path === '.' ? '' : p.path);
      if (suggestedPaths.some((p) => value(p) === rootPath) && !folders.some((p: any) => value(p) === rootPath)) setRootPath('');
      setSuggestedPaths(folders);
    } catch (error) {
      console.error('Failed to scan the branch:', error);
    } finally {
      if (seq === scanSeq.current) setScanning(false);
    }
  };

  const filteredRepos = repos.filter((r) =>
    r.full_name.toLowerCase().includes(search.toLowerCase())
  );

  // The suggestion matching the current root path - drives the "Detected: …" preview.
  const selectedSuggestion = suggestedPaths.find(
    (p) => (p.path === '.' ? '' : p.path) === rootPath
  );

  if (!selectedRepo) {
    return (
      <div className="space-y-4">
        <div className="relative">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder="Search repositories..."
            className="pl-9"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            disabled={needsConnection}
          />
        </div>

        {needsConnection ? (
          <>
            <div className="rounded-xl border border-border bg-gradient-to-b from-background to-primary/[0.04] px-6 py-10">
              <div className="flex flex-col items-center text-center">
                <div className="mb-7 flex h-[72px] w-[72px] items-center justify-center rounded-full bg-background shadow-lg shadow-primary/10">
                  <Icon icon="mdi:github" className="h-12 w-12 text-primary dark:text-white" />
                </div>

                {githubNotSetUp ? (
                  <>
                    <p className="text-base font-semibold text-foreground">GitHub is not set up on this install yet</p>
                    <p className="mt-1.5 mb-6 max-w-sm text-sm text-muted-foreground">
                      {user?.isAdmin
                        ? 'Set it up once in Settings, then come back here to pick a repository.'
                        : 'An admin needs to set it up in Settings first. Until then you can paste a Git URL instead.'}
                    </p>
                    {user?.isAdmin && (
                      <Button asChild className="h-12 gap-2 px-7 text-[15px] font-semibold">
                        <Link href="/dashboard/settings?tab=github">Set up GitHub</Link>
                      </Button>
                    )}
                  </>
                ) : (
                  <Button type="button" onClick={handleConnect} className="h-12 gap-2 px-7 text-[15px] font-semibold">
                    Connect GitHub repositories
                  </Button>
                )}
              </div>
            </div>
          </>
        ) : (
        <ScrollArea className="h-[300px] rounded-md border border-border bg-background">
          {loading ? (
            <div className="flex h-full items-center justify-center p-8">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          ) : fetchError ? (
            <div className="flex h-full flex-col items-center justify-center p-8 text-center space-y-3">
              <Icon icon="tabler:wifi-off" className="h-8 w-8 text-muted-foreground/30" />
              <div className="space-y-1">
                <p className="text-sm font-medium text-muted-foreground">Failed to load repositories</p>
                <p className="text-xs text-muted-foreground/60 max-w-[220px]">{fetchError}</p>
              </div>
              <Button type="button" size="sm" variant="outline" onClick={fetchRepos}>
                Try again
              </Button>
            </div>
          ) : filteredRepos.length > 0 ? (
            <div className="divide-y divide-border">
              {filteredRepos.map((repo) => (
                <button
                  key={repo.id}
                  type="button"
                  onClick={() => handleRepoSelect(repo)}
                  className="flex w-full items-center justify-between p-4 text-left transition-colors hover:bg-accent"
                >
                  <div className="flex items-center gap-3">
                    <Icon icon="mdi:github" className="h-5 w-5 text-muted-foreground" />
                    <div>
                      <p className="text-sm font-medium leading-none">{repo.full_name}</p>
                      <p className="mt-1 line-clamp-1 text-xs text-muted-foreground">
                        {repo.description || 'No description'}
                      </p>
                    </div>
                  </div>
                  <ChevronRight className="h-4 w-4 text-muted-foreground" />
                </button>
              ))}
            </div>
          ) : (
            <div className="flex h-full flex-col items-center justify-center p-8 text-center">
              <p className="text-sm text-muted-foreground">No repositories found.</p>
            </div>
          )}
        </ScrollArea>
        )}

        {!loading && !needsConnection && !fetchError && (
          <div className="text-center text-xs text-muted-foreground">
            Can&apos;t find your repository?{' '}
            <span ref={pickerRef} className="relative inline-block text-left">
              <button
                type="button"
                onClick={handleAdjustPermissions}
                className="font-medium text-primary hover:underline"
              >
                Adjust GitHub App permissions
              </button>
              {pickerOpen && (
                <div className="absolute left-1/2 top-full z-50 mt-2 w-64 -translate-x-1/2 rounded-md border border-border bg-popover p-1 text-left shadow-md">
                  {loadingInstallations ? (
                    <div className="flex items-center justify-center gap-2 py-3 text-xs text-muted-foreground">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading…
                    </div>
                  ) : (
                    <>
                      <p className="px-2 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                        Choose an account
                      </p>
                      {(installationOptions || []).map((inst) => (
                        <a
                          key={inst.installationId}
                          href={inst.url}
                          className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors hover:bg-accent"
                        >
                          <Icon icon="mdi:github" className="h-4 w-4 shrink-0 text-muted-foreground" />
                          <span className="truncate">{inst.accountLogin || `Installation ${inst.installationId}`}</span>
                        </a>
                      ))}
                      <div className="my-1 h-px bg-border" />
                      <button
                        type="button"
                        onClick={handleConnect}
                        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-primary transition-colors hover:bg-accent"
                      >
                        <Plus className="h-3.5 w-3.5 shrink-0" /> Install on another account
                      </button>
                    </>
                  )}
                </div>
              )}
            </span>
          </div>
        )}
      </div>
    );
  }

  // The root directory box filters the suggestions beneath it.
  const visiblePaths = filterDeployablePaths(suggestedPaths, rootPath);
  const isFiltering = visiblePaths.length !== suggestedPaths.length;

  return (
    <div className="space-y-6 duration-300 animate-in slide-in-from-right-4">
      <div className="flex items-center gap-3 rounded-lg border border-border bg-muted/30 p-4">
        <div className="rounded-full bg-background p-2">
          <Icon icon="mdi:github" className="h-5 w-5" />
        </div>
        <div className="flex-1 overflow-hidden">
          <h4 className="truncate text-sm font-semibold">{selectedRepo.full_name}</h4>
          <button
            type="button"
            onClick={() => setSelectedRepo(null)}
            className="text-[10px] font-medium uppercase tracking-wider text-emerald-500 hover:underline"
          >
            Change Repository
          </button>
        </div>
      </div>

      <div className="grid gap-4">
        <div className="space-y-2">
          <Label className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
            Deployment Branch
          </Label>
          <Select value={selectedBranch} onValueChange={handleBranchChange}>
            <SelectTrigger className="w-full">
              <div className="flex items-center">
                <GitBranch className="mr-2 h-4 w-4" />
                <SelectValue placeholder="Select branch" />
              </div>
            </SelectTrigger>
            <SelectContent>
              {branches.map((b) => (
                <SelectItem key={b.name} value={b.name}>
                  {b.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {!hideRootPath && (
        <>
        <div className="space-y-2">
          <Label className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
            Root Directory
          </Label>
          <div className="relative">
            <Folder className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="./"
              className="pl-9"
              value={rootPath}
              onChange={(e) => setRootPath(e.target.value)}
              onKeyDown={(e) => {
                // Enter takes the first match, so a typed filter does not need a click.
                if (e.key === 'Enter' && isFiltering && visiblePaths.length > 0) {
                  e.preventDefault();
                  setRootPath(pathValue(visiblePaths[0]));
                }
              }}
            />
          </div>

          {scanning ? (
            <div className="flex items-center gap-2 py-1 text-[11px] text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" />
              Scanning your repo for deployable apps…
            </div>
          ) : suggestedPaths.length > 0 ? (
            <div className="space-y-2 pt-1">
              <p className="text-[11px] font-medium text-muted-foreground">
                {isFiltering
                  ? visiblePaths.length > 0
                    ? `${visiblePaths.length} of ${suggestedPaths.length} match, pick one:`
                    : 'No deployable app matches. The path will be used as typed.'
                  : `${suggestedPaths.length} deployable ${suggestedPaths.length === 1 ? 'app' : 'apps'} found, pick one:`}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {(showAllPaths ? visiblePaths : visiblePaths.slice(0, 12)).map((p) => {
                  const val = pathValue(p);
                  const isSel = rootPath === val;
                  // Always show the LANGUAGE icon (Node stays Node even with a Dockerfile).
                  // "Docker" only wins when no language was detected (Dockerfile-only folder).
                  // The Dockerfile fact is surfaced in the Detected preview, not the chip.
                  const iconName = p.language ? LANG_ICON[p.language] : undefined;
                  return (
                    <button
                      type="button"
                      key={p.path}
                      onClick={() => setRootPath(val)}
                      title={p.language ? `${p.language}${p.hasDockerfile ? ' · Dockerfile' : ''}` : undefined}
                      className={`flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-left transition-colors ${
                        isSel
                          ? 'border-emerald-500 bg-emerald-500/10'
                          : 'border-border hover:bg-accent'
                      }`}
                    >
                      {iconName ? (
                        <Icon icon={iconName} className="h-3.5 w-3.5 shrink-0" />
                      ) : (
                        <Folder className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                      )}
                      <span className="text-[11px] font-medium">
                        {pathLabel(p)}
                      </span>
                      {isSel && <Check className="h-3 w-3 shrink-0 text-emerald-500" />}
                    </button>
                  );
                })}
                {!showAllPaths && visiblePaths.length > 12 && (
                  <button
                    type="button"
                    onClick={() => setShowAllPaths(true)}
                    className="rounded-lg border border-dashed border-border px-2 py-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent"
                  >
                    +{visiblePaths.length - 12} more
                  </button>
                )}
              </div>

              {/* Detected preview for the current selection */}
              {selectedSuggestion && (
                <div className="flex items-center gap-2 rounded-md border border-border bg-muted/30 px-2.5 py-1.5 text-[11px]">
                  {selectedSuggestion.language && LANG_ICON[selectedSuggestion.language] ? (
                    <Icon icon={LANG_ICON[selectedSuggestion.language]} className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <Check className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                  )}
                  <span className="text-muted-foreground">
                    Detected{' '}
                    <strong className="text-foreground">{selectedSuggestion.language ?? 'app'}</strong>
                    {selectedSuggestion.hasDockerfile ? ' · Dockerfile' : ' · auto-build'}
                  </span>
                </div>
              )}
            </div>
          ) : (
            <p className="pt-1 text-[11px] text-muted-foreground">
              No sub-apps detected — we'll deploy from the repository root.
            </p>
          )}
        </div>
        </>
        )}
      </div>
    </div>
  );
}
