"use client";

import { Navigation } from "@/components/landing/navigation";
import { FooterSection } from "@/components/landing/footer-section";
import { PageHeader } from "@/components/landing/page-header";
import { ScrollStage } from "@/components/landing/scroll-stage";
import { ScrollVelocity } from "@/components/landing/scroll-speed";
import { SmoothScroll } from "@/components/landing/smooth-scroll";
import { ModeProvider } from "@/components/landing/mode-context";

const updates = [
  {
    version: "DEC",
    date: "December 7, 2026",
    title: "Symplax is open source",
    description: "The code for self-hosted Symplax is now public under AGPL-3.0, at github.com/symplax/symplax. Self-hosting is still in beta.",
    changes: [
      { type: "Self-hosted", text: "Version 0.2.0 is the first public release. Existing installs get it from Settings, then Updates." },
    ]
  },
  {
    version: "DEC",
    date: "December 1–3, 2026",
    title: "Deploys that fail clearly",
    description: "A wrong branch now stops with a clear message, and a domain and its www address get their certificates together.",
    changes: [
      { type: "Deploys", text: "If an app's branch does not exist in its repository, the deploy now stops and names the branch and the repository's default, instead of quietly building the default branch." },
      { type: "Apps", text: "Creating an app whose first deploy cannot start now returns the new app with the reason, instead of an error that left a half-made app behind." },
      { type: "Domains", text: "A domain and its www address are issued certificates one after the other, so both get HTTPS. The Domains card counts only a certificate a browser would accept." },
      { type: "Servers", text: "A container with no network address, or a very long domain name, can no longer stop nginx from serving every other site on the server. Deleting an app no longer cleans up layers another deploy is still downloading." },
      { type: "Builds", text: "A Node version range like >=14 builds on the default Node, instead of an old image that can no longer install packages." },
      { type: "Databases", text: "Queries in the console now work on MariaDB 11." },
      { type: "Security", text: "Sign-up is now rate limited, like login and password reset." },
    ]
  },
  {
    version: "NOV",
    date: "November 18 – December 2, 2026",
    title: "Self-hosted Symplax, in beta",
    description: "Run Symplax on a server you own: one command to install, every feature unlocked, and no Symplax account needed.",
    changes: [
      { type: "Self-hosted", text: "Install with one command on a fresh Ubuntu or Debian server. The first account becomes the admin, and the server connects itself as your first server." },
      { type: "Self-hosted", text: "There are no plans, wallet or billing: everyone on an install has every feature. Sign-up closes after the first account, so people join by invitation." },
      { type: "Builds", text: "Apps are built on the server they deploy to, with a memory check and swap on small servers, so no outside build service is involved." },
      { type: "Domains", text: "An app with no domain gets a free name like blog.1-2-3-4.sslip.io with its own HTTPS certificate, marked as temporary." },
      { type: "Backups", text: "App and database backups go to any S3-compatible store you connect in Settings, then Storage, or to the server's own disk." },
      { type: "Backups", text: "Symplax can back itself up: a nightly encrypted copy, opened with a recovery key you save. The installer rebuilds Symplax on a new server from one." },
      { type: "GitHub", text: "Create the install's own GitHub App from Settings, then GitHub, to deploy private repositories." },
      { type: "Updates", text: "Update from Settings, then Updates, with one click. Symplax backs itself up first." },
      { type: "Teams", text: "On an install with no email set up, invite links are copied for you to send by hand." },
      { type: "Privacy", text: "An install sends a daily anonymous count: its version, system, and how many accounts, servers, apps and databases it has. One setting turns it off." },
      { type: "Docs", text: "A full self-hosting guide at docs.symplax.com." },
    ]
  },
  {
    version: "NOV",
    date: "November 6–16, 2026",
    title: "Background apps, database SSL, and safer server pauses",
    description: "Run bots and queue consumers, connect to PostgreSQL over SSL, and get more time and reminders before a paused server is deleted.",
    changes: [
      { type: "Apps", text: "Background apps, for bots and queue consumers with no website: no port or domain, healthy while they keep running, and the previous version stays if a new one crashes." },
      { type: "Databases", text: "PostgreSQL accepts SSL, switched on in place for new and existing databases." },
      { type: "Databases", text: "Connect a database to an app from the app's Variables tab. An address the app cannot reach is flagged, with a fix offered." },
      { type: "Builds", text: "Build logs play live at the pace they were printed, and a build stopped by a missing variable names it." },
      { type: "Builds", text: "Laravel builds start from a prebuilt PHP image, and each app keeps its own build cache." },
      { type: "Billing", text: "A paused server is kept for 7 days before it is deleted, with reminders by email and notification at 3 days and 1 day. A snapshot of its whole disk is taken first and kept for 30 days." },
      { type: "Billing", text: "A paid top-up is no longer shown as failed when its payment page cannot be found. One that is not confirmed yet says it is being confirmed." },
      { type: "Auto-deploy", text: "Each app's GitHub hook is checked every 6 hours and remade if it went missing. Two apps on one repository no longer delete each other's hook." },
      { type: "Domains", text: "The new app form shows the DNS record to add while you type a domain, and a domain behind Cloudflare's proxy is recognized." },
      { type: "Teams", text: "Invites work whatever the email's capitalization, and accepting one twice at once uses it only once." },
    ]
  },
  {
    version: "NOV",
    date: "November 2–5, 2026",
    title: "Workers, database import, and Laravel",
    description: "Run your queues beside your app, bring your data over from another host, and deploy Laravel with nothing to configure.",
    changes: [
      { type: "Workers", text: "A new Workers tab keeps queues and other always-on processes running beside your app, from the same code and variables. They restart if they stop and move to each new version on every deploy." },
      { type: "Databases", text: "Import data into a managed database from Railway, Supabase, Neon, Render or any other host. PostgreSQL, MySQL, MariaDB, MongoDB, Redis and Valkey, with row counts compared at the end." },
      { type: "Laravel", text: "First-class Laravel support: the right PHP version from composer.json, Vite assets built, Postgres, MySQL and Redis drivers included, and a linked database used automatically." },
      { type: "Domains", text: "A root domain now answers on www too, or the reverse, with a 301 redirect and its own certificate. The Domains card shows the exact DNS record to create." },
      { type: "Dashboard", text: "Commands and logs are coloured for easier reading, toasts pause on hover, and the login page shows the sign-in method you last used." },
    ]
  },
  {
    version: "OCT",
    date: "Late October 2026",
    title: "Buddy, the CLI, and AI assistants",
    description: "Run Symplax from a chat, your terminal or your editor.",
    changes: [
      { type: "Buddy", text: "An AI inside your dashboard. Ask in plain words why a deploy failed or to create a database. It reads your logs, explains what broke and makes the fix, on your own Anthropic key." },
      { type: "Buddy", text: "In Ask first mode it shows what a change will do and waits for your OK." },
      { type: "CLI", text: "The Symplax CLI: npx symplax login, then symplax deploy. Follow builds, read logs, restart, roll back and create databases from a terminal or CI." },
      { type: "AI", text: "Claude Code, Cursor and Codex can use Symplax as tools, with one setup command." },
      { type: "API", text: "Scoped API keys on every plan, for scripts and CI, with only the permissions you choose." },
      { type: "Apps", text: "Roll back to any earlier version, not just the last one." },
      { type: "Docs", text: "New documentation at docs.symplax.com." },
    ]
  },
  {
    version: "OCT",
    date: "Early to mid October 2026",
    title: "Move your apps onto your own server",
    description: "Bring a project over from another platform, and know straight away if an app goes down.",
    changes: [
      { type: "Import", text: "Import apps, settings and environment variables from Railway, DigitalOcean and Vercel, and deploy them on a server you own." },
      { type: "Monitoring", text: "Uptime monitoring checks each app from the outside every minute and emails you if it goes down." },
      { type: "Servers", text: "An in-browser console for your server, right in the dashboard." },
      { type: "Deploys", text: "Browser-exposed variables now reach the build, and a failed release command is explained in plain words." },
      { type: "Domains", text: "New apps get HTTPS the moment they go live, and a custom domain keeps your free symplax.app address working." },
      { type: "Databases", text: "PostgreSQL 18 and MySQL 9 are available." },
    ]
  },
  {
    version: "SEP",
    date: "September 2026",
    title: "Three new ways to get something running",
    description: "Deploy an image, import a compose file, or bring what is already on your server.",
    changes: [
      { type: "Deploys", text: "Deploy any Docker image from Docker Hub, GHCR or your own registry. No repository, no Dockerfile, no build." },
      { type: "Deploys", text: "Import a docker-compose file: Symplax provisions each database, rewrites the connection details and deploys your app." },
      { type: "Servers", text: "One Discovery tab shows the Docker containers, PM2 processes and system services already on your server, and adds them with one click." },
      { type: "Deploys", text: "A failed deploy now says why it failed and shows what the app printed." },
      { type: "UI", text: "The dashboard works properly on a phone." },
      { type: "VPS", text: "Two more server sizes to choose from." },
    ]
  },
  {
    version: "AUG",
    date: "Late August 2026",
    title: "One-click apps",
    description: "Install ready-made apps on your own server, with databases and email wired up for you.",
    changes: [
      { type: "Marketplace", text: "One-click apps, including Ghost, Metabase, Meilisearch and Vaultwarden, with update detection and each app's own API keys." },
      { type: "Email", text: "Save your SMTP details once with provider presets and a test send, and apps receive them automatically." },
      { type: "Databases", text: "Every database view now goes through your server's agent, so none of them needs a public port." },
    ]
  },
  {
    version: "AUG",
    date: "August 14–16, 2026",
    title: "Safer database access and GitHub permissions",
    description: "Managed databases are private by default now, and connecting GitHub no longer means handing over your whole account.",
    changes: [
      { type: "Security", text: "Managed database ports now bind to loopback by default, closing a gap where they were silently reachable from the internet." },
      { type: "Databases", text: "Optional public access toggle with a configurable auto expiry, including never." },
      { type: "Databases", text: "Restrict public access to an allowlist of specific IPs." },
      { type: "GitHub", text: "Connect through a GitHub App instead of broad OAuth, so you choose exactly which repositories Symplax can access." },
      { type: "GitHub", text: "Support for multiple GitHub App installations per account, personal and organizations." },
    ]
  },
  {
    version: "AUG",
    date: "August 5–11, 2026",
    title: "Buy a VPS directly through Symplax",
    description: "No more bringing your own server if you don't have one. Provision a VPS right from the dashboard, billed hourly or monthly.",
    changes: [
      { type: "VPS", text: "Provision a new VPS directly through Symplax, ready in minutes." },
      { type: "Billing", text: "Pay as you go with wallet based hourly billing, or pick a fixed monthly plan." },
      { type: "Reliability", text: "Automatic provisioning retries and recovery if a server setup step fails." },
      { type: "Admin", text: "Fleet visibility and per user wallet history for every provisioned server." },
      { type: "Pricing", text: "Added a dedicated pricing page." },
    ]
  },
  {
    version: "JUL",
    date: "July 9, 2026",
    title: "Symplax is live",
    description: "Symplax is officially public. Connect a server, deploy from GitHub, and manage everything from one dashboard, for free.",
    changes: [
      { type: "Launch", text: "Public launch: live payments, real infrastructure, no more waitlist." },
      { type: "Teams", text: "Hardened team roles, permissions, and billing enforcement across every workspace." },
      { type: "Databases", text: "Added ClickHouse support with full table management and native backup/restore." },
      { type: "Deploys", text: "Smarter build failure diagnostics: clear, specific explanations instead of raw log dumps." },
    ]
  },
  {
    version: "JUN",
    date: "Late June 2026",
    title: "Billing, security, and reliability",
    description: "Plan enforcement, account security, and the infrastructure to keep an eye on everything under the hood.",
    changes: [
      { type: "Billing", text: "Plan limits enforced consistently across every tier, with grace-period handling for expired subscriptions." },
      { type: "Security", text: "Email verification, security headers, and rate limiting on every auth route." },
      { type: "Admin", text: "Live AWS cost tracking and a real-time system health dashboard." },
      { type: "Agents", text: "Centralized agent management across every connected server." },
    ]
  },
  {
    version: "JUN",
    date: "Mid-June 2026",
    title: "Scheduled jobs, backups, and Buddy",
    description: "A friendlier dashboard, backed by a rebuilt scheduling and backup system.",
    changes: [
      { type: "Cron", text: "Rebuilt scheduled jobs with a visual frequency picker and real VPS crontab execution." },
      { type: "Backups", text: "Redesigned backup management across servers, apps, and databases." },
      { type: "Databases", text: "Added MySQL and MongoDB management support." },
      { type: "UI", text: "Introduced Buddy, the in-dashboard assistant, across empty states and the AI chat widget." },
    ]
  },
  {
    version: "MAY",
    date: "Late May – Early June 2026",
    title: "Core platform foundations",
    description: "The infrastructure everything else was built on.",
    changes: [
      { type: "Databases", text: "Launched database provisioning for PostgreSQL and Redis." },
      { type: "Builds", text: "Isolated, sandboxed builds running on AWS Fargate." },
      { type: "Security", text: "AES-256-GCM encryption for deployment environment variables, and per-server authenticated agents." },
      { type: "Deploys", text: "Real-time deployment notifications and status tracking." },
    ]
  },
];

