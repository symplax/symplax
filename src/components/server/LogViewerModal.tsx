'use client';

import { useState, useRef, useEffect, useCallback } from 'react';

const API_BASE = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api').replace(/\/api\/?$/, '');
import {
  RefreshCw,
  Terminal,
  AlertCircle,
  Copy,
  Search,
  Check,
  XCircle,
} from 'lucide-react';
import { Icon } from '@iconify/react';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Input } from '@/components/ui/input';

interface LogViewerModalProps {
  open: boolean;
  onClose: () => void;
  serverId: string;
}

const LOG_TYPES = [
  { value: 'nginx', label: 'Nginx Error Log', icon: 'simple-icons:nginx' },
  { value: 'syslog', label: 'System Log', icon: 'mdi:console-line' },
  { value: 'pm2', label: 'PM2 Logs', icon: 'simple-icons:pm2' },
  { value: 'docker', label: 'Docker Container', icon: 'mdi:docker' },
];

type PollStatus = 'idle' | 'queuing' | 'pending' | 'running' | 'completed' | 'failed' | 'timeout';


const POLL_INTERVAL = 2000;
const MAX_TIMEOUT = 60000;

function colorLogLine(line: string, query: string = ''): React.ReactNode {
  // First, figure out the base color of the line
  const lower = line.toLowerCase();
  let baseClass = '';
  if (lower.includes('error') || lower.includes('fatal') || lower.includes('crit')) {
    baseClass = 'text-red-400 font-semibold';
  } else if (lower.includes('warn')) {
    baseClass = 'text-amber-300';
  } else if (lower.includes('info') || lower.includes('success')) {
    baseClass = 'text-emerald-300';
  }

  // If there is no highligh query, just return the colored line
  if (!query) {
    return baseClass ? <span className={baseClass}>{line}</span> : line;
  }

  // If there is a query, split the line and highlight the matching parts
  const parts = line.split(new RegExp(`(${query})`, 'gi'));
  return (
    <span className={baseClass}>
      {parts.map((part, i) =>
        part.toLowerCase() === query.toLowerCase() ? (
          <span key={i} className="rounded-sm bg-yellow-500/40 text-yellow-100 px-0.5 font-bold">
            {part}
          </span>
        ) : (
          part
        )
      )}
    </span>
  );
}

