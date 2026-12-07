'use client';

import { useState } from 'react';
import { Icon } from '@iconify/react';
import { Check, Copy } from 'lucide-react';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { showToast } from '@/lib/toast-utils';

/**
 * Use Symplax from an assistant you already have (Claude Code, Cursor, Codex)
 * through `symplax mcp`. The other way in besides Buddy: no key to add here,
 * because the assistant brings its own model.
 */

type AssistantKey = 'claude' | 'cursor' | 'codex';

const LOGIN = 'npx symplax@latest login --ai';

const ASSISTANTS: { key: AssistantKey; name: string; icon: string; where: string; setup: string; shell: boolean }[] = [
  { key: 'claude', name: 'Claude Code', icon: 'simple-icons:claude', where: 'In a terminal', setup: 'claude mcp add --scope user symplax -- npx -y symplax@latest mcp', shell: true },
  { key: 'cursor', name: 'Cursor', icon: 'simple-icons:cursor', where: 'In ~/.cursor/mcp.json', shell: false,
    setup: '{\n  "mcpServers": {\n    "symplax": {\n      "command": "npx",\n      "args": ["-y", "symplax@latest", "mcp"]\n    }\n  }\n}' },
  { key: 'codex', name: 'Codex', icon: 'simple-icons:openai', where: 'In a terminal', setup: 'codex mcp add symplax -- npx -y symplax@latest mcp', shell: true },
];

const TRY = ['List my Symplax apps', 'Why did my last deploy fail?', 'Deploy my-api and tell me when it is live'];

function Code({ text, label, shell }: { text: string; label: string; shell: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = () => navigator.clipboard.writeText(text)
    .then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })
    .catch(() => showToast.error('Could not copy', 'Select the text and copy it instead.'));
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-neutral-950">
      <div className="flex items-center justify-between border-b border-white/5 px-3 py-1.5">
        <span className="text-[10px] font-medium uppercase tracking-wider text-zinc-500">{label}</span>
        <button
          type="button"
          onClick={copy}
          className={`flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${copied ? 'text-emerald-400' : 'text-zinc-400 hover:bg-white/5 hover:text-zinc-100'}`}
        >
          {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="whitespace-pre-wrap break-all px-3 py-3 font-mono text-[12px] leading-relaxed text-zinc-100">
        {shell && <span className="select-none text-emerald-400">$ </span>}{text}
      </pre>
    </div>
  );
}

function Step({ n, title, last, children }: { n: number; title: string; last?: boolean; children: React.ReactNode }) {
  return (
    <div className="relative flex gap-4">
      {!last && <div className="absolute left-[13px] top-8 h-[calc(100%-1.5rem)] w-px bg-border" />}
      <div className="relative z-10 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-primary/30 bg-primary/10 text-xs font-bold text-primary">{n}</div>
      <div className="min-w-0 flex-1 space-y-2.5 pb-7">
        <h3 className="pt-1 text-sm font-semibold text-foreground">{title}</h3>
        {children}
      </div>
    </div>
  );
}

export function ConnectAssistantSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [picked, setPicked] = useState<AssistantKey>('claude');
  const assistant = ASSISTANTS.find((a) => a.key === picked)!;
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="flex w-full flex-col gap-0 p-0 sm:max-w-[540px]">
        {/* Header, as the app's other drawers have it */}
        <SheetHeader className="border-b bg-muted/20 p-6">
          <SheetTitle>Use Symplax from your assistant</SheetTitle>
          <SheetDescription>Deploy and debug from Claude Code, Cursor or Codex</SheetDescription>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto p-6">
        <div role="tablist" aria-label="Assistant" className="grid grid-cols-3 gap-1 rounded-xl border border-border bg-muted/40 p-1">
          {ASSISTANTS.map((a) => (
            <button
              key={a.key}
              role="tab"
              aria-selected={picked === a.key}
              onClick={() => setPicked(a.key)}
              className={`flex items-center justify-center gap-2 rounded-lg px-2 py-2 text-sm font-medium outline-none transition-all focus-visible:ring-2 focus-visible:ring-primary/50 ${
                picked === a.key ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <Icon icon={a.icon} className="h-4 w-4 shrink-0" />
              <span className="truncate">{a.name}</span>
            </button>
          ))}
        </div>

        <div className="mt-7">
          <Step n={1} title="Log in">
            <Code text={LOGIN} label="Terminal" shell />
            <p className="text-xs text-muted-foreground">Approve in the browser. The permissions an assistant needs are already ticked.</p>
          </Step>
          <Step n={2} title={`Add Symplax to ${assistant.name}`}>
            <Code text={assistant.setup} label={assistant.where} shell={assistant.shell} />
            {assistant.key === 'claude' && <p className="text-xs text-muted-foreground">Then start a new Claude Code session. Type /mcp to check Symplax is connected.</p>}
            {assistant.key === 'cursor' && <p className="text-xs text-muted-foreground">Then restart Cursor, or reload MCP servers in its settings.</p>}
          </Step>
          <Step n={3} title="Try it" last>
            <div className="flex flex-wrap gap-2">
              {TRY.map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => navigator.clipboard.writeText(t).then(() => showToast.success('Copied', `Paste it into ${assistant.name}.`)).catch(() => {})}
                  className="rounded-full border border-border px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:border-primary/40 hover:bg-primary/5 hover:text-foreground"
                >
                  “{t}”
                </button>
              ))}
            </div>
          </Step>
        </div>

        </div>
      </SheetContent>
    </Sheet>
  );
}
