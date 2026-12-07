'use client';

import Link from 'next/link';
import { Navigation } from './navigation';
import { FooterSection } from './footer-section';
import { PageHeader } from './page-header';
import { ScrollStage } from './scroll-stage';
import { ScrollVelocity } from './scroll-speed';
import { SmoothScroll } from './smooth-scroll';
import { ModeProvider } from './mode-context';

/**
 * A legal page in the site's own layout: the shared header, the last-updated date, then each section with a line
 * above it. The words are the pages' own and are not touched here. `**bold**` inside a paragraph is kept.
 */
export function LegalPage({
  lines,
  updated,
  intro,
  sections,
  other,
}: {
  lines: [string, string];
  updated: string;
  intro: string;
  sections: { title: string; content: string[] }[];
  other: { label: string; href: string };
}) {
  return (
    <ModeProvider>
    <div className="min-h-screen bg-background">
      <SmoothScroll />
      <ScrollVelocity />
      <Navigation />

      <main className="overflow-x-clip pb-24">
        <PageHeader label="Legal" lines={lines} center>
          {intro}
        </PageHeader>
        <p className="mx-auto -mt-8 mb-14 max-w-3xl px-6 text-center font-mono text-[11px] uppercase tracking-[0.14em] text-muted-foreground">
          Last updated <span className="text-foreground">{updated}</span>
        </p>

        <div className="mx-auto max-w-3xl px-6">
          <div>
            {sections.map((section) => (
              <ScrollStage key={section.title}>
                <section className="fx-rise border-t border-border py-10">
                  <h2 style={{ letterSpacing: '-0.02em' }} className="text-xl font-medium text-foreground">
                    {section.title}
                  </h2>
                  <div className="mt-4 space-y-3">
                    {section.content.map((item, i) => (
                      <p key={i} className="text-sm leading-relaxed text-muted-foreground">
                        {item.split(/\*\*(.*?)\*\*/).map((part, j) =>
                          j % 2 === 1 ? (
                            <span key={j} className="font-medium text-foreground">
                              {part}
                            </span>
                          ) : (
                            part
                          ),
                        )}
                      </p>
                    ))}
                  </div>
                </section>
              </ScrollStage>
            ))}

            <div className="flex items-center justify-between border-t border-border pt-10 text-sm text-muted-foreground">
              <Link href="/" className="transition-colors hover:text-foreground">Back to home</Link>
              <Link href={other.href} className="transition-colors hover:text-foreground">{other.label}</Link>
            </div>
          </div>
        </div>
      </main>

      <FooterSection />
    </div>
    </ModeProvider>
  );
}
