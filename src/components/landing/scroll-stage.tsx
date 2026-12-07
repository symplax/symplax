'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { motion, useReducedMotion, useScroll, useTransform, type MotionStyle } from 'framer-motion';
import { scrollSpeed } from './scroll-speed';

/**
 * Tells everything inside it where it is on the window and how fast the page is moving, as CSS variables:
 *
 *   --r   +1 while the content is just coming up from below, 0 when it is centred on the window, -1 as it goes out
 *         above (with a small flat patch around the middle, so a well placed section is readable)
 *   --a   how far from the middle it is, 0 to 1, whichever side
 *   --v   the page's scroll speed, -1 to 1
 *
 * It moves nothing itself. Each section picks its own motion from these with the `fx-*` classes in globals.css, so
 * the sections do not all do the same thing. Nothing is set before the page has loaded or for people who asked for
 * less motion, and the classes fall back to standing still.
 *
 * The scroll is measured on the outer element, which never moves.
 */
export function ScrollStage({
  children,
  className = '',
  exit = true,
}: {
  children: ReactNode;
  className?: string;
  /** Whether it is also driven as it passes above. Off for the last section, which can never scroll that far. */
  exit?: boolean;
}) {
  const outer = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  const [on, setOn] = useState(false);
  useEffect(() => setOn(true), []);

  const { scrollYProgress } = useScroll({ target: outer, offset: ['start end', 'end start'] });
  const r = useTransform(scrollYProgress, (p) => {
    const raw = 1 - 2 * p;
    const beyond = Math.max(0, Math.abs(raw) - 0.1) / 0.9;
    const v = Math.sign(raw) * beyond;
    return exit ? v : Math.max(0, v);
  });
  const a = useTransform(r, (v) => Math.abs(v));

  const style = { '--r': r, '--a': a, '--v': scrollSpeed } as unknown as MotionStyle;

  return (
    <div ref={outer} className={`relative ${className}`}>
      <motion.div style={on && !reduce ? style : undefined}>{children}</motion.div>
    </div>
  );
}
