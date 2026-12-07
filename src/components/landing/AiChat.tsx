'use client';

import { useState, useRef, useEffect } from 'react';
import { X, Send, RotateCcw, Database } from 'lucide-react';

function TypingDots() {
  return (
    <span className="flex items-center gap-1 py-0.5">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="h-2 w-2 rounded-full bg-muted-foreground/50"
          style={{ animation: `typing-dot 1.2s ${i * 0.2}s ease-in-out infinite` }}
        />
      ))}
      <style>{`
        @keyframes typing-dot {
          0%, 60%, 100% { transform: translateY(0); opacity: 0.4; }
          30% { transform: translateY(-5px); opacity: 1; }
        }
      `}</style>
    </span>
  );
}
import ReactMarkdown from 'react-markdown';

type Message = { role: 'user' | 'assistant'; content: string };

const STARTERS = [
  { label: 'What can Symplax do?',          icon: null },
  { label: 'How do database backups work?',  icon: Database },
];

function BuddyAvatar({ size = 40, src = '/buddy-avatar.webp' }: { size?: number; src?: string }) {
  return (
    <img src={src} alt="Symplax Buddy" width={size} height={size}
      style={{ objectFit: 'contain', display: 'block', userSelect: 'none', pointerEvents: 'none' }}
      draggable={false}
    />
  );
}

