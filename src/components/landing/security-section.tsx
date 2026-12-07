'use client';

import { useMode } from './mode-context';
import type { ModeId } from './modes';
import { SceneBox, Staged } from './product-scenes';
import { SECURITY_SCENES } from './security-scenes';
import { ScrollStage } from './scroll-stage';

/**
 * What Symplax does to protect your secrets, your servers and your team's access, each shown on the screen where
 * you would see it (the screens are in security-scenes.tsx). Every line here was checked against the code; a
 * claim the product does not keep (password login switched off, a TLS version, "zero trust") is not made.
 */

type Item = { id: keyof typeof SECURITY_SCENES; title: string; text: string };

const SECRETS: Item = {
  id: 'secrets',
  title: 'Secrets stay secret',
  text: 'Variables, tokens and keys are encrypted with AES-256 before they are stored. They show as dots, and developers see them masked, with every reveal logged.',
};
const HARDENING: Item = {
  id: 'hardening',
  title: 'A firewall from the first connection',
  text: 'When you connect a server, Symplax turns on its firewall, open only to SSH, web traffic and whatever was already running, and installs Fail2Ban against SSH brute force.',
};
const ROLES: Item = {
  id: 'roles',
  title: 'Roles decide who sees what',
  text: 'Admins see secrets and the server console. Developers deploy but see secrets masked. Viewers can look and change nothing.',
};
const ACTIVITY: Item = {
  id: 'activity',
  title: 'Know who did what',
  text: 'Every deploy, rollback, backup and restart is recorded with who did it, on which server, and when.',
};

/** Apps has no servers to harden, so it has three of the four. */
const ITEMS: Record<ModeId, Item[]> = {
  cloud: [SECRETS, HARDENING, ROLES, ACTIVITY],
  'self-hosted': [SECRETS, HARDENING, ROLES, ACTIVITY],
  apps: [SECRETS, ROLES, ACTIVITY],
};

export function SecuritySection() {
  const { mode } = useMode();
  const items = ITEMS[mode];

  return (
    <section id="security" className="relative border-t border-border py-24 lg:py-32">
      <ScrollStage className="mx-auto max-w-7xl px-6 lg:px-12">
        {/* The hero's headline tuning: Geist, medium weight, tight. */}
        <h2
          style={{ fontSize: 'clamp(2rem, 3.6vw, 3.25rem)', fontWeight: 500, letterSpacing: '-0.045em', lineHeight: 1 }}
          className="parallax-heading font-display text-foreground"
        >
          <span className="block">Trust is</span>
          <span className="block text-primary">non-negotiable.</span>
        </h2>
        <p style={{ textWrap: 'balance' }} className="mt-6 max-w-xl text-lg leading-relaxed text-muted-foreground">
          What Symplax does with your secrets, your servers and your team&apos;s access, in plain words.
        </p>

        <div
          className={`fx-dolly mt-12 grid gap-px overflow-hidden rounded-xl border border-border bg-border md:grid-cols-2 ${
            items.length === 3 ? 'lg:grid-cols-3' : ''
          }`}
        >
          {items.map((item) => (
            <article key={`${mode}-${item.id}`} className="bg-card">
              <Staged className="flex h-full flex-col">
                {(live) => (
                  <>
                    <SceneBox
                      scene={SECURITY_SCENES[item.id]}
                      live={live}
                      height="h-[17rem]"
                      className="border-b border-border"
                    />
                    <div className="p-6">
                      <h3 className="text-xl font-medium tracking-[-0.02em] text-foreground">{item.title}</h3>
                      <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted-foreground">{item.text}</p>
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
