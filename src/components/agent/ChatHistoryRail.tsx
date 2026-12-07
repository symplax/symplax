'use client';

import { useEffect, useRef, useState } from 'react';
import { Icon } from '@iconify/react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { timeAgo, type Chat } from './agent-model';

/**
 * Past chats: new, search, pinned and recent, with rename, pin and delete on hover.
 * The footer holds what belongs to the whole Agent rather than one chat: what it
 * remembers, the key it runs on, and using it from another assistant.
 */
export function ChatHistoryRail({
  chats, activeId, onSelect, onNew, onPin, onRename, onDelete, onClearAll,
  noteCount, onOpenMemory, keyHint, onOpenKey, onOpenConnect,
}: {
  chats: Chat[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onNew: () => void;
  onPin: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onDelete: (id: string) => void;
  onClearAll: () => void;
  noteCount: number;
  onOpenMemory: () => void;
  keyHint: string | null;
  onOpenKey: () => void;
  onOpenConnect: () => void;
}) {
  const [search, setSearch] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [confirm, setConfirm] = useState<{ kind: 'one'; id: string } | { kind: 'all' } | null>(null);
  const renameRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (renaming) renameRef.current?.focus(); }, [renaming]);

  const q = search.trim().toLowerCase();
  const visible = chats
    .filter((c) => c.messages.length > 0 && (!q || c.title.toLowerCase().includes(q)))
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const pinned = visible.filter((c) => c.pinned);
  const recent = visible.filter((c) => !c.pinned);

  const commit = () => { if (renaming && renameValue.trim()) onRename(renaming, renameValue.trim()); setRenaming(null); };

  const row = (c: Chat) => {
    const active = c.id === activeId;
    const editing = renaming === c.id;
    return (
      <div
        key={c.id}
        role="button"
        tabIndex={0}
        onClick={() => !editing && onSelect(c.id)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !editing) onSelect(c.id); }}
        className={`group flex items-center gap-2.5 rounded-lg px-3 py-2.5 transition-colors ${active ? 'bg-primary/10' : 'hover:bg-muted/60'}`}
      >
        <Icon icon="tabler:message-circle" className={`h-4 w-4 shrink-0 ${active ? 'text-primary' : 'text-muted-foreground'}`} />
        <div className="min-w-0 flex-1">
          {editing ? (
            <Input
              ref={renameRef}
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              onBlur={commit}
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') commit(); if (e.key === 'Escape') setRenaming(null); }}
              className="h-7 border-primary px-2 text-xs"
            />
          ) : (
            <>
              <p className={`truncate text-xs ${active ? 'font-semibold text-primary' : 'font-medium text-foreground'}`}>{c.title}</p>
              <p className="text-[10px] text-muted-foreground">{timeAgo(c.updatedAt)}</p>
            </>
          )}
        </div>
        {!editing && (
          <div className={`flex shrink-0 items-center gap-0.5 ${c.pinned ? '' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'}`}>
            <IconBtn label={c.pinned ? 'Unpin' : 'Pin'} icon={c.pinned ? 'tabler:pinned-filled' : 'tabler:pin'} active={c.pinned} onClick={() => onPin(c.id)} />
            <span className="hidden items-center gap-0.5 group-hover:flex group-focus-within:flex">
              <IconBtn label="Rename" icon="tabler:pencil" onClick={() => { setRenaming(c.id); setRenameValue(c.title); }} />
              <IconBtn label="Delete" icon="tabler:trash" danger onClick={() => setConfirm({ kind: 'one', id: c.id })} />
            </span>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex h-full w-full flex-col overflow-hidden rounded-3xl border border-border bg-card shadow-sm">
      <div className="space-y-3 p-4">
        <Button onClick={onNew} className="h-10 w-full gap-2 rounded-xl font-semibold">
          <Icon icon="tabler:circle-plus" className="h-[18px] w-[18px]" /> New chat
        </Button>
        <div className="relative">
          <Icon icon="tabler:search" className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search chats..." className="h-9 rounded-lg pl-8 text-xs" />
        </div>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto px-2 pb-3 [scrollbar-width:thin]">
        {pinned.length > 0 && (
          <section className="px-2">
            <p className="mb-1.5 text-[9px] font-black uppercase tracking-widest text-muted-foreground">Pinned</p>
            <div className="space-y-0.5">{pinned.map(row)}</div>
          </section>
        )}
        <section className="px-2">
          <div className="mb-1.5 flex items-center justify-between">
            <p className="text-[9px] font-black uppercase tracking-widest text-muted-foreground">Recent chats</p>
            {recent.length > 0 && <button type="button" onClick={() => setConfirm({ kind: 'all' })} className="text-[9px] font-medium text-muted-foreground hover:text-destructive">Clear all</button>}
          </div>
          <div className="space-y-0.5">
            {recent.length === 0 && <p className="px-3 py-2 text-xs text-muted-foreground">{q ? `No results for "${search}"` : 'No chats yet'}</p>}
            {recent.map(row)}
          </div>
        </section>
      </div>

      <div className="space-y-0.5 border-t border-border p-2">
        <FooterLink icon="tabler:brain" label="Memory" note={noteCount ? String(noteCount) : undefined} onClick={onOpenMemory} />
        <FooterLink icon="simple-icons:anthropic" label="Anthropic key" note={keyHint ? `…${keyHint}` : 'Not set'} onClick={onOpenKey} />
        <FooterLink icon="tabler:code" label="Use from Claude Code, Cursor or Codex" onClick={onOpenConnect} />
      </div>

      <ConfirmModal
        open={!!confirm}
        onOpenChange={(o) => !o && setConfirm(null)}
        variant="danger"
        title={confirm?.kind === 'all' ? 'Delete all recent chats?' : 'Delete this chat?'}
        description={confirm?.kind === 'all' ? 'Pinned chats are kept. This cannot be undone.' : 'This cannot be undone.'}
        confirmText="Delete"
        onConfirm={() => { if (confirm?.kind === 'all') onClearAll(); else if (confirm) onDelete(confirm.id); }}
      />
    </div>
  );
}

function IconBtn({ label, icon, onClick, active, danger }: { label: string; icon: string; onClick: () => void; active?: boolean; danger?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={(e) => { e.stopPropagation(); onClick(); }}
      className={`flex h-6 w-6 items-center justify-center rounded-md transition-colors ${active ? 'text-primary' : 'text-muted-foreground'} ${danger ? 'hover:bg-destructive/10 hover:text-destructive' : 'hover:bg-primary/10 hover:text-primary'}`}
    >
      <Icon icon={icon} className="h-3 w-3" />
    </button>
  );
}

function FooterLink({ icon, label, note, onClick }: { icon: string; label: string; note?: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground">
      <Icon icon={icon} className="h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {note && <span className="shrink-0 font-mono text-[10px]">{note}</span>}
    </button>
  );
}
