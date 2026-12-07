'use client';

import { Fragment, useRef } from 'react';
import { cn } from '@/lib/utils';

/**
 * Light shell colouring for the command boxes (workers, cron) and plain-text log
 * colouring for the log views. No parser: it only has to make a command easy to
 * read and a failure easy to spot.
 */

type Kind = 'cmd' | 'flag' | 'str' | 'var' | 'op' | 'text';

const COLOR: Record<Kind, string> = {
  cmd: 'text-sky-700 dark:text-sky-300',
  flag: 'text-amber-700 dark:text-amber-300',
  str: 'text-emerald-700 dark:text-emerald-300',
  var: 'text-violet-600 dark:text-violet-300',
  op: 'text-zinc-400 dark:text-zinc-500',
  text: 'text-zinc-800 dark:text-zinc-200',
};

const TOKEN = /("(?:[^"\\]|\\.)*"?|'[^']*'?)|(\$\{?[A-Za-z_][A-Za-z0-9_]*\}?)|(&&|\|\||;|\||[0-9]?>&[0-9]|[0-9]?>>?|<)|(\s+)|([^\s"';|&<>$]+|.)/g;
const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;

function tokenizeShell(src: string): { text: string; kind: Kind }[] {
  const out: { text: string; kind: Kind }[] = [];
  let expectCommand = true;
  let afterRedirect = false;
  for (const m of src.matchAll(TOKEN)) {
    const [text, str, variable, op, space] = m;
    if (space) { out.push({ text, kind: 'text' }); continue; }
    if (str) { out.push({ text, kind: 'str' }); expectCommand = false; afterRedirect = false; continue; }
    if (variable) { out.push({ text, kind: 'var' }); expectCommand = false; afterRedirect = false; continue; }
    if (op) {
      out.push({ text, kind: 'op' });
      const redirect = /[<>]/.test(op);
      afterRedirect = redirect && !op.includes('&');
      if (!redirect) expectCommand = true;
      continue;
    }
    if (afterRedirect) { out.push({ text, kind: 'text' }); afterRedirect = false; continue; }
    if (expectCommand && ASSIGN.test(text)) { out.push({ text, kind: 'var' }); continue; }
    if (expectCommand) { out.push({ text, kind: 'cmd' }); expectCommand = false; continue; }
    out.push({ text, kind: text.startsWith('-') ? 'flag' : 'text' });
  }
  return out;
}

/** A command shown read-only, coloured. */
export function ShellCommand({ command, className }: { command: string; className?: string }) {
  return (
    <span className={className}>
      {tokenizeShell(command).map((t, i) => (
        <span key={i} className={COLOR[t.kind]}>{t.text}</span>
      ))}
    </span>
  );
}

/**
 * A textarea with the command coloured underneath it. The textarea's own text is
 * transparent so the caret and selection still work; both layers share font,
 * padding and wrapping, so they line up character for character.
 */
export function ShellCommandInput({ value, onChange, placeholder, rows = 3, disabled }: {
  value: string; onChange: (v: string) => void; placeholder?: string; rows?: number; disabled?: boolean;
}) {
  const under = useRef<HTMLPreElement>(null);
  const layer = 'm-0 w-full whitespace-pre-wrap break-words p-0 font-mono text-xs leading-5 [overflow-wrap:anywhere]';
  return (
    <div className="relative flex-1">
      <pre ref={under} aria-hidden className={cn(layer, 'pointer-events-none absolute inset-0 overflow-hidden')}>
        <ShellCommand command={value} />
        {/* a trailing newline needs a character after it to take up a line */}
        {value.endsWith('\n') && ' '}
      </pre>
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onScroll={(e) => { if (under.current) under.current.scrollTop = e.currentTarget.scrollTop; }}
        placeholder={placeholder}
        rows={rows}
        disabled={disabled}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        className={cn(
          layer,
          'relative block resize-none overflow-y-auto bg-transparent text-transparent caret-zinc-800 [scrollbar-width:none] placeholder:text-zinc-400 focus:outline-none disabled:opacity-60 dark:caret-zinc-200 dark:placeholder:text-zinc-600 [&::-webkit-scrollbar]:hidden',
        )}
      />
    </div>
  );
}

const TIMESTAMP = /^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?|\[[^\]]*\d{2}:\d{2}:\d{2}[^\]]*\])\s?/;
const ERROR = /\b(error|errors|err|failed|failure|fatal|exception|panic|traceback|refused|denied|cannot|could not|unhandled)\b/i;
const WARN = /\b(warn|warning|deprecated)\b/i;

/** One log line: errors red, warnings amber, a leading timestamp dimmed. `onDark` for a viewer that is always dark. */
export function LogLine({ line, onDark = false }: { line: string; onDark?: boolean }) {
  const ts = line.match(TIMESTAMP);
  const rest = ts ? line.slice(ts[0].length) : line;
  const tone = ERROR.test(rest)
    ? (onDark ? 'text-red-400' : 'text-red-600 dark:text-red-400')
    : WARN.test(rest)
    ? (onDark ? 'text-amber-300' : 'text-amber-700 dark:text-amber-300')
    : undefined;
  return (
    <Fragment>
      {ts && <span className={onDark ? 'text-zinc-500' : 'text-muted-foreground/60'}>{ts[0]}</span>}
      <span className={tone}>{rest}</span>
    </Fragment>
  );
}
