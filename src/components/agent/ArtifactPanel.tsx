'use client';

import { useState } from 'react';
import { Icon } from '@iconify/react';
import { Check, Copy, X } from 'lucide-react';
import type { Artifact } from './agent-model';

/**
 * Logs, tables and details a step produced, beside the chat rather than pasted into
 * it. The same content serves the desktop rail and the mobile sheet.
 */

export const artifactIcon = (a: Artifact) =>
  a.kind === 'logs' ? 'tabler:terminal-2' : a.kind === 'table' ? 'tabler:table' : 'tabler:file-text';

const show = (v: unknown): string =>
  v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);

function asText(a: Artifact): string {
  if (a.kind === 'logs') return a.lines.join('\n');
  if (a.kind === 'table') return JSON.stringify(a.rows, null, 2);
  return JSON.stringify(a.data, null, 2);
}

export function ArtifactBody({ artifact }: { artifact: Artifact }) {
  if (artifact.kind === 'logs') {
    return (
      <div className="h-full overflow-auto bg-neutral-950 p-3 font-mono text-[11px] leading-relaxed text-[#d4d4d4]">
        {artifact.lines.length === 0 ? <p className="text-muted-foreground">No output.</p> : artifact.lines.map((l, i) => (
          <div key={i} className="flex gap-3 whitespace-pre-wrap break-all">
            <span className="w-8 shrink-0 select-none text-right text-[#5a5a5a]">{i + 1}</span>
            <span className={/error|fail|exception|refused|denied/i.test(l) ? 'text-red-400' : /warn/i.test(l) ? 'text-amber-300' : ''}>{l}</span>
          </div>
        ))}
      </div>
    );
  }
  if (artifact.kind === 'table') {
    const cols = [...new Set(artifact.rows.flatMap((r) => Object.keys(r)))];
    return (
      <div className="h-full overflow-auto p-3">
        <div className="overflow-x-auto rounded-xl border border-border">
          <table className="w-full text-left text-xs">
            <thead className="bg-muted/50">
              <tr>{cols.map((c) => <th key={c} className="whitespace-nowrap border-b border-border px-3 py-2 font-semibold capitalize">{c.replace(/_/g, ' ')}</th>)}</tr>
            </thead>
            <tbody>
              {artifact.rows.map((r, i) => (
                <tr key={i} className="border-b border-border last:border-0">
                  {cols.map((c) => <td key={c} className="max-w-[220px] truncate px-3 py-2 font-mono text-[11px]" title={show(r[c])}>{show(r[c]) || <span className="text-muted-foreground">·</span>}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }
  return (
    <div className="h-full overflow-auto p-4">
      <dl className="space-y-3">
        {Object.entries(artifact.data).map(([k, v]) => (
          <div key={k}>
            <dt className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{k.replace(/([A-Z])/g, ' $1')}</dt>
            <dd className="mt-0.5 break-words text-sm text-foreground">
              {v !== null && typeof v === 'object'
                ? <pre className="overflow-x-auto rounded-lg bg-muted/60 p-2 font-mono text-[11px]">{JSON.stringify(v, null, 2)}</pre>
                : show(v) || <span className="text-muted-foreground">none</span>}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function ArtifactHeader({ artifact, onClose }: { artifact: Artifact; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-3 border-b border-border px-4 py-3">
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-primary/20 bg-primary/10">
        <Icon icon={artifactIcon(artifact)} className="h-4 w-4 text-primary" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-foreground">{artifact.title}</p>
        <p className="truncate text-[11px] text-muted-foreground">{artifact.subtitle}</p>
      </div>
      <button
        type="button"
        aria-label="Copy"
        onClick={() => navigator.clipboard.writeText(asText(artifact)).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {})}
        className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        {copied ? <Check className="h-4 w-4 text-primary" /> : <Copy className="h-4 w-4" />}
      </button>
      <button type="button" aria-label="Close" onClick={onClose} className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground">
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
