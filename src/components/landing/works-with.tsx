'use client';

import { Icon } from '@iconify/react';

/**
 * What Symplax works with, each one something it really does: deploys from GitHub, runs apps as Docker
 * containers, buys servers from Hetzner and connects ones from DigitalOcean and AWS, and gets certificates
 * from Let's Encrypt. The marks are the brands' own, shown only to say what it works with, and are drawn
 * by Iconify as the rest of the product's brand icons are. No customers are claimed here.
 */
const LOGOS = [
  { name: 'GitHub', icon: 'simple-icons:github' },
  { name: 'Docker', icon: 'simple-icons:docker' },
  { name: 'Hetzner', icon: 'simple-icons:hetzner' },
  { name: 'DigitalOcean', icon: 'simple-icons:digitalocean' },
  { name: 'AWS', icon: 'simple-icons:amazonwebservices' },
  { name: "Let's Encrypt", icon: 'simple-icons:letsencrypt' },
];

export function WorksWith() {
  return (
    <div>
      <p className="mb-5 font-mono text-[11px] uppercase tracking-[0.2em] text-muted-foreground">Works with</p>
      <ul className="flex flex-wrap items-center gap-x-10 gap-y-5 sm:justify-between">
        {LOGOS.map((logo) => (
          <li key={logo.name} className="flex items-center gap-2.5 text-muted-foreground transition-colors hover:text-foreground">
            <Icon icon={logo.icon} aria-hidden className="h-6 w-6 shrink-0" />
            <span className="text-lg font-medium tracking-tight">{logo.name}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
