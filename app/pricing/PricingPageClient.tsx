"use client";

import { useEffect, useState, type CSSProperties } from "react";
import Link from "next/link";
import { Check, Cpu, MemoryStick, HardDrive, Clock, Plus, ShieldCheck } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Navigation } from "@/components/landing/navigation";
import { FooterSection } from "@/components/landing/footer-section";
import { ScrollStage } from "@/components/landing/scroll-stage";
import { ScrollVelocity } from "@/components/landing/scroll-speed";
import { SmoothScroll } from "@/components/landing/smooth-scroll";
import { button } from "@/components/landing/buttons";
import { GUIDE_URL, NOTIFY_URL } from "@/components/landing/modes";
import { ModeProvider, useMode } from "@/components/landing/mode-context";
import { InstallCommand } from "@/components/landing/install-command";
import { FaqSection } from "@/components/landing/faq-section";
import { useCurrency } from "@/context/CurrencyContext";
import { useAuth } from "@/context/AuthContext";
import { PRICING, PLAN_FEATURES } from "@/config/pricing";
import { apiCall } from "@/lib/api";

const VerifiedBadge = ({ plan }: { plan: string }) => {
  if (plan === "FREE") return null;
  const isTeam = plan === "TEAM";
  return (
    <svg
      viewBox="0 0 24 24"
      aria-label="Verified account"
      className={`h-4 w-4 shrink-0 -mt-0.5 inline-block ${isTeam ? "fill-amber-400" : "fill-emerald-500"}`}
    >
      <g>
        <path d="M22.5 12.5c0-1.58-.88-2.95-2.18-3.66.54-1.27.43-2.76-.36-3.92-1.16-1.16-2.65-1.27-3.92-.36C15.45 3.38 14.08 2.5 12.5 2.5c-1.58 0-2.95.88-3.66 2.18-1.27-.54-2.76-.43-3.92.36-1.16 1.16-1.27 2.65-.36 3.92C3.38 9.55 2.5 10.92 2.5 12.5c0 1.58.88 2.95 2.18 3.66-.54 1.27-.43 2.76.36 3.92 1.16 1.16 2.65 1.27 3.92.36C9.55 21.62 10.92 22.5 12.5 22.5c1.58 0 2.95-.88 3.66-2.18 1.27.54 2.76.43 3.92-.36 1.16-1.16 1.27-2.65.36-3.92 1.3-1.07 2.18-2.44 2.18-4.02zM17.74 8.74l-6.12 6.12-3.1-3.1 1.41-1.41 1.69 1.69 4.71-4.71 1.41 1.41z"></path>
      </g>
    </svg>
  );
};

