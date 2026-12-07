'use client';

import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { Icon } from '@iconify/react';
import { STEP_TITLES, type PendingCall } from './agent-model';

/**
 * What Buddy is about to do, docked on the input box the way a terminal assistant
 * asks for permission: the preview, then three choices, all from the keyboard.
 *
 *   1. Yes                                              Enter
 *   2. Yes, and don't ask again for <kind> in this chat
 *   3. No, tell Buddy what to do instead                Esc
 *
 * Option 2 is never offered for a change that cannot be taken back (a rollback,
 * a removal, anything carrying a database warning): those are confirmed one at a
 * time, every time.
 */

const OP = {
  '+': { sign: '+', cls: 'text-primary' },
  '~': { sign: '~', cls: 'text-amber-500' },
  '-': { sign: '−', cls: 'text-destructive' },
} as const;

// add_cron_job runs any command inside the app, so it is never allowed for the rest of a chat.
const RISKY = new Set(['rollback_app', 'unset_env', 'add_cron_job']);
export const isRisky = (c: PendingCall) => RISKY.has(c.name) || !!c.preview?.warning;

/** "deploys", "restarts": what option 2 would stop asking about. */
const KIND: Record<string, string> = {
  deploy_app: 'deploys', restart_app: 'restarts', set_env: 'variable changes', create_app: 'new apps', create_database: 'new databases',
  link_database: 'database links', add_cron_job: 'new cron jobs', set_cron_job_paused: 'pausing cron jobs', set_domain: 'domain changes', clean_server: 'server cleanups',
};

function Preview({ c }: { c: PendingCall }) {
  const p = c.preview;
  return (
    <div className="space-y-2">
      <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <Icon icon="tabler:hand-stop" className="h-4 w-4 shrink-0 text-amber-500" />
        {p?.title ?? c.summary ?? STEP_TITLES[c.name] ?? c.name}
      </p>
      {p && p.rows.length > 0 && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 pl-6 text-xs">
          {p.rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted-foreground">{k}</dt>
              <dd className={`min-w-0 break-words text-foreground ${k === 'Runs' || k === 'Code' ? 'font-mono' : ''}`}>{v}</dd>
            </div>
          ))}
        </dl>
      )}
      {p?.diff && p.diff.length > 0 && (
        <div className="ml-6 overflow-hidden rounded-lg border border-border bg-background/60 font-mono text-xs">
          {p.diff.map((d) => (
            <div key={d.op + d.key} className="flex items-baseline gap-2 border-b border-border px-3 py-1.5 last:border-0">
              <span className={`w-3 shrink-0 font-bold ${OP[d.op].cls}`}>{OP[d.op].sign}</span>
              <span className="shrink-0 text-foreground">{d.key}</span>
              <span className="min-w-0 truncate text-muted-foreground">
                {d.op === '+' && d.to}
                {d.op === '-' && <span className="line-through">{d.from}</span>}
                {d.op === '~' && <>{d.from} <span className="text-foreground">→</span> {d.to}</>}
              </span>
            </div>
          ))}
        </div>
      )}
      {p?.warning && (
        <p className="ml-6 rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-foreground">{p.warning}</p>
      )}
      {p?.note && <p className="pl-6 text-xs text-muted-foreground">{p.note}</p>}
    </div>
  );
}

export function ApprovalPanel({ calls, onApprove, onAllowKind, onRedirect }: {
  calls: PendingCall[];
  onApprove: () => void;
  /** Approve, and stop asking about these kinds of change in this chat. */
  onAllowKind: (names: string[]) => void;
  /** Not this: hand the person the input box to say what instead. */
  onRedirect: () => void;
}) {
  const risky = calls.some(isRisky);
  const kinds = [...new Set(calls.map((c) => KIND[c.name]).filter(Boolean))];
  const options = [
    { key: 'yes', label: calls.length > 1 ? `Yes to all ${calls.length}` : 'Yes', hint: '⏎', run: onApprove },
    ...(!risky && kinds.length ? [{ key: 'always', label: `Yes, and don't ask again for ${kinds.join(' and ')} in this chat`, hint: '', run: () => onAllowKind(calls.map((c) => c.name)) }] : []),
    { key: 'no', label: 'No, tell Buddy what to do instead', hint: 'esc', run: onRedirect },
  ];
  const [cursor, setCursor] = useState(0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Typing a reply in the input box is option 3 already; leave its keys alone.
      // Keys typed anywhere else (renaming a chat, a dialog) are never a decision.
      const t = e.target as HTMLElement | null;
      const typing = t?.tagName === 'TEXTAREA' && (t as HTMLTextAreaElement).value.trim();
      const elsewhere = t && (t.tagName === 'INPUT' || t.isContentEditable || (t.tagName === 'TEXTAREA' && !t.closest('[data-buddy-composer]')) || t.closest('[role="dialog"]'));
      if (typing || elsewhere) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); setCursor((c) => (c + 1) % options.length); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setCursor((c) => (c - 1 + options.length) % options.length); }
      else if (/^[1-3]$/.test(e.key) && Number(e.key) <= options.length) { e.preventDefault(); options[Number(e.key) - 1].run(); }
      else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); options[cursor].run(); }
      else if (e.key === 'Escape') { e.preventDefault(); onRedirect(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <motion.div
      initial={{ opacity: 0, y: 16, height: 0 }} animate={{ opacity: 1, y: 0, height: 'auto' }} exit={{ opacity: 0, y: 16, height: 0 }}
      transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
      className="overflow-hidden"
    >
      <div className="mb-2 max-h-[45vh] overflow-y-auto rounded-2xl border border-amber-500/30 bg-card shadow-lg">
        <div className="space-y-3 border-b border-border/60 p-4">
          {calls.map((c) => <Preview key={c.id} c={c} />)}
        </div>
        <div className="p-1.5" role="listbox" aria-label="Approve this change?">
          {options.map((o, i) => (
            <button
              key={o.key}
              type="button"
              role="option"
              aria-selected={i === cursor}
              onMouseEnter={() => setCursor(i)}
              onClick={o.run}
              className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm transition-colors ${i === cursor ? 'bg-muted text-foreground' : 'text-muted-foreground'}`}
            >
              <span className={`w-3 shrink-0 font-mono text-xs ${i === cursor ? 'text-primary' : 'opacity-0'}`}>❯</span>
              <span className="w-4 shrink-0 font-mono text-xs text-muted-foreground">{i + 1}.</span>
              <span className={`min-w-0 flex-1 ${o.key === 'yes' && i === cursor ? 'font-medium' : ''}`}>{o.label}</span>
              {o.hint && <kbd className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">{o.hint}</kbd>}
            </button>
          ))}
        </div>
      </div>
    </motion.div>
  );
}
