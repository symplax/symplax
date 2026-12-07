'use client';

import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import {
  RefreshCw, Download, Search, X, Loader2, Terminal, WifiOff,
  Maximize2, Minimize2, Copy, Check, WrapText,
  AlignJustify, ChevronsDown, Radio,
} from 'lucide-react';
import { useSocket } from '@/context/SocketContext';

const API_BASE = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api').replace(/\/api\/?$/, '');

// ── Types ─────────────────────────────────────────────────────────────────────

type Level = 'ERROR' | 'WARN' | 'INFO' | 'DEBUG' | 'UNKNOWN';
type FetchStatus = 'idle' | 'queuing' | 'pending' | 'completed' | 'failed' | 'timeout';
type TailOption = 100 | 500 | 1000 | 5000;

interface LogLine {
  ts: string | null;
  tsRaw: Date | null;
  level: Level;
  method: string | null;
  status: number | null;
  message: string;
  raw: string;
  lineNo: number;
  isJson: boolean;
  jsonData?: any;
}

interface GroupedLine {
  line: LogLine;
  count: number;
}

interface AppRuntimeLogsProps {
  serverId: string;
  deploymentId: string;
  containerName?: string;
  appStatus?: string;
  crashLogs?: { src: string; msg: string }[] | null;
  autoLive?: boolean;
  restartSignal?: number;
}

// ── Constants ─────────────────────────────────────────────────────────────────

const POLL_INTERVAL   = 1000; // matches the agent's own 1s action-poll cadence - polling faster wouldn't help
const MAX_TIMEOUT     = 90000;
const AUTO_REFRESH_MS = 15000;
const TAIL_OPTIONS: TailOption[] = [100, 500, 1000, 5000];
const CACHE_TTL_MS    = 5 * 60 * 1000;
const MAX_LIVE_LINES  = 5000; // cap live buffer to prevent memory bloat

// ── Cache helpers ─────────────────────────────────────────────────────────────

interface CacheEntry { raw: string; savedAt: number; }

function cacheKey(container: string, tail: number) {
  return `symplax:logs:${container}:${tail}`;
}

function readCache(container: string, tail: number): LogLine[] | null {
  try {
    const raw = localStorage.getItem(cacheKey(container, tail));
    if (!raw) return null;
    const entry: CacheEntry = JSON.parse(raw);
    if (Date.now() - entry.savedAt > CACHE_TTL_MS) { localStorage.removeItem(cacheKey(container, tail)); return null; }
    let n = 0;
    return entry.raw.split('\n').filter(l => l.trim()).map((l) => parseLine(l, ++n)).filter(l => !shouldHideRuntimeLine(l.message));
  } catch { return null; }
}

function writeCache(container: string, tail: number, raw: string) {
  try {
    localStorage.setItem(cacheKey(container, tail), JSON.stringify({ raw, savedAt: Date.now() } satisfies CacheEntry));
  } catch { /* quota exceeded , skip */ }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*[mGKHF]/g, '');

function shouldHideRuntimeLine(msg: string): boolean {
  if (!msg.trim()) return true;
  // Docker "No such container" errors - container may not be ready yet
  if (/No such container:/i.test(msg)) return true;
  // npm/yarn script runner header lines: "> package@1.0.0 start"
  if (/^>\s+[\w._/-]+@[\d.]+\s+\w/.test(msg)) return true;
  // npm/yarn command echo lines: "> node index.js"
  if (/^>\s+(node|bun|deno|ts-node|python\d*|ruby|php|java|npx)\s+/i.test(msg)) return true;
  // npm restart noise - SIGTERM is expected during container restart, not an app error
  if (/npm error signal SIGTERM/i.test(msg)) return true;
  if (/npm error command failed/i.test(msg)) return true;
  if (/npm error command sh -c/i.test(msg)) return true;
  if (/npm error path \/app/i.test(msg)) return true;
  if (/npm error A complete log of this run/i.test(msg)) return true;
  if (/npm warn config production/i.test(msg)) return true;
  return false;
}

function isContainerMissingError(raw: string): boolean {
  return /No such container:/i.test(raw);
}

function tryParseJson(s: string): { ok: boolean; data?: any } {
  const trimmed = s.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return { ok: false };
  try { return { ok: true, data: JSON.parse(trimmed) }; } catch { return { ok: false }; }
}

/**
 * Severity for a container log line.
 *
 * `src` is the channel the line arrived on and is the only signal the container
 * actually gives us. Text matching alone was wrong in both directions: n8n
 * prints "Error tracking disabled because this release is older than 6 weeks"
 * on stdout every boot - an informational line about Sentry being off - and it
 * was rendered as ERROR, which made a healthy app look broken.
 *
 * So the channel decides, and the text only refines. On stderr a line is at
 * least a warning, because plenty of tools log ordinary progress there, but it
 * is promoted to ERROR when the text agrees. On stdout the text can classify
 * freely except that it can no longer invent an ERROR.
 */
