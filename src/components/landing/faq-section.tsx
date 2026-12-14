'use client';

import type { CSSProperties } from 'react';
import { Plus } from 'lucide-react';
import { useMode } from './mode-context';
import { GUIDE_URL } from './modes';
import type { ModeId } from './modes';
import { ScrollStage } from './scroll-stage';

/**
 * Questions people ask before they start, answered from what the product does (the docs and the code), for the way
 * in chosen. Apps is not built, so there is nothing true to answer yet and it does not get this section.
 */

type Answer = { q: string; a: string; link?: { label: string; href?: string; mode?: ModeId } };

const CLOUD: Answer[] = [
  {
    q: 'Does Symplax replace my server provider?',
    a: 'No. Symplax manages a server you already have, from any provider, over SSH. Or you can get a server through us and pay for it by the hour.',
  },
  {
    q: 'Where do my apps run?',
    a: 'On your server, as ordinary Docker containers behind nginx. A small agent on the server does the work for Symplax, and your code stays in GitHub.',
  },
  {
    q: 'How are my apps built?',
    a: "On Symplax's build service, not on your server. The finished image is sent to your server and started beside the old version, which is swapped out once the new one passes its health check.",
  },
  {
    q: 'What happens to my apps if Symplax is down?',
    a: 'They keep running, because they live on your server. While Symplax is down you cannot deploy or change anything from the dashboard, and its monitoring and emails pause.',
  },
  {
    q: 'Which servers work?',
    a: 'Any Linux server you can reach over SSH, in the Debian family (Ubuntu, Debian) or the Red Hat family. Docker is set up for you.',
  },
  {
    q: 'Can I leave later?',
    a: 'Yes. Your apps and their data are on your server as ordinary Docker containers, and your code is in GitHub, so stopping Symplax does not stop them.',
  },
  {
    q: 'What is the difference between Cloud and Self-Hosted?',
    a: 'The product is the same. On Cloud we run the dashboard for you. On Self-Hosted you run it on your own server, for free.',
    link: { label: 'Read the self-hosting guide', href: GUIDE_URL },
  },
  {
    q: 'How much does it cost?',
    a: 'Free to start, with paid plans and servers by the hour. The pricing page has the numbers.',
    link: { label: 'See pricing', href: '/pricing' },
  },
];

const SELF_HOSTED: Answer[] = [
  {
    q: 'What do I need?',
    a: 'A fresh Ubuntu 22.04 or newer, or Debian 12 or newer, server with 2 GB of memory and 15 GB of disk. The installer does the rest.',
    link: { label: 'Read the guide', href: GUIDE_URL },
  },
  {
    q: 'Is it really free?',
    a: 'Yes. There are no plans or limits to buy, and the code is open source under AGPL-3.0. You pay only for your own server.',
  },
  {
    q: 'Where do my apps build?',
    a: 'On your own server, which is also where they run. Nothing is sent to anyone else to be built.',
  },
  {
    q: 'Does it back itself up?',
    a: "You can turn on nightly backups of Symplax itself (your accounts, servers and settings) in Settings. They stay on the server, or go to your own storage if you connect it. Your apps' backups are in the dashboard.",
  },
  {
    q: 'How do I update it?',
    a: 'Run the installer again: it keeps your settings and your data. Updates can also be started from the dashboard.',
  },
  {
    q: 'Can my team use it?',
    a: 'Yes. Invite people as Admin, Developer or Viewer. Everyone else is kept out: new accounts join by invite only.',
  },
  {
    q: 'What is Symplax Cloud?',
    a: 'The same product, run by us. We host the dashboard, and you connect your own server or get one from us by the hour.',
    link: { label: 'See Symplax Cloud', mode: 'cloud' },
  },
];

const ANSWERS: Partial<Record<ModeId, Answer[]>> = { cloud: CLOUD, 'self-hosted': SELF_HOSTED };

export function FaqSection() {
  const { mode, setMode } = useMode();
  const answers = ANSWERS[mode];
  if (!answers) return null;

  return (
    <section id="faq" className="relative border-t border-border py-24 lg:py-32">
      <ScrollStage className="mx-auto max-w-7xl px-6 lg:px-12">
        <div className="grid gap-12 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] lg:gap-20">
          {/* The hero's headline tuning: Geist, medium weight, tight. */}
          <h2
            style={{ fontSize: 'clamp(2rem, 3.6vw, 3.25rem)', fontWeight: 500, letterSpacing: '-0.045em', lineHeight: 1 }}
            className="parallax-heading font-display text-foreground"
          >
            <span className="block">Common</span>
            <span className="block text-primary">questions.</span>
          </h2>

          <div key={mode} className="divide-y divide-border border-y border-border">
            {answers.map((item, index) => (
              <details key={item.q} className="fx-flip group" style={{ '--i': index } as CSSProperties}>
                <summary className="flex cursor-pointer list-none items-center justify-between gap-6 py-5 text-left text-base font-medium text-foreground transition-colors marker:content-none hover:text-foreground/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                  {item.q}
                  <Plus className="h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 group-open:rotate-45" />
                </summary>
                <div className="pb-6 pr-10 text-sm leading-relaxed text-muted-foreground">
                  <p className="max-w-2xl">{item.a}</p>
                  {item.link &&
                    (item.link.mode ? (
                      <button
                        type="button"
                        onClick={() => setMode(item.link!.mode!, 'faq')}
                        className="mt-3 text-foreground underline-offset-4 hover:underline"
                      >
                        {item.link.label}
                      </button>
                    ) : (
                      <a href={item.link.href} className="mt-3 inline-block text-foreground underline-offset-4 hover:underline">
                        {item.link.label}
                      </a>
                    ))}
                </div>
              </details>
            ))}
          </div>
        </div>
      </ScrollStage>
    </section>
  );
}
