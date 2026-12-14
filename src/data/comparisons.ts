// Config-driven data for /compare/[slug] pages. Add a new competitor by
// adding an entry here - the route itself never needs to change.
//
// `competitor` values use `null` for anything not yet personally verified -
// render these as a neutral "not verified yet" marker, never guess a
// checkmark or an X. Only flip to true/false once confirmed against the
// competitor's own docs/product.

export interface ComparisonRow {
  feature: string;
  symplax: boolean;
  competitor: boolean | null;
  /** Starts a new labelled group in the table, at this row. */
  group?: string;
}

export interface ComparisonFeatureSection {
  /** A short word above the headline, naming the part of the product. */
  label: string;
  headline: string;
  description: string;
  imageAlt: string;
  /** Path under /public once the real screenshot is dropped in. */
  imagePlaceholder: string;
}

export interface ComparisonConfig {
  slug: string;
  competitorName: string;
  metaTitle: string;
  metaDescription: string;
  hero: {
    headline: string;
    subhead: string;
    /** Finishes "Choose Symplax if", so it starts with "you". */
    symplaxCardBody: string;
    /** Finishes "Choose <competitor> if", so it starts with "you". */
    competitorCardBody: string;
  };
  comparisonRows: ComparisonRow[];
  featureSections: ComparisonFeatureSection[];
}