function groupByType(changes: { type: string; text: string }[]) {
  const groups: { type: string; items: string[] }[] = [];
  for (const change of changes) {
    const existing = groups.find((g) => g.type === change.type);
    if (existing) existing.items.push(change.text);
    else groups.push({ type: change.type, items: [change.text] });
  }
  return groups;
}

export default function ChangelogPage() {
  return (
    <ModeProvider>
      <ChangelogContent />
    </ModeProvider>
  );
}

function ChangelogContent() {
  return (
    <main className="relative min-h-screen overflow-x-clip bg-background font-sans text-foreground">
      <SmoothScroll />
      <ScrollVelocity />
      <Navigation />

      <PageHeader lines={["What shipped.", "In plain words."]}>
        The latest updates, features and fixes to Symplax.
      </PageHeader>

      <section className="pb-24">
        <div className="mx-auto max-w-7xl space-y-6 px-6 lg:px-12">
          {updates.map((update) => (
            <ScrollStage key={update.date}>
              <div className="fx-rise grid gap-3 md:grid-cols-[11rem_minmax(0,1fr)] md:gap-10">
                <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted-foreground md:pt-9">{update.date}</p>

                <article className="rounded-xl border border-border bg-card p-6 lg:p-8">
                  <h2 style={{ letterSpacing: "-0.03em" }} className="font-display text-2xl font-medium text-foreground lg:text-3xl">
                    {update.title}
                  </h2>
                  <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted-foreground">{update.description}</p>

                  <div className="mt-6 space-y-6 border-t border-border pt-6">
                    {groupByType(update.changes).map((group) => (
                      <div key={group.type}>
                        <h3 className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted-foreground">{group.type}</h3>
                        <ul className="mt-3 space-y-2">
                          {group.items.map((text, i) => (
                            <li key={i} className="flex items-start gap-3 text-sm leading-relaxed text-foreground/80">
                              <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-muted-foreground/60" />
                              {text}
                            </li>
                          ))}
                        </ul>
                      </div>
                    ))}
                  </div>
                </article>
              </div>
            </ScrollStage>
          ))}
        </div>
      </section>

      <FooterSection />
    </main>
  );
}
