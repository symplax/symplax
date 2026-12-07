'use client';

import { useEffect, useState, useCallback, useRef } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import {
  ChevronRight,
  Folder,
  Loader2,
  AlertCircle,
  Home,
  RefreshCw,
  FolderPlus,
  FolderOpen,
  Search,
  Copy,
  Check,
  ChevronLeft,
} from 'lucide-react';
import { Icon } from '@iconify/react';
import { motion, AnimatePresence } from 'framer-motion';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable';
import { useServerExplorer } from '@/hooks/useServerExplorer';
import { useProjects } from '@/hooks/useProjects';
import type { FileEntry, Project } from '@/lib/api-types';
import PageBreadcrumb from '@/components/ui/page-breadcrumb';
import { showToast } from '@/lib/toast-utils';
import { usePlanGate } from '@/hooks/usePlanGate';
import { UpgradeModal } from '@/components/ui/UpgradeModal';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';

// ── File icon helper ────────────────────────────────────────────────────────

const FILE_ICON_MAP: Record<string, string> = {
  '.js': 'mdi:language-javascript',
  '.ts': 'mdi:language-typescript',
  '.tsx': 'mdi:language-typescript',
  '.jsx': 'mdi:react',
  '.py': 'mdi:language-python',
  '.json': 'mdi:code-json',
  '.md': 'mdi:language-markdown',
  '.css': 'mdi:language-css3',
  '.html': 'mdi:language-html5',
  '.yml': 'mdi:file-cog-outline',
  '.yaml': 'mdi:file-cog-outline',
  '.toml': 'mdi:file-cog-outline',
  '.sh': 'mdi:console',
  '.bash': 'mdi:console',
  '.log': 'mdi:text-long',
  '.txt': 'mdi:text-long',
  '.env.example': 'mdi:file-lock-outline',
  '.gitignore': 'mdi:git',
  '.dockerignore': 'mdi:docker',
  Dockerfile: 'mdi:docker',
};