export const comparisons: Record<string, ComparisonConfig> = {
  coolify: {
    slug: 'coolify',
    competitorName: 'Coolify',
    metaTitle: 'Symplax vs Coolify: VPS Management Compared',
    metaDescription:
      'An honest comparison of Symplax and Coolify for running apps on your own server: deploys, databases, AI help, hosting and pricing.',
    hero: {
      headline: 'Symplax vs. Coolify',
      subhead:
        'Both put a dashboard on a server you own. Coolify is open source and free to self-host. Symplax is a hosted dashboard, with a free, open-source self-hosted edition that is still in beta.',
      symplaxCardBody:
        'you want a hosted dashboard with nothing to install, one-click databases, Buddy to explain a failed deploy, and prices in naira. Or run Symplax Self-Hosted on your own server, free.',
      competitorCardBody:
        'you want a mature open-source platform with a large community, that you run yourself for free, or as Coolify Cloud from $5 a month.',
    },
    comparisonRows: [
      { feature: 'Deploy from GitHub with a push', symplax: true, competitor: true, group: 'What both do' },
      { feature: 'Detects your stack: Node, Python, Go, Rust, PHP, Ruby, Java, static', symplax: true, competitor: true },
      { feature: 'Managed databases: Postgres, MySQL, MariaDB, MongoDB, Redis and more', symplax: true, competitor: true },
      { feature: 'One-click rollback', symplax: true, competitor: true },
      { feature: 'Custom domains with automatic SSL', symplax: true, competitor: true },
      { feature: 'Teams', symplax: true, competitor: true },
      { feature: 'Activity log of who did what', symplax: true, competitor: true },
      { feature: 'Free to run on your own server (Symplax is in beta)', symplax: true, competitor: true },
      { feature: 'Hosted dashboard, nothing to install', symplax: true, competitor: true },
      { feature: 'Browse, edit and query your databases in the browser', symplax: true, competitor: false, group: 'Where Symplax goes further' },
      { feature: 'Import your apps and variables from Railway, Vercel or DigitalOcean', symplax: true, competitor: false },
      { feature: 'Copy a database in from another host', symplax: true, competitor: false },
      { feature: 'Alerts when your app\'s public address goes down', symplax: true, competitor: false },
      { feature: 'Get a server from the dashboard with no provider account', symplax: true, competitor: false },
      { feature: 'Built-in AI that explains a failed deploy', symplax: true, competitor: false },
      { feature: 'Prices in naira (NGN)', symplax: true, competitor: null },
    ],
    featureSections: [
      {
        label: 'Deploys',
        headline: 'Deploy without touching a terminal',
        description:
          'Push to GitHub. Symplax builds your code, ships it to your server, checks that it is healthy, then switches traffic over. Real logs, not a spinner.',
        imageAlt: 'Symplax deploy logs screenshot',
        imagePlaceholder: '/compare/coolify-deploy-logs-v2.png',
      },
      {
        label: 'Databases',
        headline: 'A database viewer that lives in your dashboard',
        description:
          'Browse tables, edit records and run queries from the browser. No pgAdmin, no SSH tunnel.',
        imageAlt: 'Symplax database viewer screenshot',
        imagePlaceholder: '/compare/coolify-database-viewer-v2.png',
      },
      {
        label: 'Buddy',
        headline: 'When something breaks, ask Buddy',
        description:
          'A failed deploy is not a wall of logs to decode yourself. Buddy reads them and tells you what broke and how to fix it, right in the dashboard. On the Pro and Team plans.',
        imageAlt: 'Symplax AI assistant explaining a failed deployment',
        imagePlaceholder: '/compare/coolify-ai-assistant-v2.png',
      },
    ],
  },
  railway: {
    slug: 'railway',
    competitorName: 'Railway',
    metaTitle: 'Symplax vs Railway: VPS Management Compared',
    metaDescription:
      'An honest comparison of Symplax and Railway: your own server or a fully managed cloud, and what that means for control, databases and pricing.',
    hero: {
      headline: 'Symplax vs. Railway',
      subhead:
        'Railway runs your app on its own cloud. Symplax runs it on a server you own. Both take you from a push to a live URL without you babysitting infrastructure.',
      symplaxCardBody:
        'you want your app on a server you own and can log in to, from any VPS provider or from us, with prices in naira.',
      competitorCardBody:
        'you want a fully managed cloud with no servers to think about. Its Pro plan has a $20 a month minimum, billed by usage.',
    },
    comparisonRows: [
      { feature: 'Deploy from GitHub with a push', symplax: true, competitor: true, group: 'What both do' },
      { feature: 'Detects your stack: Node, Python, Go, Rust, PHP, Ruby, Java, static', symplax: true, competitor: true },
      { feature: 'Managed databases: Postgres, MySQL, MariaDB, MongoDB, Redis and more', symplax: true, competitor: true },
      { feature: 'One-click rollback', symplax: true, competitor: true },
      { feature: 'Custom domains with automatic SSL', symplax: true, competitor: true },
      { feature: 'Teams', symplax: true, competitor: true },
      { feature: 'Activity log of who did what', symplax: true, competitor: true },
      { feature: 'Built-in AI assistant', symplax: true, competitor: true },
      { feature: 'You own the server your app runs on', symplax: true, competitor: false, group: 'Where Symplax goes further' },
      { feature: 'Full SSH and root access to that server', symplax: true, competitor: false },
      { feature: 'Any VPS provider, or your own machine', symplax: true, competitor: false },
      { feature: 'Prices in naira (NGN)', symplax: true, competitor: null },
    ],
    featureSections: [
      {
        label: 'Deploys',
        headline: 'Deploy without touching a terminal',
        description:
          'Push to GitHub. Symplax builds your code, ships it to your server, checks that it is healthy, then switches traffic over. Real logs, not a spinner.',
        imageAlt: 'Symplax deploy logs screenshot',
        imagePlaceholder: '/compare/coolify-deploy-logs-v2.png',
      },
      {
        label: 'Databases',
        headline: 'A database viewer that lives in your dashboard',
        description:
          'Browse tables, edit records and run queries from the browser. No pgAdmin, no SSH tunnel.',
        imageAlt: 'Symplax database viewer screenshot',
        imagePlaceholder: '/compare/coolify-database-viewer-v2.png',
      },
      {
        label: 'Buddy',
        headline: 'When something breaks, ask Buddy',
        description:
          'A failed deploy is not a wall of logs to decode yourself. Buddy reads them and tells you what broke and how to fix it, right in the dashboard. On the Pro and Team plans.',
        imageAlt: 'Symplax AI assistant explaining a failed deployment',
        imagePlaceholder: '/compare/coolify-ai-assistant-v2.png',
      },
    ],
  },
  dokploy: {
    slug: 'dokploy',
    competitorName: 'Dokploy',
    metaTitle: 'Symplax vs Dokploy: VPS Management Compared',
    metaDescription:
      'An honest comparison of Symplax and Dokploy for running apps on your own server: deploys, databases, AI help, hosting and pricing.',
    hero: {
      headline: 'Symplax vs. Dokploy',
      subhead:
        'Both put a dashboard on servers you own. Dokploy is open source and free to self-host, with a paid Dokploy Cloud. Symplax is a hosted dashboard, with a free, open-source self-hosted edition that is still in beta.',
      symplaxCardBody:
        'you want a hosted dashboard with nothing to install, an activity log without an enterprise plan, Buddy to explain a failed deploy with no AI key of your own, and prices in naira.',
      competitorCardBody:
        'you want a free, open-source platform that you run yourself, or Dokploy Cloud to have the dashboard hosted for you. Your apps deploy to your own servers either way.',
    },
    comparisonRows: [
      { feature: 'Deploy from GitHub with a push', symplax: true, competitor: true, group: 'What both do' },
      { feature: 'Detects your stack: Node, Python, Go, Rust, PHP, Ruby, Java, static', symplax: true, competitor: true },
      { feature: 'Managed databases: Postgres, MySQL, MariaDB, MongoDB, Redis and more', symplax: true, competitor: true },
      { feature: 'One-click rollback', symplax: true, competitor: true },
      { feature: 'Custom domains with automatic SSL', symplax: true, competitor: true },
      { feature: 'Teams', symplax: true, competitor: true },
      { feature: 'Free to run on your own server (Symplax is in beta)', symplax: true, competitor: true },
      { feature: 'Hosted dashboard, nothing to install', symplax: true, competitor: true },
      { feature: 'Browse, edit and query your databases in the browser', symplax: true, competitor: false, group: 'Where Symplax goes further' },
      { feature: 'Import your apps and variables from Railway, Vercel or DigitalOcean', symplax: true, competitor: false },
      { feature: 'Copy a database in from another host', symplax: true, competitor: false },
      { feature: 'Alerts when your app\'s public address goes down', symplax: true, competitor: false },
      { feature: 'Activity log without an enterprise plan', symplax: true, competitor: false },
      { feature: 'AI that explains a failed deploy, with no AI key of your own', symplax: true, competitor: false },
      { feature: 'Prices in naira (NGN)', symplax: true, competitor: false },
    ],
    featureSections: [
      {
        label: 'Deploys',
        headline: 'Deploy without touching a terminal',
        description:
          'Push to GitHub. Symplax builds your code, ships it to your server, checks that it is healthy, then switches traffic over. Real logs, not a spinner.',
        imageAlt: 'Symplax deploy logs screenshot',
        imagePlaceholder: '/compare/coolify-deploy-logs-v2.png',
      },
      {
        label: 'Databases',
        headline: 'A database viewer that lives in your dashboard',
        description:
          'Browse tables, edit records and run queries from the browser. No pgAdmin, no SSH tunnel.',
        imageAlt: 'Symplax database viewer screenshot',
        imagePlaceholder: '/compare/coolify-database-viewer-v2.png',
      },
      {
        label: 'Buddy',
        headline: 'When something breaks, ask Buddy',
        description:
          'A failed deploy is not a wall of logs to decode yourself. Buddy reads them and tells you what broke and how to fix it, right in the dashboard. On the Pro and Team plans.',
        imageAlt: 'Symplax AI assistant explaining a failed deployment',
        imagePlaceholder: '/compare/coolify-ai-assistant-v2.png',
      },
    ],
  },
};

export function getComparison(slug: string): ComparisonConfig | undefined {
  return comparisons[slug];
}
