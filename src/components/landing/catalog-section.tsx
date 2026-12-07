'use client';

import { CATALOG_SCENES } from './catalog-scenes';
import { useMode } from './mode-context';
import { SceneBox, Staged } from './product-scenes';
import { ScrollStage } from './scroll-stage';

/**
 * Databases and one-click apps, which the features section does not cover, each on the dashboard screen it lives
 * on (the screens are in catalog-scenes.tsx). Both are made on a server, and Apps has no servers, so it skips this.
 */

const CELLS: { id: 'databases' | 'apps'; title: string; text: string }[] = [
  {
    id: 'databases',
    title: 'A database in one step',
    text: 'PostgreSQL, MySQL, MariaDB, MongoDB, Redis, Valkey or ClickHouse, created on your server. Link one to an app and its connection address is set for you.',
  },
  {
    id: 'apps',
    title: 'Apps in one click',
    text: 'Install Uptime Kuma, n8n, Ghost, Meilisearch, Metabase or Vaultwarden on your server. If one needs a database, Symplax creates it and links it.',
  },
];

export function CatalogSection() {
  const { mode } = useMode();
  if (mode === 'apps') return null;

  return (
    <section id="catalog" className="relative border-t border-border py-24 lg:py-32">
      <ScrollStage className="mx-auto max-w-7xl px-6 lg:px-12">
        {/* The hero's headline tuning: Geist, medium weight, tight. */}
        <h2
          style={{ fontSize: 'clamp(2rem, 3.6vw, 3.25rem)', fontWeight: 500, letterSpacing: '-0.045em', lineHeight: 1 }}
          className="parallax-heading font-display text-foreground"
        >
          <span className="block">Add a database.</span>
          <span className="block text-primary">Or a whole app.</span>
        </h2>

        <div className="fx-lid mt-12 grid gap-px overflow-hidden rounded-xl border border-border bg-border md:grid-cols-2">
          {CELLS.map((cell) => (
            <article key={`${mode}-${cell.id}`} className="bg-card">
              <Staged className="flex h-full flex-col">
                {(live) => (
                  <>
                    <SceneBox scene={CATALOG_SCENES[cell.id]} live={live} height="h-[22rem]" className="border-b border-border" />
                    <div className="p-6">
                      <h3 className="text-xl font-medium tracking-[-0.02em] text-foreground">{cell.title}</h3>
                      <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted-foreground">{cell.text}</p>
                    </div>
                  </>
                )}
              </Staged>
            </article>
          ))}
        </div>
      </ScrollStage>
    </section>
  );
}
