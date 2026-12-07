'use client';

import { useReducedMotion } from 'framer-motion';
import { useMode } from './mode-context';
import { MODES } from './modes';
import { SCENES, SceneBox, Staged } from './product-scenes';
import { ScrollStage } from './scroll-stage';
import { StepsStack } from './steps-stack';

/**
 * "How it starts": three steps, each shown on the screen it happens on (the screens are in product-scenes.tsx).
 * On a wide screen the page pins and the screens turn past one by one as you scroll (steps-stack.tsx). On a phone,
 * or for people who asked for less motion, they sit side by side in a grid, or one under the other.
 */
export function StartSection() {
  const { mode } = useMode();
  const reduce = useReducedMotion();
  const m = MODES[mode];

  return (
    <section id="start" className="relative border-t border-border">
      {!reduce && (
        <div className="hidden md:block">
          <StepsStack key={mode} mode={mode} />
        </div>
      )}

      <div className={`py-24 lg:py-32 ${reduce ? '' : 'md:hidden'}`}>
        <ScrollStage className="mx-auto max-w-7xl px-6 lg:px-12">
          {/* The hero's headline tuning: Geist, medium weight, tight. */}
          <h2
            key={`heading-${mode}`}
            style={{ fontSize: 'clamp(2rem, 3.6vw, 3.25rem)', fontWeight: 500, letterSpacing: '-0.045em', lineHeight: 1 }}
            className="parallax-heading mode-in font-display text-foreground"
          >
            <span className="block">{m.startHeadline[0]}</span>
            <span className="block text-primary">{m.startHeadline[1]}</span>
          </h2>

          <ol
            key={`steps-${mode}`}
            className="mt-12 grid overflow-hidden rounded-xl border border-border bg-card md:grid-cols-3"
          >
            {m.steps.map((step, index) => (
              <li key={step.title} className="border-border [&:not(:first-child)]:border-t md:[&:not(:first-child)]:border-l md:[&:not(:first-child)]:border-t-0">
                <Staged className="flex h-full flex-col">
                  {(live) => (
                    <>
                      <SceneBox scene={SCENES[mode][index]} live={live} className="border-b border-border" />
                      <div className="p-6">
                        <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted-foreground">Step {index + 1}</p>
                        <h3 className="mt-3 text-xl font-medium tracking-[-0.02em] text-foreground">{step.title}</h3>
                        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{step.text}</p>
                      </div>
                    </>
                  )}
                </Staged>
              </li>
            ))}
          </ol>
        </ScrollStage>
      </div>
    </section>
  );
}
