'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { registerWayIn, trackWayIn } from '@/lib/analytics';
import { DEFAULT_MODE, isModeId, type ModeId } from './modes';

const STORAGE_KEY = 'symplax-mode';

/** Where a pick was made, for the one analytics event that records it. */
export type WayInSource = 'prompt' | 'menu' | 'hero' | 'cta' | 'faq' | 'pricing';

/** `available` is false on a page that has no ModeProvider, where nothing offers a choice. */
type Ctx = { mode: ModeId; setMode: (mode: ModeId, from: WayInSource) => void; available: boolean };
const ModeContext = createContext<Ctx>({ mode: DEFAULT_MODE, setMode: () => {}, available: false });

/**
 * Which of the three ways in the visitor is looking at.
 *
 * The server always renders the default, so every visitor and every crawler gets a complete page.
 * After that the choice comes from the address (?mode=self-hosted, which docs and ads can link to),
 * then from what this browser picked last time. Storage can be blocked, so each use is guarded.
 */
export function ModeProvider({ children }: { children: React.ReactNode }) {
  const [mode, setModeState] = useState<ModeId>(DEFAULT_MODE);
  // What was showing when a pick is made, so the event can say whether the pick changed anything.
  const modeRef = useRef<ModeId>(DEFAULT_MODE);

  useEffect(() => {
    let wanted: unknown = null;
    try { wanted = new URLSearchParams(window.location.search).get('mode'); } catch { /* no address to read */ }
    if (isModeId(wanted)) {
      // Arrived by a link that names the way in: keep it, so the other pages of the site follow it too.
      try { window.localStorage.setItem(STORAGE_KEY, wanted); } catch { /* storage blocked */ }
    } else {
      try { wanted = window.localStorage.getItem(STORAGE_KEY); } catch { /* storage blocked */ }
    }
    if (isModeId(wanted)) {
      setModeState(wanted);
      modeRef.current = wanted;
      registerWayIn(wanted);
    }
  }, []);

  const setMode = useCallback((next: ModeId, from: WayInSource) => {
    trackWayIn(next, from, modeRef.current);
    modeRef.current = next;
    setModeState(next);
    try { window.localStorage.setItem(STORAGE_KEY, next); } catch { /* storage blocked */ }
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('mode', next);
      window.history.replaceState(null, '', url);
    } catch { /* the choice still applies without the address */ }
  }, []);

  const value = useMemo(() => ({ mode, setMode, available: true }), [mode, setMode]);
  return <ModeContext.Provider value={value}>{children}</ModeContext.Provider>;
}

export const useMode = () => useContext(ModeContext);
