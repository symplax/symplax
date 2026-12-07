'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Icon } from '@iconify/react';
import { Input } from '@/components/ui/input';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { PanelDialog } from '@/components/agent/PanelDialog';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import { AnthropicKeyForm, type AgentKeyStatus } from '@/components/agent/AnthropicKeyForm';
import { ConnectAssistantSheet } from '@/components/agent/ConnectAssistantSheet';
import { ChatHistoryRail } from '@/components/agent/ChatHistoryRail';
import { ArtifactBody, ArtifactHeader } from '@/components/agent/ArtifactPanel';
import { AgentAvatar, AgentTurnView, Banner, UserTurnView } from '@/components/agent/AgentMessage';
import { AgentComposer, type ResourceItem, type Resources } from '@/components/agent/AgentComposer';
import { getFrameworkStyle } from '@/lib/framework-icon';
import { engineStyle } from '@/lib/db-engine-icon';
import { ApprovalPanel, isRisky } from '@/components/agent/ApprovalCard';
import { useChatSync } from '@/components/agent/useChatSync';
import {
  greeting, loadNotes, loadShortcuts, newChat, newShortcut, saveNotes, saveShortcuts, titleFrom, toTurns, stripContext,
  type AgentTurn, type Artifact, type Chat, type Msg, type PendingCall, type Shortcut,
} from '@/components/agent/agent-model';
import { useAuth } from '@/context/AuthContext';
import { useWorkspace } from '@/context/WorkspaceContext';
import { API_URL, apiCall, getToken } from '@/lib/api';
import { showToast } from '@/lib/toast-utils';

/**
 * The Agent, laid out AI-first: past chats on the left, the conversation in the
 * middle, and whatever a step produced (logs, tables, details) in a panel on the
 * right. Runs on the person's own Anthropic key (server/src/routes/assistant.routes.ts).
 */

type Live = { text: string; calls: { id: string; name: string; input: Record<string, any> }[]; state: Record<string, 'running' | 'ok' | 'error' | 'declined'> };
const EMPTY_LIVE: Live = { text: '', calls: [], state: {} };
const PREFS = 'symplax:agent:prefs';
const STARTERS = ['Why did my last deploy fail?', 'Which server is closest to running out of disk?', 'Show my apps and their status'];

