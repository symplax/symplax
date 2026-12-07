'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Plus, X, Loader2, Maximize2, Minimize2,
  Search, Download, Copy, Check, Eraser, Minus, Type, WifiOff,
} from 'lucide-react';
import { useTheme } from 'next-themes';
import { useSocket } from '@/context/SocketContext';
import { Buddy } from '@/components/mascot';
import { cn } from '@/lib/utils';
import '@xterm/xterm/css/xterm.css';

/**
 * Interactive root shell on a server, in the browser.
 *
 * One PTY per tab, each held on the API over SSH and streamed here. The
 * terminal itself is created imperatively and kept out of React state on
 * purpose: xterm owns its own DOM, and re-rendering it on every keystroke
 * would be both slow and wrong.
 *
 * The chrome around it deliberately mirrors AppRuntimeLogs (toolbar density,
 * fullscreen with Esc, the copyable name chip, download, search), because the
 * two are the same job from the user's side: read what the server is saying.
 * Someone who has used one should not have to learn the other.
 */

type TabState = 'connecting' | 'ready' | 'ended' | 'error';

interface ConsoleTab {
  key: string;
  sessionId: string | null;
  title: string;
  state: TabState;
  error?: string;
}

// Neutral, matching the dashboard's card colour (#0A0A0A, the theme's --card) exactly, as AppRuntimeLogs does. The first
// pass used a slate/navy family, which read as blue next to the rest of the
// dashboard: the chrome around the terminal is zinc, so a cool-tinted ground
// made the console look like it came from somewhere else.
//
// Only the ground and the greys are neutralised. The ANSI colours themselves
// stay vivid, because they are not decoration: they are what `ls`, `git` and
// every MOTD use to mean something.
const THEME_DARK = {
  background: '#0a0a0a', foreground: '#e4e4e7', cursor: '#34d399',
  selectionBackground: '#3f3f46',
  black: '#18181b', red: '#f87171', green: '#4ade80', yellow: '#fbbf24',
  blue: '#60a5fa', magenta: '#c084fc', cyan: '#22d3ee', white: '#d4d4d8',
  brightBlack: '#71717a', brightRed: '#fca5a5', brightGreen: '#86efac',
  brightYellow: '#fde047', brightBlue: '#93c5fd', brightMagenta: '#d8b4fe',
  brightCyan: '#67e8f9', brightWhite: '#fafafa',
};

const THEME_LIGHT = {
  background: '#ffffff', foreground: '#27272a', cursor: '#059669',
  selectionBackground: '#d4d4d8',
  black: '#27272a', red: '#dc2626', green: '#15803d', yellow: '#a16207',
  blue: '#1d4ed8', magenta: '#7e22ce', cyan: '#0e7490', white: '#52525b',
  brightBlack: '#71717a', brightRed: '#b91c1c', brightGreen: '#166534',
  brightYellow: '#854d0e', brightBlue: '#1e40af', brightMagenta: '#6b21a8',
  brightCyan: '#155e75', brightWhite: '#18181b',
};

const MIN_FONT = 10;
const MAX_FONT = 20;
const FONT_KEY = 'symplax:console:fontSize';

let tabCounter = 0;

interface TermEntry {
  term: any;
  fit: any;
  search: any;
  el: HTMLDivElement;
}

