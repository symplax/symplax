'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '@iconify/react';
import { ArrowUp, Square } from 'lucide-react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { CONTEXT_MARK, type Shortcut } from './agent-model';

/**
 * The prompt box. `@` picks one of your apps, servers or databases from a list, so
 * the name is right the first time; `/` starts a common request or one you saved.
 * Text files attach as context (a .env, a log). What the model needs beyond the
 * typed words goes after a marker the chat never shows.
 */

/** Each with its own icon where it has one: an app's framework logo, a database's engine. */
export interface ResourceItem { name: string; icon?: string | null }
export interface Resources { apps: ResourceItem[]; servers: ResourceItem[]; databases: ResourceItem[] }
type Kind = 'app' | 'server' | 'database';
interface Mention { kind: Kind; name: string; icon?: string | null }
interface Attached { name: string; size: number; text: string }
interface Option { key: string; label: string; hint: string; icon: string; brand?: boolean; pick: () => void }

export const MODELS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', hint: 'Most capable' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', hint: 'Fast and capable' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', hint: 'Fastest, cheapest' },
];
export const MODES = [
  { id: 'ask', label: 'Ask first', hint: 'Approve every change' },
  { id: 'auto', label: 'Just do it', hint: 'Changes run without asking' },
];

const ACTIONS: { name: string; template: string; icon: string; hint: string }[] = [
  { name: 'deploy', template: 'Deploy @', icon: 'tabler:rocket', hint: 'Deploy the latest commit' },
  { name: 'logs', template: 'Show the latest logs of @', icon: 'tabler:terminal-2', hint: 'Read an app\'s logs' },
  { name: 'why-failed', template: 'Why did the last deploy of @ fail?', icon: 'tabler:bug', hint: 'Explain a failed deploy' },
  { name: 'restart', template: 'Restart @', icon: 'tabler:refresh', hint: 'Restart without rebuilding' },
  { name: 'rollback', template: 'Roll back @', icon: 'tabler:arrow-back-up', hint: 'Back to the last good version' },
  { name: 'env', template: 'Show the environment variables of @', icon: 'tabler:key', hint: 'Read or change variables' },
  { name: 'cron', template: 'Show the cron jobs of @', icon: 'tabler:clock', hint: 'Scheduled jobs and their runs' },
  { name: 'domain', template: 'Check the domain of @', icon: 'tabler:world', hint: 'DNS and HTTPS' },
  { name: 'server', template: 'How is @ doing? CPU, memory, disk and bandwidth.', icon: 'tabler:server-2', hint: 'Server health' },
  { name: 'new-database', template: 'Create a Postgres database called ', icon: 'tabler:database', hint: 'Create a database' },
  { name: 'new-app', template: 'Create an app from the GitHub repo ', icon: 'tabler:square-plus', hint: 'Deploy a new app' },
];

const ICON: Record<Kind, string> = { app: 'tabler:apps', server: 'tabler:server-2', database: 'tabler:database' };
const MAX_FILE = 200_000;