export default function AgentPage() {
  const { user } = useAuth();
  const { activeTeamId } = useWorkspace();
  const ws = activeTeamId ?? 'personal';
  const name = user?.name || 'You';
  const firstName = name.split(' ')[0];

  const [chats, setChats] = useState<Chat[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [model, setModel] = useState('claude-opus-5-5');
  const [mode, setMode] = useState('ask');
  const [prefsLoaded, setPrefsLoaded] = useState(false);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const shortcutRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState<Live>(EMPTY_LIVE);
  const [error, setError] = useState('');
  const [artifact, setArtifact] = useState<Artifact | null>(null);
  const [key, setKey] = useState<AgentKeyStatus | null>(null);
  const [keyOpen, setKeyOpen] = useState(false);
  const [connectOpen, setConnectOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [notes, setNotes] = useState<string[]>([]);
  const [noteDraft, setNoteDraft] = useState<string | null>(null);
  const [shortcuts, setShortcuts] = useState<Shortcut[]>([]);
  const [shortcutDraft, setShortcutDraft] = useState<{ name: string; prompt: string } | null>(null);
  const [resources, setResources] = useState<Resources>({ apps: [], servers: [], databases: [] });
  const [hello, setHello] = useState('');
  const [focusSignal, setFocusSignal] = useState(0);
  // Wide enough for the side panel (Tailwind's lg). Below it, panels open as a sheet.
  const [wide, setWide] = useState(true);
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const sync = () => setWide(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stepStart = useRef<Record<string, number>>({});

  // ── load and save ────────────────────────────────────────────────────
  useEffect(() => {
    // Opens on a fresh chat every time; past ones are a click away in the rail.
    setChats([]); setActiveId(null); setNotes(loadNotes(ws)); setArtifact(null);
  }, [ws]);
  useChatSync(ws, chats, useCallback((loaded: Chat[]) => setChats(loaded), []));
  useEffect(() => {
    setShortcuts(loadShortcuts());
    try { const p = JSON.parse(localStorage.getItem(PREFS) || '{}'); if (p.model) setModel(p.model); if (p.mode) setMode(p.mode); } catch { /* defaults */ }
    setPrefsLoaded(true);
    setHello(greeting(firstName));
    apiCall<AgentKeyStatus>('/assistant/key').then(setKey).catch(() => setKey({ hasKey: false, hint: null }));
  }, [firstName]);
  // Only after the saved choice is read back, or the defaults overwrite it on load.
  useEffect(() => { if (prefsLoaded) try { localStorage.setItem(PREFS, JSON.stringify({ model, mode })); } catch { /* ignore */ } }, [model, mode, prefsLoaded]);

  // What `@` offers: this workspace's apps, servers and databases.
  useEffect(() => {
    const headers = activeTeamId ? { headers: { 'x-team-id': activeTeamId } } : {};
    Promise.all([
      apiCall<{ deployments: { name: string; framework?: string | null; gitUrl?: string | null }[] }>('/deployments', headers)
        .then((r) => r.deployments.map((d) => ({ name: d.name, icon: getFrameworkStyle(d.framework, d.name, d.gitUrl).icon }))).catch(() => [] as ResourceItem[]),
      apiCall<{ servers: { name: string }[] }>('/servers', headers).then((r) => r.servers.map((s) => ({ name: s.name }))).catch(() => [] as ResourceItem[]),
      apiCall<{ databases: { name: string; engine: string }[] }>('/databases', headers)
        .then((r) => r.databases.map((d) => ({ name: d.name, icon: engineStyle(d.engine).icon }))).catch(() => [] as ResourceItem[]),
    ]).then(([apps, servers, databases]) => setResources({ apps, servers, databases }));
  }, [activeTeamId]);

  const chat = chats.find((c) => c.id === activeId) ?? null;
  const chatsRef = useRef(chats);
  chatsRef.current = chats;
  const update = useCallback((id: string, fn: (c: Chat) => Chat) => setChats((all) => all.map((c) => (c.id === id ? fn(c) : c))), []);
  const turns = useMemo(() => (chat ? toTurns(chat.messages, chat.pending) : []), [chat]);

  // Follow the answer as it arrives, but only while the person is at the bottom: if
  // they scrolled up to read, stay put and offer a way back. Scrolls the chat box
  // itself; scrollIntoView also moved the whole dashboard page, which is why the
  // answer kept slipping out of sight.
  const stick = useRef(true);
  const [behind, setBehind] = useState(false);
  const toBottom = useCallback((smooth = false) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    stick.current = true; setBehind(false);
  }, []);
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 140;
    stick.current = atBottom;
    if (atBottom) setBehind(false);
  };
  useEffect(() => {
    if (stick.current) requestAnimationFrame(() => toBottom());
    else setBehind(true);
  }, [turns.length, live, chat?.pending.length, error, toBottom]);
  // A chat opened from the rail starts at its latest message.
  useEffect(() => { stick.current = true; requestAnimationFrame(() => toBottom()); }, [activeId, toBottom]);

  // ── talking to the Agent ─────────────────────────────────────────────
  const run = useCallback(async (chatId: string, body: Record<string, unknown>, fallback: Msg[]) => {
    setBusy(true); setError(''); setLive(EMPTY_LIVE);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const res = await fetch(`${API_URL}/assistant/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getToken()}`, ...(activeTeamId ? { 'x-team-id': activeTeamId } : {}) },
        body: JSON.stringify({ model, mode, notes, ...body }),
        signal: ctrl.signal,
      });
      if (!res.ok || !res.body) {
        const data = await res.json().catch(() => ({}));
        if (data?.code === 'NO_KEY') setKeyOpen(true);
        throw new Error(data?.error || 'Buddy could not start.');
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let cut;
        while ((cut = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, cut); buf = buf.slice(cut + 2);
          const event = chunk.match(/^event: (.*)$/m)?.[1];
          const raw = chunk.match(/^data: (.*)$/m)?.[1];
          if (!event || !raw) continue;
          const d = JSON.parse(raw);
          if (event === 'text') setLive((l) => ({ ...l, text: l.text + d.delta }));
          else if (event === 'tool_call') setLive((l) => ({ ...l, calls: l.calls.some((c) => c.id === d.id) ? l.calls : [...l.calls, { id: d.id, name: d.name, input: d.input ?? {} }] }));
          else if (event === 'tool_start') { stepStart.current[d.id] = Date.now(); setLive((l) => ({ ...l, state: { ...l.state, [d.id]: 'running' } })); }
          else if (event === 'tool_end') {
            const took = stepStart.current[d.id] ? Date.now() - stepStart.current[d.id] : undefined;
            if (took !== undefined) update(chatId, (c) => ({ ...c, stepMs: { ...c.stepMs, [d.id]: took } }));
            setLive((l) => ({ ...l, state: { ...l.state, [d.id]: d.declined ? 'declined' : d.ok ? 'ok' : 'error' } }));
          }
          else if (event === 'approval') update(chatId, (c) => ({ ...c, pending: d.calls as PendingCall[] }));
          else if (event === 'notice' || event === 'error') setError(d.message);
          else if (event === 'done') { update(chatId, (c) => ({ ...c, messages: d.messages, updatedAt: Date.now() })); setLive(EMPTY_LIVE); nameChat(chatId, d.messages); }
        }
      }
    } catch (e: any) {
      if (e?.name !== 'AbortError') setError(e?.message || 'Something went wrong.');
      update(chatId, (c) => (c.messages.length < fallback.length ? { ...c, messages: fallback } : c));
    } finally {
      setBusy(false); abortRef.current = null; setLive(EMPTY_LIVE);
    }
  }, [activeTeamId, model, mode, notes, update]);

  // After the first answer, the Agent names the chat from what it was about.
  const named = useRef<Set<string>>(new Set());
  const nameChat = useCallback((chatId: string, messages: Msg[]) => {
    const current = chatsRef.current.find((c) => c.id === chatId);
    if (!current || current.titled || named.current.has(chatId)) return;
    const turns = toTurns(messages, []);
    const question = turns.find((t) => t.kind === 'user')?.text ?? '';
    const answer = turns.find((t) => t.kind === 'agent')?.text ?? '';
    if (!question || !answer) return;
    named.current.add(chatId);
    apiCall<{ title: string }>('/assistant/title', { method: 'POST', body: JSON.stringify({ question, answer }) })
      .then(({ title }) => update(chatId, (c) => (c.titled ? c : { ...c, title, titled: true })))
      .catch(() => { named.current.delete(chatId); });
  }, [update]);

  const send = (text: string) => {
    if (busy) return false;
    if (!key?.hasKey) { setKeyOpen(true); return false; }
    const target: Chat = chat ?? { ...newChat(), title: titleFrom(stripContext(text)) };
    // A new question while changes wait for approval declines them.
    const base = target.pending.length ? withDeclined(target.messages, target.pending) : target.messages;
    const declined = Object.fromEntries(target.pending.map((p) => [p.id, { summary: p.summary, approved: false }]));
    const next: Msg[] = [...base, { role: 'user', content: text }];
    const updated: Chat = {
      ...target, messages: next, pending: [], decisions: { ...target.decisions, ...declined },
      title: target.messages.length ? target.title : titleFrom(stripContext(text)), updatedAt: Date.now(),
    };
    setChats((all) => (all.some((c) => c.id === target.id) ? all.map((c) => (c.id === target.id ? updated : c)) : [updated, ...all]));
    setActiveId(target.id);
    stick.current = true;
    void run(target.id, { messages: next }, next);
  };

  const decide = (approve: boolean, auto = false) => {
    if (!chat) return;
    const decisions = Object.fromEntries(chat.pending.map((p) => [p.id, approve ? 'approve' : 'deny']));
    const recorded = Object.fromEntries(chat.pending.map((p) => [p.id, { summary: p.preview?.title ?? p.summary, approved: approve, ...(auto ? { auto: true } : {}) }]));
    const messages = chat.messages;
    update(chat.id, (c) => ({ ...c, pending: [], decisions: { ...c.decisions, ...recorded } }));
    stick.current = true;
    void run(chat.id, { messages, decisions }, messages);
  };

  // Kinds of change the person said not to ask about again in this chat go through
  // on their own, never a risky one (those are offered no "don't ask again").
  useEffect(() => {
    if (!chat || busy || !chat.pending.length) return;
    if (chat.pending.every((p) => chat.allowed?.includes(p.name) && !isRisky(p))) decide(true, true);
  }, [chat?.pending, busy]); // eslint-disable-line react-hooks/exhaustive-deps

  const startNew = () => { abortRef.current?.abort(); setActiveId(null); setArtifact(null); setError(''); setHello(greeting(firstName)); setHistoryOpen(false); };

  // ── answer actions ───────────────────────────────────────────────────
  const questionBefore = (turnIndex: number) => {
    for (let i = turnIndex - 1; i >= 0; i--) { const t = turns[i]; if (t.kind === 'user') return t.text; }
    return '';
  };
  const rate = (turn: AgentTurn, r: 'up' | 'down' | undefined) => {
    if (!chat) return;
    update(chat.id, (c) => {
      const rating = { ...c.rating };
      if (r) rating[turn.index] = r; else delete rating[turn.index];
      return { ...c, rating };
    });
    if (r === 'down') {
      apiCall('/feedback', { method: 'POST', body: JSON.stringify({ page: 'agent', message: `Buddy answer rated down.\n\nQuestion: ${questionBefore(turn.index).slice(0, 1000)}\n\nAnswer: ${turn.text.slice(0, 2000)}\n\nSteps: ${turn.steps.map((s) => `${s.name}(${s.state})`).join(', ')}` }) })
        .then(() => showToast.success('Thanks', 'The Symplax team will look at this answer.')).catch(() => {});
    }
  };

  const rememberNote = (text: string) => {
    const t = text.trim().slice(0, 500);
    if (!t) return;
    const next = [...notes.filter((n) => n !== t), t].slice(-20);
    setNotes(next); saveNotes(ws, next); setNoteDraft(null);
    showToast.success('Remembered', 'Buddy will keep this in mind in every chat.');
  };
  const saveShortcut = (n: string, prompt: string) => {
    const slug = n.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '').slice(0, 30);
    if (!slug || !prompt.trim()) return;
    const next = [...shortcuts.filter((s) => s.name !== slug), newShortcut(slug, prompt.trim())];
    setShortcuts(next); saveShortcuts(next); setShortcutDraft(null);
    showToast.success('Shortcut saved', `Type /${slug} to ask it again.`);
  };

  // ── what is on screen ────────────────────────────────────────────────
  const empty = !chat || (chat.messages.length === 0 && !busy);
  const liveTurn: AgentTurn | null = busy ? {
    kind: 'agent', index: turns.length, text: live.text,
    steps: live.calls.map((c) => ({ id: c.id, name: c.name, input: c.input, state: live.state[c.id] ?? 'running' })),
  } : null;
  const placeholder = key && !key.hasKey ? 'Add your Anthropic API key to use Buddy.' : empty ? `Ask Buddy anything, ${firstName}…` : 'Reply to Buddy…';

  const composer = (
    <AgentComposer
      onSend={send} busy={busy} onStop={() => abortRef.current?.abort()} model={model} setModel={setModel} mode={mode} setMode={setMode}
      resources={resources} shortcuts={shortcuts} onDeleteShortcut={(id) => { const next = shortcuts.filter((s) => s.id !== id); setShortcuts(next); saveShortcuts(next); }}
      placeholder={chat?.pending.length ? 'Or tell Buddy what to do instead…' : placeholder} compact={!empty} autoFocus focusSignal={focusSignal}
    />
  );

  const rail = (
    <ChatHistoryRail
      chats={chats} activeId={activeId}
      onSelect={(id) => { setActiveId(id); setArtifact(null); setError(''); setHistoryOpen(false); }}
      onNew={startNew}
      onPin={(id) => update(id, (c) => ({ ...c, pinned: !c.pinned }))}
      onRename={(id, title) => update(id, (c) => ({ ...c, title, titled: true }))}
      onDelete={(id) => { setChats((all) => all.filter((c) => c.id !== id)); if (id === activeId) startNew(); }}
      onClearAll={() => { setChats((all) => all.filter((c) => c.pinned)); if (chat && !chat.pinned) startNew(); }}
      noteCount={notes.length} onOpenMemory={() => setMemoryOpen(true)}
      keyHint={key?.hint ?? null} onOpenKey={() => setKeyOpen(true)} onOpenConnect={() => setConnectOpen(true)}
    />
  );

  return (
    <div className="-mx-4 -mb-6 flex h-[calc(100dvh-5rem)] overflow-hidden sm:-mx-6 md:mx-0 md:mb-0 md:h-[calc(100dvh-6.5rem)] md:gap-5">
      {/* Past chats: a rail on desktop, a drawer on mobile */}
      <div className="hidden w-[280px] shrink-0 md:block">{rail}</div>
      <Sheet open={historyOpen} onOpenChange={setHistoryOpen}>
        <SheetContent side="left" className="w-[300px] p-3"><SheetTitle className="sr-only">Chats</SheetTitle>{rail}</SheetContent>
      </Sheet>

      <div className="flex min-w-0 flex-1 gap-4 overflow-hidden">
        <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-card md:rounded-3xl md:border md:border-border md:shadow-sm">
          <div data-buddy-header className="flex items-center gap-2 border-b border-border/60 px-4 py-3 md:px-6">
            <button type="button" onClick={() => setHistoryOpen(true)} className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted md:hidden" aria-label="Chats">
              <Icon icon="tabler:menu-2" className="h-5 w-5" />
            </button>
            <AgentAvatar size={20} />
            <p className="min-w-0 flex-1 truncate text-sm font-semibold">{empty ? 'Buddy' : chat?.title}</p>
            <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold uppercase text-primary">Beta</span>
          </div>

          {empty ? (
            <div className="flex flex-1 items-center justify-center overflow-y-auto px-4 py-10 md:px-8">
              <div className="flex w-full max-w-[760px] flex-col items-center gap-6">
                <AgentAvatar size={48} />
                <h1 className="text-center text-2xl font-black tracking-tight text-foreground sm:text-3xl">{hello}</h1>
                <div className="w-full">{composer}</div>
                <div className="flex flex-wrap justify-center gap-2">
                  {STARTERS.map((s) => (
                    <button key={s} type="button" onClick={() => send(s)} className="rounded-full border border-border px-3.5 py-1.5 text-xs text-muted-foreground transition-colors hover:border-primary/40 hover:bg-primary/5 hover:text-foreground">{s}</button>
                  ))}
                </div>
                {key && !key.hasKey && (
                  <p className="text-center text-xs text-muted-foreground">You&apos;ll need your own Anthropic API key to use Buddy. <button type="button" onClick={() => setKeyOpen(true)} className="font-medium text-primary hover:underline">Add API key</button></p>
                )}
              </div>
            </div>
          ) : (
            <>
              <div ref={scrollRef} onScroll={onScroll} className={`flex-1 overflow-y-auto overflow-x-hidden [scrollbar-width:thin] ${chat!.pending.length && !busy ? 'pb-[60vh]' : 'pb-44'}`}>
                <div className="mx-auto w-full max-w-[760px] space-y-5 px-4 py-8 md:px-6">
                  {turns.map((t) => t.kind === 'user'
                    ? <UserTurnView key={t.index} text={t.text} name={name} avatar={(user as any)?.avatar} />
                    : (
                      <AgentTurnView
                        key={t.index} turn={t} ms={chat!.stepMs} decisions={chat!.decisions}
                        activeArtifactId={artifact?.id ?? null} onOpenArtifact={setArtifact}
                        rating={chat!.rating[t.index]} onRate={(r) => rate(t, r)}
                        remembered={notes.some((n) => t.text.includes(n))}
                        onRemember={() => setNoteDraft(t.text.split('\n').find((l) => l.trim())?.replace(/[*#`_]/g, '').slice(0, 280) ?? '')}
                        shortcutSaved={shortcuts.some((s) => s.prompt === questionBefore(t.index))}
                        onSaveShortcut={() => { const q = questionBefore(t.index); setShortcutDraft({ name: q.split(/\s+/).slice(0, 3).join('-'), prompt: q }); }}
                      />
                    ))}

                  {liveTurn && (live.text || live.calls.length > 0)
                    ? <AgentTurnView turn={liveTurn} streaming ms={chat!.stepMs} decisions={{}} activeArtifactId={artifact?.id ?? null} onOpenArtifact={setArtifact} />
                    : busy && <AgentTurnView turn={{ kind: 'agent', index: -1, text: '', steps: [] }} streaming ms={{}} decisions={{}} activeArtifactId={null} onOpenArtifact={() => {}} />}

                  {chat!.pending.length > 0 && !busy && (
                    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="space-y-3">
                      <Banner icon="tabler:hand-stop" tone="warn" text="Waiting for your approval below" />
                    </motion.div>
                  )}

                  {error && <p className="ml-11 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">{error}</p>}
                </div>
              </div>
              <AnimatePresence>
                {behind && (
                  <motion.button
                    type="button"
                    initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 6 }}
                    onClick={() => toBottom(true)}
                    className="absolute bottom-44 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground shadow-md hover:bg-muted"
                  >
                    <Icon icon="tabler:arrow-down" className="h-3.5 w-3.5" /> {busy ? 'Jump to the answer' : 'Jump to latest'}
                  </motion.button>
                )}
              </AnimatePresence>
              <div className="absolute inset-x-0 bottom-0 px-3 pb-3 pt-2 backdrop-blur-xl md:px-6 md:pb-4" style={{ background: 'color-mix(in srgb, hsl(var(--card)) 78%, transparent)' }}>
                <div className="mx-auto max-w-[760px]">
                  <AnimatePresence>
                    {chat!.pending.length > 0 && !busy && (
                      <ApprovalPanel
                        key={chat!.pending.map((p) => p.id).join()}
                        calls={chat!.pending}
                        onApprove={() => decide(true)}
                        onAllowKind={(names) => { update(chat!.id, (c) => ({ ...c, allowed: [...new Set([...(c.allowed ?? []), ...names])] })); decide(true); }}
                        onRedirect={() => setFocusSignal(Date.now())}
                      />
                    )}
                  </AnimatePresence>
                  {composer}
                </div>
              </div>
            </>
          )}
        </div>

        {/* What a step produced, beside the chat */}
        <AnimatePresence>
          {artifact && (
            <motion.div
              key="artifact"
              initial={{ width: 0, opacity: 0 }} animate={{ width: 400, opacity: 1 }} exit={{ width: 0, opacity: 0 }}
              transition={{ duration: 0.3, ease: [0.4, 0, 0.2, 1] }}
              className="hidden shrink-0 flex-col overflow-hidden rounded-3xl border border-border bg-card shadow-sm lg:flex"
            >
              <ArtifactHeader artifact={artifact} onClose={() => setArtifact(null)} />
              <div className="min-h-0 flex-1"><ArtifactBody artifact={artifact} /></div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* On smaller screens the same panel is a sheet. Decided in code, not CSS: the
          sheet renders in a portal, so a hidden wrapper around it hides nothing. */}
      <div>
        <Sheet open={!!artifact && !wide} onOpenChange={(o) => !o && setArtifact(null)}>
          <SheetContent side="bottom" className="flex h-[80dvh] flex-col p-0">
            <SheetTitle className="sr-only">{artifact?.title}</SheetTitle>
            {artifact && <><ArtifactHeader artifact={artifact} onClose={() => setArtifact(null)} /><div className="min-h-0 flex-1"><ArtifactBody artifact={artifact} /></div></>}
          </SheetContent>
        </Sheet>
      </div>

      <PanelDialog open={keyOpen} onOpenChange={setKeyOpen} icon={<Icon icon="simple-icons:anthropic" className="h-5 w-5" />} title="Your Anthropic key" description="Buddy runs on your own key.">
        <AnthropicKeyForm onChange={(s) => { setKey(s); if (s.hasKey) setKeyOpen(false); }} />
      </PanelDialog>

      <PanelDialog open={memoryOpen} onOpenChange={setMemoryOpen} icon={<Icon icon="tabler:brain" className="h-6 w-6" />} title="Memory" description="Buddy keeps these in mind in every chat in this workspace.">
        {notes.length === 0
          ? <p className="rounded-lg border border-dashed border-border py-4 text-center text-[13px] text-muted-foreground">Nothing yet. Use the brain button under an answer to remember it.</p>
          : <ul className="max-h-80 space-y-2 overflow-y-auto">{notes.map((n) => (
              <li key={n} className="flex items-start gap-2 rounded-lg border border-border p-3 text-[13px]">
                <span className="min-w-0 flex-1 break-words">{n}</span>
                <button type="button" aria-label="Forget" onClick={() => { const next = notes.filter((x) => x !== n); setNotes(next); saveNotes(ws, next); }} className="shrink-0 text-muted-foreground hover:text-destructive"><Icon icon="tabler:trash" className="h-4 w-4" /></button>
              </li>))}</ul>}
      </PanelDialog>

      <ConfirmModal
        open={noteDraft !== null}
        onOpenChange={(o) => !o && setNoteDraft(null)}
        icon={<Icon icon="tabler:brain" className="h-6 w-6 text-primary-foreground" />}
        title="Remember this"
        description="Edit it down to what Buddy should know next time."
        confirmText="Remember"
        confirmDisabled={!noteDraft?.trim()}
        autoFocusRef={noteRef}
        onConfirm={() => rememberNote(noteDraft ?? '')}
      >
        <textarea ref={noteRef} value={noteDraft ?? ''} onChange={(e) => setNoteDraft(e.target.value)} rows={4} maxLength={500} className="w-full resize-none rounded-lg border border-border bg-background p-3 text-sm outline-none focus:border-primary" />
      </ConfirmModal>

      <ConfirmModal
        open={shortcutDraft !== null}
        onOpenChange={(o) => !o && setShortcutDraft(null)}
        icon={<Icon icon="tabler:bolt" className="h-6 w-6 text-primary-foreground" />}
        title="Save as a shortcut"
        description="Type / and its name to ask this again."
        confirmText="Save"
        confirmDisabled={!shortcutDraft?.name.trim() || !shortcutDraft?.prompt.trim()}
        autoFocusRef={shortcutRef}
        onConfirm={() => { if (shortcutDraft) saveShortcut(shortcutDraft.name, shortcutDraft.prompt); }}
      >
        <div className="space-y-3">
          <div className="flex items-center gap-1 rounded-lg border border-border px-3"><span className="text-muted-foreground">/</span><Input ref={shortcutRef} value={shortcutDraft?.name ?? ''} onChange={(e) => setShortcutDraft((d) => d && { ...d, name: e.target.value })} className="border-0 px-1 shadow-none focus-visible:ring-0" /></div>
          <textarea value={shortcutDraft?.prompt ?? ''} onChange={(e) => setShortcutDraft((d) => d && { ...d, prompt: e.target.value })} rows={3} className="w-full resize-none rounded-lg border border-border bg-background p-3 text-sm outline-none focus:border-primary" />
        </div>
      </ConfirmModal>

      <ConnectAssistantSheet open={connectOpen} onOpenChange={setConnectOpen} />
    </div>
  );
}

/** Answer waiting tool calls as declined, so a new question can follow them. */
function withDeclined(messages: Msg[], pending: PendingCall[]): Msg[] {
  const last = messages[messages.length - 1];
  if (!last || last.role !== 'assistant' || typeof last.content === 'string') return messages;
  const ids = new Set(pending.map((p) => p.id));
  return [...messages, {
    role: 'user',
    content: last.content.filter((b) => b.type === 'tool_use').map((c) => ({ type: 'tool_result', tool_use_id: c.id, is_error: ids.has(c.id), content: ids.has(c.id) ? 'The user declined this action. Do not try it another way.' : 'Not run: the user moved on.' })),
  }];
}
