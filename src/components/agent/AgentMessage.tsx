'use client';

import { useState } from 'react';
import { motion } from 'framer-motion';
import { Icon } from '@iconify/react';
import { Check, Loader2, X } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { artifactIcon } from './ArtifactPanel';
import { STEP_TITLES, artifactFor, stepTarget, type AgentTurn, type Artifact, type Step } from './agent-model';

/** Buddy, cropped the way the deploy page's "Ask Buddy" shows him, so the AI looks the same everywhere. */
export function AgentAvatar({ size = 32, thinking }: { size?: number; thinking?: boolean }) {
  return (
    <div className={`shrink-0 overflow-hidden rounded-full border border-border bg-card shadow-sm ${thinking ? 'animate-pulse' : ''}`} style={{ width: size, height: size }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/buddy-avatar.webp" alt="" className="w-full translate-y-[10%] scale-[2] object-cover" />
    </div>
  );
}

export function UserAvatar({ name, avatar }: { name: string; avatar?: string | null }) {
  const initials = name.split(' ').map((p) => p[0]).filter(Boolean).slice(0, 2).join('').toUpperCase() || 'U';
  return avatar
    // eslint-disable-next-line @next/next/no-img-element
    ? <img src={avatar} alt="" className="h-8 w-8 shrink-0 rounded-full object-cover" />
    : <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-primary to-emerald-700 text-[11px] font-bold text-white">{initials}</div>;
}

export function Markdown({ text }: { text: string }) {
  return (
    <div className="space-y-2 text-sm leading-relaxed">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          // Never load an image: the address could carry data out the moment it renders,
          // and Buddy reads text other people write (logs, commits). A link waits for a click.
          img: ({ src, alt }) => <a href={typeof src === 'string' ? src : undefined} target="_blank" rel="noreferrer" className="font-medium text-primary hover:underline">{alt || 'image'}</a>,
          a: ({ children, href }) => <a href={href} target="_blank" rel="noreferrer" className="font-medium text-primary hover:underline">{children}</a>,
          code: ({ children, className }) => className
            ? <code className="block overflow-x-auto rounded-lg bg-muted/70 p-3 font-mono text-xs">{children}</code>
            : <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs">{children}</code>,
          pre: ({ children }) => <pre className="overflow-x-auto">{children}</pre>,
          ul: ({ children }) => <ul className="list-disc space-y-1 pl-5">{children}</ul>,
          ol: ({ children }) => <ol className="list-decimal space-y-1 pl-5">{children}</ol>,
          table: ({ children }) => <div className="overflow-x-auto rounded-lg border border-border"><table className="w-full text-left text-xs">{children}</table></div>,
          th: ({ children }) => <th className="border-b border-border bg-muted/50 px-3 py-2 font-semibold">{children}</th>,
          td: ({ children }) => <td className="border-b border-border px-3 py-2">{children}</td>,
          h1: ({ children }) => <p className="font-semibold">{children}</p>,
          h2: ({ children }) => <p className="font-semibold">{children}</p>,
          h3: ({ children }) => <p className="font-semibold">{children}</p>,
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

/** Three dots bouncing in turn, the way a chat app shows someone typing. */
export function TypingDots({ small }: { small?: boolean }) {
  const size = small ? 'h-1 w-1' : 'h-2 w-2';
  return (
    <span className={`inline-flex items-center ${small ? 'gap-0.5' : 'gap-1'}`} role="status" aria-label="Buddy is typing">
      {[0, 1, 2].map((i) => (
        <motion.span
          key={i}
          className={`${size} rounded-full bg-muted-foreground/70`}
          animate={{ y: [0, small ? -2 : -4, 0], opacity: [0.4, 1, 0.4] }}
          transition={{ duration: 0.9, repeat: Infinity, delay: i * 0.15, ease: 'easeInOut' }}
        />
      ))}
    </span>
  );
}

/** A centred pill between lines, for the moments that are not anyone speaking. */
export function Banner({ icon, text, tone = 'neutral' }: { icon: string; text: string; tone?: 'neutral' | 'good' | 'warn' }) {
  const color = tone === 'good' ? 'text-primary' : tone === 'warn' ? 'text-amber-500' : 'text-muted-foreground';
  return (
    <div className="flex items-center gap-3 px-1 py-1">
      <div className="h-px flex-1 bg-border/60" />
      <div className="flex shrink-0 items-center gap-1.5 rounded-full border border-primary/20 bg-primary/5 px-2.5 py-1">
        <Icon icon={icon} className={`h-2.5 w-2.5 ${color}`} />
        <span className="text-[10px] font-medium text-muted-foreground">{text}</span>
      </div>
      <div className="h-px flex-1 bg-border/60" />
    </div>
  );
}

function StepIcon({ state }: { state: Step['state'] }) {
  if (state === 'running') return <Loader2 className="h-3 w-3 animate-spin text-primary" />;
  if (state === 'ok') return <Check className="h-3 w-3 text-primary" />;
  if (state === 'waiting') return <Icon icon="tabler:hand-stop" className="h-3 w-3 text-amber-500" />;
  return <X className="h-3 w-3 text-destructive" />;
}

/** Opens by itself while the agent works and closes when it is done, unless the person chose: then their choice holds. */
function Trace({ steps, ms, open, onToggle }: { steps: Step[]; ms: Record<string, number>; open: boolean | null; onToggle: (next: boolean) => void }) {
  const running = steps.some((s) => s.state === 'running');
  const shown = open ?? running;
  return (
    <div className="px-1">
      <button type="button" onClick={() => onToggle(!shown)} className={`flex items-center gap-1 text-[10px] text-muted-foreground transition-opacity ${shown ? 'opacity-100' : 'opacity-60 hover:opacity-100'}`}>
        <Icon icon="tabler:chevron-right" className={`h-2.5 w-2.5 transition-transform ${shown ? 'rotate-90' : ''}`} />
        {running ? 'Working' : shown ? 'Hide steps' : 'Show steps'} · {steps.length} {steps.length === 1 ? 'step' : 'steps'}
      </button>
      {shown && (
        <div className="ml-1 mt-1.5 space-y-1 border-l border-border pl-3">
          {steps.map((s) => (
            <div key={s.id} className="flex items-center gap-2 text-[11px]">
              <StepIcon state={s.state} />
              <span className="text-foreground/80">{STEP_TITLES[s.name] ?? s.name}</span>
              {stepTarget(s) && <span className="font-mono text-[10px] text-primary/70">{String(stepTarget(s))}</span>}
              {s.state === 'declined' && <span className="text-[10px] text-muted-foreground">declined</span>}
              {s.state === 'error' && <span className="truncate text-[10px] text-destructive" title={s.result}>{(s.result ?? '').slice(0, 80)}</span>}
              {ms[s.id] !== undefined && <span className="ml-auto pl-2 text-[10px] text-muted-foreground/60">{ms[s.id] < 1000 ? `${ms[s.id]}ms` : `${(ms[s.id] / 1000).toFixed(1)}s`}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ArtifactCard({ artifact, active, onOpen }: { artifact: Artifact; active: boolean; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className={`flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition-all hover:border-primary/40 hover:bg-card hover:shadow-sm ${active ? 'border-primary/40 bg-primary/5' : 'border-border bg-muted/30'}`}
    >
      <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${active ? 'border-primary/20 bg-primary/10' : 'border-border bg-card'}`}>
        <Icon icon={artifactIcon(artifact)} className={`h-4 w-4 ${active ? 'text-primary' : 'text-muted-foreground'}`} />
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs font-semibold text-foreground">{artifact.title}</p>
        <p className="truncate text-[10px] text-muted-foreground">{artifact.subtitle}</p>
      </div>
      <Icon icon={active ? 'tabler:circle-x' : 'tabler:arrow-up-right'} className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
    </button>
  );
}

function Action({ icon, label, onClick, active, activeClass, text }: { icon: string; label: string; onClick: () => void; active?: boolean; activeClass?: string; text?: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`flex h-7 items-center gap-1 rounded-lg px-1.5 transition-colors ${active ? activeClass ?? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`}
    >
      <Icon icon={icon} className="h-3.5 w-3.5" />
      {text && <span className="text-[10px] font-medium">{text}</span>}
    </button>
  );
}

export function AgentTurnView({
  turn, streaming, ms, decisions, activeArtifactId, onOpenArtifact, rating, onRate, onRemember, onSaveShortcut, remembered, shortcutSaved,
}: {
  turn: AgentTurn;
  streaming?: boolean;
  ms: Record<string, number>;
  decisions: Record<string, { summary: string; approved: boolean; auto?: boolean }>;
  activeArtifactId: string | null;
  onOpenArtifact: (a: Artifact | null) => void;
  rating?: 'up' | 'down';
  onRate?: (r: 'up' | 'down' | undefined) => void;
  onRemember?: () => void;
  onSaveShortcut?: () => void;
  remembered?: boolean;
  shortcutSaved?: boolean;
}) {
  const [traceOpen, setTraceOpen] = useState<boolean | null>(null);
  const [copied, setCopied] = useState(false);
  const artifacts = turn.steps.map(artifactFor).filter((a): a is Artifact => !!a);
  const decided = turn.steps.filter((s) => decisions[s.id]);
  const done = !streaming && !turn.steps.some((s) => s.state === 'running' || s.state === 'waiting');

  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25, ease: 'easeOut' }} className="space-y-3">
      {decided.map((s) => (
        <Banner key={s.id} icon={decisions[s.id].approved ? 'tabler:circle-check' : 'tabler:circle-x'} tone={decisions[s.id].approved ? 'good' : 'warn'} text={`${decisions[s.id].auto ? 'Allowed in this chat' : decisions[s.id].approved ? 'You approved' : 'You declined'}: ${decisions[s.id].summary}`} />
      ))}
      <div className="flex items-start gap-3">
        <AgentAvatar thinking={streaming && !turn.text} />
        <div className="flex min-w-0 max-w-[85%] flex-col items-start gap-1.5">
          <span className="px-1 text-[10px] text-muted-foreground">Buddy</span>
          {(turn.text || streaming) && (
            <div className="rounded-2xl rounded-tl-sm border border-border bg-card px-4 py-3 text-foreground shadow-xs">
              {turn.text ? <Markdown text={turn.text} /> : null}
              {streaming && (turn.text
                ? <div className="mt-1.5"><TypingDots small /></div>
                : <div className="flex h-5 items-center px-1"><TypingDots /></div>)}
            </div>
          )}
          {artifacts.length > 0 && (
            <div className="w-full min-w-[260px] space-y-1.5">
              {artifacts.map((a) => <ArtifactCard key={a.id} artifact={a} active={activeArtifactId === a.id} onOpen={() => onOpenArtifact(activeArtifactId === a.id ? null : a)} />)}
            </div>
          )}
          {done && turn.text && (
            <div className="flex items-center gap-0.5 px-0.5">
              <Action icon="tabler:thumb-up" label="Good answer" active={rating === 'up'} onClick={() => onRate?.(rating === 'up' ? undefined : 'up')} />
              <Action icon="tabler:thumb-down" label="Bad answer (tells the Symplax team)" active={rating === 'down'} activeClass="bg-destructive/10 text-destructive" onClick={() => onRate?.(rating === 'down' ? undefined : 'down')} />
              <div className="mx-1 h-4 w-px bg-foreground/15" />
              <Action icon="tabler:copy" label="Copy answer" text={copied ? 'Copied' : undefined} active={copied} onClick={() => navigator.clipboard.writeText(turn.text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => {})} />
              <Action icon="tabler:brain" label="Remember this for future chats" text={remembered ? 'Remembered' : undefined} active={remembered} activeClass="bg-teal-500/10 text-teal-500" onClick={() => onRemember?.()} />
              <Action icon="tabler:bolt" label="Save the question as a / shortcut" text={shortcutSaved ? 'Shortcut saved' : undefined} active={shortcutSaved} activeClass="bg-amber-500/10 text-amber-500" onClick={() => onSaveShortcut?.()} />
            </div>
          )}
          {turn.steps.length > 0 && <Trace steps={turn.steps} ms={ms} open={traceOpen} onToggle={setTraceOpen} />}
        </div>
      </div>
    </motion.div>
  );
}

export function UserTurnView({ text, name, avatar }: { text: string; name: string; avatar?: string | null }) {
  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25, ease: 'easeOut' }} className="flex flex-row-reverse items-start gap-3">
      <UserAvatar name={name} avatar={avatar} />
      <div className="flex min-w-0 max-w-[85%] flex-col items-end gap-1">
        <span className="px-1 text-[10px] text-muted-foreground">{name}</span>
        <div className="whitespace-pre-wrap break-words rounded-2xl rounded-tr-sm bg-primary px-4 py-3 text-sm leading-relaxed text-primary-foreground">{text}</div>
      </div>
    </motion.div>
  );
}
