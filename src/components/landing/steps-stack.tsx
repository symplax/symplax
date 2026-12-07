'use client';

import { useRef, useState } from 'react';
import { motion, useMotionValueEvent, useScroll, useTransform, type MotionStyle, type MotionValue } from 'framer-motion';
import { scrollSpeed } from './scroll-speed';
import { MODES, type ModeId } from './modes';
import { SCENES, SceneBox } from './product-scenes';

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/**
 * One card of the stack. `offset` is 0 while the card is the one being shown, -1 while it is still to come and +1
 * once it has been and gone, and it moves smoothly between with the scroll: a waiting card is tipped one way,
 * comes level as it is reached, and tips the other way as the next one takes over.
 */
function StackCard({ index, count, progress, mode, seen }: { index: number; count: number; progress: MotionValue<number>; mode: ModeId; seen: boolean }) {
  const offset = useTransform(progress, (p) => clamp(p * (count - 1) - index, -1, 1));
  // Scrolling fast tips the whole stack a little further, and it settles when the scrolling stops.
  const rotateX = useTransform([offset, scrollSpeed], ([o, v]: number[]) => o * -14 + v * 4);
  const rotateY = useTransform(offset, (o) => o * 15);
  const scale = useTransform(offset, (o) => 1 - Math.abs(o) * 0.05);
  const y = useTransform(offset, (o) => o * -70);
  // The cards stay solid, so the one in front hides the ones behind it. The others are shaded instead of faded.
  const shade = useTransform(offset, (o) => Math.abs(o) * 0.62);
  const zIndex = useTransform(offset, (o) => Math.round((1 - Math.abs(o)) * 100) + index);

  return (
    <motion.div
      // --o is this card's place, which the layers inside it use to sit at different depths (.depth-back, .depth-mid).
      style={{ rotateX, rotateY, scale, y, zIndex, transformOrigin: '50% 50%', '--o': offset } as unknown as MotionStyle}
      className="absolute inset-0"
      // The lines of a scene stay hidden until its card is first reached, then play once.
      data-phase={seen ? 'live' : 'armed'}
    >
      <SceneBox
        scene={SCENES[mode][index]}
        live={seen}
        narrow
        height="h-full"
        className="rounded-xl border border-border shadow-[0_30px_80px_-30px_rgba(0,0,0,0.6)]"
      />
      <motion.div aria-hidden style={{ opacity: shade }} className="pointer-events-none absolute inset-0 rounded-xl bg-background" />
    </motion.div>
  );
}

/**
 * "How it starts" as a pinned stage: the page holds still while the three screens turn past one by one, tied to the
 * scroll and reversible. The words on the left follow the card in front.
 */
export function StepsStack({ mode }: { mode: ModeId }) {
  const m = MODES[mode];
  const count = m.steps.length;
  const track = useRef<HTMLDivElement>(null);
  const { scrollYProgress } = useScroll({ target: track, offset: ['start start', 'end end'] });
  const [active, setActive] = useState(0);
  const [seen, setSeen] = useState<boolean[]>(() => m.steps.map((_, i) => i === 0));

  useMotionValueEvent(scrollYProgress, 'change', (p) => {
    const i = clamp(Math.round(p * (count - 1)), 0, count - 1);
    setActive((prev) => (prev === i ? prev : i));
    setSeen((prev) => (prev[i] ? prev : prev.map((v, j) => v || j === i)));
  });

  // Jump the page to where a step is in front.
  const show = (i: number) => {
    const el = track.current;
    if (!el) return;
    const travel = el.offsetHeight - window.innerHeight;
    const top = el.getBoundingClientRect().top + window.scrollY + (travel * i) / (count - 1);
    window.scrollTo({ top, behavior: 'smooth' });
  };

  return (
    <div ref={track} style={{ height: `${100 + (count - 1) * 85}vh` }} className="relative">
      <div className="sticky top-16 flex h-[calc(100svh-4rem)] items-center">
        <div className="mx-auto grid w-full max-w-7xl items-center gap-16 px-6 lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)] lg:px-12">
          <div>
            {/* The hero's headline tuning: Geist, medium weight, tight. */}
            <h2
              key={`heading-${mode}`}
              style={{ fontSize: 'clamp(2rem, 3.6vw, 3.25rem)', fontWeight: 500, letterSpacing: '-0.045em', lineHeight: 1 }}
              className="mode-in font-display text-foreground"
            >
              <span className="block">{m.startHeadline[0]}</span>
              <span className="block text-primary">{m.startHeadline[1]}</span>
            </h2>

            <ol className="mt-10 space-y-1">
              {m.steps.map((step, i) => (
                <li key={step.title}>
                  <button
                    type="button"
                    onClick={() => show(i)}
                    aria-current={i === active ? 'step' : undefined}
                    className={`block w-full border-l-2 py-3 pl-5 text-left transition-all duration-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                      i === active ? 'border-primary opacity-100' : 'border-border opacity-40 hover:opacity-70'
                    }`}
                  >
                    <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted-foreground">Step {i + 1}</span>
                    <span className="mt-1.5 block text-xl font-medium tracking-[-0.02em] text-foreground">{step.title}</span>
                    <span className="mt-1.5 block text-sm leading-relaxed text-muted-foreground">{step.text}</span>
                  </button>
                </li>
              ))}
            </ol>
          </div>

          <div className="relative h-[26rem]" style={{ perspective: '1600px', perspectiveOrigin: '50% 40%' }} key={`stack-${mode}`}>
            {m.steps.map((step, i) => (
              <StackCard key={step.title} index={i} count={count} progress={scrollYProgress} mode={mode} seen={seen[i]} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