function getFileIcon(name: string): string {
  if (FILE_ICON_MAP[name]) return FILE_ICON_MAP[name];
  const ext = '.' + name.split('.').pop()?.toLowerCase();
  return FILE_ICON_MAP[ext] || 'mdi:file-outline';
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getLanguage(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase() || '';
  const langMap: Record<string, string> = {
    js: 'javascript',
    ts: 'typescript',
    tsx: 'typescript',
    jsx: 'javascript',
    py: 'python',
    json: 'json',
    md: 'markdown',
    css: 'css',
    html: 'html',
    yml: 'yaml',
    yaml: 'yaml',
    sh: 'bash',
    bash: 'bash',
    toml: 'toml',
    sql: 'sql',
    rs: 'rust',
    go: 'go',
    rb: 'ruby',
    java: 'java',
    c: 'c',
    cpp: 'cpp',
    h: 'c',
    conf: 'text',
    cfg: 'text',
    ini: 'ini',
    xml: 'xml',
  };
  return langMap[ext] || 'text';
}

// Heuristic to detect app-like directories
const APP_MARKERS = [
  'package.json',
  'requirements.txt',
  'Pipfile',
  'pyproject.toml',
  'Cargo.toml',
  'go.mod',
  'Gemfile',
  'composer.json',
  'pom.xml',
  'Makefile',
  'Dockerfile',
  'docker-compose.yml',
  'docker-compose.yaml',
  '.git',
];

// ── Register as Project Dialog ──────────────────────────────────────────────

function RegisterProjectDialog({
  serverId,
  currentPath,
  suggestedName,
  isAppDir,
  onCreated,
}: {
  serverId: string;
  currentPath: string;
  suggestedName: string;
  isAppDir: boolean;
  onCreated: (project: Project) => void;
}) {
  const { createProject, loading } = useProjects();
  const { limitData, clearLimit, openLimit } = usePlanGate();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(suggestedName);

  useEffect(() => {
    setName(suggestedName);
  }, [suggestedName]);

  const handleCreate = async () => {
    try {
      const project = await createProject({
        name,
        rootPath: currentPath,
        serverId,
      });
      if (project) {
        onCreated(project);
        setOpen(false);
      }
    } catch (err) {
      if ((err as any).error === 'PLAN_LIMIT_REACHED') {
        setOpen(false);
        openLimit((err as any).responseData);
      }
    }
  };

  return (
    <>
    <TooltipProvider delayDuration={200}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span tabIndex={!isAppDir ? 0 : undefined}>
            <Dialog open={open} onOpenChange={setOpen}>
              <DialogTrigger asChild>
                <Button
                  size="sm"
                  variant={isAppDir ? 'default' : 'outline'}
                  className={`gap-1.5 ${!isAppDir ? 'opacity-50' : ''}`}
                >
                  <FolderPlus className="h-4 w-4" />
                  Register as Project
                </Button>
              </DialogTrigger>
              <DialogContent className="sm:max-w-md">
                <DialogHeader>
                  <DialogTitle>Register as Project</DialogTitle>
                  <DialogDescription>
                    Save this directory as a managed project for quick access and future write operations.
                  </DialogDescription>
                </DialogHeader>
                <div className="space-y-4 py-2">
                  <div className="space-y-2">
                    <Label htmlFor="project-name">Project Name</Label>
                    <Input
                      id="project-name"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="my-app"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label>Root Path</Label>
                    <div className="rounded-md border border-border bg-muted/30 px-3 py-2 font-mono text-sm text-muted-foreground">
                      {currentPath}
                    </div>
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="outline" onClick={() => setOpen(false)}>
                    Cancel
                  </Button>
                  <Button onClick={handleCreate} disabled={!name.trim() || loading}>
                    {loading ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
                    Create Project
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </span>
        </TooltipTrigger>
        {!isAppDir && (
          <TooltipContent side="bottom" className="max-w-[220px] text-center text-xs">
            No app files detected in this directory. You can still register it if you want.
          </TooltipContent>
        )}
      </Tooltip>
    </TooltipProvider>
    <UpgradeModal data={limitData} onClose={clearLimit} />
    </>
  );
}

// ── Main component ──────────────────────────────────────────────────────────

export default function ServerExplorerPage() {
  const params = useParams();
  const router = useRouter();
  const serverId = Array.isArray(params?.id) ? params.id[0] : params?.id;

  const { browse, browseFile, loading, error, setError } = useServerExplorer();
  const { getProjects } = useProjects();

  const [serverName, setServerName] = useState<string>('Server');
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [currentPath, setCurrentPath] = useState(''); // empty = root view
  const [fileContent, setFileContent] = useState<string | null>(null);
  const [activeFile, setActiveFile] = useState<string | null>(null);
  const [fileSize, setFileSize] = useState<number>(0);
  const [loadingDir, setLoadingDir] = useState(false);
  const [loadingFile, setLoadingFile] = useState(false);
  const [isAppDir, setIsAppDir] = useState(false);
  const [registeredProjects, setRegisteredProjects] = useState<Project[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [copied, setCopied] = useState(false);

  // Track the latest requested path to discard stale responses
  const latestPathRef = useRef(currentPath);

  // Load server name + registered projects
  useEffect(() => {
    if (!serverId) return;
    (async () => {
      const projects = await getProjects(serverId);
      setRegisteredProjects(projects);
      // Fetch server name for breadcrumb
      try {
        const { apiCall } = await import('@/lib/api');
        const res = await apiCall<{ server: { name: string } }>(`/servers/${serverId}`);
        if (res?.server?.name) setServerName(res.server.name);
      } catch { /* fall back to 'Server' */ }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId]);


  const loadDir = useCallback(
    async (path: string) => {
      if (!serverId) return;
      latestPathRef.current = path;
      setLoadingDir(true);
      setError(null);

      const result = await browse(serverId, path);

      // Ignore stale response if user already navigated elsewhere
      if (latestPathRef.current !== path) return;
      if (result) {
        setEntries(result);
        const names = new Set(result.map((e) => e.name));
        setIsAppDir(APP_MARKERS.some((m) => names.has(m)));
      }
      setLoadingDir(false);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [serverId]
  );

  // Initial load & path changes
  useEffect(() => {
    loadDir(currentPath);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPath]);

  const handleFolderClick = (name: string) => {
    // At root level, entries have absolute paths as names (e.g. "/home")
    const newPath = currentPath === '' ? name : `${currentPath}/${name}`;
    setCurrentPath(newPath);
    setFileContent(null);
    setActiveFile(null);
  };

  const handleFileClick = async (name: string) => {
    if (!serverId) return;
    const filePath = currentPath === '' ? name : `${currentPath}/${name}`;
    setActiveFile(filePath);
    setLoadingFile(true);
    setFileContent(null);
    setError(null);

    const result = await browseFile(serverId, filePath);
    if (result) {
      setFileContent(result.content);
      setFileSize(result.size);
    }
    setLoadingFile(false);
  };

  const handleCopy = () => {
    if (!fileContent) return;
    navigator.clipboard.writeText(fileContent);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
    showToast.success('Copied', 'File content copied to clipboard');
  };

  // Matches backend ALLOWED_ROOTS
  const ALLOWED_ROOTS = ['/root', '/home', '/var/www', '/opt', '/srv', '/etc/nginx'];

  const navigateUp = () => {
    if (!currentPath || loadingDir || loading) return;

    if (ALLOWED_ROOTS.includes(currentPath)) {
      navigateToRoot();
      return;
    }

    const parts = currentPath.split('/').filter(Boolean);
    parts.pop();
    const newPath = parts.length > 0 ? '/' + parts.join('/') : '';
    setCurrentPath(newPath);
    setFileContent(null);
    setActiveFile(null);
  };

  const navigateToRoot = () => {
    if (loadingDir || loading) return;
    setCurrentPath('');
    setFileContent(null);
    setActiveFile(null);
  };

  const navigateToCrumb = (index: number) => {
    if (loadingDir || loading) return;
    const parts = currentPath.split('/').filter(Boolean);
    const newPath = '/' + parts.slice(0, index + 1).join('/');

    // Prevent navigating to restricted parent directories like /etc or /var
    const isAllowed = ALLOWED_ROOTS.some((r) => newPath === r || newPath.startsWith(r + '/'));
    if (!isAllowed) {
      navigateToRoot();
      return;
    }

    setCurrentPath(newPath);
    setFileContent(null);
    setActiveFile(null);
  };

  // Check if current directory is already a registered project
  const matchingProject = registeredProjects.find((p) => p.rootPath === currentPath);

  const handleProjectCreated = (project: Project) => {
    setRegisteredProjects((prev) => [project, ...prev]);
    // Navigate to the project's managed file explorer
    router.push(`/dashboard/servers/${serverId}/projects/${project.id}/files`);
  };

  const breadcrumbs = currentPath.split('/').filter(Boolean);
  const isRootView = currentPath === '';

  // ── Render ──────────────────────────────────────────────────────────────

  return (
    <div className="min-w-0 space-y-4 overflow-hidden">
      {/* Breadcrumb */}
      <div className="flex items-center gap-3">
        <PageBreadcrumb
          items={[
            { label: 'Servers', href: '/dashboard/servers' },
            { label: serverName, href: `/dashboard/servers/${serverId}` },
            { label: 'Explorer' },
          ]}
        />
      </div>

      <div className="flex items-center justify-between">
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold text-foreground">Server Explorer</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {isRootView ? 'Browse safe directories on your server' : 'Read-only discovery mode'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {/* Show "Register as Project" when we're inside a dir that looks like an app */}
          {!isRootView && !matchingProject && serverId && (
            <RegisterProjectDialog
              serverId={serverId}
              currentPath={currentPath}
              suggestedName={currentPath.split('/').filter(Boolean).pop() || 'my-app'}
              isAppDir={isAppDir}
              onCreated={handleProjectCreated}
            />
          )}
          {/* Show link to managed project if this dir is already registered */}
          {matchingProject && (
            <Button size="sm" variant="outline" className="gap-1.5" asChild>
              <Link href={`/dashboard/servers/${serverId}/projects/${matchingProject.id}/files`}>
                <FolderOpen className="h-4 w-4" />
                Open Managed Project
              </Link>
            </Button>
          )}
          <Button variant="ghost" size="icon" className="h-8 w-8"
            onClick={() => loadDir(currentPath)} disabled={loadingDir || loading}>
            <RefreshCw className={`h-4 w-4 ${loadingDir || loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      {/* Breadcrumbs - Modern Nav Style */}
      <div className="flex h-11 items-center gap-1 rounded-xl border border-white/5 bg-muted/20 px-4 shadow-sm backdrop-blur-md">
        <button
          onClick={navigateToRoot}
          className="flex items-center gap-2 text-muted-foreground transition-colors hover:text-primary"
        >
          <Home className="h-4 w-4" />
          <span className="text-xs font-semibold uppercase tracking-wider">Root</span>
        </button>
        {breadcrumbs.map((crumb, i) => (
          <div key={i} className="flex items-center gap-1">
            <ChevronRight className="h-3.5 w-3.5 text-muted-foreground/30" />
            <button
              onClick={() => navigateToCrumb(i)}
              className="rounded-md px-2 py-1 text-xs font-medium text-foreground/70 transition-colors hover:bg-white/5 hover:text-primary"
            >
              {crumb}
            </button>
          </div>
        ))}
        {isRootView && (
          <span className="ml-auto text-[10px] font-semibold uppercase tracking-widest text-muted-foreground">
            Agent Protected
          </span>
        )}
      </div>

      {/* Error */}
      {error && (
        <div className="flex items-start gap-2 rounded-lg bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Registered projects quick-access (shown at root view) */}
      {isRootView && registeredProjects.length > 0 && (
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground shrink-0">Projects:</span>
          {registeredProjects.map((project) => (
            <Link key={project.id}
              href={`/dashboard/servers/${serverId}/projects/${project.id}/files`}
              className="flex items-center gap-1.5 rounded-lg border border-border bg-muted/40 px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:border-primary/30 hover:bg-primary/5 hover:text-primary">
              <FolderOpen className="h-3 w-3" />
              {project.name}
            </Link>
          ))}
        </div>
      )}

      {/* Main layout: directory list + file viewer */}
      <div
        className="flex min-w-0 gap-4"
        style={{ height: 'calc(100vh - 280px)', minHeight: '600px' }}
      >
        <ResizablePanelGroup direction="horizontal" className="rounded-lg border border-border">
          {/* Left: Directory listing */}
          <ResizablePanel defaultSize={25} minSize={20} maxSize={40}>
            <div className="flex h-full flex-col overflow-hidden border-r border-border bg-card">
              <div className="flex items-center gap-2 border-b border-border bg-muted/40 px-4 py-2">
                <Search className="h-3.5 w-3.5 text-muted-foreground" />
                <input
                  type="text"
                  placeholder="Filter files…"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
                />
                <span className="text-[10px] text-muted-foreground">
                  {loadingDir || loading
                    ? '…'
                    : isRootView
                      ? 'Safe directories'
                      : `${entries.length} items`}
                </span>
              </div>

              <div className="flex-1 overflow-y-auto">
                <AnimatePresence mode="popLayout">
                  <motion.div
                    key={currentPath}
                    initial={{ opacity: 0, x: -10 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: 10 }}
                    transition={{ duration: 0.2, ease: 'easeOut' }}
                    className="flex flex-col"
                  >
                    {/* Back button when in subfolder */}
                    {!isRootView && (
                      <button
                        onClick={navigateUp}
                        disabled={loadingDir || loading}
                        className="flex w-full items-center gap-2.5 border-b border-border/10 px-4 py-2.5 text-sm text-muted-foreground transition-colors hover:bg-muted/50 disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <ChevronLeft className="h-4 w-4" />
                        <span className="font-mono">..</span>
                      </button>
                    )}

                    {loadingDir || loading ? (
                      <div className="space-y-1 p-2">
                        {[...Array(8)].map((_, i) => (
                          <div key={i} className="flex items-center gap-2.5 rounded px-4 py-2.5">
                            <Skeleton className="h-4 w-4 shrink-0 rounded" />
                            <Skeleton
                              className="h-4 rounded"
                              style={{ width: [128, 176, 112, 152, 96, 144, 120, 160][i] }}
                            />
                          </div>
                        ))}
                      </div>
                    ) : entries.length === 0 ? (
                      <div className="py-12 text-center text-sm text-muted-foreground">
                        <Icon
                          icon="mdi:folder-open-outline"
                          className="mx-auto mb-2 h-8 w-8 opacity-20"
                        />
                        {isRootView ? 'No accessible directories' : 'Empty directory'}
                      </div>
                    ) : (
                      <div className="flex flex-col py-1">
                        {entries
                          .filter(
                            (e) =>
                              !searchQuery ||
                              e.name.toLowerCase().includes(searchQuery.toLowerCase())
                          )
                          .sort((a, b) => {
                            if (a.type === 'directory' && b.type !== 'directory') return -1;
                            if (a.type !== 'directory' && b.type === 'directory') return 1;
                            return a.name.localeCompare(b.name);
                          })
                          .map((entry, idx) => {
                            const entryPath = isRootView
                              ? entry.name
                              : `${currentPath}/${entry.name}`;
                            const isActive = activeFile === entryPath;
                            const isRegistered = registeredProjects.some(
                              (p) => p.rootPath === entryPath
                            );
                            const containedProjects =
                              entry.type === 'directory'
                                ? registeredProjects.filter(
                                    (p) =>
                                      p.rootPath !== entryPath &&
                                      p.rootPath.startsWith(entryPath + '/')
                                  )
                                : [];

                            return (
                              <motion.button
                                initial={{ opacity: 0, y: 5 }}
                                animate={{ opacity: 1, y: 0 }}
                                transition={{ delay: idx * 0.02 }}
                                key={entry.name}
                                onClick={() =>
                                  entry.type === 'directory'
                                    ? handleFolderClick(entry.name)
                                    : handleFileClick(entry.name)
                                }
                                className={`group flex w-full items-center gap-2.5 px-4 py-2 text-left text-sm transition-all duration-200 hover:bg-muted/50 ${
                                  isActive ? 'bg-primary/10 text-primary' : 'text-foreground'
                                }`}
                              >
                                {entry.type === 'directory' ? (
                                  <Folder
                                    className={`h-4 w-4 shrink-0 transition-transform duration-200 group-hover:scale-110 ${isActive ? 'text-primary' : 'text-warning'}`}
                                  />
                                ) : (
                                  <Icon
                                    icon={getFileIcon(entry.name)}
                                    className={`h-4.5 w-4.5 shrink-0 transition-transform duration-200 group-hover:scale-110 ${isActive ? 'text-primary' : 'text-muted-foreground'}`}
                                  />
                                )}
                                <span className="min-w-0 flex-1 truncate font-medium tracking-tight">
                                  {entry.name}
                                </span>
                                {isRegistered && (
                                  <Badge
                                    variant="outline"
                                    className="shrink-0 scale-90 border-primary/40 bg-primary/5 text-[9px] font-bold text-primary group-hover:bg-primary/10"
                                  >
                                    project
                                  </Badge>
                                )}
                                {!isRegistered && containedProjects.length > 0 && (
                                  <Badge
                                    variant="secondary"
                                    className="shrink-0 scale-90 text-[9px] font-bold"
                                  >
                                    {containedProjects.length}
                                  </Badge>
                                )}
                                {entry.type === 'file' && entry.size !== undefined && (
                                  <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground group-hover:text-foreground/70">
                                    {formatSize(entry.size)}
                                  </span>
                                )}
                                {entry.type === 'directory' && (
                                  <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-0 transition-all group-hover:translate-x-0.5 group-hover:opacity-40" />
                                )}
                              </motion.button>
                            );
                          })}
                      </div>
                    )}
                  </motion.div>
                </AnimatePresence>
              </div>
            </div>
          </ResizablePanel>

          <ResizableHandle withHandle className="w-1.5 bg-border/40 hover:bg-primary/20" />

          {/* Right: File viewer */}
          <ResizablePanel defaultSize={75}>
            <div className="h-full overflow-hidden bg-black">
              <AnimatePresence mode="wait">
                {loadingFile ? (
                  <motion.div
                    key="loading"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    className="flex h-full flex-col items-center justify-center gap-3"
                  >
                    <Loader2 className="h-8 w-8 animate-spin text-primary/40" />
                    <p className="font-mono text-xs text-muted-foreground">Decrypting bits…</p>
                  </motion.div>
                ) : fileContent !== null && activeFile ? (
                  <motion.div
                    key={activeFile}
                    initial={{ opacity: 0, y: 5 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="flex h-full flex-col"
                  >
                    {/* File header */}
                    <div className="flex items-center justify-between border-b border-white/5 bg-white/5 px-4 py-2">
                      <div className="flex items-center gap-2.5">
                        <Icon
                          icon={getFileIcon(activeFile.split('/').pop() || '')}
                          className="h-4.5 w-4.5 text-muted-foreground"
                        />
                        <span className="font-mono text-xs font-medium text-foreground/90">
                          {activeFile.split('/').pop()}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 text-muted-foreground hover:bg-white/10 hover:text-foreground"
                          onClick={handleCopy}
                        >
                          {copied ? (
                            <Check className="h-3.5 w-3.5 text-emerald-500" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                        </Button>
                        <div className="mx-1 h-4 w-px bg-white/10" />
                        <Badge
                          variant="outline"
                          className="border-white/10 py-0 font-mono text-[10px] text-muted-foreground"
                        >
                          {getLanguage(activeFile.split('/').pop() || '')}
                        </Badge>
                        <Badge
                          variant="outline"
                          className="border-white/10 py-0 font-mono text-[10px] text-muted-foreground"
                        >
                          {formatSize(fileSize)}
                        </Badge>
                      </div>
                    </div>

                    {/* File content */}
                    <div className="custom-scrollbar flex-1 overflow-auto">
                      <pre className="min-w-fit p-4 font-mono text-xs leading-6 selection:bg-primary/30">
                        {fileContent.split('\n').map((line, i) => (
                          <div
                            key={i}
                            className="group relative flex whitespace-pre transition-colors hover:bg-white/5"
                          >
                            <span className="mr-6 inline-block w-8 select-none text-right font-mono text-white/20 transition-colors group-hover:text-white/40">
                              {i + 1}
                            </span>
                            <span className="text-[#c9d1d9]">{line}</span>
                          </div>
                        ))}
                      </pre>
                    </div>
                  </motion.div>
                ) : (
                  <motion.div
                    key="empty"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    className="flex h-full flex-col items-center justify-center gap-4 text-center"
                  >
                    <div className="relative">
                      <div className="absolute -inset-4 animate-pulse rounded-full bg-primary/5 blur-xl" />
                      <Icon
                        icon="mdi:script-text-outline"
                        className="relative h-16 w-16 text-muted-foreground/10"
                      />
                    </div>
                    <div className="max-w-sm space-y-1.5 px-6">
                      <p className="text-sm font-semibold tracking-tight text-foreground/80">
                        Discovery Mode
                      </p>
                      <p className="text-xs leading-relaxed text-muted-foreground/60">
                        Select a file to preview its contents. Connect a project to enable write
                        operations and advanced management tools.
                      </p>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>
    </div>
  );
}
