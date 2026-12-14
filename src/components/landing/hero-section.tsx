'use client';

import { button } from './buttons';
import { Earth } from './earth';
import { useMode } from './mode-context';
import { InstallCommand } from './install-command';
import { GUIDE_URL, MODES, NOTIFY_URL, REPO_PUBLIC, REPO_URL } from './modes';
import { WorksWith } from './works-with';

const solid = button('solid');
const outlined = button('outlined');

/**
 * Three columns on a wide screen, as on Vercel's: the headline and its buttons on the left, the globe in the
 * middle, three short lines on the right, and what Symplax works with along the bottom. From 1024 to 1279px it
 * is two columns (the words and their three lines on the left, the globe on the right); below that it stacks.
 */
export function HeroSection() {
  const { mode, setMode } = useMode();
  const m = MODES[mode];
  return (
    <section className="relative flex min-h-screen flex-col overflow-hidden">
      <div className="pointer-events-none absolute inset-0 overflow-hidden opacity-20">
        {[...Array(8)].map((_, i) => (
          <div key={`h-${i}`} className="absolute h-px bg-foreground/10" style={{ top: `${12.5 * (i + 1)}%`, left: 0, right: 0 }} />
        ))}
        {[...Array(12)].map((_, i) => (
          <div key={`v-${i}`} className="absolute w-px bg-foreground/10" style={{ left: `${8.33 * (i + 1)}%`, top: 0, bottom: 0 }} />
        ))}
      </div>

      <div className="relative z-10 mx-auto flex w-full max-w-7xl flex-1 flex-col px-6 pb-8 pt-28 lg:px-12">
        <div className="grid flex-1 items-center gap-10 py-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] lg:gap-x-12 xl:grid-cols-[minmax(0,26rem)_minmax(0,1fr)_minmax(0,14rem)] xl:gap-8">
          <div className="min-w-0 lg:col-start-1 lg:row-start-1">
            {/* pxxl's hero headline, as measured on pxxl.app at 1440px: Geist, 60.8px, weight 500, -0.045em, line height 0.98.
                (Vercel's is the same face at 64px, 400, -0.06em, line height 1.) */}
            <h1
              key={mode}
              style={{ fontSize: 'clamp(2.25rem, 4.22vw, 3.8rem)', fontWeight: 500, letterSpacing: '-0.045em', lineHeight: 0.98 }}
              className="mode-in font-display text-foreground"
            >
              <span className="block">{m.headline[0]}</span>
              <span className="block">
                <span className="relative inline-block text-primary">
                  {m.headline[1]}
                  <span className="absolute -bottom-1 left-0 right-0 h-1 bg-primary/20 lg:h-2" />
                </span>
              </span>
            </h1>

            <div key={`panel-${mode}`} className="mode-in mt-8 md:mt-10">
              <p style={{ textWrap: 'balance' }} className="mb-8 max-w-xl text-lg leading-relaxed text-muted-foreground md:text-xl">{m.line}</p>

              {mode === 'self-hosted' && (
                <div className="flex flex-wrap items-center gap-3">
                  <a href={GUIDE_URL} className={outlined}>
                    Read the guide
                  </a>
                  {REPO_PUBLIC && (
                    <a href={REPO_URL} target="_blank" rel="noopener noreferrer" className={outlined}>
                      View the code
                    </a>
                  )}
                </div>
              )}

              {mode === 'cloud' && (
                <div className="flex flex-wrap items-center gap-3">
                  <a href="/signup" className={solid}>Start for free</a>
                  <a href="/pricing" className={outlined}>
                    See pricing
                  </a>
                </div>
              )}

              {mode === 'apps' && (
                <div className="flex flex-wrap items-center gap-3">
                  <a href={NOTIFY_URL} className={solid}>Get notified</a>
                  <button type="button" onClick={() => setMode('cloud', 'hero')} className={outlined}>
                    Use Symplax Cloud now
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* The globe sits in a square of its own, so it never runs under the words. */}
          <div aria-hidden className="relative mx-auto aspect-square w-full max-w-[22rem] sm:max-w-[28rem] lg:col-start-2 lg:row-span-2 lg:row-start-1 xl:max-w-[30rem] xl:row-span-1">
            <Earth align="center" fill={0.46} />
          </div>

          <ul key={`points-${mode}`} className="mode-in space-y-3 text-lg leading-snug text-foreground lg:col-start-1 lg:row-start-2 xl:col-start-3 xl:row-start-1 xl:text-xl">
            {m.points.map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
        </div>

        <div className="space-y-10">
          {mode === 'self-hosted' && (
            <div className="mx-auto w-full max-w-2xl">
              <InstallCommand />
            </div>
          )}
          <WorksWith />
        </div>
      </div>
    </section>
  );
}