export default function AiChat() {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [rateLimited, setRateLimited] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 100);
  }, [open]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, loading]);

  const send = async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || loading) return;

    const next: Message[] = [...messages, { role: 'user', content: trimmed }];
    setMessages(next);
    setInput('');
    setLoading(true);

    try {
      const res = await fetch('/api/docs-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: next }),
      });

      if (res.status === 429) {
        setRateLimited(true);
        setMessages((m) => [
          ...m,
          {
            role: 'assistant',
            content:
              "You've reached the limit for now (15 messages/hour). Check out the full docs or sign up to explore further!",
          },
        ]);
        return;
      }

      if (!res.ok || !res.body) throw new Error('Request failed');

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let accumulated = '';

      setMessages((m) => [...m, { role: 'assistant', content: '' }]);

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        accumulated += decoder.decode(value, { stream: true });
        setMessages((m) => {
          const copy = [...m];
          copy[copy.length - 1] = { role: 'assistant', content: accumulated };
          return copy;
        });
      }
    } catch {
      setMessages((m) => [
        ...m,
        { role: 'assistant', content: 'Something went wrong. Please try again.' },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      send(input);
    }
  };

  const reset = () => {
    setMessages([]);
    setRateLimited(false);
    setInput('');
  };

  return (
    <>
      {/* Floating button */}
      <button
        onClick={() => setOpen((v) => !v)}
        className={`fixed bottom-6 right-6 md:bottom-8 md:right-8 lg:bottom-10 lg:right-10 z-50 flex items-center justify-center rounded-full transition-transform hover:scale-105 active:scale-95 ${open ? 'max-sm:hidden h-12 w-12 bg-card border border-border shadow-lg' : ''}`}
        aria-label={open ? 'Close AI chat' : 'Ask AI'}
      >
        {open ? (
          <X className="h-5 w-5 text-emerald-400" />
        ) : (
          <BuddyAvatar size={80} />
        )}
      </button>

      {/* Chat panel */}
      {open && (
        <div className="fixed z-50 flex flex-col overflow-hidden border border-border bg-background shadow-2xl
          bottom-0 left-0 right-0 rounded-t-2xl rounded-b-none
          sm:bottom-24 sm:left-auto sm:right-6 sm:w-[360px] sm:max-w-[calc(100vw-2rem)] sm:rounded-2xl
          md:bottom-28 md:right-8
          lg:bottom-32 lg:right-10"
          style={{ maxHeight: 'min(calc(100dvh - 140px), 100%)' }}
        >
          {/* Header */}
          <div className="flex items-center gap-3 border-b border-border bg-card px-4 py-3">
            <div className="flex-1 min-w-0">
              <p className="text-sm font-semibold text-foreground">Symplax AI</p>
              <p className="text-xs text-emerald-500">Ask anything about Symplax</p>
            </div>
            {messages.length > 0 && (
              <button
                onClick={reset}
                className="text-muted-foreground hover:text-foreground transition-colors"
                title="Clear chat"
              >
                <RotateCcw className="h-4 w-4" />
              </button>
            )}
            <button
              onClick={() => setOpen(false)}
              className="sm:hidden text-muted-foreground hover:text-foreground transition-colors ml-1"
              aria-label="Close"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Messages */}
          <div className="flex-1 overflow-y-auto p-4 space-y-3 min-h-0 sm:max-h-[380px] sm:min-h-[200px]">
            {messages.length === 0 ? (
              <div className="flex flex-col items-center">
                <div className="flex flex-col items-center pb-2 pt-1">
                  <img src="/buddy/greeting.webp" alt="Symplax Buddy" width={110}
                    style={{ objectFit: 'contain', userSelect: 'none', pointerEvents: 'none' }}
                    draggable={false}
                  />
                  <p className="mb-3 text-xs text-muted-foreground">Hey! Ask me anything about Symplax.</p>
                </div>
                <div className="grid w-full grid-cols-2 gap-2">
                {STARTERS.map(({ label }) => (
                  <button
                    key={label}
                    onClick={() => send(label)}
                    className="group relative overflow-hidden rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-3.5 text-left transition-all hover:border-emerald-500/40 hover:bg-emerald-500/10 hover:shadow-sm"
                  >
                    <span className="block pr-4 text-xs font-medium leading-snug text-foreground/80 transition-colors group-hover:text-foreground">
                      {label}
                    </span>
                    <span className="absolute bottom-3 right-3 text-[10px] text-emerald-500 opacity-0 transition-opacity group-hover:opacity-100">→</span>
                  </button>
                ))}
                </div>
              </div>
            ) : (
              messages.map((m, i) => (
                <div key={i} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                  {m.role === 'assistant' && (
                    <div className="mr-2 mt-1 flex-shrink-0">
                      <BuddyAvatar size={42} src={loading ? '/buddy/typing.webp' : '/buddy-avatar.webp'} />
                    </div>
                  )}
                  <div
                    className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm leading-relaxed ${
                      m.role === 'user'
                        ? 'bg-primary text-primary-foreground rounded-br-sm'
                        : 'bg-muted text-foreground rounded-bl-sm'
                    }`}
                  >
                    {m.content ? (
                      m.role === 'assistant' ? (
                        <ReactMarkdown
                          components={{
                            p: ({ children }) => <p className="mb-1 last:mb-0">{children}</p>,
                            strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
                            code: ({ children }) => <code className="rounded bg-black/10 dark:bg-white/10 px-1 py-0.5 font-mono text-xs">{children}</code>,
                            ul: ({ children }) => <ul className="mt-1 mb-1 space-y-0.5 pl-3">{children}</ul>,
                            ol: ({ children }) => <ol className="mt-1 mb-1 space-y-0.5 pl-3 list-decimal">{children}</ol>,
                            li: ({ children }) => <li className="flex gap-1.5"><span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" /><span>{children}</span></li>,
                          }}
                        >
                          {m.content}
                        </ReactMarkdown>
                      ) : m.content
                    ) : (
                      loading && i === messages.length - 1
                        ? <TypingDots />
                        : null
                    )}
                  </div>
                </div>
              ))
            )}
            {loading && messages[messages.length - 1]?.role === 'user' && (
              <div className="flex justify-start">
                <div className="mr-2 mt-1 flex-shrink-0">
                  <BuddyAvatar size={42} src={loading ? '/buddy/typing.webp' : '/buddy-avatar.webp'} />
                </div>
                <div className="rounded-2xl rounded-bl-sm bg-muted px-3 py-2">
                  <TypingDots />
                </div>
              </div>
            )}
            <div ref={bottomRef} />
          </div>

          {/* Input */}
          <div className="border-t border-border p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            {rateLimited ? (
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs text-muted-foreground">Limit reached. Try again in an hour</p>
                <a href="/docs" className="text-xs font-medium text-primary hover:underline">
                  Read docs →
                </a>
              </div>
            ) : (
              <div className="flex items-end gap-2">
                <textarea
                  ref={inputRef}
                  rows={2}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={handleKeyDown}
                  placeholder="Ask a question..."
                  className="flex-1 resize-none rounded-xl border border-border bg-muted/30 px-3 py-2.5 text-base sm:text-sm outline-none transition-colors placeholder:text-muted-foreground focus:border-primary/50 focus:bg-background"
                  style={{ maxHeight: '120px' }}
                />
                <button
                  onClick={() => send(input)}
                  disabled={!input.trim() || loading}
                  className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground transition-opacity disabled:opacity-40"
                >
                  <Send className="h-4 w-4" />
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
