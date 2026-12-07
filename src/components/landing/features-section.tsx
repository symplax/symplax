'use client';

import { FEATURE_SCENES } from './feature-scenes';
import { useMode } from './mode-context';
import type { ModeId } from './modes';
import { SceneBox, Staged } from './product-scenes';
import { ScrollStage } from './scroll-stage';

/**
 * What Symplax does, five things, each shown on the dashboard screen it lives on (the screens are in
 * feature-scenes.tsx). Server hardening is not here: the Security section below says it.
 */

type Feature = { id: keyof typeof FEATURE_SCENES; title: string; text: string; wide?: boolean };

const DEPLOY: Feature = {
  id: 'deploy',
  title: 'Deploy from GitHub',
  text: 'Push to a branch and the new version starts beside the old one, taking over only once it passes a health check. Roll back to any earlier release in one click.',
  wide: true,
};
const MONITOR: Feature = {
  id: 'monitor',
  title: 'Live monitoring',
  text: "CPU, memory and disk streaming from your server as it happens, and every app's address checked once a minute, with an email when one goes down.",
};
const SERVERS: Feature = {
  id: 'servers',
  title: 'Your server, or one from us',
  text: 'Connect any Linux server over SSH, from any provider. On Cloud you can also get one from us by the hour. The server and the data stay yours.',
};
const BACKUPS: Feature = {
  id: 'backups',
  title: 'Backups you can restore',
  text: "Back up your apps and databases on a schedule or on demand, and restore any copy from the list in one click. Keep them on your server's disk or in your own storage.",
};
const TEAM: Feature = {
  id: 'team',
  title: 'Teams and roles',
  text: 'Invite people as Admin, Developer or Viewer. Each sees only what the role allows, and every time someone reveals a secret it is logged.',
};

/**
 * The same five things for every way in, worded for the one chosen: Self-Hosted runs on your own server, so it
 * cannot buy one; Apps has no servers at all, so its servers cell is about domains instead and the rest drops
 * "your server".
 */
const FEATURES: Record<ModeId, Feature[]> = {
  cloud: [DEPLOY, MONITOR, SERVERS, BACKUPS, TEAM],
  'self-hosted': [
    DEPLOY,
    MONITOR,
    {
      ...SERVERS,
      title: 'Your server, your data',
      text: 'Symplax runs on your own server and builds your apps there. Connect more Linux servers over SSH whenever you like.',
    },
    BACKUPS,
    TEAM,
  ],
  apps: [
    DEPLOY,
    {
      ...MONITOR,
      text: "CPU and memory for each app as it runs, and its address checked once a minute, with an email when it goes down.",
    },
    {
      id: 'domains',
      title: 'Your own domain, with HTTPS',
      text: 'Point a domain at your app and its certificate is issued and renewed for you. The www address redirects to it.',
    },
    {
      ...BACKUPS,
      text: 'Back up your apps and databases on a schedule or on demand, and restore any copy from the list in one click.',
    },
    TEAM,
  ],
};

export function FeaturesSection() {
  const { mode } = useMode();
  return (
    <section id="features" className="relative border-t border-border py-24 lg:py-32">
      <ScrollStage className="mx-auto max-w-7xl px-6 lg:px-12">
        {/* The hero's headline tuning: Geist, medium weight, tight. */}
        <h2
          style={{ fontSize: 'clamp(2rem, 3.6vw, 3.25rem)', fontWeight: 500, letterSpacing: '-0.045em', lineHeight: 1 }}
          className="parallax-heading font-display text-foreground"
        >
          <span className="block">Everything you need.</span>
          <span className="block text-primary">Nothing you don&apos;t.</span>
        </h2>

        {/* One flat panel; the hairlines between the cells are the gap showing the border colour. */}
        <div className="fx-page mt-12 grid gap-px overflow-hidden rounded-xl border border-border bg-border md:grid-cols-3">
          {FEATURES[mode].map((feature) => (
            <article key={`${mode}-${feature.id}`} className={`bg-card ${feature.wide ? 'md:col-span-2' : ''}`}>
              <Staged className="flex h-full flex-col">
                {(live) => (
                  <>
                    <SceneBox scene={FEATURE_SCENES[feature.id]} live={live} className="border-b border-border" />
                    <div className="p-6">
                      <h3 className="text-xl font-medium tracking-[-0.02em] text-foreground">{feature.title}</h3>
                      <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted-foreground">{feature.text}</p>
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