export default function LogViewerModal({ open, onClose, serverId }: LogViewerModalProps) {
  const [logType, setLogType] = useState('syslog');
  const [container, setContainer] = useState('');
  const [logs, setLogs] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState<PollStatus>('idle');
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);
  const [filterQuery, setFilterQuery] = useState('');
  const [copied, setCopied] = useState(false);

  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const startTimeRef = useRef<number>(0);
  const logContainerRef = useRef<HTMLPreElement>(null);

  const isPolling = status === 'queuing' || status === 'pending' || status === 'running';

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  // Cleanup on close
  useEffect(() => {
    if (!open) {
      stopPolling();
      setStatus('idle');
      setError('');
      setLogs('');
      setFilterQuery('');
      setLastUpdated(null);
    }
  }, [open, stopPolling]);

  // Cleanup on unmount
  useEffect(() => {
    return () => stopPolling();
  }, [stopPolling]);

  // Auto-scroll to bottom if not searching
  useEffect(() => {
    if (logs && !filterQuery && logContainerRef.current) {
      logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
    }
  }, [logs, filterQuery]);

  const handleCopy = () => {
    navigator.clipboard.writeText(logs);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const fetchLogs = async () => {
    if (isPolling) return;

    stopPolling();
    setStatus('queuing');
    setError('');
    // Ensure we don't clear old logs while fetching new ones to prevent flicker, unless requested explicitely
    if (!logs) setLogs(''); 
    startTimeRef.current = Date.now();

    try {
      const token = localStorage.getItem('token');
      let url = `${API_BASE}/api/servers/${serverId}/logs?type=${logType}`;
      if (logType === 'docker' && container) {
        url += `&container=${encodeURIComponent(container)}`;
      }

      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
      });

      const data = await response.json();

      if (!data.success) {
        setError(data.message || 'Failed to queue log request');
        setStatus('failed');
        return;
      }

      const actionId = data.actionId;
      setStatus('pending');

      pollRef.current = setInterval(async () => {
        if (Date.now() - startTimeRef.current > MAX_TIMEOUT) {
          stopPolling();
          setStatus('timeout');
          setError('Request timed out — the agent may be offline or unresponsive.');
          return;
        }

        try {
          const statusRes = await fetch(`${API_BASE}/api/servers/${serverId}/actions/${actionId}`, {
            headers: { Authorization: `Bearer ${token}` },
          });
          const statusData = await statusRes.json();
          const actionStatus = statusData.action?.status;

          if (actionStatus === 'running') {
            setStatus('running');
          } else if (actionStatus === 'completed') {
            stopPolling();
            const rawLogs = statusData.action.result?.logs || statusData.action.result?.output || '';
            setLogs(rawLogs);
            setStatus('completed');
            setLastUpdated(new Date());
          } else if (actionStatus === 'failed') {
            stopPolling();
            const raw = statusData.action.result?.message || '';
            const friendly = raw.toLowerCase().includes('no such file') || raw.toLowerCase().includes('not found')
              ? 'Log file not found — this service may not be installed or active on this server yet.'
              : raw.toLowerCase().includes('permission denied')
              ? 'Permission denied reading this log file.'
              : raw || 'Agent failed to fetch logs.';
            setError(friendly);
            setStatus('failed');
          }
        } catch {
          // Network error during poll , let timeout handle it
        }
      }, POLL_INTERVAL);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send request');
      setStatus('failed');
    }
  };

  const filteredLogs = logs
    .split('\n')
    .filter((line) => !filterQuery || line.toLowerCase().includes(filterQuery.toLowerCase()));

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="flex max-h-[90vh] w-[95vw] max-w-5xl flex-col gap-0 overflow-hidden p-0 shadow-2xl sm:rounded-2xl [&>button:last-child]:hidden">

        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-border bg-muted/20 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Terminal className="h-4 w-4 text-muted-foreground" />
            <span className="text-sm font-semibold text-foreground">Server Logs</span>
            {isPolling && (
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {lastUpdated && (
              <span className="hidden text-xs text-muted-foreground sm:inline-block">
                Fetched {lastUpdated.toLocaleTimeString()}
              </span>
            )}
            <Button onClick={handleCopy} disabled={!logs || isPolling} variant="ghost" size="sm" className="h-7 gap-1.5 text-xs">
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? 'Copied' : 'Copy'}
            </Button>
          </div>
        </div>

        {/* Controls */}
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-muted/10 px-4 py-2.5">
          <Select value={logType} onValueChange={setLogType}>
            <SelectTrigger className="h-8 w-[160px] text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {LOG_TYPES.map((type) => (
                <SelectItem key={type.value} value={type.value} className="text-xs">
                  <span className="flex items-center gap-2">
                    <Icon icon={type.icon} className="h-3.5 w-3.5 shrink-0" />
                    {type.label}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {logType === 'docker' && (
            <Input placeholder="Container name" value={container}
              onChange={(e) => setContainer(e.target.value)}
              className="h-8 w-[180px] text-xs" />
          )}

          <Button onClick={fetchLogs} disabled={isPolling || (logType === 'docker' && !container)} size="sm" className="h-8 gap-1.5">
            <RefreshCw className={`h-3.5 w-3.5 ${isPolling ? 'animate-spin' : ''}`} />
            {isPolling ? 'Fetching…' : 'Fetch Logs'}
          </Button>

          <div className="relative ml-auto">
            <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input placeholder="Filter…" value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
              className="h-8 w-[160px] pl-8 text-xs" />
            {filterQuery && (
              <button onClick={() => setFilterQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
                <XCircle className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Log body */}
        <div className="flex-1 overflow-hidden bg-muted/5">
          {error && (
            <div className="m-4 flex items-start gap-2 rounded-xl border border-destructive/20 bg-destructive/10 px-4 py-3 text-sm text-destructive">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {!logs && status === 'idle' && !error ? (
            <div className="flex h-full flex-col items-center justify-center p-8 text-center">
              <Terminal className="mb-3 h-8 w-8 text-muted-foreground/30" />
              <p className="text-sm font-medium text-muted-foreground">No logs loaded</p>
              <p className="mt-1 text-xs text-muted-foreground/60">Select a log type and click Fetch Logs.</p>
            </div>
          ) : !logs && isPolling ? (
            <div className="flex h-full flex-col items-center justify-center p-8 text-center">
              <RefreshCw className="mb-3 h-6 w-6 animate-spin text-muted-foreground/40" />
              <p className="text-xs text-muted-foreground">Fetching from server…</p>
            </div>
          ) : (
            <pre ref={logContainerRef}
              className="h-[55vh] min-h-[400px] w-full overflow-auto p-4 font-mono text-[11px] leading-5 sm:text-xs">
              {filteredLogs.length === 0 && filterQuery ? (
                <div className="flex items-center justify-center pt-10 text-xs italic text-muted-foreground">
                  No entries matching &quot;{filterQuery}&quot;
                </div>
              ) : (
                filteredLogs.map((line, i) => (
                  <div key={i} className="flex rounded-sm px-1 py-0.5 transition-colors hover:bg-muted/30" style={{ minWidth: 'min-content' }}>
                    <span className="mr-4 inline-block min-w-[32px] select-none text-right text-muted-foreground/40 font-mono">{i + 1}</span>
                    <span className="break-all whitespace-pre-wrap">{colorLogLine(line, filterQuery)}</span>
                  </div>
                ))
              )}
            </pre>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