// All copy lives here so it can be edited without touching layout/logic below.
const COPY = {
  hero: {
    title: "Simple, transparent pricing",
    subtitle:
      "Bring your own server or get one from Symplax. Pay for what you need, nothing more.",
  },
  howItWorks: {
    byo: {
      title: "Bring Your Own Server",
      body: "Connect any VPS from any provider. Pay only for Symplax management. Your server, your infrastructure, your control.",
    },
    provisioned: {
      title: "Get a Server from Symplax",
      body: "We provision a server for you. Pay hourly, only for what you use. Auto-hardened, auto-monitored, ready in about 60 seconds.",
    },
  },
  management: {
    heading: "Bring Your Own Server",
    subheading: "Already have a VPS? Connect it and pay only for Symplax management.",
  },
  server: {
    heading: "Get a Server from Symplax",
    subheading: "No VPS? No problem. Pick a tier, we provision and manage everything.",
  },
  faq: [
    {
      q: "What's the difference between bringing my own server and getting one from Symplax?",
      a: "Bring Your Own Server (BYO) means you already have a VPS somewhere — Symplax just manages it, and you pay a flat monthly fee for that management (Free, Pro, or Team). Getting a server from Symplax means we provision and host the actual VPS for you, billed pay-as-you-go by the hour. They're two independent products — one is for management, the other is for the server itself.",
    },
    {
      q: "Can I switch a Symplax-provisioned server from pay-as-you-go to a monthly rate?",
      a: "Not yet. Every Symplax-provisioned server is pay-as-you-go today. A committed-monthly option is planned, and the discounted rate you see on each tier is what that will cost once it ships.",
    },
    {
      q: "What happens if my wallet runs out?",
      a: "Your server pauses automatically, it isn't deleted. Top up your wallet and it resumes right where it left off. We also email you before your balance runs critically low so this shouldn't catch you off guard.",
    },
    {
      q: "Do I need a credit card to get started?",
      a: "No. The Free plan needs nothing at all. Pay-as-you-go servers only need a wallet top-up once you're ready to provision one, and there's no recurring charge or card kept on file for it.",
    },
    {
      q: "Can I connect my own server AND get one from Symplax?",
      a: "Yes. These are independent — connect as many BYO servers as your management plan allows, and provision as many pay-as-you-go servers as you want, all from the same account.",
    },
    {
      q: "Is the Free plan really free forever?",
      a: "Yes. No trial period, no expiring credits, no forced upgrade. One VPS connection, unlimited apps, and 15 deploys a day, for as long as you use Symplax.",
    },
    {
      q: "Does buying a server from Symplax include Pro or Team features?",
      a: "No, they're independent. A Symplax-provisioned server is just the server. Dashboard features like automated backups, unlimited deploys, and team access follow your own Free, Pro, or Team plan, exactly the same as if you'd brought your own server. Upgrade either one whenever you need to, on its own.",
    },
  ],
};

// Same technique as VpsOnboardingModal.tsx's flagEmoji - plain Unicode flag,
// no icon font/SVG set, so there's no risk of colliding SVG mask ids between
// flags (confirmed there: circle-flags:de and circle-flags:fi both shipped
// the identical hardcoded mask id).
function flagEmoji(countryCode: string): string {
  return countryCode
    .toUpperCase()
    .replace(/./g, (char) => String.fromCodePoint(127397 + char.charCodeAt(0)));
}

interface PublicPaygTier {
  key: string;
  name: string;
  vcpu: number;
  memoryGb: number;
  diskGb: number;
  location: string;
  countryCode: string;
  monthly: { ngn: number; usd: number };
  hourly: { ngn: number; usd: number };
}

const TIER_TAGLINE: Record<string, string> = {
  spark: "For side projects and small apps",
  boost: "For production workloads",
  surge: "For heavier traffic and bigger builds",
};

const sectionHeading = { fontSize: "clamp(2rem, 3.6vw, 3.25rem)", fontWeight: 500, letterSpacing: "-0.045em", lineHeight: 1 } as const;

