'use client';

import { button } from './buttons';
import { Earth } from './earth';
import { InstallCommand } from './install-command';
import { useMode } from './mode-context';
import { GUIDE_URL, MODES, NOTIFY_URL } from './modes';
import { ScrollStage } from './scroll-stage';

/** A quiet line under the buttons that switches to the other way in. */
function OtherWay({ text, label, onChoose }: { text: string; label: string; onChoose: () => void }) {
  return (
    <p className="text-sm text-muted-foreground">
      {text}{' '}
      <button type="button" onClick={onChoose} className="text-foreground underline-offset-4 hover:underline">
        {label}
      </button>
    </p>
  );
}

const solid = button('solid');
const outlined = button('outlined');

/**
 * The last call to action, worded and wired for the way in chosen: Cloud signs up, Self-Hosted installs, Apps
 * asks to be told. The globe from the top of the page comes back, half out of the panel, as a bookend.
 */
export function CtaSection() {
  const { mode, setMode } = useMode();
  const m = MODES[mode];

  return (
    <section className="relative border-t border-border py-24 lg:py-32">
      <ScrollStage exit={false} className="mx-auto max-w-7xl px-6 lg:px-12">
        <div className="fx-rise relative overflow-hidden rounded-xl border border-border bg-card px-6 py-14 sm:px-10 lg:px-16 lg:py-24">
          {/* The globe, large and partly out of the panel. Not needed to read the page, so not on a phone. */}
          <div aria-hidden className="fx-globe absolute -bottom-64 -right-48 hidden h-[40rem] w-[40rem] lg:block">
            <Earth align="center" fill={0.46} />
          </div>

          <div key={mode} className="mode-in relative max-w-xl">
            {/* The hero's headline tuning: Geist, medium weight, tight. */}
            <h2
              style={{ fontSize: 'clamp(2.25rem, 4.22vw, 3.8rem)', fontWeight: 500, letterSpacing: '-0.045em', lineHeight: 0.98 }}
              className="parallax-heading font-display text-foreground"
            >
              <span className="block">{m.closing.headline[0]}</span>
              <span className="block text-primary">{m.closing.headline[1]}</span>
            </h2>
            <p style={{ textWrap: 'balance' }} className="mt-6 text-lg leading-relaxed text-muted-foreground">
              {m.closing.line}
            </p>

            <div className="mt-10">
              {mode === 'cloud' && (
                <div className="space-y-5">
                  <div className="flex flex-wrap items-center gap-3">
                    <a href="/signup" className={solid}>Start for free</a>
                    <a href="mailto:support@symplax.com" className={outlined}>Talk to us</a>
                  </div>
                  <OtherWay text="Or run it yourself:" label="Symplax Self-Hosted" onChoose={() => setMode('self-hosted', 'cta')} />
                </div>
              )}

              {mode === 'self-hosted' && (
                <div className="space-y-4">
                  <InstallCommand />
                  <a href={GUIDE_URL} className={outlined}>Read the guide</a>
                  <OtherWay text="Or let us run it:" label="Symplax Cloud" onChoose={() => setMode('cloud', 'cta')} />
                </div>
              )}

              {mode === 'apps' && (
                <div className="flex flex-wrap items-center gap-3">
                  <a href={NOTIFY_URL} className={solid}>Get notified</a>
                  <button type="button" onClick={() => setMode('cloud', 'cta')} className={outlined}>
                    Use Symplax Cloud now
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </ScrollStage>
    </section>
  );
}