export function AgentComposer({
  onSend, busy, onStop, model, setModel, mode, setMode, resources, shortcuts, onDeleteShortcut, placeholder, compact, autoFocus, focusSignal,
}: {
  /** False when it was not sent (no key yet): the box keeps what was typed. */
  onSend: (text: string) => boolean | void;
  busy: boolean;
  onStop: () => void;
  model: string;
  setModel: (m: string) => void;
  mode: string;
  setMode: (m: string) => void;
  resources: Resources;
  shortcuts: Shortcut[];
  onDeleteShortcut: (id: string) => void;
  placeholder: string;
  compact?: boolean;
  autoFocus?: boolean;
  /** Changing it puts the cursor in the box, e.g. after "No, tell Buddy what to do instead". */
  focusSignal?: number;
}) {
  const [text, setText] = useState('');
  const [mentions, setMentions] = useState<Mention[]>([]);
  const [files, setFiles] = useState<Attached[]>([]);
  const [focused, setFocused] = useState(false);
  const [menu, setMenu] = useState<{ type: 'mention' | 'slash'; query: string } | null>(null);
  const [cursor, setCursor] = useState(0);
  const [fileError, setFileError] = useState('');
  const ta = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLDivElement>(null);
  // Always above the box, drawn on top of the page rather than inside the chat
  // panel: the panel clips what leaves it, so on the empty state (box near the
  // top) the list ran into the header and was cut off. Anchored to the box and
  // kept there on scroll and resize; shorter, and scrolling, when space is tight.
  const [anchor, setAnchor] = useState<{ left: number; bottom: number; maxHeight: number } | null>(null);
  useEffect(() => {
    if (!menu) { setAnchor(null); return; }
    const place = () => {
      const r = box.current?.getBoundingClientRect();
      if (!r) return;
      // Stops 10px under Buddy's header, so the header stays in view.
      const header = document.querySelector('[data-buddy-header]')?.getBoundingClientRect().bottom ?? 0;
      const room = r.top - 8 - (header + 10) - 14; // 14: the panel's own padding and border
      setAnchor({ left: r.left + 12, bottom: window.innerHeight - r.top + 8, maxHeight: Math.max(96, Math.min(320, room)) });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [menu]);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => { if (autoFocus) ta.current?.focus(); }, [autoFocus]);
  useEffect(() => { if (focusSignal) ta.current?.focus(); }, [focusSignal]);
  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, compact ? 140 : 180)}px`;
  }, [text, compact]);

  /** Open the right picker for what is just before the caret. */
  const sense = (value: string, caret: number) => {
    const before = value.slice(0, caret);
    const at = before.match(/(?:^|\s)@([\w.-]*)$/);
    if (at) return setMenu({ type: 'mention', query: at[1] });
    const slash = value.match(/^\/([\w-]*)$/);
    if (slash) return setMenu({ type: 'slash', query: slash[1] });
    setMenu(null);
  };

  const replaceTail = (pattern: RegExp, insert: string) => {
    const el = ta.current;
    const caret = el?.selectionStart ?? text.length;
    const before = text.slice(0, caret).replace(pattern, insert);
    const next = before + text.slice(caret);
    setText(next);
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(before.length, before.length); sense(next, before.length); });
  };

  const options: Option[] = useMemo(() => {
    if (!menu) return [];
    const q = menu.query.toLowerCase();
    if (menu.type === 'mention') {
      const all: Mention[] = [
        ...resources.apps.map((r) => ({ kind: 'app' as const, ...r })),
        ...resources.servers.map((r) => ({ kind: 'server' as const, ...r })),
        ...resources.databases.map((r) => ({ kind: 'database' as const, ...r })),
      ];
      // Everything that matches, not the first eight: apps come first, and a cap hid
      // every server and database from anyone with more than eight apps.
      return all.filter((r) => r.name.toLowerCase().includes(q)).map((r) => ({
        key: `${r.kind}:${r.name}`, label: r.name, hint: r.kind, icon: r.icon || ICON[r.kind], brand: !!r.icon,
        pick: () => {
          setMentions((m) => (m.some((x) => x.name === r.name && x.kind === r.kind) ? m : [...m, r]));
          replaceTail(/@([\w.-]*)$/, `@${r.name} `);
        },
      }));
    }
    const saved = shortcuts.filter((s) => s.name.toLowerCase().includes(q)).map((s) => ({
      key: `shortcut:${s.id}`, label: `/${s.name}`, hint: 'your shortcut', icon: 'tabler:bolt',
      pick: () => { setText(s.prompt); setMenu(null); requestAnimationFrame(() => ta.current?.focus()); },
    }));
    const built = ACTIONS.filter((a) => a.name.includes(q)).map((a) => ({
      key: `action:${a.name}`, label: `/${a.name}`, hint: a.hint, icon: a.icon,
      pick: () => {
        setText(a.template);
        requestAnimationFrame(() => { const el = ta.current; el?.focus(); el?.setSelectionRange(a.template.length, a.template.length); sense(a.template, a.template.length); });
      },
    }));
    return [...saved, ...built];
  }, [menu, resources, shortcuts, text]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { setCursor(0); }, [menu?.type, menu?.query]);

  const submit = () => {
    const typed = text.trim();
    if ((!typed && !files.length) || busy) return;
    const used = mentions.filter((m) => typed.includes(`@${m.name}`));
    const context = [
      used.length ? `Mentioned: ${used.map((m) => `${m.kind} "${m.name}"`).join(', ')}.` : '',
      ...files.map((f) => `Attached file ${f.name}:\n\`\`\`\n${f.text}\n\`\`\``),
    ].filter(Boolean).join('\n\n');
    if (onSend(context ? `${typed || 'See the attached file.'}${CONTEXT_MARK}${context}` : typed) === false) return;
    setText(''); setMentions([]); setFiles([]); setMenu(null); setFileError('');
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (menu && options.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setCursor((c) => (c + 1) % options.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setCursor((c) => (c - 1 + options.length) % options.length); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); options[cursor]?.pick(); return; }
    }
    if (e.key === 'Escape' && menu) { e.preventDefault(); setMenu(null); return; }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); }
  };

  const attach = async (list: FileList | null) => {
    setFileError('');
    for (const f of Array.from(list ?? [])) {
      if (f.size > MAX_FILE) { setFileError(`${f.name} is too large. Attach text files up to 200 KB.`); continue; }
      const content = await f.text();
      if (/\u0000/.test(content)) { setFileError(`${f.name} is not a text file.`); continue; }
      setFiles((x) => [...x, { name: f.name, size: f.size, text: content }]);
    }
    if (fileInput.current) fileInput.current.value = '';
  };

  const hasContent = !!text.trim() || files.length > 0;

  return (
    <div className="w-full" data-buddy-composer>
      {(mentions.length > 0 || files.length > 0) && (
        <div className="mb-2 flex flex-wrap items-center gap-1.5">
          {mentions.map((m) => (
            <span key={`${m.kind}:${m.name}`} className="inline-flex items-center gap-1.5 rounded-full border border-primary/20 bg-primary/10 px-2.5 py-1 text-xs font-semibold text-primary">
              <Icon icon={m.icon || ICON[m.kind]} className="h-3 w-3" />{m.name}
              <button type="button" aria-label={`Remove ${m.name}`} onClick={() => setMentions((x) => x.filter((y) => y !== m))} className="text-primary/60 hover:text-primary"><Icon icon="tabler:circle-x" className="h-3.5 w-3.5" /></button>
            </span>
          ))}
          {files.map((f, i) => (
            <span key={`${f.name}${i}`} className="inline-flex max-w-[220px] items-center gap-2 rounded-xl border border-border bg-muted/40 px-3 py-1.5">
              <Icon icon="tabler:file-text" className="h-3.5 w-3.5 shrink-0 text-primary" />
              <span className="min-w-0"><span className="block truncate text-[10px] font-bold">{f.name}</span><span className="block text-[9px] text-muted-foreground">{f.size < 1024 ? `${f.size} B` : `${(f.size / 1024).toFixed(1)} KB`}</span></span>
              <button type="button" aria-label={`Remove ${f.name}`} onClick={() => setFiles((x) => x.filter((_, j) => j !== i))} className="shrink-0 text-muted-foreground hover:text-destructive"><Icon icon="tabler:x" className="h-3.5 w-3.5" /></button>
            </span>
          ))}
        </div>
      )}

      <div ref={box} className="relative">
        {menu && options.length > 0 && anchor && createPortal(
          <div style={{ position: 'fixed', left: anchor.left, bottom: anchor.bottom }} className="z-[60] w-72 rounded-2xl border border-border bg-popover p-1.5 shadow-2xl">
            <div className="space-y-0.5 overflow-y-auto pr-1 [scrollbar-width:thin] [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-muted-foreground/30 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar]:w-1.5" style={{ maxHeight: anchor.maxHeight }}>
              {options.map((o, i) => (
                <div
                  key={o.key}
                  role="option"
                  aria-selected={i === cursor}
                  onMouseEnter={() => setCursor(i)}
                  onMouseDown={(e) => { e.preventDefault(); o.pick(); }}
                  ref={i === cursor ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
                  className={`group flex cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 transition-colors ${i === cursor ? 'bg-muted' : ''}`}
                >
                  <Icon icon={o.icon} className={`h-[18px] w-[18px] shrink-0 ${o.brand ? '' : 'text-muted-foreground'}`} />
                  <span className="min-w-0 flex-1 truncate text-sm text-foreground">{o.label}</span>
                  <span className="max-w-[45%] shrink-0 truncate text-[10px] text-muted-foreground/70">{o.hint}</span>
                  {o.key.startsWith('shortcut:') && (
                    <button type="button" aria-label="Delete shortcut" onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); onDeleteShortcut(o.key.slice(9)); }} className="hidden text-muted-foreground hover:text-destructive group-hover:block">
                      <Icon icon="tabler:trash" className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>,
          document.body,
        )}

        <div className={`rounded-2xl border bg-card p-3 transition-all ${focused ? 'border-primary shadow-[0_0_0_3px_hsl(var(--primary)/0.08)]' : 'border-border shadow-md'}`}>
          <textarea
            ref={ta}
            value={text}
            onChange={(e) => { setText(e.target.value); sense(e.target.value, e.target.selectionStart ?? e.target.value.length); }}
            onKeyDown={onKeyDown}
            onFocus={() => setFocused(true)}
            onBlur={() => { setFocused(false); setTimeout(() => setMenu(null), 120); }}
            onClick={(e) => sense(text, (e.target as HTMLTextAreaElement).selectionStart ?? text.length)}
            placeholder={placeholder}
            rows={1}
            style={{ minHeight: compact ? 36 : 52 }}
            className="block w-full resize-none bg-transparent px-1 py-1.5 text-[15px] leading-relaxed text-foreground outline-none placeholder:text-muted-foreground [scrollbar-width:none]"
          />
          <div className="mt-1 flex items-center gap-1">
            <Select value={model} onValueChange={setModel}>
              <SelectTrigger className="h-8 w-auto gap-1.5 border-0 bg-transparent px-2 text-xs shadow-none hover:bg-muted"><Icon icon="simple-icons:anthropic" className="h-3.5 w-3.5" /><SelectValue /></SelectTrigger>
              <SelectContent>{MODELS.map((m) => <SelectItem key={m.id} value={m.id}><span className="font-medium">{m.label}</span> <span className="text-muted-foreground">· {m.hint}</span></SelectItem>)}</SelectContent>
            </Select>
            <div className="h-4 w-px bg-border" />
            <Select value={mode} onValueChange={setMode}>
              <SelectTrigger className="h-8 w-auto gap-1.5 border-0 bg-transparent px-2 text-xs shadow-none hover:bg-muted">
                <Icon icon={mode === 'auto' ? 'tabler:bolt' : 'tabler:shield-check'} className="h-3.5 w-3.5" /><SelectValue />
              </SelectTrigger>
              <SelectContent>{MODES.map((m) => <SelectItem key={m.id} value={m.id}><span className="font-medium">{m.label}</span> <span className="text-muted-foreground">· {m.hint}</span></SelectItem>)}</SelectContent>
            </Select>
            <div className="flex-1" />
            <input ref={fileInput} type="file" multiple className="hidden" onChange={(e) => void attach(e.target.files)} />
            <button type="button" aria-label="Attach a text file" title="Attach a text file (.env, logs...)" onClick={() => fileInput.current?.click()} className={`flex h-8 w-8 items-center justify-center rounded-xl transition-colors hover:text-primary ${files.length ? 'text-primary' : 'text-muted-foreground'}`}>
              <Icon icon="tabler:paperclip" className="h-[18px] w-[18px]" />
            </button>
            {busy ? (
              <button type="button" aria-label="Stop" onClick={onStop} className="flex h-8 items-center justify-center rounded-xl border border-border px-4 text-foreground hover:bg-muted"><Square className="h-3.5 w-3.5" /></button>
            ) : (
              <button type="button" aria-label="Send" disabled={!hasContent} onClick={submit} className={`flex h-8 items-center justify-center rounded-xl px-4 transition-colors ${hasContent ? 'bg-primary text-primary-foreground hover:bg-primary/90' : 'cursor-not-allowed bg-muted text-muted-foreground'}`}>
                <ArrowUp className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </div>

      {fileError && <p className="mt-1.5 text-xs text-destructive">{fileError}</p>}
      <p className="mt-2 hidden text-center text-[10px] text-muted-foreground/70 md:block">
        Type <kbd className="rounded-md bg-muted px-1 py-0.5 text-[9px] font-bold text-muted-foreground">@</kbd> to mention an app, server or database ·{' '}
        <kbd className="rounded-md bg-muted px-1 py-0.5 text-[9px] font-bold text-muted-foreground">/</kbd> for quick actions
      </p>
    </div>
  );
}