export function ServerConsole({
  serverId,
  serverName,
  serverOnline,
}: {
  serverId: string;
  serverName?: string;
  serverOnline: boolean;
}) {
  const { socket, isConnected } = useSocket();
  const { resolvedTheme } = useTheme();
  const [tabs, setTabs] = useState<ConsoleTab[]>([]);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [query, setQuery] = useState('');
  const [copied, setCopied] = useState(false);
  const [fontSize, setFontSize] = useState(13);

  const terms = useRef<Map<string, TermEntry>>(new Map());
  const hostRef = useRef<HTMLDivElement | null>(null);
  const sessionToKey = useRef<Map<string, string>>(new Map());
  const tabsRef = useRef<ConsoleTab[]>([]);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => { tabsRef.current = tabs; }, [tabs]);

  // Font size is a per-person comfort setting, not app state, so it is
  // remembered locally and never round-trips to the server.
  useEffect(() => {
    try {
      const saved = parseInt(localStorage.getItem(FONT_KEY) || '', 10);
      if (saved >= MIN_FONT && saved <= MAX_FONT) setFontSize(saved);
    } catch {}
  }, []);

  const patch = useCallback((key: string, next: Partial<ConsoleTab>) => {
    setTabs((prev) => prev.map((t) => (t.key === key ? { ...t, ...next } : t)));
  }, []);

  const openTab = useCallback(async () => {
    if (!socket || !hostRef.current) return;
    const key = `t${++tabCounter}`;
    const el = document.createElement('div');
    el.style.cssText = 'position:absolute;inset:0;display:none';
    hostRef.current.appendChild(el);

    // Imported here rather than at module scope: xterm touches `window` on
    // import, which breaks the Next.js server render of this page.
    const { Terminal } = await import('@xterm/xterm');
    const { FitAddon } = await import('@xterm/addon-fit');
    const { WebLinksAddon } = await import('@xterm/addon-web-links');
    const { SearchAddon } = await import('@xterm/addon-search');

    const term = new Terminal({
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, "Cascadia Mono", monospace',
      fontSize,
      lineHeight: 1.2,
      cursorBlink: true,
      scrollback: 10000,
      theme: resolvedTheme === 'light' ? THEME_LIGHT : THEME_DARK,
      // Selecting text is how people copy out of a terminal, and the default
      // narrow word separators make double-click select half a path.
      wordSeparator: ' ()[]{}\'"`,;:',
    });
    const fit = new FitAddon();
    const search = new SearchAddon();
    term.loadAddon(fit);
    term.loadAddon(search);
    term.loadAddon(new WebLinksAddon());
    term.open(el);
    terms.current.set(key, { term, fit, search, el });

    setTabs((prev) => [...prev, { key, sessionId: null, title: `Terminal ${prev.length + 1}`, state: 'connecting' }]);
    setActiveKey(key);

    requestAnimationFrame(() => {
      el.style.display = 'block';
      try { fit.fit(); } catch {}
      term.focus();
      socket.emit('console:open', { serverId, cols: term.cols, rows: term.rows });
    });

    term.onData((data: string) => {
      const sid = tabsRef.current.find((t) => t.key === key)?.sessionId;
      if (sid) socket.emit('console:input', { sessionId: sid, data });
    });
    term.onResize(({ cols, rows }: { cols: number; rows: number }) => {
      const sid = tabsRef.current.find((t) => t.key === key)?.sessionId;
      if (sid) socket.emit('console:resize', { sessionId: sid, cols, rows });
    });

    // In a terminal Ctrl+C means SIGINT, so it cannot also mean copy. Mirror
    // what every terminal emulator does: Ctrl/Cmd+Shift+C copies the
    // selection, and Cmd+F opens find rather than the browser's own.
    term.attachCustomKeyEventHandler((e: KeyboardEvent) => {
      if (e.type !== 'keydown') return true;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.shiftKey && e.key.toLowerCase() === 'c') {
        const sel = term.getSelection();
        if (sel) { void navigator.clipboard.writeText(sel); return false; }
      }
      if (mod && e.key.toLowerCase() === 'f') {
        setShowSearch(true);
        requestAnimationFrame(() => searchInputRef.current?.focus());
        return false;
      }
      return true;
    });
  }, [socket, serverId, fontSize, resolvedTheme]);

  const closeTab = useCallback((key: string) => {
    const entry = terms.current.get(key);
    const tab = tabsRef.current.find((t) => t.key === key);
    if (tab?.sessionId && socket) socket.emit('console:close', { sessionId: tab.sessionId });
    if (tab?.sessionId) sessionToKey.current.delete(tab.sessionId);
    if (entry) {
      try { entry.term.dispose(); } catch {}
      entry.el.remove();
      terms.current.delete(key);
    }
    setTabs((prev) => {
      const next = prev.filter((t) => t.key !== key);
      setActiveKey((cur) => (cur === key ? next[next.length - 1]?.key ?? null : cur));
      return next;
    });
  }, [socket]);

  // ── Socket wiring ────────────────────────────────────────────────────────
  useEffect(() => {
    if (!socket) return;

    const onReady = ({ sessionId }: { sessionId: string }) => {
      const pending = tabsRef.current.find((t) => t.state === 'connecting' && !t.sessionId);
      if (!pending) return;
      sessionToKey.current.set(sessionId, pending.key);
      patch(pending.key, { sessionId, state: 'ready' });
      const entry = terms.current.get(pending.key);
      if (entry) socket.emit('console:resize', { sessionId, cols: entry.term.cols, rows: entry.term.rows });
    };
    const onOutput = ({ sessionId, data }: { sessionId: string; data: string }) => {
      const key = sessionToKey.current.get(sessionId);
      if (key) terms.current.get(key)?.term.write(data);
    };
    const onExit = ({ sessionId }: { sessionId: string }) => {
      const key = sessionToKey.current.get(sessionId);
      if (key) patch(key, { state: 'ended' });
    };
    const onError = ({ sessionId, error }: { sessionId?: string; error: string }) => {
      const key = sessionId ? sessionToKey.current.get(sessionId) : undefined;
      const target = key ?? tabsRef.current.find((t) => t.state === 'connecting' && !t.sessionId)?.key;
      if (!target) return;
      terms.current.get(target)?.term.write(`\r\n\u001b[31m${error}\u001b[0m\r\n`);
      patch(target, { state: 'error', error });
    };

    socket.on('console:ready', onReady);
    socket.on('console:output', onOutput);
    socket.on('console:exit', onExit);
    socket.on('console:error', onError);
    return () => {
      socket.off('console:ready', onReady);
      socket.off('console:output', onOutput);
      socket.off('console:exit', onExit);
      socket.off('console:error', onError);
    };
  }, [socket, patch]);

  useEffect(() => {
    if (!socket || !isConnected) return;
    for (const tab of tabsRef.current) {
      if (tab.sessionId && tab.state === 'ready') socket.emit('console:reattach', { sessionId: tab.sessionId });
    }
    const onReattached = ({ sessionId, ok }: { sessionId: string; ok: boolean }) => {
      const key = sessionToKey.current.get(sessionId);
      if (!key) return;
      if (ok) terms.current.get(key)?.term.write('\r\n\u001b[90m[reconnected]\u001b[0m\r\n');
      else {
        terms.current.get(key)?.term.write('\r\n\u001b[33m[session expired while disconnected]\u001b[0m\r\n');
        patch(key, { state: 'ended' });
      }
    };
    socket.on('console:reattached', onReattached);
    return () => { socket.off('console:reattached', onReattached); };
  }, [socket, isConnected, patch]);

  // ── Visibility, sizing, theme ────────────────────────────────────────────
  useEffect(() => {
    for (const [key, entry] of terms.current) {
      entry.el.style.display = key === activeKey ? 'block' : 'none';
    }
    if (!activeKey) return;
    const entry = terms.current.get(activeKey);
    if (!entry) return;
    requestAnimationFrame(() => {
      try { entry.fit.fit(); } catch {}
      entry.term.focus();
    });
  }, [activeKey, tabs.length, fullscreen]);

  useEffect(() => {
    if (!hostRef.current) return;
    const ro = new ResizeObserver(() => {
      if (!activeKey) return;
      try { terms.current.get(activeKey)?.fit.fit(); } catch {}
    });
    ro.observe(hostRef.current);
    return () => ro.disconnect();
  }, [activeKey]);

  useEffect(() => {
    for (const { term, fit } of terms.current.values()) {
      term.options.fontSize = fontSize;
      try { fit.fit(); } catch {}
    }
    try { localStorage.setItem(FONT_KEY, String(fontSize)); } catch {}
  }, [fontSize]);

  // Repaint open terminals when the dashboard theme changes, so a shell that
  // was already running does not stay on the old palette.
  useEffect(() => {
    const theme = resolvedTheme === 'light' ? THEME_LIGHT : THEME_DARK;
    for (const { term } of terms.current.values()) term.options.theme = theme;
  }, [resolvedTheme]);

  // Esc leaves fullscreen, or closes find if it is open. Matches the log
  // viewer, where Esc is already the way out.
  useEffect(() => {
    const fn = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (showSearch) { setShowSearch(false); setQuery(''); terms.current.get(activeKey!)?.search.clearDecorations?.(); }
      else if (fullscreen) setFullscreen(false);
    };
    window.addEventListener('keydown', fn);
    return () => window.removeEventListener('keydown', fn);
  }, [fullscreen, showSearch, activeKey]);

  useEffect(() => () => {
    for (const { term, el } of terms.current.values()) {
      try { term.dispose(); } catch {}
      el.remove();
    }
    terms.current.clear();
  }, []);

  // ── Toolbar actions ──────────────────────────────────────────────────────
  const activeEntry = activeKey ? terms.current.get(activeKey) : undefined;

  const runSearch = useCallback((value: string, back = false) => {
    setQuery(value);
    if (!activeKey || !value) return;
    const entry = terms.current.get(activeKey);
    try {
      back ? entry?.search.findPrevious(value) : entry?.search.findNext(value);
    } catch {}
  }, [activeKey]);

  /** The visible buffer as text. Used by both copy and download. */
  const bufferText = useCallback(() => {
    if (!activeKey) return '';
    const term = terms.current.get(activeKey)?.term;
    if (!term) return '';
    const buf = term.buffer.active;
    const out: string[] = [];
    for (let i = 0; i < buf.length; i++) out.push(buf.getLine(i)?.translateToString(true) ?? '');
    // Terminals pad to the full height, so trailing blanks are an artifact of
    // the grid rather than part of what was printed.
    while (out.length && !out[out.length - 1].trim()) out.pop();
    return out.join('\n');
  }, [activeKey]);

  const copyAll = useCallback(async () => {
    const term = activeEntry?.term;
    // Prefer an explicit selection: if someone highlighted three lines, they
    // asked for three lines, not the whole scrollback.
    const text = term?.getSelection() || bufferText();
    if (!text) return;
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }, [activeEntry, bufferText]);

  const download = useCallback(() => {
    const text = bufferText();
    if (!text) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const blob = new Blob([text], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${serverName || 'server'}-console-${stamp}.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
  }, [bufferText, serverName]);

  const active = tabs.find((t) => t.key === activeKey);
  const iconBtn =
    'rounded p-1.5 text-zinc-400 dark:text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-200 ' +
    'hover:bg-zinc-100 dark:hover:bg-muted transition-colors disabled:opacity-40 disabled:hover:bg-transparent';

  return (
    <div
      className={cn(
        'flex flex-col overflow-hidden bg-white dark:bg-card',
        fullscreen
          ? 'fixed inset-0 z-[9999] rounded-none'
          // An explicit viewport-derived height, the same approach
          // AppRuntimeLogs uses, rather than h-full and flex-1.
          //
          // Flex does not work here: the terminal surface positions xterm
          // absolutely, so it contributes no height of its own, and a chain of
          // flex-1 resolves the whole card to toolbar + tabs + status bar and
          // nothing in between. That is exactly what happened, and the console
          // collapsed to a single line.
          //
          // 15rem is the page chrome above and below it: the layout's top
          // padding, the server header, the tab bar, and the bottom gutter.
          : 'h-[calc(100dvh-15rem)] min-h-[24rem] rounded-2xl border border-border shadow-sm'
      )}
    >
      {/* ── One bar: tabs on the left, tools on the right ──
          A separate title row cost a whole strip of vertical space to print
          the word "Console" directly underneath the Console tab that was
          already selected. The tabs live there now, the way every terminal
          emulator does it. */}
      <div className="flex shrink-0 items-center gap-1 border-b border-zinc-200 bg-zinc-50 px-2 py-1.5 dark:border-border/80 dark:bg-muted">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              onClick={() => setActiveKey(tab.key)}
              className={cn(
                'group flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors',
                tab.key === activeKey
                  ? 'bg-white text-zinc-900 shadow-sm dark:bg-muted dark:text-zinc-100'
                  : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-500 dark:hover:text-zinc-300'
              )}
            >
              {tab.state === 'connecting' ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <span
                  className={cn(
                    'h-1.5 w-1.5 rounded-full',
                    tab.state === 'ready' ? 'bg-emerald-500' : tab.state === 'error' ? 'bg-red-500' : 'bg-zinc-400'
                  )}
                />
              )}
              {tab.title}
              <span
                role="button"
                tabIndex={-1}
                aria-label={`Close ${tab.title}`}
                onClick={(e) => { e.stopPropagation(); closeTab(tab.key); }}
                className="ml-0.5 rounded p-0.5 opacity-0 transition-opacity hover:bg-zinc-200 group-hover:opacity-100 dark:hover:bg-foreground/10"
              >
                <X className="h-3 w-3" />
              </span>
            </button>
          ))}
          {/* Sits next to the last tab rather than at the far right, so it
              reads as "one more of these" and is where the pointer already is
              after closing one. */}
          <button
            onClick={openTab}
            disabled={!serverOnline || !isConnected}
            aria-label="New terminal"
            title="New terminal"
            className="shrink-0 rounded-lg p-1.5 text-zinc-400 transition-colors hover:bg-zinc-200/60 hover:text-zinc-700 disabled:opacity-40 disabled:hover:bg-transparent dark:text-zinc-500 dark:hover:bg-muted dark:hover:text-zinc-200"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>

        {!isConnected && (
          <span className="flex shrink-0 items-center gap-1 pr-1 text-[10px] font-medium text-amber-600 dark:text-amber-400">
            <WifiOff className="h-3 w-3" /> Reconnecting
          </span>
        )}

        <div className="flex shrink-0 items-center gap-0.5">
          {showSearch && (
            <div className="mr-1 flex items-center gap-1 rounded border border-zinc-200 bg-white px-1.5 dark:border-border dark:bg-card">
              <Search className="h-3 w-3 shrink-0 text-zinc-400" />
              <input
                ref={searchInputRef}
                value={query}
                onChange={(e) => runSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') runSearch(query, e.shiftKey);
                }}
                placeholder="Find in output"
                className="w-36 bg-transparent py-1 text-[11px] outline-none placeholder:text-zinc-400"
              />
              <button onClick={() => { setShowSearch(false); setQuery(''); }} className="text-zinc-400 hover:text-zinc-600">
                <X className="h-3 w-3" />
              </button>
            </div>
          )}

          <button onClick={() => setShowSearch((v) => !v)} title="Find (Cmd/Ctrl+F)" className={iconBtn} disabled={!active}>
            <Search className="h-3.5 w-3.5" />
          </button>
          <button onClick={copyAll} title="Copy selection, or everything" className={iconBtn} disabled={!active}>
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
          </button>
          <button onClick={download} title="Download this shell's output" className={iconBtn} disabled={!active}>
            <Download className="h-3.5 w-3.5" />
          </button>
          <button onClick={() => activeEntry?.term.clear()} title="Clear screen" className={iconBtn} disabled={!active}>
            <Eraser className="h-3.5 w-3.5" />
          </button>

          <span className="mx-0.5 h-4 w-px bg-zinc-200 dark:bg-foreground/10" />

          <button onClick={() => setFontSize((f) => Math.max(MIN_FONT, f - 1))} title="Smaller text" className={iconBtn} disabled={fontSize <= MIN_FONT}>
            <Minus className="h-3.5 w-3.5" />
          </button>
          <button onClick={() => setFontSize((f) => Math.min(MAX_FONT, f + 1))} title="Larger text" className={iconBtn} disabled={fontSize >= MAX_FONT}>
            <Type className="h-3.5 w-3.5" />
          </button>
          <button onClick={() => setFullscreen((v) => !v)} title={fullscreen ? 'Exit fullscreen (Esc)' : 'Fullscreen'} className={iconBtn}>
            {fullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {/* ── Terminal surface ── */}
      <div className="relative min-h-0 flex-1 bg-white dark:bg-card">
        <div ref={hostRef} className="absolute inset-0 p-2" />
        {tabs.length === 0 && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 text-center">
            {/* typing: the one pose that is literally this screen's subject.
                Sleeping would be the obvious empty-state choice, but this is
                an invitation to start, not a report that nothing is happening. */}
            <Buddy pose="typing" size={120} className="-mb-2" />
            <div className="space-y-1">
              <p className="text-sm font-medium text-zinc-600 dark:text-zinc-300">
                {!serverOnline ? 'This server is offline' : !isConnected ? 'Connecting to Symplax…' : 'Ready when you are'}
              </p>
              {serverOnline && isConnected && (
                <p className="mx-auto max-w-xs text-xs text-zinc-500 dark:text-zinc-500">
                  Press + to open a terminal on this server.
                </p>
              )}
            </div>
          </div>
        )}
      </div>

      {/* ── Status bar ── */}
      <div className="flex shrink-0 items-center justify-between gap-3 border-t border-zinc-200 bg-zinc-50 px-3 py-1.5 text-[10px] text-zinc-500 dark:border-border/80 dark:bg-muted dark:text-zinc-500">
        <span className="truncate">
          {active?.state === 'ready'
            ? 'Connected as root. Recorded, and closes after 30 minutes idle.'
            : active?.state === 'error'
              ? active.error
              : active?.state === 'ended'
                ? 'Session ended.'
                : 'Sessions are recorded and close after 30 minutes idle.'}
        </span>
        <span className="hidden shrink-0 items-center gap-3 sm:flex">
          <span>⌘⇧C copy</span>
          <span>⌘F find</span>
          {tabs.length > 0 && <span>{tabs.length} open</span>}
        </span>
      </div>
    </div>
  );
}
