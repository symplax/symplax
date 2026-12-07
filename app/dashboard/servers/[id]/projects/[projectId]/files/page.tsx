'use client';

import { useEffect, useState, useCallback } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import {
  ChevronRight,
  Folder,
  Loader2,
  AlertCircle,
  Home,
  RefreshCw,
  Search,
} from 'lucide-react';
import { Icon } from '@iconify/react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { useProjects } from '@/hooks/useProjects';
import type { Project, FileEntry } from '@/lib/api-types';
import PageBreadcrumb from '@/components/ui/page-breadcrumb';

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
  // Exact match
  if (FILE_ICON_MAP[name]) return FILE_ICON_MAP[name];
  // Extension match
  const ext = '.' + name.split('.').pop()?.toLowerCase();
  return FILE_ICON_MAP[ext] || 'mdi:file-outline';
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// ── Language detection for syntax coloring hint ─────────────────────────────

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
  };
  return langMap[ext] || 'text';
}

// ── Main component ──────────────────────────────────────────────────────────

export default function ProjectFileExplorerPage() {
  const params = useParams();
  const serverId = Array.isArray(params?.id) ? params.id[0] : params?.id;
  const projectId = Array.isArray(params?.projectId) ? params.projectId[0] : params?.projectId;

  const { getProject, listDirectory, readFile, error, setError } = useProjects();

  const [project, setProject] = useState<Project | null>(null);
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [currentPath, setCurrentPath] = useState('');
  const [fileContent, setFileContent] = useState<string | null>(null);
  const [activeFile, setActiveFile] = useState<string | null>(null);
  const [fileSize, setFileSize] = useState<number>(0);
  const [loadingDir, setLoadingDir] = useState(false);
  const [loadingFile, setLoadingFile] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');

  // Load project info
  useEffect(() => {
    if (!projectId) return;
    (async () => {
      const p = await getProject(projectId);
      setProject(p);
      setInitialLoading(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  // Load directory on path change
  const loadDir = useCallback(
    async (path: string) => {
      if (!projectId) return;
      setLoadingDir(true);
      setError(null);
      const result = await listDirectory(projectId, path);
      if (result) {
        setEntries(result);
      }
      setLoadingDir(false);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [projectId]
  );

  useEffect(() => {
    if (project) {
      loadDir(currentPath);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, currentPath]);

  const handleFolderClick = (name: string) => {
    const newPath = currentPath ? `${currentPath}/${name}` : name;
    setCurrentPath(newPath);
    setFileContent(null);
    setActiveFile(null);
  };

  const handleFileClick = async (name: string) => {
    if (!projectId) return;
    const relPath = currentPath ? `${currentPath}/${name}` : name;
    setActiveFile(relPath);
    setLoadingFile(true);
    setFileContent(null);
    setError(null);

    const result = await readFile(projectId, relPath);
    if (result) {
      setFileContent(result.content);
      setFileSize(result.size);
    }
    setLoadingFile(false);
  };

  const navigateUp = () => {
    const parts = currentPath.split('/').filter(Boolean);
    parts.pop();
    setCurrentPath(parts.join('/'));
    setFileContent(null);
    setActiveFile(null);
  };

  const navigateToRoot = () => {
    setCurrentPath('');
    setFileContent(null);
    setActiveFile(null);
  };

  const breadcrumbs = currentPath.split('/').filter(Boolean);

  // ── Render ──────────────────────────────────────────────────────────────

  if (initialLoading) {
    return (
      <div className="space-y-4">
        {/* Page breadcrumb */}
        <div className="flex items-center gap-2">
          <Skeleton className="h-4 w-16" />
          <Skeleton className="h-4 w-3 rounded" />
          <Skeleton className="h-4 w-20" />
          <Skeleton className="h-4 w-3 rounded" />
          <Skeleton className="h-4 w-24" />
        </div>
        {/* Title + refresh */}
        <div className="flex items-center justify-between">
          <div className="space-y-1.5">
            <Skeleton className="h-7 w-48" />
            <Skeleton className="h-3 w-64" />
          </div>
          <Skeleton className="h-9 w-24 rounded-lg" />
        </div>
        {/* Path breadcrumb bar */}
        <Skeleton className="h-10 w-full rounded-lg" />
        {/* Two-column file browser */}
        <div className="flex gap-4" style={{ minHeight: '500px' }}>
          <Skeleton className="w-80 shrink-0 rounded-lg" />
          <Skeleton className="flex-1 rounded-lg" />
        </div>
      </div>
    );
  }

  if (!project) {
    return (
      <div className="space-y-4">
        <p className="text-sm text-destructive">Project not found.</p>
        <Button asChild variant="outline">
          <Link href={`/dashboard/servers/${serverId}`}>Back to server</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Breadcrumb */}
      <PageBreadcrumb
        items={[
          { label: 'Servers', href: '/dashboard/servers' },
          { label: 'Server', href: `/dashboard/servers/${serverId}` },
          { label: 'Explorer', href: `/dashboard/servers/${serverId}/files` },
          { label: project.name },
        ]}
      />

      <div className="flex items-center justify-between">
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold text-foreground">{project.name}</h1>
          <p className="truncate font-mono text-xs text-muted-foreground">{project.rootPath}</p>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => loadDir(currentPath)}
          disabled={loadingDir}
        >
          <RefreshCw className={`mr-1.5 h-4 w-4 ${loadingDir ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      {/* Breadcrumbs */}
      <div className="flex items-center gap-1 rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm">
        <button
          onClick={navigateToRoot}
          className="flex items-center gap-1 text-primary hover:underline"
        >
          <Home className="h-3.5 w-3.5" />
          <span className="font-medium">{project.name}</span>
        </button>
        {breadcrumbs.map((crumb, i) => (
          <span key={i} className="flex items-center gap-1">
            <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
            <button
              onClick={() => {
                const newPath = breadcrumbs.slice(0, i + 1).join('/');
                setCurrentPath(newPath);
                setFileContent(null);
                setActiveFile(null);
              }}
              className="text-primary hover:underline"
            >
              {crumb}
            </button>
          </span>
        ))}
      </div>

      {/* Error */}
      {error && (
        <div className="flex items-start gap-2 rounded-lg bg-destructive/10 px-4 py-3 text-sm text-destructive">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Main layout: directory list + file viewer */}
      <div className="flex gap-4" style={{ minHeight: '500px' }}>
        {/* Left: Directory listing */}
        <div className="w-80 shrink-0 overflow-hidden rounded-lg border border-border">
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
              {loadingDir ? '…' : `${entries.length} items`}
            </span>
          </div>

          <div className="max-h-[600px] overflow-y-auto">
            {/* Back button when in subfolder */}
            {currentPath && (
              <button
                onClick={navigateUp}
                className="flex w-full items-center gap-2.5 border-b border-border/50 px-4 py-2.5 text-sm text-muted-foreground transition-colors hover:bg-muted/50"
              >
                <Icon icon="mdi:arrow-up" className="h-4 w-4" />
                <span>..</span>
              </button>
            )}

            {loadingDir ? (
              <div className="space-y-1 p-2">
                {[...Array(8)].map((_, i) => (
                  <div key={i} className="flex items-center gap-2.5 rounded px-4 py-2">
                    <Skeleton className="h-4 w-4 shrink-0 rounded" />
                    <Skeleton
                      className="h-4 rounded"
                      style={{ width: [128, 176, 112, 152, 96, 144, 120, 160][i] }}
                    />
                  </div>
                ))}
              </div>
            ) : entries.length === 0 ? (
              <div className="py-8 text-center text-sm text-muted-foreground">Empty directory</div>
            ) : (
              <>
                {/* Folders first, then files */}
                {entries
                  .filter(
                    (e) => !searchQuery || e.name.toLowerCase().includes(searchQuery.toLowerCase())
                  )
                  .sort((a, b) => {
                    if (a.type === 'directory' && b.type !== 'directory') return -1;
                    if (a.type !== 'directory' && b.type === 'directory') return 1;
                    return a.name.localeCompare(b.name);
                  })
                  .map((entry) => {
                    const entryPath = currentPath ? `${currentPath}/${entry.name}` : entry.name;
                    const isActive = activeFile === entryPath;

                    return (
                      <button
                        key={entry.name}
                        onClick={() =>
                          entry.type === 'directory'
                            ? handleFolderClick(entry.name)
                            : handleFileClick(entry.name)
                        }
                        className={`flex w-full items-center gap-2.5 px-4 py-2 text-left text-sm transition-colors hover:bg-muted/50 ${
                          isActive ? 'bg-primary/10 text-primary' : 'text-foreground'
                        }`}
                      >
                        {entry.type === 'directory' ? (
                          <Folder className="h-4 w-4 shrink-0 text-warning" />
                        ) : (
                          <Icon
                            icon={getFileIcon(entry.name)}
                            className="h-4 w-4 shrink-0 text-muted-foreground"
                          />
                        )}
                        <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                        {entry.type === 'file' && entry.size !== undefined && (
                          <span className="shrink-0 text-xs text-muted-foreground">
                            {formatSize(entry.size)}
                          </span>
                        )}
                        {entry.type === 'directory' && (
                          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                        )}
                      </button>
                    );
                  })}
              </>
            )}
          </div>
        </div>

        {/* Right: File viewer */}
        <div className="flex-1 overflow-hidden rounded-lg border border-border">
          {loadingFile ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 bg-black">
              <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
              <p className="text-sm text-muted-foreground">Reading file…</p>
            </div>
          ) : fileContent !== null && activeFile ? (
            <div className="flex h-full flex-col">
              {/* File header */}
              <div className="flex items-center justify-between border-b border-border bg-muted/40 px-4 py-2.5">
                <div className="flex items-center gap-2">
                  <Icon
                    icon={getFileIcon(activeFile.split('/').pop() || '')}
                    className="h-4 w-4 text-muted-foreground"
                  />
                  <span className="text-sm font-medium text-foreground">
                    {activeFile.split('/').pop()}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant="outline" className="text-xs font-normal">
                    {getLanguage(activeFile.split('/').pop() || '')}
                  </Badge>
                  <Badge variant="outline" className="text-xs font-normal">
                    {formatSize(fileSize)}
                  </Badge>
                </div>
              </div>

              {/* File content */}
              <pre className="flex-1 overflow-auto bg-black p-4 font-mono text-xs leading-5 text-[#c9d1d9]">
                {fileContent.split('\n').map((line, i) => (
                  <div key={i} className="hover:bg-white/5">
                    <span className="mr-4 inline-block w-8 select-none text-right text-[#484f58]">
                      {i + 1}
                    </span>
                    {line}
                  </div>
                ))}
              </pre>
            </div>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 bg-black/50">
              <Icon icon="mdi:file-eye-outline" className="h-10 w-10 text-muted-foreground/30" />
              <p className="text-sm text-muted-foreground">Select a file to view its contents</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
