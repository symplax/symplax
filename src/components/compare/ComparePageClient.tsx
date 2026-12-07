'use client';

import { Fragment } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { Check, X, HelpCircle } from 'lucide-react';
import { Navigation } from '@/components/landing/navigation';
import { FooterSection } from '@/components/landing/footer-section';
import { PageHeader } from '@/components/landing/page-header';
import { ScrollStage } from '@/components/landing/scroll-stage';
import { ScrollVelocity } from '@/components/landing/scroll-speed';
import { SmoothScroll } from '@/components/landing/smooth-scroll';
import { ModeProvider } from '@/components/landing/mode-context';
import { button } from '@/components/landing/buttons';
import type { ComparisonConfig } from '@/data/comparisons';

function StatusIcon({ value }: { value: boolean | null }) {
  if (value === null) {
    return (
      <span className="inline-flex items-center gap-1 text-muted-foreground/50">
        <HelpCircle className="h-4 w-4" />
        <span className="text-[10px] uppercase tracking-wide">Not verified</span>
      </span>
    );
  }
  return value ? (
    <Check className="h-5 w-5 text-primary" />
  ) : (
    <X className="h-5 w-5 text-foreground/25" />
  );
}

/** Each screen moves its own way with the scroll. */
const SCREEN_FX = ['fx-lid', 'fx-page', 'fx-dolly'];

export function ComparePageClient({ config }: { config: ComparisonConfig }) {
  return (
    <ModeProvider>
      <CompareContent config={config} />
    </ModeProvider>
  );
}

function CompareContent({ config }: { config: ComparisonConfig }) {
  return (
    <main className="relative min-h-screen overflow-x-clip bg-background">
      <SmoothScroll />
      <ScrollVelocity />
      <Navigation />

      <PageHeader label="Compare" lines={['Symplax', `vs. ${config.competitorName}.`]}>
        {config.hero.subhead}
      </PageHeader>

      {/* Which one, in a sentence each */}
      <ScrollStage className="mx-auto max-w-7xl px-6 pb-24 lg:px-12">
        <div className="fx-dolly grid gap-px overflow-hidden rounded-xl border border-border bg-border md:grid-cols-2">
          <div className="bg-foreground/[0.04] p-8">
            <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-primary">Symplax</p>
            <p className="mt-4 max-w-md text-base leading-relaxed text-foreground">Choose Symplax if {config.hero.symplaxCardBody}</p>
          </div>
          <div className="bg-card p-8">
            <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted-foreground">{config.competitorName}</p>
            <p className="mt-4 max-w-md text-base leading-relaxed text-foreground">Choose {config.competitorName} if {config.hero.competitorCardBody}</p>
          </div>
        </div>
      </ScrollStage>

      {/* At a glance */}
      <ScrollStage className="mx-auto max-w-7xl px-6 pb-28 lg:px-12">
        <h2
          style={{ fontSize: 'clamp(2rem, 3.6vw, 3.25rem)', fontWeight: 500, letterSpacing: '-0.045em', lineHeight: 1 }}
          className="parallax-heading font-display text-foreground"
        >
          <span className="block">At a</span>
          <span className="block text-primary">glance.</span>
        </h2>
        <div className="fx-page mt-10 overflow-x-auto rounded-xl border border-border">
          <table className="w-full min-w-[560px] border-collapse bg-card text-sm">
            <thead>
              <tr className="border-b border-border">
                <th className="px-5 py-4 text-left font-mono text-[11px] font-normal uppercase tracking-[0.14em] text-muted-foreground">Feature</th>
                <th className="px-5 py-4 text-center font-mono text-[11px] font-normal uppercase tracking-[0.14em] text-primary">Symplax</th>
                <th className="px-5 py-4 text-center font-mono text-[11px] font-normal uppercase tracking-[0.14em] text-muted-foreground">
                  {config.competitorName}
                </th>
              </tr>
            </thead>
            <tbody>
              {config.comparisonRows.map((row) => (
                <Fragment key={row.feature}>
                  {row.group && (
                    <tr className="border-t border-border bg-foreground/[0.03]">
                      <td colSpan={3} className="px-5 py-3 font-mono text-[11px] uppercase tracking-[0.14em] text-muted-foreground">
                        {row.group}
                      </td>
                    </tr>
                  )}
                  <tr className="border-t border-border">
                    <td className="px-5 py-4 text-foreground">{row.feature}</td>
                    <td className="px-5 py-4">
                      <div className="flex justify-center">
                        <StatusIcon value={row.symplax} />
                      </div>
                    </td>
                    <td className="px-5 py-4">
                      <div className="flex justify-center">
                        <StatusIcon value={row.competitor} />
                      </div>
                    </td>
                  </tr>
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </ScrollStage>

      {/* A closer look, one screen each. The screens are 16:9 and shown whole, as wide as the page, so the text in them reads. */}
      {config.featureSections.map((section, i) => (
        <ScrollStage key={section.headline} className="mx-auto max-w-7xl px-6 pb-28 lg:px-12">
          <div className="grid gap-5 lg:grid-cols-2 lg:items-end lg:gap-16">
            <div>
              <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted-foreground">{section.label}</p>
              <h3 style={{ letterSpacing: '-0.03em' }} className="mt-4 font-display text-2xl font-medium text-foreground lg:text-4xl">
                {section.headline}
              </h3>
            </div>
            <p className="max-w-md text-base leading-relaxed text-muted-foreground">{section.description}</p>
          </div>
          <div className={`${SCREEN_FX[i % SCREEN_FX.length]} relative mt-10 aspect-video overflow-hidden rounded-xl border border-border bg-card`}>
            <Image
              src={section.imagePlaceholder}
              alt={section.imageAlt}
              fill
              sizes="(min-width: 1280px) 1184px, 100vw"
              className="object-cover"
            />
          </div>
        </ScrollStage>
      ))}

      {/* The last word */}
      <ScrollStage exit={false} className="mx-auto max-w-7xl px-6 pb-24 lg:px-12">
        <div className="fx-rise rounded-xl border border-border bg-card px-6 py-14 sm:px-10 lg:px-16 lg:py-20">
          <h2
            style={{ fontSize: 'clamp(2rem, 3.6vw, 3.25rem)', fontWeight: 500, letterSpacing: '-0.045em', lineHeight: 1 }}
            className="font-display text-foreground"
          >
            <span className="block">Try it yourself.</span>
            <span className="block text-primary">Both ways start free.</span>
          </h2>
          <div className="mt-10 flex flex-wrap items-center gap-3">
            <Link href="/signup" className={button('solid')}>Try Symplax Cloud</Link>
            <Link href="/?mode=self-hosted" className={button('outlined')}>Self-host it free</Link>
          </div>
          <p className="mt-6 max-w-xl text-sm leading-relaxed text-muted-foreground">
            Symplax Cloud has a free plan and needs no card. Symplax Self-Hosted is free on your own server, and is in beta.
          </p>
        </div>
      </ScrollStage>

      <FooterSection />
    </main>
  );
}