/** Self-Hosted costs nothing; this says what that does and does not include. */
function SelfHostedPricing({ setMode }: { setMode: (mode: "cloud") => void }) {
  const outlined = button("outlined");
  return (
    <>
      <ScrollStage className="mx-auto mb-28 max-w-7xl px-6 lg:px-12">
        <h2 style={sectionHeading} className="parallax-heading font-display text-foreground">
          <span className="block">Free.</span>
          <span className="block text-primary">On your own server.</span>
        </h2>
        <p className="mt-6 max-w-xl text-lg leading-relaxed text-muted-foreground">
          There are no plans, wallet or billing. Everyone on an install has every feature, no Symplax account is needed, and the code is open source.
        </p>

        <div className="fx-page mt-10 grid gap-px overflow-hidden rounded-xl border border-border bg-border md:grid-cols-3">
          {[
            { label: "Price", big: "Free", text: "No trial, no card, no seats to count." },
            { label: "Limits", big: "None", text: "Every feature from the first account, for your whole team." },
            { label: "You pay for", big: "Your server", text: "To whoever you rent it from. Ubuntu 22.04 or newer, or Debian 12 or newer, with 2 GB of memory and 15 GB of disk." },
          ].map((cell) => (
            <div key={cell.label} className="bg-card p-8">
              <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted-foreground">{cell.label}</p>
              <p style={{ letterSpacing: "-0.04em" }} className="mt-4 font-display text-4xl font-medium text-foreground">{cell.big}</p>
              <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{cell.text}</p>
            </div>
          ))}
        </div>

        {/* Its own stage, so the row rises by where it is on the window, not by where the whole section is. */}
        <ScrollStage className="mt-10">
        <div className="fx-rise space-y-4">
          {/* The installer on the left and the guide on the right of one line, the button as tall as the bar. */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-stretch sm:justify-between sm:gap-6">
            <div className="min-w-0 sm:w-full sm:max-w-2xl">
              <InstallCommand />
            </div>
            <a href={GUIDE_URL} className={`${outlined} shrink-0 sm:!h-auto`}>Read the guide</a>
          </div>
          <p className="text-sm text-muted-foreground">
            Prefer us to run it?{" "}
            <button type="button" onClick={() => setMode("cloud")} className="text-foreground underline-offset-4 hover:underline">
              See Symplax Cloud pricing
            </button>
          </p>
        </div>
        </ScrollStage>
      </ScrollStage>

      <FaqSection />
    </>
  );
}

/** Apps is not built, so there is nothing to price. */
function AppsPricing({ setMode }: { setMode: (mode: "cloud") => void }) {
  return (
    <ScrollStage className="mx-auto mb-28 max-w-7xl px-6 lg:px-12">
      <h2 style={sectionHeading} className="parallax-heading font-display text-foreground">
        <span className="block">No price yet.</span>
        <span className="block text-primary">Apps is not built.</span>
      </h2>
      <p className="mt-6 max-w-xl text-lg leading-relaxed text-muted-foreground">
        Symplax Apps is still to come, so there is no price to show. Tell us and we will let you know when it is ready.
      </p>
      <div className="mt-10 flex flex-wrap items-center gap-3">
        <a href={NOTIFY_URL} className={button("solid")}>Get notified</a>
        <button type="button" onClick={() => setMode("cloud")} className={button("outlined")}>
          See Symplax Cloud pricing
        </button>
      </div>
    </ScrollStage>
  );
}

/**
 * The pricing page follows the way in the visitor chose: Cloud has plans, Self-Hosted is free (and says what that
 * means), and Apps is not built, so it has no price to show.
 */
export function PricingPageClient() {
  return (
    <ModeProvider>
      <PricingPage />
    </ModeProvider>
  );
}

function PricingPage() {
  const { mode, setMode } = useMode();
  const { currency, symbol, isNGN } = useCurrency();
  const { isAuthenticated } = useAuth();
  const [paygTiers, setPaygTiers] = useState<PublicPaygTier[] | null>(null);
  const [isAnnual, setIsAnnual] = useState(false); // Default to monthly regardless of currency

  // NGN only supports monthly billing
  const showAnnualToggle = !isNGN;
  const effectiveIsAnnual = isNGN ? false : isAnnual;

  useEffect(() => {
    apiCall<{ paygTiers: PublicPaygTier[] }>("/vps/public-tiers")
      .then((res) => setPaygTiers(res.paygTiers))
      .catch(() => setPaygTiers([]));
  }, []);

  const managementPlans = [
    {
      id: "FREE",
      name: "Free",
      description: PRICING[currency].free.description,
      price: { monthly: PRICING[currency].free.monthly, annual: PRICING[currency].free.monthly, annualMonthly: PRICING[currency].free.monthly },
      features: PLAN_FEATURES.FREE,
      cta: "Start for free",
      popular: false,
    },
    {
      id: "PRO",
      name: "Pro",
      description: PRICING[currency].pro.description,
      price: { monthly: PRICING[currency].pro.monthly, annual: PRICING[currency].pro.annual, annualMonthly: PRICING[currency].pro.annualMonthly },
      features: PLAN_FEATURES.PRO,
      cta: isAuthenticated ? "Upgrade to Pro" : "Start with Pro",
      popular: true,
    },
    {
      id: "TEAM",
      name: "Team",
      description: PRICING[currency].team.description,
      price: { monthly: PRICING[currency].team.monthly, annual: PRICING[currency].team.annual, annualMonthly: PRICING[currency].team.annualMonthly },
      features: PLAN_FEATURES.TEAM,
      cta: isAuthenticated ? "Upgrade to Team" : "Start with Team",
      popular: false,
    },
  ];

  const managementHref = isAuthenticated ? "/dashboard/settings" : "/signup";

  const solid = button("solid");
  const outlined = button("outlined");
  const panel = "grid gap-px overflow-hidden rounded-xl border border-border bg-border";
  const tierCount = paygTiers?.length ?? 0;
  const tierCols = tierCount === 4 ? "md:grid-cols-2 lg:grid-cols-4" : tierCount === 2 ? "md:grid-cols-2" : "md:grid-cols-3";
  const emptyCells = tierCols === "md:grid-cols-3" && tierCount % 3 ? 3 - (tierCount % 3) : 0;
  const heading = { fontSize: "clamp(2rem, 3.6vw, 3.25rem)", fontWeight: 500, letterSpacing: "-0.045em", lineHeight: 1 } as const;

  return (
    <div className="min-h-screen bg-background">
      <SmoothScroll />
      <ScrollVelocity />
      <Navigation />

      <main className="overflow-x-clip pb-24 pt-32 lg:pt-40">
        {mode === "self-hosted" && <SelfHostedPricing setMode={(m) => setMode(m, "pricing")} />}
        {mode === "apps" && <AppsPricing setMode={(m) => setMode(m, "pricing")} />}

        {mode === "cloud" && (
          <>
        {/* Management plans (bring your own server) */}
        <ScrollStage className="mx-auto mb-28 max-w-7xl px-6 lg:px-12">
          <h2 style={heading} className="parallax-heading font-display text-foreground">
            <span className="block">Bring your</span>
            <span className="block text-primary">own server.</span>
          </h2>
          <p className="mt-6 max-w-xl text-lg leading-relaxed text-muted-foreground">{COPY.management.subheading}</p>

          {showAnnualToggle && (
            <div className="mt-10 inline-flex items-center gap-1 rounded-lg border border-border p-1">
              <button
                type="button"
                onClick={() => setIsAnnual(false)}
                className={`rounded-md px-4 py-2 text-sm transition-colors ${
                  !effectiveIsAnnual ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground"
                }`}
              >
                Monthly
              </button>
              <button
                type="button"
                onClick={() => setIsAnnual(true)}
                className={`flex items-center gap-2 rounded-md px-4 py-2 text-sm transition-colors ${
                  effectiveIsAnnual ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground"
                }`}
              >
                Annual
                <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-primary">Save up to 20%</span>
              </button>
            </div>
          )}

          <div className={`fx-page mt-10 md:grid-cols-3 ${panel}`}>
            {managementPlans.map((plan) => {
              const hasAnnual = plan.price.annual !== null && plan.price.annualMonthly !== null;
              const displayPrice = effectiveIsAnnual && hasAnnual ? plan.price.annualMonthly! : plan.price.monthly;
              const savingsPct = hasAnnual && plan.price.monthly > 0
                ? Math.round((1 - plan.price.annualMonthly! / plan.price.monthly) * 100)
                : 0;

              return (
                <div
                  key={plan.id}
                  className={`flex flex-col p-8 ${
                    plan.popular ? "bg-foreground/[0.04]" : "bg-card"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <h3 className="text-xl font-medium tracking-[-0.02em] text-foreground">{plan.name}</h3>
                    {plan.popular && (
                      <span className="rounded border border-primary/40 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.14em] text-primary">
                        Most popular
                      </span>
                    )}
                  </div>
                  <p className="mt-2 min-h-[2.75rem] text-sm leading-relaxed text-muted-foreground">{plan.description}</p>

                  <div className="mb-6 mt-6 border-b border-border pb-6">
                    <div className="flex flex-wrap items-baseline gap-2">
                      <span style={{ letterSpacing: "-0.04em" }} className="font-display text-5xl font-medium text-foreground">
                        {symbol}
                        {displayPrice.toLocaleString(undefined, { maximumFractionDigits: 2 })}
                      </span>
                      <span className="flex items-center gap-1 text-sm text-muted-foreground">
                        /mo
                        {plan.id !== "FREE" && (
                          <Popover>
                            <PopoverTrigger asChild>
                              <button type="button" aria-label="What is this badge?" className="inline-flex items-center justify-center">
                                <VerifiedBadge plan={plan.id} />
                              </button>
                            </PopoverTrigger>
                            <PopoverContent side="top" className="w-auto max-w-[220px] p-2.5 text-xs">
                              {plan.id === "TEAM"
                                ? "Team accounts get this gold badge next to their name in the dashboard."
                                : "Pro accounts get this badge next to their name in the dashboard."}
                            </PopoverContent>
                          </Popover>
                        )}
                      </span>
                      {effectiveIsAnnual && savingsPct > 0 && (
                        <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-primary">Save {savingsPct}%</span>
                      )}
                    </div>
                    {effectiveIsAnnual && hasAnnual && plan.price.annual! > 0 && (
                      <p className="mt-3 font-mono text-[11px] uppercase tracking-[0.1em] text-muted-foreground">
                        Billed {symbol}
                        {plan.price.annual?.toLocaleString()} yearly
                      </p>
                    )}
                  </div>

                  <ul className="mb-8 flex-1 space-y-3">
                    {plan.features.map((f) => (
                      <li key={f} className="flex items-start gap-3 text-sm text-muted-foreground">
                        <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                        {f}
                      </li>
                    ))}
                  </ul>

                  <Link href={managementHref} className={`${plan.popular ? solid : outlined} w-full`}>
                    {plan.cta}
                  </Link>
                </div>
              );
            })}
          </div>
        </ScrollStage>

        {/* Server plans (a server from Symplax) */}
        <ScrollStage className="mx-auto mb-28 max-w-7xl px-6 lg:px-12">
          <h2 style={heading} className="parallax-heading font-display text-foreground">
            <span className="block">Or get a server</span>
            <span className="block text-primary">from us.</span>
          </h2>
          <p className="mt-6 max-w-xl text-lg leading-relaxed text-muted-foreground">{COPY.server.subheading}</p>

          {/* Four tiers sit in a row of four (two by two on a tablet); any other count goes three across, and the cells
              left over in the last row are filled so the grid's line colour never shows through as a grey block. */}
          <div className={`fx-lid mt-10 ${tierCols} ${panel}`}>
            {(paygTiers ?? []).map((tier) => {
              const hourly = isNGN ? tier.hourly.ngn : tier.hourly.usd;
              const monthly = isNGN ? tier.monthly.ngn : tier.monthly.usd;
              const hourlyDisplay = isNGN ? hourly.toFixed(2) : hourly.toFixed(4);
              return (
                <div key={tier.key} className="flex flex-col bg-card p-8">
                  <h3 className="text-xl font-medium tracking-[-0.02em] text-foreground">{tier.name}</h3>
                  <p className="mt-2 text-sm text-muted-foreground">{TIER_TAGLINE[tier.key] ?? "Pay-as-you-go compute"}</p>

                  <div className="mb-6 mt-6 border-b border-border pb-6">
                    <div className="flex items-baseline gap-1">
                      <span style={{ letterSpacing: "-0.04em" }} className={`font-display font-medium text-foreground ${tierCount === 4 ? "text-5xl lg:text-4xl" : "text-5xl"}`}>
                        {symbol}
                        {hourlyDisplay}
                      </span>
                      <span className="text-sm text-muted-foreground">/hour</span>
                    </div>
                    <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
                      About {symbol}
                      {monthly.toLocaleString()} a month if run all month. Committed monthly billing is coming.
                    </p>
                  </div>

                  <ul className="mb-8 flex-1 space-y-3 text-sm text-muted-foreground">
                    <li className="flex items-center gap-2.5">
                      <Cpu className="h-4 w-4 shrink-0 text-primary" /> {tier.vcpu} vCPU
                    </li>
                    <li className="flex items-center gap-2.5">
                      <MemoryStick className="h-4 w-4 shrink-0 text-primary" /> {tier.memoryGb} GB RAM
                    </li>
                    <li className="flex items-center gap-2.5">
                      <HardDrive className="h-4 w-4 shrink-0 text-primary" /> {tier.diskGb} GB SSD
                    </li>
                    <li className="flex items-center gap-2.5">
                      <span className="w-4 text-center text-sm leading-none">{flagEmoji(tier.countryCode)}</span> {tier.location}
                    </li>
                    <li className="flex items-center gap-2.5">
                      <Clock className="h-4 w-4 shrink-0 text-primary" /> Ready in about 60 seconds
                    </li>
                    <li className="flex items-center gap-2.5">
                      <ShieldCheck className="h-4 w-4 shrink-0 text-primary" /> Auto-hardened, no commitment
                    </li>
                  </ul>

                  <Link href="/signup" className={`${outlined} w-full`}>
                    Get started
                  </Link>
                </div>
              );
            })}
            {Array.from({ length: emptyCells }, (_, i) => (
              <div key={`empty-${i}`} className="hidden bg-card md:block" aria-hidden />
            ))}
          </div>
        </ScrollStage>

        {/* Questions */}
        <ScrollStage className="mx-auto mb-28 max-w-7xl px-6 lg:px-12">
          <div className="grid gap-12 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] lg:gap-20">
            <h2 style={heading} className="parallax-heading font-display text-foreground">
              <span className="block">Questions,</span>
              <span className="block text-primary">answered.</span>
            </h2>
            <div className="divide-y divide-border border-y border-border">
              {COPY.faq.map((item, index) => (
                <details key={item.q} className="fx-flip group" style={{ "--i": index } as CSSProperties}>
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-6 py-5 text-left text-base font-medium text-foreground transition-colors marker:content-none hover:text-foreground/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                    {item.q}
                    <Plus className="h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 group-open:rotate-45" />
                  </summary>
                  <p className="max-w-2xl pb-6 pr-10 text-sm leading-relaxed text-muted-foreground">{item.a}</p>
                </details>
              ))}
            </div>
          </div>
        </ScrollStage>

        {/* The last word */}
        <ScrollStage exit={false} className="mx-auto max-w-7xl px-6 lg:px-12">
          <div className="fx-rise rounded-xl border border-border bg-card px-6 py-14 sm:px-10 lg:px-16 lg:py-20">
            <h2
              style={{ fontSize: "clamp(2.25rem, 4.22vw, 3.8rem)", fontWeight: 500, letterSpacing: "-0.045em", lineHeight: 0.98 }}
              className="font-display text-foreground"
            >
              <span className="block">Start free today.</span>
              <span className="block text-primary">No credit card required.</span>
            </h2>
            <div className="mt-10 flex flex-wrap items-center gap-3">
              <Link href="/signup" className={solid}>
                Get started free
              </Link>
              <a href="mailto:hello@symplax.com" className={outlined}>
                Talk to us
              </a>
            </div>
            <p className="mt-6 text-sm text-muted-foreground">
              Or run it yourself:{" "}
              <button type="button" onClick={() => setMode("self-hosted", "pricing")} className="text-foreground underline-offset-4 hover:underline">
                Symplax Self-Hosted
              </button>
            </p>
          </div>
        </ScrollStage>
          </>
        )}
      </main>

      <FooterSection />
    </div>
  );}
