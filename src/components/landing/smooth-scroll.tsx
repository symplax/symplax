'use client';

import { useEffect } from 'react';

/**
 * Wheel scrolling with a little inertia, so the page glides instead of stepping, and everything tied to the scroll
 * position (the tilts, the pinned steps, the turning globe) moves smoothly both ways.
 *
 * It only takes over the mouse wheel. Touch screens, the keyboard, dragging the scrollbar, links to a section and
 * the find bar all stay native, and the page follows wherever they leave it. A scrollable box inside the page (the
 * chat, a code panel) keeps its own wheel until it runs out of room, and nothing is smoothed while a menu or a
 * dialog has locked the page. Off for people who asked for less motion.
 */
export function SmoothScroll() {
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (window.matchMedia('(pointer: coarse)').matches) return;

    let target = window.scrollY;
    let current = window.scrollY;
    let raf = 0;
    let last = 0;
    let gliding = false;

    const limit = () => Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    const move = (to: number) => window.scrollTo({ top: to, behavior: 'instant' as ScrollBehavior });

    const tick = (now: number) => {
      // Something else moved the page (keyboard, scrollbar, a link): follow it instead of fighting it.
      if (Math.abs(window.scrollY - current) > 2) {
        target = current = window.scrollY;
        gliding = false;
        return;
      }
      // The first frame has no earlier one to measure from.
      const dt = last ? Math.min(0.05, Math.max(0, (now - last) / 1000)) : 1 / 60;
      last = now;
      current += (target - current) * (1 - Math.exp(-dt * 8));
      if (Math.abs(target - current) < 0.4) {
        current = target;
        move(current);
        gliding = false;
        return;
      }
      move(current);
      raf = requestAnimationFrame(tick);
    };

    // A scrollable box under the pointer that can still use this wheel turn.
    const innerScroller = (from: Element | null, dy: number) => {
      for (let el = from; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
        if (el.hasAttribute('data-smooth-ignore')) return true;
        const style = getComputedStyle(el);
        const scrolls = (style.overflowY === 'auto' || style.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 1;
        if (scrolls && ((dy < 0 && el.scrollTop > 0) || (dy > 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 1))) return true;
      }
      return false;
    };

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.defaultPrevented || e.deltaY === 0 || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      if (document.body.hasAttribute('data-scroll-locked') || getComputedStyle(document.body).overflow === 'hidden') return;
      if (innerScroller(e.target as Element, e.deltaY)) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? window.innerHeight : 1;
      if (!gliding) target = current = window.scrollY;
      target = Math.min(limit(), Math.max(0, target + e.deltaY * unit));
      if (!gliding) {
        gliding = true;
        last = 0;
        raf = requestAnimationFrame(tick);
      }
    };

    const onScroll = () => {
      if (!gliding) target = current = window.scrollY;
    };

    window.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('scroll', onScroll);
      cancelAnimationFrame(raf);
    };
  }, []);

  return null;
}
