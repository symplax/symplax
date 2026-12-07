'use client';

import { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Check, X } from 'lucide-react';
import { Buddy } from '@/components/mascot';
import { useMode } from './mode-context';
import { MODE_ICONS } from './mode-icons';
import { MODES, MODE_IDS, MODE_SEEN_KEY, isModeId, type ModeId } from './modes';

const STORAGE_KEY = 'symplax-mode';

/** How long the page is left alone first, so the hero is the first thing anyone sees. */
const ASK_AFTER_MS = 1600;
/** Someone who has already scrolled this far is reading, and is not interrupted. */
const READING_PX = 140;

/**
 * Asks, on each visit to the landing page, how the visitor means to use Symplax, and shows the page for that way.
 *
 * It is meant to be easy to turn away: it waits a moment, it says nothing to someone who is already reading, it
 * closes with the cross or Escape (a click outside does nothing, so a stray click cannot dismiss it), and then it stays closed until the next load. A link
 * that names a way (?mode=self-hosted) already answered the question, so it is not asked again, except on a refresh.
 * Nothing renders on the server or without a mode provider.
 */
export function ModePrompt() {
  const { setMode, available } = useMode();
  const [open, setOpen] = useState(false);
  const [earlier, setEarlier] = useState<ModeId | null>(null);

  useEffect(() => {
    if (!available) return;

    // Buddy is in the picture when it opens, so he is fetched now, not when he is needed.
    try { new Image().src = '/buddy/onboarding-question.webp'; } catch { /* no images to fetch */ }

    // Opened from a link that names the way in: already answered. A reload of that same address is asked again.
    let named = false;
    let reloaded = false;
    try {
      named = isModeId(new URLSearchParams(window.location.search).get('mode'));
      const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
      reloaded = nav?.type === 'reload';
    } catch { /* nothing to read: ask as usual */ }
    if (named && !reloaded) return;

    const timer = setTimeout(() => {
      if (window.scrollY > READING_PX) return;
      let stored: unknown = null;
      try { stored = window.localStorage.getItem(STORAGE_KEY); } catch { /* storage blocked */ }
      setEarlier(isModeId(stored) ? stored : null);
      setOpen(true);
      // The menu's pulse is the same question asked more quietly; once this has asked, it can stop.
      try { window.localStorage.setItem(MODE_SEEN_KEY, '1'); } catch { /* storage blocked */ }
    }, ASK_AFTER_MS);
    return () => clearTimeout(timer);
  }, [available]);

  if (!available) return null;

  const choose = (id: ModeId) => {
    setMode(id, 'prompt');
    setOpen(false);
  };

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[10000] bg-black/60 backdrop-blur-[3px] data-[state=closed]:animate-out data-[state=open]:animate-in data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 motion-reduce:animate-none" />
        <Dialog.Content
          // Only a choice or the cross (or Escape) closes it: a stray click on the page behind must not dismiss it.
          onInteractOutside={(e) => e.preventDefault()}
          className="fixed left-1/2 top-1/2 z-[10001] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-border bg-card p-6 shadow-2xl outline-none duration-200 data-[state=closed]:animate-out data-[state=open]:animate-in data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 motion-reduce:animate-none sm:p-7"
        >
          {/* Buddy stands on the card's top edge, thinking about the question. A short window has no room for him. */}
          <div aria-hidden className="buddy-peek pointer-events-none absolute -top-[118px] left-6 hidden [@media(min-height:720px)]:block sm:left-7">
            <Buddy pose="onboarding-question" size={92} />
          </div>

          <Dialog.Close
            aria-label="Close"
            className="absolute right-4 top-4 rounded-md p-1 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="h-4 w-4" />
          </Dialog.Close>

          <Dialog.Title style={{ letterSpacing: '-0.03em' }} className="font-display text-2xl font-medium text-foreground">
            How will you use Symplax?
          </Dialog.Title>
          <Dialog.Description className="mt-2 text-sm leading-relaxed text-muted-foreground">
            Pick one and I will show you the page that fits. You can change it any time from the menu at the top right.
          </Dialog.Description>

          <div className="mt-5 space-y-2">
            {MODE_IDS.map((id) => {
              const Icon = MODE_ICONS[id];
              const m = MODES[id];
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => choose(id)}
                  className="flex w-full items-center gap-4 rounded-xl border border-border bg-background px-4 py-3.5 text-left transition-colors hover:border-foreground/30 hover:bg-foreground/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                    <Icon className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className="text-sm font-medium text-foreground">{m.name}</span>
                      <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted-foreground">{m.badge}</span>
                    </span>
                    <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">{m.line}</span>
                  </span>
                  {earlier === id && <Check aria-label="Your last pick" className="h-4 w-4 shrink-0 text-primary" />}
                </button>
              );
            })}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
