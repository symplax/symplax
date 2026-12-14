"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import { Icon } from "@iconify/react";
import { comparisons } from "@/data/comparisons";
import { REPO_PUBLIC, REPO_URL } from "./modes";

// "Compare" column is pulled straight from src/data/comparisons.ts - add a
// new competitor there and its footer link (and internal link, for SEO
// discovery) appears automatically, no edit needed here.
const footerLinks: Record<string, { name: string; href: string }[]> = {
  Product: [
    { name: "Features", href: "/#features" },
    { name: "Pricing", href: "/pricing" },
    { name: "Changelog", href: "/changelog" },
    { name: "Documentation", href: "/docs" },
    { name: "Self-hosting", href: "https://docs.symplax.com/selfhost/overview" },
    { name: "CLI", href: "https://docs.symplax.com/cli/overview" },
    ...(REPO_PUBLIC ? [{ name: "GitHub", href: REPO_URL }] : []),
  ],
  Compare: Object.values(comparisons).map((c) => ({
    name: `vs ${c.competitorName}`,
    href: `/compare/${c.slug}`,
  })),
  Legal: [
    { name: "Privacy Policy", href: "/privacy" },
    { name: "Terms of Service", href: "/terms" },
  ],
};

/** Whether the API answers, which is what "operational" means here. */
function SystemStatusBadge() {
  const [status, setStatus] = useState<"checking" | "operational" | "degraded">("checking");

  useEffect(() => {
    const base = process.env.NEXT_PUBLIC_API_URL?.replace(/\/api\/?$/, "");
    fetch(`${base}/health`, { cache: "no-store" })
      .then((r) => (r.ok ? setStatus("operational") : setStatus("degraded")))
      .catch(() => setStatus("degraded"));
  }, []);

  const dot =
    status === "operational"
      ? "bg-emerald-500"
      : status === "degraded"
        ? "bg-amber-500 motion-safe:animate-pulse"
        : "bg-muted-foreground motion-safe:animate-pulse";

  return (
    <a
      href="/status"
      className="inline-flex items-center gap-2 rounded-md border border-border px-3 py-1.5 font-mono text-xs text-muted-foreground transition-colors hover:border-foreground/20 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className={`h-2 w-2 shrink-0 rounded-full ${dot}`} />
      {status === "operational" ? "All systems operational" : status === "degraded" ? "Service degraded" : "Checking status…"}
    </a>
  );
}

export function FooterSection() {
  return (
    <footer className="relative border-t border-border bg-background">
      <div className="mx-auto max-w-7xl px-6 lg:px-12">
        <div className="grid grid-cols-2 gap-12 py-16 lg:grid-cols-[1.6fr_repeat(3,1fr)] lg:gap-8 lg:py-20">
          <div className="col-span-2 lg:col-span-1">
            <a href="/" className="inline-flex items-center gap-2.5">
              <span className="relative h-7 w-7">
                <Image src="/symplax-icon.png" alt="Symplax Logo" fill sizes="28px" className="object-contain" />
              </span>
              <span className="font-display text-2xl text-foreground">Symplax</span>
            </a>
            <p className="mt-5 max-w-xs text-sm leading-relaxed text-muted-foreground">
              Deploy apps to your own servers, from one dashboard.
            </p>
            <a
              href="https://x.com/symplaxhq"
              target="_blank"
              rel="noopener noreferrer"
              className="mt-6 inline-flex items-center gap-2 text-sm text-muted-foreground transition-colors hover:text-foreground"
            >
              <Icon icon="simple-icons:x" className="h-3.5 w-3.5" />
              Twitter / X
            </a>
          </div>

          {Object.entries(footerLinks).map(([title, links]) => (
            <div key={title}>
              <h3 className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted-foreground">{title}</h3>
              <ul className="mt-5 space-y-3">
                {links.map((link) => (
                  <li key={link.name}>
                    <a href={link.href} className="text-sm text-foreground/80 transition-colors hover:text-foreground">
                      {link.name}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        <div className="flex flex-col items-start justify-between gap-4 border-t border-border py-6 sm:flex-row sm:items-center">
          <p className="font-mono text-xs text-muted-foreground">&copy; 2026 Symplax</p>
          <SystemStatusBadge />
        </div>
      </div>
    </footer>
  );
}