function detectLevel(line: string, src?: 'stdout' | 'stderr'): Level {
  if (!line) return 'UNKNOWN';
  const l = line.toLowerCase();

  // A level the line states about itself, not the word appearing in a sentence.
  // Two forms count, and the distinction matters: a *delimiter* after the word
  // ("ERROR:", "[error]", "error |"), or an all-caps token, which is how a log
  // prefix is conventionally written. Whitespace deliberately does not count -
  // allowing it is what made "Error tracking disabled…" read as an error, since
  // that is "Error" followed by a space like any other sentence.
  const declaresError =
    /(^|[\s[(|])(error|fatal|critical|panic)([\]):|,]|$)/.test(l) ||
    /(^|[\s[(|])(ERROR|FATAL|CRITICAL|PANIC)\b/.test(line) ||
    /\b(uncaught|unhandled)\s+(exception|rejection|error)\b/.test(l) ||
    /level=(error|fatal)/.test(l);

  if (src === 'stderr') return declaresError ? 'ERROR' : 'WARN';

  if (declaresError) return 'ERROR';
  if (/\b(warn|warning|deprecated|deprecationwarning)\b/.test(l)) return 'WARN';
  if (/\b(debug|trace|verbose)\b/.test(l)) return 'DEBUG';
  if (/\b(info|get |post |put |patch |delete |head |returned|listening|started|ready|connected)\b/.test(l)) return 'INFO';
  return 'UNKNOWN';
}

function extractHttp(msg: string) {
  const m = msg.match(/\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/);
  const s = msg.match(/\b([1-5]\d{2})\b/);
  return { method: m?.[1] ?? null, status: s ? parseInt(s[1]) : null };
}

function parseLine(raw: string, lineNo: number, src?: 'stdout' | 'stderr'): LogLine {
  const cleaned = stripAnsi(raw);
  const dockerTs = cleaned.match(/^(\d{4}-\d{2}-\d{2}T[\d:.]+Z)\s+([\s\S]*)$/);

  let ts: string | null = null;
  let tsRaw: Date | null = null;
  let message = cleaned;

  if (dockerTs) {
    const date = new Date(dockerTs[1]);
    if (!isNaN(date.getTime())) {
      ts = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
      tsRaw = date;
    }
    message = dockerTs[2].trim();
  } else {
    const embedded = cleaned.match(/(\d{2}:\d{2}:\d{2})/);
    if (embedded) ts = embedded[1];
  }

  const { method, status } = extractHttp(message);
  const jsonResult = tryParseJson(message);

  return { ts, tsRaw, level: detectLevel(message, src), method, status, message, raw: cleaned, lineNo, isJson: jsonResult.ok, jsonData: jsonResult.data };
}

function groupLines(lines: LogLine[]): GroupedLine[] {
  const result: GroupedLine[] = [];
  for (const line of lines) {
    const last = result[result.length - 1];
    if (last && last.line.message === line.message && last.line.level === line.level) {
      last.count++;
    } else {
      result.push({ line, count: 1 });
    }
  }
  return result;
}

function relativeTime(date: Date | null): string {
  if (!date) return '';
  const diff = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diff < 5) return 'just now';
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  return `${Math.floor(diff / 3600)}h ago`;
}

// ── Level / method config ─────────────────────────────────────────────────────

const LEVEL_CFG: Record<Level, { badge: string; row: string; text: string; btn: string }> = {
  ERROR:   { badge: 'bg-red-500/15 text-red-600 dark:text-red-400 border-red-500/30',         row: 'bg-red-500/5 border-l-2 border-l-red-500/40',     text: 'text-red-700 dark:text-red-300/90',     btn: 'bg-red-500/10 text-red-600 dark:text-red-400 border-red-400/30 hover:bg-red-500/20' },
  WARN:    { badge: 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30', row: 'bg-amber-500/5 border-l-2 border-l-amber-500/40', text: 'text-amber-700 dark:text-amber-300/90',  btn: 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-400/30 hover:bg-amber-500/20' },
  DEBUG:   { badge: 'bg-zinc-100 dark:bg-foreground/10 text-zinc-400 dark:text-zinc-500 border-zinc-200 dark:border-border/40', row: '', text: 'text-zinc-400 dark:text-zinc-600', btn: 'bg-zinc-100 dark:bg-muted text-zinc-500 border-zinc-200 dark:border-border hover:bg-zinc-200 dark:hover:bg-foreground/10' },
  INFO:    { badge: 'bg-sky-500/10 text-sky-700 dark:text-sky-400 border-sky-500/20',         row: '',                                                text: 'text-zinc-700 dark:text-zinc-300',      btn: 'bg-sky-500/10 text-sky-600 dark:text-sky-400 border-sky-400/30 hover:bg-sky-500/20' },
  UNKNOWN: { badge: 'bg-zinc-100 dark:bg-muted/50 text-zinc-400 dark:text-zinc-600 border-zinc-200 dark:border-border', row: '', text: 'text-zinc-500 dark:text-zinc-500', btn: 'bg-zinc-100 dark:bg-muted text-zinc-400 dark:text-zinc-600 border-zinc-200 dark:border-border hover:bg-zinc-200 dark:hover:bg-foreground/10' },
};

const METHOD_COLOR: Record<string, string> = {
  GET: 'text-emerald-600 dark:text-emerald-400', POST: 'text-sky-600 dark:text-sky-400',
  PUT: 'text-amber-600 dark:text-amber-400', PATCH: 'text-purple-600 dark:text-purple-400',
  DELETE: 'text-red-600 dark:text-red-400', HEAD: 'text-zinc-500', OPTIONS: 'text-zinc-500',
};

function statusColor(s: number | null) {
  if (!s) return 'text-zinc-400 dark:text-zinc-500';
  if (s < 300) return 'text-emerald-600 dark:text-emerald-400';
  if (s < 400) return 'text-sky-600 dark:text-sky-400';
  if (s < 500) return 'text-amber-600 dark:text-amber-400';
  return 'text-red-600 dark:text-red-400';
}

// ── Sub-components ────────────────────────────────────────────────────────────


function highlight(text: string, query: string) {
  if (!query) return <>{text}</>;
  const parts = text.split(new RegExp(`(${query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'));
  return <>{parts.map((p, i) => p.toLowerCase() === query.toLowerCase() ? <mark key={i} className="rounded-sm bg-yellow-300/50 dark:bg-yellow-400/30 px-0.5 text-yellow-900 dark:text-yellow-200 font-semibold not-italic">{p}</mark> : p)}</>;
}

// ── Main component ────────────────────────────────────────────────────────────

export default function AppRuntimeLogs({ serverId, deploymentId, containerName, appStatus, crashLogs, autoLive, restartSignal }: AppRuntimeLogsProps) {
  const resolvedContainer = containerName || `symplax_app_${deploymentId}`;
  // If the app has never successfully deployed, there's no container to fetch logs from
  const neverDeployed = appStatus?.toLowerCase() === 'failed' && !containerName;
  const { socket } = useSocket();

  const [tail, setTail]                 = useState<TailOption>(500);

  // Seed from cache immediately , no spinner on first render if data exists
  const cachedLines = readCache(resolvedContainer, 500);
  const [lines, setLines]               = useState<LogLine[]>(() => cachedLines ?? []);
  const [status, setStatus]             = useState<FetchStatus>(() => cachedLines ? 'completed' : 'idle');
  const [lastUpdated, setLastUpdated]   = useState<Date | null>(null);

  const [error, setError]               = useState('');
  const [search, setSearch]             = useState('');
  const [levelFilter, setLevelFilter]   = useState<Set<Level>>(new Set());
  const [autoRefresh, setAutoRefresh]   = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [fullscreen, setFullscreen]     = useState(false);
  const [wrap, setWrap]                 = useState(false);
  const [copiedLine, setCopiedLine]     = useState<number | null>(null);
  const [copiedContainer, setCopiedContainer] = useState(false);
  // For crash mode we don't auto-scroll - user reads top-down
  const [atBottom, setAtBottom]         = useState(!neverDeployed);
  const [expandedJson, setExpandedJson] = useState<Set<number>>(new Set());

  // Live streaming state
  const [isLive, setIsLive]             = useState(false);

  // Auto-start live mode when parent requests it (e.g. after restart)
  useEffect(() => {
    if (autoLive && !isLive) startStream();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoLive]);

  // Inject a synthetic separator line when a restart is triggered
  useEffect(() => {
    if (!restartSignal) return;
    const separator = parseLine('--- Container restarting ---', ++lineCounterRef.current);
    separator.level = 'INFO';
    setLines(prev => [...prev, separator]);
   
  }, [restartSignal]);
  // Global monotonic counter - never resets, guarantees unique keys across restarts/refetches
  const lineCounterRef = useRef(0);
  // Set to true once live stream has pushed at least one line , prevents snapshot
  // fetch from overwriting live lines when it completes late
  const liveHasLinesRef = useRef(false);

  const pollRef       = useRef<ReturnType<typeof setInterval> | null>(null);
  const autoRef       = useRef<ReturnType<typeof setInterval> | null>(null);
  const nowRef        = useRef<ReturnType<typeof setInterval> | null>(null);
  const startTimeRef  = useRef(0);
  const scrollRef     = useRef<HTMLDivElement>(null);
  const fetchLogsRef  = useRef<() => Promise<void>>(async () => {});

  const stopPoll = useCallback(() => {
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
  }, []);

  // ── Live streaming ────────────────────────────────────────────────────────

  const startStream = useCallback(() => {
    if (!socket) return;
    setIsLive(true);
        socket.emit('start-log-stream', { serverId, container: resolvedContainer, tail: 0 });
  }, [socket, serverId, resolvedContainer]);

  const stopStream = useCallback(() => {
    if (!socket) return;
    setIsLive(false);
    socket.emit('stop-log-stream', { serverId, container: resolvedContainer });
  }, [socket, serverId, resolvedContainer]);

  const toggleLive = useCallback(() => {
    isLive ? stopStream() : startStream();
  }, [isLive, startStream, stopStream]);

  // Socket events for live streaming
  useEffect(() => {
    if (!socket) return;

    const handleLine = ({ line, src }: { line: string; src?: 'stdout' | 'stderr' }) => {
      // Container doesn't exist yet (deployment in progress) , ignore silently
      if (isContainerMissingError(line)) return;
      const parsed = parseLine(line, ++lineCounterRef.current, src);
      if (shouldHideRuntimeLine(parsed.message)) return;
      liveHasLinesRef.current = true;
      setLines(prev => {
        const next = [...prev, parsed];
        return next.length > MAX_LIVE_LINES ? next.slice(next.length - MAX_LIVE_LINES) : next;
      });
      setLastUpdated(new Date());
      // Auto-scroll if already at bottom
      const el = scrollRef.current;
      if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 60) {
        requestAnimationFrame(() => { if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight; });
      }
    };

    const handleError = () => {
      setIsLive(false);
      liveHasLinesRef.current = false;
      // Auto-retry after 5s , most errors (ECONNRESET, network blip) are transient
      setTimeout(() => {
        if (socket) {
          setIsLive(true);
                    socket.emit('start-log-stream', { serverId, container: resolvedContainer, tail: 0 });
        }
      }, 5000);
    };

    const handleEnd = () => {
      setIsLive(false);
      liveHasLinesRef.current = false;
    };

    socket.on('log-stream-line', handleLine);
    socket.on('log-stream-error', handleError);
    socket.on('log-stream-end', handleEnd);

    return () => {
      socket.off('log-stream-line', handleLine);
      socket.off('log-stream-error', handleError);
      socket.off('log-stream-end', handleEnd);
    };
  }, [socket]);

  // Stop stream + auto-refresh when tail changes (snapshot will reload)
  useEffect(() => {
    if (isLive) stopStream();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tail]);

  // Cleanup stream on unmount
  useEffect(() => {
    return () => { if (socket && isLive) socket.emit('stop-log-stream', { serverId, container: resolvedContainer }); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Tick relative timestamps every 10s by forcing a re-render
  const [, forceTickUpdate] = useState(0);
  useEffect(() => {
    nowRef.current = setInterval(() => forceTickUpdate(n => n + 1), 10000);
    return () => { if (nowRef.current) clearInterval(nowRef.current); };
  }, []);

  // ESC → exit fullscreen
  useEffect(() => {
    if (!fullscreen) return;
    const fn = (e: KeyboardEvent) => { if (e.key === 'Escape') setFullscreen(false); };
    window.addEventListener('keydown', fn);
    return () => window.removeEventListener('keydown', fn);
  }, [fullscreen]);

  // Track scroll position to show/hide jump-to-bottom button
  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 40);
  }, []);

  const scrollToBottom = useCallback(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, []);

  const copyLine = useCallback((line: LogLine) => {
    navigator.clipboard.writeText(line.raw);
    setCopiedLine(line.lineNo);
    setTimeout(() => setCopiedLine(null), 1500);
  }, []);

  const applyResult = useCallback((raw: string, succeeded: boolean, hasExisting: boolean) => {
    stopPoll();
    setIsRefreshing(false);
    // Container not running yet , treat as empty rather than showing an error
    if (isContainerMissingError(raw)) { setStatus('completed'); return; }
    if (succeeded) {
      writeCache(resolvedContainer, tail, raw);
      // If live stream already has lines in the view, don't replace them with the
      // snapshot , that would wipe whatever real-time lines arrived first.
      if (liveHasLinesRef.current) {
        setStatus('completed');
        return;
      }
      const parsed = raw.split('\n').filter(l => l.trim()).map((l) => parseLine(l, ++lineCounterRef.current)).filter(l => !shouldHideRuntimeLine(l.message));
      setLines(parsed);
      setLastUpdated(new Date());
      setStatus('completed');
      setTimeout(scrollToBottom, 50);
    } else if (!hasExisting) {
      setError('Agent failed to fetch logs.');
      setStatus('failed');
    }
  }, [stopPoll, scrollToBottom, resolvedContainer, tail]);

  const fetchLogs = useCallback(async () => {
    if (pollRef.current) return;
    stopPoll();
    const hasExisting = lines.length > 0;
    // Always treat as background refresh when we have cached data , no spinner ever
    if (hasExisting) {
      setIsRefreshing(true);
    } else {
      // Only show loading state after a short delay to avoid flash on fast agents
      const loadingTimer = setTimeout(() => setStatus('queuing'), 600);
      startTimeRef.current = Date.now();
      // Store timer so we can cancel if result arrives fast
      (fetchLogs as any)._loadingTimer = loadingTimer;
    }
    setError('');
    startTimeRef.current = Date.now();

    try {
      const token = localStorage.getItem('token');
      const url = `${API_BASE}/api/servers/${serverId}/logs?type=docker&container=${encodeURIComponent(resolvedContainer)}&tail=${tail}`;
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json();

      if (!data.success) {
        clearTimeout((fetchLogs as any)._loadingTimer);
        if (!hasExisting) { setError(data.message || 'Failed to queue request'); setStatus('failed'); }
        setIsRefreshing(false); return;
      }

      const actionId = data.actionId;
      if (!hasExisting) {
        clearTimeout((fetchLogs as any)._loadingTimer);
        setStatus('pending');
      }

      // Socket fast-path
      const eventName = `action-result-${actionId}`;
      let socketCleaned = false;
      const cleanSocket = () => { if (!socketCleaned && socket) { socket.off(eventName, handleSocketResult); socketCleaned = true; } };
      const handleSocketResult = (payload: { status: string; result: any }) => {
        cleanSocket(); stopPoll();
        const raw: string = payload.result?.logs || payload.result?.output || payload.result?.content || '';
        applyResult(raw, payload.status === 'completed', hasExisting);
      };
      if (socket) socket.on(eventName, handleSocketResult);

      // HTTP poll fallback
      pollRef.current = setInterval(async () => {
        if (Date.now() - startTimeRef.current > MAX_TIMEOUT) {
          cleanSocket(); stopPoll(); setIsRefreshing(false);
          // Don't show error if live stream has already delivered lines , user can still see logs
          if (!hasExisting && !liveHasLinesRef.current) { setStatus('timeout'); setError('Request timed out — agent may be offline.'); }
          return;
        }
        try {
          const sr = await fetch(`${API_BASE}/api/servers/${serverId}/actions/${actionId}`, { headers: { Authorization: `Bearer ${token}` } });
          const sd = await sr.json();
          const s = sd.action?.status;
          if (s === 'completed' || s === 'failed') {
            cleanSocket();
            const raw: string = sd.action.result?.logs || sd.action.result?.output || sd.action.result?.content || '';
            applyResult(raw, s === 'completed', hasExisting);
          }
        } catch { /* keep polling */ }
      }, POLL_INTERVAL);
    } catch {
      setIsRefreshing(false);
      if (!lines.length) { setError('Network error.'); setStatus('failed'); }
    }
  }, [serverId, resolvedContainer, tail, lines.length, stopPoll, socket, applyResult]);

  useEffect(() => { fetchLogsRef.current = fetchLogs; }, [fetchLogs]);

  useEffect(() => {
    if (neverDeployed) return;
    // Load snapshot first (from cache or agent), then auto-start live stream
    fetchLogsRef.current();
    if (socket) {
      setIsLive(true);
            socket.emit('start-log-stream', { serverId, container: resolvedContainer, tail: 0 });
    }
    return () => {
      stopPoll();
      if (autoRef.current) clearInterval(autoRef.current);
      if (socket) socket.emit('stop-log-stream', { serverId, container: resolvedContainer });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [neverDeployed]);

  // When tail changes , load that tail's cache instantly, then refresh in background
  // Skip entirely when neverDeployed - crash logs come from props, not the agent
  useEffect(() => {
    if (neverDeployed) return;
    const cached = readCache(resolvedContainer, tail);
    if (cached) { setLines(cached); setStatus('completed'); }
    fetchLogsRef.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tail, neverDeployed]);

  useEffect(() => {
    if (autoRef.current) { clearInterval(autoRef.current); autoRef.current = null; }
    if (autoRefresh) { autoRef.current = setInterval(() => fetchLogsRef.current(), AUTO_REFRESH_MS); }
  }, [autoRefresh]);

  const download = () => {
    const blob = new Blob([lines.map(l => l.raw).join('\n')], { type: 'text/plain' });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `${resolvedContainer}.log` });
    a.click(); URL.revokeObjectURL(a.href);
  };

  const toggleLevel = (l: Level) => setLevelFilter(prev => {
    const next = new Set(prev);
    next.has(l) ? next.delete(l) : next.add(l);
    return next;
  });

  const isLoading = !neverDeployed && (status === 'queuing' || status === 'pending') && lines.length === 0;

  const filtered = useMemo(() => {
    let out = lines;
    if (levelFilter.size > 0) out = out.filter(l => levelFilter.has(l.level));
    if (search.trim()) out = out.filter(l => l.raw.toLowerCase().includes(search.toLowerCase()));
    return out;
  }, [lines, levelFilter, search]);

  const grouped = useMemo(() => groupLines(filtered), [filtered]);

  // Convert crash logs → GroupedLine[] so the terminal renders them natively
  const crashLines = useMemo((): GroupedLine[] => {
    if (!crashLogs?.length) return [];
    return crashLogs.map((e, i) => ({
      line: {
        ts: null,
        tsRaw: null,
        level: detectLevel(e.msg ?? '', e.src === 'stderr' ? 'stderr' : 'stdout'),
        method: null,
        status: null,
        message: e.msg ?? '',
        raw: e.msg ?? '',
        lineNo: i + 1,
        isJson: false,
      },
      count: 1,
    }));
  }, [crashLogs]);

  const counts = useMemo(() => {
    const c: Partial<Record<Level, number>> = {};
    const src = neverDeployed ? crashLines.map(g => g.line) : lines;
    for (const l of src) c[l.level] = (c[l.level] ?? 0) + 1;
    return c;
  }, [lines, crashLines, neverDeployed]);

  // When crashed, apply search/level filters to crash lines; otherwise use normal filtered lines
  const displayGrouped = useMemo((): GroupedLine[] => {
    if (!neverDeployed) return grouped;
    let out = crashLines.map(g => g.line);
    if (levelFilter.size > 0) out = out.filter(l => levelFilter.has(l.level));
    if (search.trim()) out = out.filter(l => l.raw.toLowerCase().includes(search.toLowerCase()));
    return groupLines(out);
  }, [neverDeployed, crashLines, grouped, levelFilter, search]);

  const LEVEL_BUTTONS: Level[] = ['ERROR', 'WARN', 'INFO', 'DEBUG'];

  // No-crash failed state (build died before container ran)
  if (neverDeployed && !crashLogs?.length) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-zinc-200 dark:border-border bg-zinc-50 dark:bg-card/40 py-12 text-center">
        <Terminal className="h-5 w-5 text-zinc-400" />
        <p className="text-sm font-medium text-zinc-500">No runtime logs</p>
        <p className="text-xs text-zinc-400">The deployment failed before the app could start. Check <span className="font-medium text-zinc-500">Deploy Logs</span> for details.</p>
      </div>
    );
  }

  const viewer = (
    <div className={`flex flex-col overflow-hidden font-mono ${fullscreen ? 'fixed inset-0 z-[9999] rounded-none' : 'rounded-xl border border-zinc-200 dark:border-border shadow-lg dark:shadow-2xl'} bg-white dark:bg-card`}>

      {/* ── Sticky header group (top bar + filters + column headers) ── */}
      <div className="rounded-t-xl overflow-hidden">

      {/* ── Top bar ── */}
      <div className="flex shrink-0 items-center gap-2.5 border-b border-zinc-200 dark:border-border/80 bg-zinc-50 dark:bg-muted px-4 py-2.5 flex-wrap">
        <Terminal className={`h-3.5 w-3.5 shrink-0 ${neverDeployed ? 'text-red-400' : 'text-zinc-400 dark:text-zinc-600'}`} />
        <span className={`text-[11px] font-medium ${neverDeployed ? 'text-red-400' : 'text-zinc-500 dark:text-zinc-400'}`}>
          {neverDeployed ? 'Crash Output' : 'Runtime Logs'}
        </span>
        {!neverDeployed && (
          <button
            onClick={() => { navigator.clipboard.writeText(resolvedContainer); setCopiedContainer(true); setTimeout(() => setCopiedContainer(false), 2000); }}
            title="Copy container name"
            className="flex items-center gap-1 rounded bg-zinc-100 dark:bg-muted border border-zinc-200 dark:border-border px-2 py-0.5 hover:bg-zinc-200 dark:hover:bg-foreground/10 transition-colors group"
          >
            <span className="text-[10px] font-mono text-zinc-500 dark:text-zinc-400 group-hover:text-zinc-700 dark:group-hover:text-zinc-200 max-w-[180px] truncate">{resolvedContainer}</span>
            {copiedContainer ? <Check className="h-3 w-3 text-emerald-500 shrink-0" /> : <Copy className="h-3 w-3 text-zinc-400 dark:text-zinc-500 shrink-0" />}
          </button>
        )}
        {!neverDeployed && isLive && (
          <span className="flex items-center gap-1 shrink-0">
            <span className="h-1.5 w-1.5 rounded-full bg-red-500 animate-pulse" />
            <span className="text-[10px] font-semibold text-red-500 dark:text-red-400 uppercase tracking-wide">Live</span>
          </span>
        )}
        {!neverDeployed && lastUpdated && !isLive && (
          <span className="text-[10px] text-zinc-400 dark:text-zinc-700 shrink-0 tabular-nums">
            · {relativeTime(lastUpdated)}
          </span>
        )}
        <div className="flex-1" />

        {/* Tail selector - hidden in crash mode (all lines shown) */}
        {!neverDeployed && (
          <div className="flex items-center gap-px rounded border border-zinc-200 dark:border-border overflow-hidden shrink-0">
            {TAIL_OPTIONS.map(t => (
              <button
                key={t}
                onClick={() => setTail(t)}
                className={`px-2 py-0.5 text-[10px] font-medium transition-colors ${tail === t ? 'bg-zinc-800 dark:bg-zinc-200 text-white dark:text-zinc-900' : 'text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-muted bg-transparent'}`}
              >
                {t >= 1000 ? `${t / 1000}k` : t}
              </button>
            ))}
          </div>
        )}

        {/* Search */}
        <div className="relative flex items-center shrink-0">
          <Search className="absolute left-2 h-3 w-3 text-zinc-400 dark:text-zinc-600 pointer-events-none" />
          <input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Filter…"
            className="h-6 w-36 rounded border border-zinc-200 dark:border-border/50 bg-white dark:bg-muted/60 pl-6 pr-6 text-[11px] text-zinc-700 dark:text-zinc-300 placeholder-zinc-400 dark:placeholder-zinc-600 outline-none focus:border-zinc-400 dark:focus:border-zinc-500 transition-colors"
          />
          {search && <button onClick={() => setSearch('')} className="absolute right-1.5 text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-400"><X className="h-3 w-3" /></button>}
        </div>

        {/* Wrap toggle */}
        <button onClick={() => setWrap(v => !v)} title={wrap ? 'Truncate lines' : 'Wrap lines'} className={`rounded p-1.5 transition-colors ${wrap ? 'text-sky-600 dark:text-sky-400 bg-sky-50 dark:bg-sky-900/20' : 'text-zinc-400 dark:text-zinc-600 hover:text-zinc-700 dark:hover:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-muted'}`}>
          {wrap ? <WrapText className="h-3.5 w-3.5" /> : <AlignJustify className="h-3.5 w-3.5" />}
        </button>

        {/* Live stream + auto-refresh + refresh - hidden in crash mode */}
        {!neverDeployed && (
          <>
            <button
              onClick={toggleLive}
              disabled={!socket}
              title={isLive ? 'Stop live stream' : 'Start live log stream (SSH)'}
              className={`flex items-center gap-1.5 rounded px-2 py-0.5 text-[10px] font-medium border transition-colors disabled:opacity-40 ${isLive ? 'bg-red-50 dark:bg-red-500/15 text-red-600 dark:text-red-400 border-red-300 dark:border-red-500/30' : 'border-zinc-200 dark:border-border/50 text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-300 bg-transparent'}`}
            >
              <Radio className={`h-3 w-3 ${isLive ? 'animate-pulse' : ''}`} />
              {isLive ? 'Live' : 'Live'}
            </button>
            <button onClick={() => setAutoRefresh(v => !v)} disabled={isLive} className={`rounded px-2 py-0.5 text-[10px] font-medium border transition-colors disabled:opacity-40 ${autoRefresh ? 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-300 dark:border-emerald-500/25' : 'border-zinc-200 dark:border-border/50 text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-300 bg-transparent'}`}>
              {autoRefresh ? '● Auto' : 'Auto'}
            </button>
            <button onClick={fetchLogs} disabled={isLoading || isRefreshing} title="Refresh" className="rounded p-1.5 text-zinc-400 dark:text-zinc-600 hover:text-zinc-700 dark:hover:text-zinc-300 disabled:opacity-40 hover:bg-zinc-100 dark:hover:bg-muted transition-colors">
              {isLoading || isRefreshing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            </button>
          </>
        )}

        {/* Download */}
        <button onClick={download} disabled={lines.length === 0 && !neverDeployed} title="Download" className="rounded p-1.5 text-zinc-400 dark:text-zinc-600 hover:text-zinc-700 dark:hover:text-zinc-300 disabled:opacity-40 hover:bg-zinc-100 dark:hover:bg-muted transition-colors">
          <Download className="h-3.5 w-3.5" />
        </button>

        {/* Fullscreen */}
        <button onClick={() => setFullscreen(v => !v)} title={fullscreen ? 'Exit fullscreen (Esc)' : 'Fullscreen'} className="rounded p-1.5 text-zinc-400 dark:text-zinc-600 hover:text-zinc-700 dark:hover:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-muted transition-colors">
          {fullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
        </button>
      </div>

      {/* ── Level filter bar ── */}
      <div className="flex shrink-0 items-center gap-1.5 border-b border-zinc-100 dark:border-border/60 bg-zinc-50/60 dark:bg-card px-4 py-1.5">
        <span className="text-[9px] font-bold uppercase tracking-widest text-zinc-400 dark:text-zinc-600 mr-1">Filter</span>
        {LEVEL_BUTTONS.map(l => {
          const active = levelFilter.has(l);
          const cfg = LEVEL_CFG[l];
          const n = counts[l] ?? 0;
          return (
            <button
              key={l}
              onClick={() => toggleLevel(l)}
              className={`flex items-center gap-1 rounded border px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide transition-colors ${active ? cfg.badge : 'border-zinc-200 dark:border-border/50 text-zinc-400 dark:text-zinc-600 bg-transparent hover:bg-zinc-100 dark:hover:bg-muted'}`}
            >
              {l}
              {n > 0 && <span className="opacity-60">({n})</span>}
            </button>
          );
        })}
        {levelFilter.size > 0 && (
          <button onClick={() => setLevelFilter(new Set())} className="ml-1 text-[9px] text-zinc-400 dark:text-zinc-600 hover:text-zinc-600 dark:hover:text-zinc-400 underline underline-offset-2">
            clear
          </button>
        )}
        <div className="flex-1" />
        {(search || levelFilter.size > 0) && (
          <span className="text-[10px] text-zinc-400 dark:text-zinc-600">
            {displayGrouped.length} / {neverDeployed ? crashLines.length : lines.length} lines
          </span>
        )}
      </div>

      {/* ── Column headers ── */}
      {(lines.length > 0 || neverDeployed) && (
        <div className="flex shrink-0 border-b border-zinc-100 dark:border-border/50 bg-zinc-50/40 dark:bg-card px-4 py-1">
          <span className="w-8 text-[9px] font-bold uppercase tracking-widest text-zinc-300 dark:text-zinc-700">#</span>
          <span className="w-[82px] text-[9px] font-bold uppercase tracking-widest text-zinc-300 dark:text-zinc-700">Time</span>
          <span className="w-16 text-[9px] font-bold uppercase tracking-widest text-zinc-300 dark:text-zinc-700">Ago</span>
          <span className="w-[54px] text-[9px] font-bold uppercase tracking-widest text-zinc-300 dark:text-zinc-700">Level</span>
          <span className="text-[9px] font-bold uppercase tracking-widest text-zinc-300 dark:text-zinc-700">Message</span>
        </div>
      )}

      </div>{/* ── end sticky header group ── */}

      {/* ── Log body ── */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className={`relative flex-1 overflow-y-auto bg-white dark:bg-card ${fullscreen ? 'h-full' : 'min-h-[260px] h-[calc(100vh-26rem)] max-h-[680px]'} [scrollbar-width:thin] [scrollbar-color:#d4d4d8_transparent] dark:[scrollbar-color:#3f3f46_transparent]`}
      >
        {isLoading ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-zinc-400 dark:text-zinc-600">
            <Loader2 className="h-5 w-5 animate-spin" />
            <span className="text-xs">Fetching logs…</span>
          </div>
        ) : (status === 'failed' || status === 'timeout') && lines.length === 0 ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-zinc-400 dark:text-zinc-600">
            <WifiOff className="h-5 w-5" />
            <p className="text-xs text-center max-w-xs">{error}</p>
            <button onClick={fetchLogs} className="rounded border border-zinc-200 dark:border-border px-3 py-1.5 text-[11px] text-zinc-500 dark:text-zinc-400 hover:border-zinc-400 dark:hover:border-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-200 transition-colors">
              Retry
            </button>
          </div>
        ) : displayGrouped.length === 0 ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-zinc-400 dark:text-zinc-700 text-xs">
            {search || levelFilter.size > 0
              ? 'No lines match the current filter'
              : isLive
              ? <><span className="h-1.5 w-1.5 rounded-full bg-zinc-400 dark:bg-foreground/20 animate-pulse" /><span>Waiting for container to start…</span></>
              : 'No logs yet'}
          </div>
        ) : (
          <div className="divide-y divide-zinc-100 dark:divide-border/20">
            {displayGrouped.map(({ line, count }) => {
              const cfg = LEVEL_CFG[line.level];
              const isCopied = copiedLine === line.lineNo;
              const jsonExpanded = expandedJson.has(line.lineNo);
              return (
                <div
                  key={`${line.lineNo}-${line.raw.slice(0, 20)}`}
                  onClick={() => copyLine(line)}
                  className={`group relative flex items-center px-4 py-[3px] transition-colors cursor-pointer hover:bg-zinc-50 dark:hover:bg-muted/25 ${cfg.row}`}
                  title="Click to copy"
                >
                  {/* Copy indicator */}
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 opacity-0 group-hover:opacity-100 transition-opacity">
                    {isCopied
                      ? <Check className="h-3 w-3 text-emerald-500" />
                      : <Copy className="h-3 w-3 text-zinc-300 dark:text-zinc-600" />
                    }
                  </span>

                  {/* Line number */}
                  <span className="w-8 shrink-0 select-none text-[10px] text-zinc-300 dark:text-zinc-700 tabular-nums">{line.lineNo}</span>

                  {/* Timestamp */}
                  <span className="w-[82px] shrink-0 text-[10px] text-zinc-400 dark:text-zinc-600 tabular-nums">{line.ts ?? '—'}</span>

                  {/* Relative time */}
                  <span className="w-16 shrink-0 text-[10px] text-zinc-300 dark:text-zinc-700 tabular-nums">{line.tsRaw ? relativeTime(line.tsRaw) : ''}</span>

                  {/* Level badge */}
                  <span className="w-[54px] shrink-0 flex items-center">
                    {line.level !== 'UNKNOWN' && (
                      <span className={`inline-block rounded border px-1 text-[9px] font-bold uppercase tracking-wide leading-[1.6] ${cfg.badge}`}>
                        {line.level}
                      </span>
                    )}
                  </span>

                  {/* Message */}
                  <span className={`flex-1 text-[11px] leading-none min-w-0 ${cfg.text} ${wrap ? 'break-words whitespace-pre-wrap' : 'truncate'}`}>
                    {line.method && <span className={`mr-1.5 font-bold ${METHOD_COLOR[line.method] ?? ''}`}>{line.method}</span>}
                    {line.status && <span className={`mr-1.5 font-semibold tabular-nums ${statusColor(line.status)}`}>{line.status}</span>}
                    {highlight(line.message, search)}
                    {line.isJson && (
                      <button
                        onClick={e => { e.stopPropagation(); setExpandedJson(s => { const n = new Set(s); n.has(line.lineNo) ? n.delete(line.lineNo) : n.add(line.lineNo); return n; }); }}
                        className="ml-1.5 rounded border border-sky-300 dark:border-sky-700/50 bg-sky-50 dark:bg-sky-900/20 px-1.5 py-px text-[9px] font-bold uppercase tracking-wide text-sky-600 dark:text-sky-400 hover:bg-sky-100 dark:hover:bg-sky-900/40 transition-colors"
                      >
                        {jsonExpanded ? '▲ json' : '▼ json'}
                      </button>
                    )}
                    {line.isJson && jsonExpanded && (
                      <pre className="mt-1 block rounded border border-zinc-200 dark:border-border/50 bg-zinc-50 dark:bg-card/60 p-2 text-[10px] leading-relaxed text-zinc-700 dark:text-zinc-300 overflow-x-auto whitespace-pre-wrap">
                        {JSON.stringify(line.jsonData, null, 2)}
                      </pre>
                    )}
                  </span>

                  {/* Repeat count */}
                  {count > 1 && (
                    <span className="ml-2 shrink-0 rounded-full bg-zinc-100 dark:bg-muted border border-zinc-200 dark:border-border px-1.5 py-px text-[9px] font-bold text-zinc-500 dark:text-zinc-400">
                      ×{count}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Scroll-to-bottom button */}
        {!neverDeployed && !atBottom && lines.length > 0 && (
          <button
            onClick={scrollToBottom}
            className="sticky bottom-4 left-1/2 -translate-x-1/2 flex items-center gap-1.5 rounded-full border border-zinc-200 dark:border-border bg-white dark:bg-muted px-3 py-1.5 text-[11px] font-medium text-zinc-600 dark:text-zinc-300 shadow-md hover:shadow-lg transition-all hover:bg-zinc-50 dark:hover:bg-foreground/10"
          >
            <ChevronsDown className="h-3.5 w-3.5" />
            Jump to bottom
          </button>
        )}
      </div>

      {/* ── Footer ── */}
      <div className="flex shrink-0 items-center justify-between border-t border-zinc-100 dark:border-border/50 bg-zinc-50 dark:bg-muted px-4 py-1.5">
        <div className="flex items-center gap-3">
          <span className="text-[10px] text-zinc-400 dark:text-zinc-600 tabular-nums">
            {displayGrouped.length}{(search || levelFilter.size > 0) ? ` of ${neverDeployed ? crashLines.length : lines.length}` : ''} line{(neverDeployed ? crashLines.length : lines.length) !== 1 ? 's' : ''}
            {!neverDeployed && tail ? ` · last ${tail}` : ''}
          </span>
          {(search || levelFilter.size > 0) && (
            <button onClick={() => { setSearch(''); setLevelFilter(new Set()); }} className="text-[10px] text-zinc-400 dark:text-zinc-600 hover:text-zinc-600 dark:hover:text-zinc-400 underline underline-offset-2">
              clear all filters
            </button>
          )}
        </div>
        <div className="flex items-center gap-3">
          {isRefreshing && !isLive && (
            <span className="flex items-center gap-1 text-[10px] text-zinc-400 dark:text-zinc-600">
              <Loader2 className="h-2.5 w-2.5 animate-spin" /> Refreshing…
            </span>
          )}
          {fullscreen && (
            <span className="text-[10px] text-zinc-400 dark:text-zinc-700">
              Press <kbd className="rounded border border-zinc-200 dark:border-border px-1 py-px text-[9px]">Esc</kbd> to exit
            </span>
          )}
        </div>
      </div>
    </div>
  );

  if (fullscreen && typeof document !== 'undefined') return createPortal(viewer, document.body);
  return viewer;
}
