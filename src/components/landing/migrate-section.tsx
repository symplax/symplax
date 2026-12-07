'use client';

import { CATALOG_SCENES } from './catalog-scenes';
import { useMode } from './mode-context';
import { SceneBox, Staged } from './product-scenes';
import { ScrollStage } from './scroll-stage';

/**
 * For someone already on Railway, Vercel or DigitalOcean: the Integrations page, as it is. The wording follows what
 * each importer really brings (a Vercel project is rebuilt as a container, so it comes without a database). The
 * importers move things onto a server, so Apps, which has none, skips this.
 */

const GUIDES = [
  { name: 'Railway', href: 'https://docs.symplax.com/import/railway' },
  { name: 'Vercel', href: 'https://docs.symplax.com/import/vercel' },
  { name: 'DigitalOcean', href: 'https://docs.symplax.com/import/digitalocean' },
];

export function MigrateSection() {
  const { mode } = useMode();
  if (mode === 'apps') return null;

  return (
    <section id="migrate" className="relative border-t border-border py-24 lg:py-32">
      <ScrollStage className="mx-auto max-w-7xl px-6 lg:px-12">
        {/* The hero's headline tuning: Geist, medium weight, tight. */}
        <h2
          style={{ fontSize: 'clamp(2rem, 3.6vw, 3.25rem)', fontWeight: 500, letterSpacing: '-0.045em', lineHeight: 1 }}
          className="parallax-heading font-display text-foreground"
        >
          <span className="block">Coming from</span>
          <span className="block text-primary">somewhere else?</span>
        </h2>
        <p style={{ textWrap: 'balance' }} className="mt-6 max-w-xl text-lg leading-relaxed text-muted-foreground">
          Connect your Railway, Vercel or DigitalOcean account and Symplax brings the apps, databases and variables
          across to your own server. A Vercel project is rebuilt as a container, so it comes without a database.
        </p>

        <div className="mt-12 overflow-hidden rounded-xl border border-border bg-card">
          <Staged>
            {(live) => <SceneBox key={mode} scene={CATALOG_SCENES.sources} live={live} height="h-[19rem]" />}
          </Staged>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-border px-6 py-4 text-sm text-muted-foreground">
            <span className="font-mono text-[11px] uppercase tracking-[0.14em]">Guides</span>
            {GUIDES.map((g) => (
              <a key={g.name} href={g.href} className="underline-offset-4 transition-colors hover:text-foreground hover:underline">
                {g.name}
              </a>
            ))}
          </div>
        </div>
      </ScrollStage>
    </section>
  );
}
