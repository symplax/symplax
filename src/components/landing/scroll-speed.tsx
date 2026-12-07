'use client';

/* The shared value and the component that feeds it live together; only hot reloading in development minds. */
/* eslint-disable react-refresh/only-export-components */

import { motionValue, useMotionValueEvent, useScroll, useSpring, useVelocity } from 'framer-motion';

/**
 * How fast the page is being scrolled, from -1 (fast up) to 1 (fast down), shared by everything that leans into it.
 * It settles back to 0 a moment after the scrolling stops, so a section tipped by speed straightens itself.
 */
export const scrollSpeed = motionValue(0);

/** Feeds `scrollSpeed`. Mount it once on the page. */
export function ScrollVelocity() {
  const { scrollY } = useScroll();
  const velocity = useVelocity(scrollY);
  const smooth = useSpring(velocity, { stiffness: 140, damping: 26, mass: 0.35 });
  useMotionValueEvent(smooth, 'change', (v) => {
    const next = Math.max(-1, Math.min(1, v / 2600));
    // Tiny values are rest; skip them so an idle page does no work.
    scrollSpeed.set(Math.abs(next) < 0.004 ? 0 : next);
  });
  return null;
}
