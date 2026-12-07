'use client';

import { useState, useEffect, useLayoutEffect, useRef, useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { createPortal } from 'react-dom';
import confetti from 'canvas-confetti';
import { Copy, Check, Terminal, AlertTriangle, CheckCircle2, X, Download, Maximize2, Minimize2, WrapText, AlignJustify, ChevronsDown, ChevronDown, ChevronUp, XCircle } from 'lucide-react';
import { determineNarratorState } from './DeploymentStateMap';
import type { DeploymentLog, FailureInsight, RuntimeLog } from '@/lib/api-types';
import { API_URL, getToken } from '@/lib/api';

interface DeploymentNarratorProps {
  deploymentId: string;
  status: string;
  logs: DeploymentLog[];
  startedAt?: string | null;
  narratorState?: string | null;
  healthCheck?: {
    attempt: number;
    maxAttempts: number;
    consecutiveSuccesses: number;
    requiredSuccesses: number;
    timeToHealthy?: string | null;
    mode?: 'custom' | 'auto-health' | 'fallback-root';
    resolvedPath?: string;
    expectedStatus?: number;
    lastResult?: {
      tcp: string;
      httpStatus: number | null;
      responseTimeMs: number | null;
      error?: string | null;
    };
  } | null;
  failureInsight?: FailureInsight | null;
  runtimeLogs?: RuntimeLog[] | null;
  onPlanLimit?: (data: any) => void;
}

// ── Log line types ─────────────────────────────────────────────────────────────

type LineKind = 'phase' | 'error' | 'warn' | 'cmd' | 'dim' | 'normal';

interface ParsedLine {
  id: string;
  ts: string;
  rawTs: string;
  kind: LineKind;
  message: string;
  raw: string;
  isPhase: boolean;
  isTerminal?: boolean; // SUCCESS / CLEANUP / FAILED - shown in stepper AND table
  phaseState?: string;
  /**
   * Short phase name for the stepper, when `message` carries something longer.
   * A failure's message is its reason, which belongs in the log table but would
   * overflow the 11rem stepper column.
   */
  phaseLabel?: string;
}

// ── Filter & humanize ─────────────────────────────────────────────────────────

function shouldHide(msg: string): boolean {
  if (!msg.trim()) return true;
  if (/^--- Phase \d+:/i.test(msg)) return true;
  if (/No such container:/i.test(msg)) return true;
  if (/^[a-f0-9]{6,12}:\s+(Already exists|Pulling fs layer|Waiting|Verifying Checksum|Download complete|Pull complete)/i.test(msg)) return true;
  if (/^-- Process Exited/i.test(msg)) return true;
  if (/^[a-f0-9]{12,}[….]?$/.test(msg.trim())) return true;
  if (/^Digest: sha256:/i.test(msg)) return true;
  if (/^registry\/[^\s]+$/.test(msg.trim())) return true;
  if (/^\w+:\s+Pulling from /i.test(msg)) return true;
  // catch raw docker commands before or after ~$ transformation
  if (/^(~\$|> Executing:)\s*docker (pull|run|stop|rm|create|exec)\b/i.test(msg)) return true;
  if (/^Phase context status/i.test(msg)) return true;
  if (/^Phase complete:/i.test(msg)) return true;
  if (/^\[ECR\]$/.test(msg.trim())) return true;
  if (/^SYMPLAX_VOLUMES=/i.test(msg)) return true;
  if (/^SYMPLAX_BUILD_SUCCESS$/i.test(msg.trim())) return true;
  // npm install noise
  if (/^added \d+ packages?/i.test(msg)) return true;
  if (/^\d+ (moderate|high|critical|low) severity/i.test(msg)) return true;
  if (/^To address (all )?issues/i.test(msg)) return true;
  if (/^Run `npm audit`/i.test(msg)) return true;
  if (/^npm audit fix/i.test(msg)) return true;
  if (/^found \d+ vulnerabilit/i.test(msg)) return true;
  if (/^up to date, audited/i.test(msg)) return true;
  // ── BuildKit / registry plumbing (raw `docker buildx --progress` output) ──
  if (/^building with ".*" instance using/i.test(msg)) return true;
  if (/booting buildkit/i.test(msg)) return true;
  if (/^pulling image moby\/buildkit/i.test(msg)) return true;
  if (/^creating container buildx_buildkit/i.test(msg)) return true;
  if (/^\[internal\]/i.test(msg)) return true;           // load build definition / metadata / .dockerignore / context
  if (/^\[auth\]/i.test(msg)) return true;
  if (/^inferred cache manifest/i.test(msg)) return true;
  if (/^resolve docker\.io/i.test(msg)) return true;
  if (/^(\[\d+\/\d+\]\s+)?FROM\s/i.test(msg)) return true;                 // [1/2] FROM … / FROM docker.io/…@sha256
  if (/^\[\d+\/\d+\]\s+(COPY|RUN|WORKDIR|ADD|ENV|EXPOSE|CMD|ENTRYPOINT|ARG|LABEL|USER|VOLUME|HEALTHCHECK)\b/i.test(msg)) return true;
  if (/^\[[\w.-]+\s+\d+\/\d+\]/i.test(msg)) return true;                   // [builder 2/5] … / [stage-1 3/3] … (multi-stage step markers)
  if (/^(sending|writing) (cache|layer|config|manifest|image)/i.test(msg)) return true;  // writing layer sha256… / sending cache export
  if (/^sending cache export/i.test(msg)) return true;
  if (/^pushing (layers|manifest)/i.test(msg)) return true;
  if (/^(exporting|importing|preparing|transferring|naming|extracting)\b/i.test(msg)) return true;
  return false;
}

// Single source of truth for Buddy's voice on the body lines. Builder/backend/agent
// strings stay plain at their source; we translate them to Buddy here so the voice
// works the same no matter which builder ran, with no rebuild/redeploy needed.
function humanize(msg: string): string | null {
  if (/^Authenticating with (ECR|registry|image)/i.test(msg)) return null; // hide auth details

  // ── Build phase (from the builder: buildspec / entrypoint) ──
  if (/^Setting the stage/i.test(msg)) return 'Setting the stage…';
  if (/^Grabbing your latest code/i.test(msg)) return 'Grabbing your latest code…';
  if (/^Cloned at commit/i.test(msg)) return msg.replace(/^Cloned at commit/i, 'Got your code at');
  if (/^Dockerfile found/i.test(msg)) return 'Found your Dockerfile, building it as-is';
  if (/^No Dockerfile found/i.test(msg)) return "No Dockerfile? No worries, figuring out your stack";
  if (/^Detected:/i.test(msg)) return msg.replace(/^Detected:/i, 'Looks like');
  if (/^Ensured openssl/i.test(msg)) return null; // internal detail - hide
  if (/^App will be served on port/i.test(msg)) return msg.replace(/^App will be served on port/i, 'Your code looks like it listens on port');
  if (/^Detected persistent volumes/i.test(msg)) return msg.replace(/^Detected persistent volumes/i, 'Keeping your data safe on');
  if (/^Cooking your Docker image/i.test(msg)) return 'Cooking up your image…';

  // ── Image handoff ──
  if (/^Pulling image:/i.test(msg)) return 'Grabbing the latest image…';
  if (/^Pulling image to your server/i.test(msg)) return 'Sending the image to your server…';
  if (/^Status: Downloaded newer image/i.test(msg)) return "Image's ready to go";
  if (/^Status: Image is up to date/i.test(msg)) return 'Image already cached, skipping the download';
  if (/^Image ready/i.test(msg)) return "Image's ready to go";

  // ── Deploy phase (from the agent) ──
  if (/^Booting shadow container/i.test(msg)) return 'Spinning up your app…';
  if (/^Running health checks/i.test(msg)) return "Making sure it started up okay…";
  if (/^Healthcheck passed/i.test(msg)) return 'Looking healthy, switching traffic over';
  if (/^Performing post-swap/i.test(msg)) return 'One last check…';
  if (/^Generating initial Nginx config/i.test(msg)) return 'Setting up your domain…';

  // ── Backend orchestration (pseudo-progress) ──
  if (/^Queuing build/i.test(msg)) return 'Getting in line…';
  if (/^Starting build environment/i.test(msg)) return 'Firing up the build machine…';
  if (/^Installing build tools/i.test(msg)) return 'Grabbing the tools…';
  if (/^Authenticating and preparing/i.test(msg)) return 'Almost set…';
  if (/^Building your app/i.test(msg)) return 'Building your app…';
  if (/^Finalizing/i.test(msg)) return 'Wrapping up…';
  if (/^Build complete/i.test(msg)) return 'Build done!';
  if (/^Build machine is up/i.test(msg)) return 'Waking up the build machine…';

  if (/^CLEANUP/i.test(msg)) return null;
  if (/^symplax_app_/i.test(msg)) return null;
  if (/^(~\$|> Executing:)/i.test(msg)) return null;
  return msg;
}

// ── Redaction & parsing ────────────────────────────────────────────────────────

const PHASE_LABELS: Record<string, string> = {
  PREPARING:  'Getting things ready',
  BUILDING:   'Building your app',
  PACKAGING:  'Packaging it up',
  DELIVERING: 'Shipping to your server',
  REPLACING:  'Swapping in the new version',
  VERIFYING:  "Making sure it's healthy",
  ROUTING:    'Sending traffic your way',
  SUCCESS:    "You're live!",
  FAILED:     'Deployment failed',
  CLEANUP:    'Tidying up',
  BACKUP:     'Creating a backup',
  RESTORE:    'Restoring your backup',
  SSL:        'Setting up SSL',
};

function redact(msg: string): string {
  if (!msg) return '';
  return msg
    .replace(/\d+\.dkr\.ecr\.[A-Za-z0-9-]+\.amazonaws\.com\/[^\s]*/g, '[ECR]')
    .replace(/\b[0-9a-f]{64}\b/g, (m) => m.slice(0, 12) + '…')     // long sha256
    .replace(/\(AWS CodeBuild\)/gi, '')
    .replace(/Build ID:\s*[\w:/-]+/gi, (m) => {
      const parts = m.split(':');
      return `Build ID: …${parts[parts.length - 1].slice(-8)}`;
    })
    .trim();
}

function parseLine(log: DeploymentLog, index: number): ParsedLine | null {
  if (!log?.message) return null;
  const ts = new Date(log.timestamp).toLocaleTimeString([], { hour12: false });
  const rawTs = log.timestamp;
  const id = log.id || `line-${index}`;

  if (log.message.startsWith('EVENT:')) {
    const parts = log.message.split(':');
    const state = parts[1];

    if (state === 'BACKUP' || state === 'RESTORE' || state === 'SSL') {
      const msg = redact(parts.slice(2).join(':'));
      const isError = msg.toLowerCase().includes('fail');
      return { id, ts, rawTs, kind: isError ? 'error' : 'normal', message: msg, raw: msg, isPhase: false };
    }

    const label = PHASE_LABELS[state] ?? state;

    // SUCCESS, CLEANUP, FAILED are terminal - show in stepper AND log table
    if (state === 'SUCCESS' || state === 'CLEANUP' || state === 'FAILED') {
      const kind = state === 'FAILED' ? 'error' : 'normal';
      // A failure carries its reason after the state, and that reason is the
      // only part worth reading. Using the phase label alone reduced every
      // failure to a bare "Deployment failed", so an agent that had said
      // exactly what was wrong - "This image does not say which port it
      // listens on" - arrived as no information at all.
      //
      // Only FAILED: SUCCESS and CLEANUP carry nothing a label does not
      // already say, and the stepper beside this still shows the phase.
      const detail = state === 'FAILED' ? redact(parts.slice(2).join(':')).trim() : '';
      return {
        id,
        ts,
        rawTs,
        kind,
        message: detail || label,
        raw: log.message,
        isPhase: true,
        isTerminal: true,
        phaseState: state,
        phaseLabel: label,
      };
    }

    return { id, ts, rawTs, kind: 'phase', message: label, raw: log.message, isPhase: true, phaseState: state };
  }

  const raw = redact(log.message);
  if (shouldHide(raw)) return null;
  const humanized = humanize(raw);
  if (humanized === null) return null;
  const msg = humanized;

  // These are our own pipeline logs, and we set `level` when we write them, so
  // it is authoritative. The substring fallbacks that used to be here classified
  // any line merely mentioning "error" or "failed" as a failure - including
  // "Retry started" and an app's own informational output - which made a healthy
  // deploy read as a broken one.
  if (log.level === 'error') {
    return { id, ts, rawTs, kind: 'error', message: msg, raw: msg, isPhase: false };
  }
  if (log.level === 'warning') {
    return { id, ts, rawTs, kind: 'warn', message: msg, raw: msg, isPhase: false };
  }
  if (msg.startsWith('~$') || msg.startsWith('> Executing:')) {
    const cmd = msg.replace('> Executing:', '~$');
    return { id, ts, rawTs, kind: 'cmd', message: cmd, raw: cmd, isPhase: false };
  }
  if (
    msg.includes(': Pull complete') || msg.includes(': Already exists') ||
    msg.includes(': Pulling fs layer') || msg.includes(': Waiting') ||
    msg.includes(': Verifying Checksum') || msg.includes(': Download complete') ||
    msg.includes('-- Process Exited') || msg.includes('Digest: sha256')
  ) {
    return { id, ts, rawTs, kind: 'dim', message: msg, raw: msg, isPhase: false };
  }

  return { id, ts, rawTs, kind: 'normal', message: msg, raw: msg, isPhase: false };
}

function getAgo(rawTs: string): string {
  // The app's own lines, added under a failure, carry no time of their own.
  if (!rawTs || Number.isNaN(new Date(rawTs).getTime())) return '';
  const diff = Math.floor((Date.now() - new Date(rawTs).getTime()) / 1000);
  if (diff < 5)    return 'just now';
  if (diff < 60)   return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  return `${Math.floor(diff / 3600)}h ago`;
}

const LEVEL_CONFIG: Record<LineKind, { label: string; color: string }> = {
  phase:  { label: 'STEP',  color: 'text-zinc-500 dark:text-zinc-500' },
  error:  { label: 'ERROR', color: 'text-red-500 dark:text-red-400' },
  warn:   { label: 'WARN',  color: 'text-amber-600 dark:text-amber-400' },
  cmd:    { label: 'RUN',   color: 'text-zinc-400 dark:text-zinc-600' },
  dim:    { label: 'SYS',   color: 'text-zinc-400 dark:text-zinc-700' },
  normal: { label: 'INFO',  color: 'text-zinc-500 dark:text-zinc-500' },
};

const MSG_COLOR: Record<LineKind, string> = {
  phase:  'text-zinc-800 dark:text-zinc-200 font-medium',
  error:  'text-red-500 dark:text-red-400',
  warn:   'text-amber-600 dark:text-amber-400',
  cmd:    'text-zinc-500 dark:text-zinc-500',
  dim:    'text-zinc-400 dark:text-zinc-600',
  normal: 'text-zinc-600 dark:text-zinc-400',
};


// ── Status badge ───────────────────────────────────────────────────────────────

function StatusBadge({ state }: { state: string }) {
  const isSuccess = state === 'SUCCESS';
  const isFailed  = state === 'FAILED';

  if (isSuccess) return (
    <span className="flex items-center gap-1.5 rounded-full bg-emerald-500/10 border border-emerald-500/20 px-2.5 py-0.5 text-[10px] font-semibold text-emerald-400 uppercase tracking-wide">
      <CheckCircle2 className="h-3 w-3" /> Deployed
    </span>
  );
  if (isFailed) return (
    <span className="flex items-center gap-1.5 rounded-full bg-red-500/10 border border-red-500/20 px-2.5 py-0.5 text-[10px] font-semibold text-red-400 uppercase tracking-wide">
      <XCircle className="h-3 w-3" /> Failed
    </span>
  );
  return (
    <span className="flex items-center gap-1.5 rounded-full bg-sky-500/10 border border-sky-500/20 px-2.5 py-0.5 text-[10px] font-semibold text-sky-400 uppercase tracking-wide">
      {PHASE_LABELS[state] ?? 'Deploying'}
    </span>
  );
}

// ── Main component ─────────────────────────────────────────────────────────────

export function DeploymentNarrator({
  deploymentId,
  status,
  logs,
  startedAt,
  narratorState,
  healthCheck,
  failureInsight,
  runtimeLogs: runtimeLogsRaw,
  onPlanLimit,
}: DeploymentNarratorProps) {
  const runtimeLogs = runtimeLogsRaw?.filter(
    (e) => !/Error response from daemon: No such container:/i.test(e.msg ?? '')
  ) ?? null;
  const currentState = determineNarratorState(status, narratorState);
  const isFinished   = currentState === 'SUCCESS' || currentState === 'FAILED';

  const [elapsed, setElapsed]         = useState('');
  const [copied, setCopied]           = useState(false);
  const [wrap, setWrap]               = useState(false);
  const [fullscreen, setFullscreen]   = useState(false);
  const [mounted, setMounted]         = useState(false);
  useEffect(() => { setMounted(true); }, []);
  const [atBottom, setAtBottom]       = useState(true);
  const [showRuntime, setShowRuntime] = useState(false);
  /** A deploy that failed, by either signal. */
  const deployFailed = status === 'failed' || currentState === 'FAILED';

  // Live lines are played back one at a time, at the pace they were printed.
  //
  // The build machine sends its lines about once a second, so they land here
  // a second's worth at a time, and shown as they land the log jumped in
  // blocks. Each line that arrives while the page is open joins a queue and is
  // shown after the one before it, waiting the real gap between the two
  // printed times, but never less than MIN_GAP, so lines printed in the same
  // instant still appear one by one. Timing is measured from when a line
  // reaches this page, never against the computer's clock, which can disagree
  // with the server's by seconds. The lines already there when the page opens,
  // and a large catch-up from the 2-second refresh, show at once, as does
  // everything once the deploy has finished. A long queue plays faster, so the
  // log never falls more than about MAX_LAG behind.
  const MIN_GAP = 45, MAX_GAP = 600, MAX_LAG = 1500, CATCH_UP = 80;
  const [, setReplayTick] = useState(0);
  const knownIds = useRef<Set<string> | null>(null);
  const queue = useRef<DeploymentLog[]>([]);
  const nextAt = useRef(0);
  useEffect(() => {
    const ts = (l: DeploymentLog) => new Date(l.timestamp).getTime();
    if (!knownIds.current || isFinished) {
      knownIds.current = new Set(logs.map((l) => l.id));
      if (queue.current.length) { queue.current = []; setReplayTick((t) => t + 1); }
      return;
    }
    const known = knownIds.current;
    const current = new Set(logs.map((l) => l.id));
    // A cleared log (a new deploy) forgets what was seen, so its lines play.
    for (const id of known) if (!current.has(id)) known.delete(id);
    queue.current = queue.current.filter((l) => current.has(l.id));
    const fresh = logs.filter((l) => !known.has(l.id));
    fresh.forEach((l) => known.add(l.id));
    if (fresh.length >= CATCH_UP) { queue.current = []; setReplayTick((t) => t + 1); return; }
    if (fresh.length) {
      queue.current = [...queue.current, ...fresh].sort((a, b) => ts(a) - ts(b));
      setReplayTick((t) => t + 1);
    }
  }, [logs, isFinished]);
  useEffect(() => {
    const ts = (l: DeploymentLog) => new Date(l.timestamp).getTime();
    const timer = setInterval(() => {
      if (!queue.current.length) return;
      const now = performance.now();
      if (now < nextAt.current) return;
      const line = queue.current.shift()!;
      const next = queue.current[0];
      if (next) {
        const printed = ts(next) - ts(line);
        const fair = MAX_LAG / queue.current.length; // a long queue speeds up
        nextAt.current = now + Math.min(Math.max(printed, MIN_GAP), MAX_GAP, Math.max(fair, 8));
      }
      setReplayTick((t) => t + 1);
    }, 16);
    return () => clearInterval(timer);
  }, []);
  // A line not yet seen by the effect above is held back too, so a new batch
  // does not flash in whole for one frame before it is queued.
  const queuedIds = new Set(queue.current.map((l) => l.id));
  const held = (l: DeploymentLog) => queuedIds.has(l.id) || (!!knownIds.current && !knownIds.current.has(l.id));
  const shownLogs = isFinished ? logs : logs.some(held) ? logs.filter((l) => !held(l)) : logs;


  const [aiExplanation, setAiExplanation] = useState('');
  const [aiLoading, setAiLoading]         = useState(false);
  const [aiOpen, setAiOpen]               = useState(false);
  const [aiSuccess, setAiSuccess]         = useState(false);

  const scrollRef      = useRef<HTMLDivElement>(null);
  const runtimeLogRef  = useRef<HTMLDivElement>(null);
  const aiButtonRef    = useRef<HTMLButtonElement>(null);
  const containerRef   = useRef<HTMLDivElement>(null);
  const [popoverPos, setPopoverPos] = useState<{ top: number; left: number } | null>(null);

  const handleExplainLogs = async () => {
    if (aiLoading) return;
    setAiOpen(true);
    setAiExplanation('');
    setAiSuccess(false);
    setAiLoading(true);
    try {
      const token = getToken();
      const res = await fetch(`${API_URL}/deployments/${deploymentId}/explain-logs`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token && { Authorization: `Bearer ${token}` }),
        },
        body: JSON.stringify({ logs, healthCheck, failureInsight, runtimeLogs }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        if (res.status === 403 && errData.error === 'PLAN_LIMIT_REACHED' && onPlanLimit) {
          setAiOpen(false);
          onPlanLimit(errData);
          return;
        }
        if (errData.code === 'NO_KEY' && errData.error) {
          setAiExplanation(errData.error);
          return;
        }
        throw new Error();
      }
      if (!res.body) throw new Error();
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        setAiExplanation((prev) => prev + decoder.decode(value));
      }
      setAiSuccess(true);
    } catch {
      setAiExplanation('Could not generate an explanation right now. Please try again in a moment.');
    } finally {
      setAiLoading(false);
    }
  };

  // Scroll startup runtime logs to bottom when toggled (success view)
  useEffect(() => {
    if (!showRuntime) return;
    const t = setTimeout(() => {
      runtimeLogRef.current?.scrollTo({ top: runtimeLogRef.current.scrollHeight });
    }, 220);
    return () => clearTimeout(t);
  }, [showRuntime]);


  // Position popover anchored to the AI button
  useEffect(() => {
    if (!aiOpen || !aiButtonRef.current) { setPopoverPos(null); return; }
    const rect = aiButtonRef.current.getBoundingClientRect();
    const popoverW = 320;
    const popoverH = 280;
    const containerRight = containerRef.current?.getBoundingClientRect().right ?? rect.right;
    let left = containerRight - popoverW;
    let top = rect.bottom + 6;
    if (left < 12) left = 12;
    if (top + popoverH > window.innerHeight - 12) top = rect.top - popoverH - 6;
    setPopoverPos({ top, left });
    const close = () => setAiOpen(false);
    window.addEventListener('scroll', close, { passive: true });
    return () => window.removeEventListener('scroll', close);
  }, [aiOpen]);

  // Elapsed timer - use first log timestamp as start (accurate even when
  // navigating to an in-progress deploy where startedAt falls back to createdAt)
  const firstLogTs = logs.length > 0 ? logs[0].timestamp : null;
  useEffect(() => {
    const resolvedStart = firstLogTs || startedAt;
    if (!resolvedStart) return;
    const calc = () => {
      const start = new Date(resolvedStart).getTime();
      const end   = isFinished && logs.length > 0
        ? new Date(logs[logs.length - 1].timestamp).getTime()
        : Date.now();
      const diff = Math.max(0, Math.floor((end - start) / 1000));
      setElapsed(`${Math.floor(diff / 60)}m ${diff % 60}s`);
    };
    calc();
    if (isFinished) return;
    const t = setInterval(calc, 1000);
    return () => clearInterval(t);
  }, [startedAt, isFinished, logs, firstLogTs]);

  // ESC fullscreen
  useEffect(() => {
    if (!fullscreen) return;
    const fn = (e: KeyboardEvent) => { if (e.key === 'Escape') setFullscreen(false); };
    window.addEventListener('keydown', fn);
    return () => window.removeEventListener('keydown', fn);
  }, [fullscreen]);

  // 🎉 Confetti on successful deployment - only fires when transitioning TO
  // SUCCESS, not when mounting an already-completed deployment's logs.
  const prevStateRef = useRef<string | null>(null);
  useEffect(() => {
    const prev = prevStateRef.current;
    prevStateRef.current = currentState;
    if (currentState !== 'SUCCESS' || prev === 'SUCCESS' || prev === null) return;
    const fire = (opts: confetti.Options) => confetti({ startVelocity: 30, spread: 80, ticks: 80, zIndex: 9999, ...opts });
    fire({ particleCount: 60, origin: { x: 0.2, y: 0.6 } });
    fire({ particleCount: 60, origin: { x: 0.8, y: 0.6 } });
    setTimeout(() => fire({ particleCount: 40, origin: { x: 0.5, y: 0.5 } }), 200);
  }, [currentState]);

  // Auto-scroll - useLayoutEffect fires before the browser paints so the user
  // never sees an un-scrolled flash, and scrollHeight already reflects the
  // newly rendered rows.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    // Short content that doesn't overflow → there's nothing to scroll to, so never
    // leave a stale "Jump to bottom" button. This also self-corrects when an
    // auto-deploy swaps in a fresh, short set of logs.
    const overflowing = el.scrollHeight - el.clientHeight > 40;
    if (!overflowing) {
      setAtBottom((v) => (v ? v : true));
      return;
    }
    if (atBottom) el.scrollTop = el.scrollHeight;
  }, [shownLogs, atBottom]);

  // Also scroll when deployment finishes - layout shifts (toggle appearing,
  // status badge change) can push last lines out of view.
  useLayoutEffect(() => {
    if (!isFinished || !scrollRef.current) return;
    scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [isFinished]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 40);
  };

  const scrollToBottom = () => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  };

  // Parse all log lines
  const parsedLines = useMemo(() => {
    const seen = new Set<string>();
    const parsed = shownLogs
      .filter((l) => {
        if (!l.message.startsWith('EVENT:')) return true;
        const state = l.message.split(':')[1];
        if (state === 'BACKUP' || state === 'RESTORE' || state === 'SSL') return true;
        if (seen.has(state)) return false;
        seen.add(state);
        return true;
      })
      .map((l, i) => parseLine(l, i))
      .filter((l): l is ParsedLine => l !== null);

    // On a failure, the container's own output belongs in this stream.
    //
    // It used to sit behind a separate toggle that only appeared on success,
    // so the one thing explaining a failed deploy was both hidden and in the
    // wrong place. Reading "Healthcheck failed: TCP_CONNECTION_FAILED" and
    // then the app's own "Invalid environment variables" is the whole story in
    // one column, which is how someone actually reads a log.
    if (deployFailed && runtimeLogs && runtimeLogs.length > 0) {
      // A crash loop prints the same lines on every restart. Collapsed with a
      // count, because ten identical pairs say nothing eleven do not, and the
      // repetition itself is the useful signal.
      const collapsed: Array<{ msg: string; src?: string; count: number }> = [];
      for (const e of runtimeLogs) {
        const last = collapsed[collapsed.length - 1];
        if (last && last.msg === e.msg && last.src === e.src) last.count += 1;
        else collapsed.push({ msg: e.msg, src: e.src, count: 1 });
      }
      // A container that restarts prints its whole crash again, so the tail
      // is the same block several times over. Shown once, with the count.
      let period = collapsed.length;
      for (let p = 1; p <= collapsed.length / 2; p++) {
        if (collapsed.every((e, i) => i < p || (e.msg === collapsed[i - p].msg && e.src === collapsed[i - p].src))) { period = p; break; }
      }
      const repeats = Math.ceil(collapsed.length / period);
      if (repeats > 1) {
        collapsed.length = period;
        collapsed.push({ msg: `The app printed this ${repeats} times as it restarted.`, src: 'stdout', count: 1 });
      }
      collapsed.forEach((e, i) => {
        parsed.push({
          id: `runtime-${i}`,
          ts: '',
          rawTs: '',
          kind: e.src === 'stderr' ? 'error' : 'dim',
          message: e.count > 1 ? `${e.msg}  (x${e.count})` : e.msg,
          raw: e.msg,
          isPhase: false,
        });
      });
    }

    return parsed;
  }, [shownLogs, deployFailed, runtimeLogs]);

  const phaseSteps = useMemo(() => {
    const steps: Array<{ state: string; label: string; ts: string }> = [];
    const seen = new Set<string>();
    for (const line of parsedLines) {
      if (line.isPhase && line.phaseState && !seen.has(line.phaseState)) {
        seen.add(line.phaseState);
        steps.push({ state: line.phaseState, label: line.phaseLabel ?? line.message, ts: line.ts });
      }
    }
    return steps;
  }, [parsedLines]);

  const errorCount = useMemo(() => parsedLines.filter(l => l.kind === 'error').length, [parsedLines]);
  const warnCount  = useMemo(() => parsedLines.filter(l => l.kind === 'warn').length,  [parsedLines]);

  const copyLogs = () => {
    const text = parsedLines.map((l) => `[${l.ts}] ${l.message}`).join('\n');
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

const download = () => {
    const blob = new Blob([parsedLines.map((l) => `[${l.ts}] ${l.message}`).join('\n')], { type: 'text/plain' });
    const a = Object.assign(document.createElement('a'), {
      href: URL.createObjectURL(blob), download: 'deployment.log',
    });
    a.click(); URL.revokeObjectURL(a.href);
  };

  const viewer = (
    <div ref={containerRef} className={`flex flex-col overflow-hidden font-mono transition-[border-color,box-shadow] duration-500 ${
      fullscreen ? 'fixed inset-0 z-[9999] rounded-none' : 'relative rounded-xl shadow-lg dark:shadow-2xl'
    } ${
      aiLoading
        ? 'border-2 border-emerald-400 dark:border-emerald-500/70 shadow-[0_0_32px_hsl(var(--primary)/0.18)] dark:shadow-[0_0_32px_hsl(var(--primary)/0.25)]'
        : 'border border-zinc-200 dark:border-border'
    } bg-white dark:bg-card`}>

      {/* Emerald shimmer ring while AI is loading */}
      {aiLoading && (
        <motion.div
          className="pointer-events-none absolute inset-0 z-20 rounded-xl"
          animate={{ opacity: [0.4, 1, 0.4] }}
          transition={{ repeat: Infinity, duration: 1.6, ease: 'easeInOut' }}
          style={{ boxShadow: 'inset 0 0 0 2px hsl(var(--primary)/0.5)' }}
        />
      )}

      {/* ── Sticky header ── */}
      <div className="shrink-0 rounded-t-xl overflow-hidden">

        {/* Top bar */}
        <div className="flex shrink-0 items-center gap-2.5 border-b border-zinc-200 dark:border-border/80 bg-zinc-50 dark:bg-muted px-4 py-2.5 flex-wrap">
          <Terminal className="h-3.5 w-3.5 shrink-0 text-zinc-400 dark:text-zinc-600" />
          <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">Deploy Logs</span>

          <StatusBadge state={currentState} />

          {elapsed && (
            <span className="text-[10px] text-zinc-400 dark:text-zinc-600 tabular-nums shrink-0">
              · {isFinished ? `took ${elapsed}` : elapsed}
            </span>
          )}

          {errorCount > 0 && (
            <span className="flex items-center gap-1 text-[10px] font-medium text-red-400">
              <XCircle className="h-3 w-3" />{errorCount}
            </span>
          )}
          {warnCount > 0 && (
            <span className="flex items-center gap-1 text-[10px] font-medium text-amber-400">
              <AlertTriangle className="h-3 w-3" />{warnCount}
            </span>
          )}

          <div className="flex-1" />

          {/* Success only. On a failure these lines are appended to the log
              stream itself, where they read in sequence with the failure that
              they explain, rather than sitting in a panel of their own. */}
          {isFinished && !deployFailed && (status === 'deployed' || currentState === 'SUCCESS') && runtimeLogs && runtimeLogs.length > 0 && (
            <button
              onClick={() => setShowRuntime(v => !v)}
              className="flex items-center gap-1 rounded border border-emerald-200 dark:border-emerald-800/40 bg-emerald-50 dark:bg-emerald-900/20 px-2 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400 hover:bg-emerald-100 dark:hover:bg-emerald-900/30 transition-colors"
            >
              Startup logs
              {showRuntime ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </button>
          )}

          {/* Wrap */}
          <button onClick={() => setWrap(v => !v)} title={wrap ? 'Truncate lines' : 'Wrap lines'}
            className={`rounded p-1.5 transition-colors ${wrap ? 'text-sky-600 dark:text-sky-400 bg-sky-50 dark:bg-sky-900/20' : 'text-zinc-400 dark:text-zinc-600 hover:text-zinc-700 dark:hover:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-muted'}`}>
            {wrap ? <WrapText className="h-3.5 w-3.5" /> : <AlignJustify className="h-3.5 w-3.5" />}
          </button>

          {/* Copy */}
          <button onClick={copyLogs} title="Copy logs"
            className="rounded p-1.5 text-zinc-400 dark:text-zinc-600 hover:text-zinc-700 dark:hover:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-muted transition-colors">
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
          </button>

          {/* Download */}
          <button onClick={download} disabled={logs.length === 0} title="Download"
            className="rounded p-1.5 text-zinc-400 dark:text-zinc-600 hover:text-zinc-700 dark:hover:text-zinc-300 disabled:opacity-40 hover:bg-zinc-100 dark:hover:bg-muted transition-colors">
            <Download className="h-3.5 w-3.5" />
          </button>

          {/* AI Explain - only on failed */}
          {isFinished && status === 'failed' && (
            <button
              ref={aiButtonRef}
              onClick={() => {
                if (aiLoading) return;
                if (aiOpen) { setAiOpen(false); }
                else if (aiSuccess) { setAiOpen(true); }
                else { handleExplainLogs(); }
              }}
              disabled={aiLoading}
              title={aiOpen ? 'Hide AI analysis' : 'Explain this failure with AI'}
              className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[10px] font-semibold transition-all ${
                aiLoading || aiOpen
                  ? 'border-emerald-300 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-900/20 text-emerald-600 dark:text-emerald-400'
                  : 'border-emerald-200 dark:border-emerald-800/50 bg-emerald-50/50 dark:bg-emerald-950/20 text-emerald-600 dark:text-emerald-500 hover:bg-emerald-100 dark:hover:bg-emerald-900/30 hover:border-emerald-300 dark:hover:border-emerald-700'
              } disabled:opacity-50`}
            >
              <div className={`h-5 w-5 rounded-full overflow-hidden flex-shrink-0 ${aiLoading ? 'animate-pulse' : ''}`}>
                <img src="/buddy-avatar.webp" alt="Buddy" className="w-full scale-[2] translate-y-[10%] object-cover" />
              </div>
              {aiLoading ? 'Analyzing…' : aiOpen ? 'Hide Buddy' : 'Ask Buddy'}
            </button>
          )}

          {/* Fullscreen */}
          <button onClick={() => setFullscreen(v => !v)} title={fullscreen ? 'Exit fullscreen (Esc)' : 'Fullscreen'}
            className="rounded p-1.5 text-zinc-400 dark:text-zinc-600 hover:text-zinc-700 dark:hover:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-muted transition-colors">
            {fullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>
        </div>

        {/* Startup logs dropdown, slides down from the toolbar */}
        <AnimatePresence>
          {showRuntime && !deployFailed && runtimeLogs && runtimeLogs.length > 0 && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.2 }}
              className="overflow-hidden border-b border-zinc-200 dark:border-border/60"
            >
              <div ref={(el) => { if (el) el.scrollTop = el.scrollHeight; }} className="max-h-48 overflow-y-auto bg-zinc-50 dark:bg-card px-4 py-3 [scrollbar-width:thin]">
                {runtimeLogs.map((e, i) => (
                  <div key={i} className="flex gap-3 font-mono text-[10px] leading-relaxed">
                    <span className={`shrink-0 w-6 ${e.src === 'stderr' ? 'text-red-400' : 'text-zinc-400 dark:text-zinc-600'}`}>
                      {e.src === 'stderr' ? 'err' : 'out'}
                    </span>
                    <span className={e.src === 'stderr' ? 'text-red-400' : 'text-zinc-500 dark:text-zinc-400'}>{e.msg}</span>
                  </div>
                ))}
              </div>
            </motion.div>
          )}
        </AnimatePresence>


      </div>

      {/* ── Body: phase stepper + log table ── */}
      <div className={`flex flex-1 overflow-hidden ${fullscreen ? 'h-full' : 'min-h-[260px] h-[calc(100vh-26rem)] max-h-[680px]'}`}>

        {/* Left: phase stepper */}
        {(phaseSteps.length > 0 || !isFinished) && (
          <div className="w-44 shrink-0 overflow-y-auto border-r border-zinc-200 dark:border-border/60 bg-zinc-50/50 dark:bg-card py-3 [scrollbar-width:none]">
            {phaseSteps.length === 0 && !isFinished && (
              <div className="px-3 pt-1">
                {[...Array(5)].map((_, i) => (
                  <div key={i} className="relative flex gap-2.5 pb-3">
                    {i < 4 && (
                      <div className="absolute left-[9px] top-[22px] w-px bottom-0 border-l border-dashed border-zinc-300 dark:border-border" />
                    )}
                    <div className="relative z-10 h-5 w-5 shrink-0 rounded-full border border-dashed border-zinc-300 dark:border-border bg-transparent" />
                    <div className="flex flex-col gap-1.5 pt-0.5 min-w-0">
                      <div className={`h-2 rounded-sm bg-zinc-200 dark:bg-muted animate-pulse`} style={{ width: `${60 + (i % 3) * 15}%` }} />
                      <div className="h-1.5 w-10 rounded-sm bg-zinc-100 dark:bg-muted/60 animate-pulse" />
                    </div>
                  </div>
                ))}
              </div>
            )}
            {phaseSteps.map((step, i) => {
              const isLast      = i === phaseSteps.length - 1;
              const isCurrent   = isLast && !isFinished;
              const isFailed    = step.state === 'FAILED';
              const isSuccess   = step.state === 'SUCCESS';
              return (
                <div key={step.state} className="relative flex gap-2.5 px-3 pb-3">
                  {!isLast && (
                    <div className="absolute left-[22px] top-[22px] w-px bottom-0 bg-zinc-200 dark:bg-muted" />
                  )}
                  <div className={`relative z-10 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${
                    isFailed  ? 'border-red-500/40 bg-red-500/10' :
                    isSuccess ? 'border-emerald-500/40 bg-emerald-500/10' :
                    isCurrent ? 'border-sky-500/40 bg-sky-500/10' :
                    'border-zinc-300 dark:border-border bg-zinc-100 dark:bg-muted'
                  }`}>
                    {isFailed  ? <XCircle className="h-3 w-3 text-red-400" /> :
                     isSuccess ? <CheckCircle2 className="h-3 w-3 text-emerald-400" /> :
                     isCurrent ? <span className="h-1.5 w-1.5 rounded-full bg-sky-400 animate-pulse" /> :
                     <CheckCircle2 className="h-3 w-3 text-zinc-400 dark:text-zinc-600" />}
                  </div>
                  <div className="min-w-0">
                    <p className={`text-[11px] font-medium leading-snug ${
                      isFailed  ? 'text-red-400' :
                      isSuccess ? 'text-emerald-400' :
                      isCurrent ? 'text-zinc-200 dark:text-zinc-200' :
                      'text-zinc-500 dark:text-zinc-500'
                    }`}>{step.label}</p>
                    <p className="text-[10px] text-zinc-400 dark:text-zinc-700 tabular-nums">{step.ts}</p>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Right: column headers + scrollable rows */}
        <div className="flex flex-1 flex-col overflow-hidden">
          {parsedLines.length > 0 && (
            <div className="flex shrink-0 items-center border-b border-zinc-100 dark:border-border/50 bg-zinc-50/40 dark:bg-card px-4 py-1 gap-3">
              <span className="w-7 shrink-0 text-right text-[9px] font-bold uppercase tracking-widest text-zinc-300 dark:text-zinc-700">#</span>
              <span className="w-[68px] shrink-0 text-[9px] font-bold uppercase tracking-widest text-zinc-300 dark:text-zinc-700">Time</span>
              <span className="w-[52px] shrink-0 text-[9px] font-bold uppercase tracking-widest text-zinc-300 dark:text-zinc-700">Ago</span>
              <span className="w-[38px] shrink-0 text-[9px] font-bold uppercase tracking-widest text-zinc-300 dark:text-zinc-700">Level</span>
              <span className="text-[9px] font-bold uppercase tracking-widest text-zinc-300 dark:text-zinc-700">Message</span>
            </div>
          )}
          <div
            ref={scrollRef}
            onScroll={handleScroll}
            className="relative flex-1 overflow-y-auto bg-white dark:bg-card [scrollbar-width:thin] [scrollbar-color:#d4d4d8_transparent] dark:[scrollbar-color:#3f3f46_transparent]"
          >
        {parsedLines.filter(l => !l.isPhase || l.isTerminal).length === 0 ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3">
            {status === 'deployed' || status === 'failed' ? (
              <p className="text-xs text-zinc-400 dark:text-zinc-600">No logs available</p>
            ) : (
              <>
                <div className="flex items-center gap-1.5">
                  {[0, 1, 2].map((i) => (
                    <div
                      key={i}
                      className="h-1.5 w-1.5 rounded-full bg-zinc-300 dark:bg-foreground/20 animate-pulse"
                      style={{ animationDelay: `${i * 200}ms` }}
                    />
                  ))}
                </div>
                <p className="text-xs text-zinc-400 dark:text-zinc-600">Starting up the build machine…</p>
              </>
            )}
          </div>
        ) : (
          <div className="divide-y divide-zinc-100 dark:divide-border/20">
            {parsedLines.filter(l => !l.isPhase || l.isTerminal).map((line, idx) => {
              const level = LEVEL_CONFIG[line.kind];
              const rowBg = 'hover:bg-zinc-50 dark:hover:bg-muted/20';

              return (
                <div key={line.id} className={`flex items-start gap-3 px-4 py-[3px] transition-colors ${rowBg}`}>
                  {/* # */}
                  <span className="w-7 shrink-0 text-right text-[10px] text-zinc-300 dark:text-zinc-700 tabular-nums select-none pt-px">
                    {idx + 1}
                  </span>
                  {/* Time */}
                  <span className="w-[68px] shrink-0 text-[10px] text-zinc-400 dark:text-zinc-600 tabular-nums pt-px">{line.ts}</span>
                  {/* Ago */}
                  <span className="w-[52px] shrink-0 text-[10px] text-zinc-400 dark:text-zinc-600 tabular-nums pt-px">{getAgo(line.rawTs)}</span>
                  {/* Level */}
                  <span className={`w-[38px] shrink-0 text-[10px] font-semibold tabular-nums pt-px ${level.color}`}>
                    {level.label}
                  </span>
                  {/* Message */}
                  <span className={`flex-1 text-[11px] leading-relaxed min-w-0 pt-px ${MSG_COLOR[line.kind]} ${wrap || line.kind === 'error' ? 'break-words whitespace-pre-wrap' : 'truncate'}`}>
                    {line.message}
                  </span>
                </div>
              );
            })}

            {/* Blinking cursor while active */}
            {!isFinished && (
              <div className="flex items-center gap-3 px-4 py-[3px]">
                <span className="w-7 shrink-0" />
                <span className="w-[68px] shrink-0 text-[10px] text-zinc-400 dark:text-zinc-600 tabular-nums">
                  {new Date().toLocaleTimeString([], { hour12: false })}
                </span>
                <span className="w-[52px] shrink-0" />
                <span className="w-[38px] shrink-0" />
                <motion.div
                  animate={{ opacity: [1, 0] }}
                  transition={{ repeat: Infinity, duration: 0.8, ease: 'linear' }}
                  className="h-3.5 w-1.5 rounded-sm bg-sky-400/80"
                />
              </div>
            )}
          </div>
        )}

        {/* Jump to bottom */}
        {!atBottom && parsedLines.length > 0 && (
          <button
            onClick={scrollToBottom}
            className="sticky bottom-4 left-1/2 -translate-x-1/2 flex items-center gap-1.5 rounded-full border border-zinc-200 dark:border-border bg-white dark:bg-muted px-3 py-1.5 text-[11px] font-medium text-zinc-600 dark:text-zinc-300 shadow-md hover:shadow-lg transition-all hover:bg-zinc-50 dark:hover:bg-foreground/10"
          >
            <ChevronsDown className="h-3.5 w-3.5" /> Jump to bottom
          </button>
        )}
          </div>{/* end scrollRef */}
        </div>{/* end right flex-col */}
      </div>{/* end two-column body */}

      {/* ── Health check panel (live probe while VERIFYING) ── */}
      {healthCheck && currentState === 'VERIFYING' && status !== 'failed' && (
        <div className="shrink-0 border-t border-zinc-200 dark:border-border/50 bg-zinc-50 dark:bg-card px-4 py-3 space-y-2">
          <div className="flex items-center gap-2">
            <span className="text-[10px] font-medium text-zinc-500 uppercase tracking-wider">Health Check</span>
            <span className="ml-auto text-[10px] text-zinc-500 tabular-nums">
              {healthCheck.attempt} / {healthCheck.maxAttempts} attempts
            </span>
          </div>
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-1.5">
              <div className={`h-1.5 w-1.5 rounded-full ${!healthCheck.lastResult ? 'bg-zinc-500 animate-pulse' : healthCheck.lastResult.tcp === 'ok' ? 'bg-emerald-500' : 'bg-amber-500 animate-pulse'}`} />
              <span className="text-[10px] text-zinc-400 dark:text-zinc-500 tabular-nums">
                {!healthCheck.lastResult ? 'Probing…' : healthCheck.lastResult.tcp === 'ok' ? 'TCP ok' : 'Waiting for TCP…'}
              </span>
            </div>
            {healthCheck.lastResult?.httpStatus && (
              <span className={`text-[10px] tabular-nums font-mono ${healthCheck.lastResult.httpStatus < 400 ? 'text-emerald-500' : 'text-amber-400'}`}>
                HTTP {healthCheck.lastResult.httpStatus}
              </span>
            )}
            {healthCheck.lastResult?.responseTimeMs && (
              <span className="text-[10px] text-zinc-500 tabular-nums font-mono">
                {healthCheck.lastResult.responseTimeMs}ms
              </span>
            )}
            {(healthCheck.mode || healthCheck.resolvedPath) && (
              <span className="text-[10px] text-zinc-500 ml-auto">
                {healthCheck.mode === 'auto-health' ? 'Auto /health'
                  : healthCheck.mode === 'fallback-root' ? '/'
                  : healthCheck.resolvedPath || '/'}
              </span>
            )}
          </div>
          {healthCheck.lastResult?.error && !/^[A-Z_]+$/.test(healthCheck.lastResult.error) && (
            <p className="font-mono text-[10px] text-amber-400">{healthCheck.lastResult.error}</p>
          )}
        </div>
      )}

      {/* ── Failure details: health summary + crash output ── */}
      {isFinished && status === 'failed' && (
        <>
          {/* Health check final state */}
          {healthCheck && (
            <div className="shrink-0 border-t border-zinc-200 dark:border-border/50 bg-zinc-50 dark:bg-card px-4 py-2.5">
              <div className="flex items-center gap-2.5 flex-wrap">
                <div className="flex items-center gap-1.5">
                  <div className={`h-1.5 w-1.5 rounded-full ${healthCheck.lastResult?.tcp === 'ok' ? 'bg-amber-400' : 'bg-red-500'}`} />
                  <span className="text-[10px] text-zinc-500 tabular-nums">
                    {healthCheck.lastResult?.tcp === 'ok' ? 'TCP connected' : 'Port unreachable'}
                    {healthCheck.attempt ? ` · ${healthCheck.attempt} checks` : ''}
                  </span>
                </div>
                {healthCheck.lastResult?.httpStatus && (
                  <span className={`text-[10px] font-mono tabular-nums ${healthCheck.lastResult.httpStatus < 400 ? 'text-emerald-500' : 'text-red-400'}`}>
                    HTTP {healthCheck.lastResult.httpStatus}
                  </span>
                )}
                {/* Only show response time if TCP actually connected */}
                {healthCheck.lastResult?.tcp === 'ok' && healthCheck.lastResult?.responseTimeMs && (
                  <span className="text-[10px] text-zinc-500 font-mono tabular-nums">
                    {healthCheck.lastResult.responseTimeMs}ms
                  </span>
                )}
                {(healthCheck.mode || healthCheck.resolvedPath) && (
                  <span className="text-[10px] text-zinc-500 ml-auto">
                    {healthCheck.mode === 'auto-health' ? 'Auto-detected /health'
                      : healthCheck.mode === 'fallback-root' ? 'Fallback to /'
                      : healthCheck.resolvedPath || '/'}
                  </span>
                )}
              </div>
              {/* Only show raw error if it's human-readable (not an internal code) */}
              {healthCheck.lastResult?.error && !/^[A-Z_]+$/.test(healthCheck.lastResult.error) && (
                <p className="mt-1 font-mono text-[10px] text-red-400">{healthCheck.lastResult.error}</p>
              )}
            </div>
          )}

          {/* Crash output lives in the Runtime Logs tab - nothing extra shown here */}
        </>
      )}



      {/* ── Footer ── */}
      <div className="flex shrink-0 items-center justify-between border-t border-zinc-100 dark:border-border/50 bg-zinc-50 dark:bg-muted px-4 py-1.5">
        <span className="text-[10px] text-zinc-400 dark:text-zinc-600 tabular-nums">
          {parsedLines.filter(l => !l.isPhase).length} line{parsedLines.filter(l => !l.isPhase).length !== 1 ? 's' : ''}
        </span>
        {fullscreen && (
          <span className="text-[10px] text-zinc-400 dark:text-zinc-700">
            Press <kbd className="rounded border border-zinc-200 dark:border-border px-1 py-px text-[9px]">Esc</kbd> to exit
          </span>
        )}
      </div>
    </div>
  );

  const aiPopover = mounted ? createPortal(
    <AnimatePresence>
      {aiOpen && popoverPos && (
        <motion.div
          className="fixed z-[9999] w-[320px] rounded-xl bg-white dark:bg-card border border-zinc-200 dark:border-border shadow-xl overflow-hidden"
          style={{ top: popoverPos.top, left: popoverPos.left }}
          initial={{ opacity: 0, y: -6, scale: 0.97 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -4, scale: 0.98 }}
          transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
        >
          {/* Header */}
          <div className="flex items-center gap-2 border-b border-zinc-100 dark:border-border px-4 py-2.5">
            <div className={`h-6 w-6 rounded-full overflow-hidden flex-shrink-0 ${aiLoading ? 'animate-pulse' : ''}`}>
              <img src="/buddy-avatar.webp" alt="Buddy" className="w-full scale-[2] translate-y-[10%] object-cover" />
            </div>
            <span className="text-[12px] font-semibold text-zinc-900 dark:text-zinc-100">Ask Buddy</span>
            {aiLoading && <span className="text-[10px] text-emerald-500 animate-pulse ml-0.5">analyzing…</span>}
            <button
              onClick={() => setAiOpen(false)}
              className="ml-auto rounded p-0.5 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-muted transition-colors"
            >
              <X className="h-3 w-3" />
            </button>
          </div>

          {/* Content */}
          <div className="px-4 py-3 min-h-[64px] max-h-[260px] overflow-y-auto [scrollbar-width:thin]">
            {aiLoading && !aiExplanation ? (
              <div className="space-y-2">
                {[85, 100, 70].map((w, i) => (
                  <div key={i} className="h-2 animate-pulse rounded-full bg-zinc-200 dark:bg-muted" style={{ width: `${w}%` }} />
                ))}
              </div>
            ) : (
              <div className="text-[12px] leading-relaxed text-zinc-700 dark:text-zinc-300 space-y-1.5">
                {aiExplanation.split('\n').filter(Boolean).map((line, i) => {
                  const isBold = line.startsWith('**');
                  const text = line.replace(/\*\*/g, '');
                  return isBold
                    ? <p key={i} className="font-semibold text-zinc-900 dark:text-zinc-100 mt-2.5 first:mt-0">{text}</p>
                    : <p key={i}>{text}</p>;
                })}
                {aiLoading && (
                  <motion.span
                    animate={{ opacity: [1, 0] }}
                    transition={{ repeat: Infinity, duration: 0.6 }}
                    className="inline-block w-1 h-3 bg-emerald-400 rounded-sm ml-0.5 align-middle"
                  />
                )}
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="flex items-center justify-between border-t border-zinc-100 dark:border-border px-4 py-2">
            <span className="text-[9px] text-zinc-400 dark:text-zinc-600">read-only</span>
            <button onClick={() => setAiOpen(false)} className="text-[10px] text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 transition-colors">
              Dismiss
            </button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  ) : null;

  if (fullscreen && typeof document !== 'undefined') return <>{createPortal(viewer, document.body)}{aiPopover}</>;
  return <>{viewer}{aiPopover}</>;
}
