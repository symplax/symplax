/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // A self-hosted install runs the dashboard as its own small Node server
  // (selfhost/Dockerfile.web). Vercel builds without it, as before.
  ...(process.env.SYMPLAX_STANDALONE === '1' ? { output: 'standalone' } : {}),
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'res.cloudinary.com',
      },
      {
        protocol: 'https',
        hostname: 'avatars.githubusercontent.com',
      },
    ],
  },
  // The docs moved to their own site (Mintlify, repo Lazy-Code-X01/symplax-docs). Every old
  // address forwards to its new page, so links already shared or indexed keep working.
  async redirects() {
    const DOCS = 'https://docs.symplax.com';
    const moved = {
      '/docs': '',
      '/docs/quick-start': '/quickstart',
      '/docs/servers/connecting': '/servers/connect',
      '/docs/servers/monitoring': '/servers/monitoring',
      '/docs/deployments/applications': '/apps/deploy-from-github',
      '/docs/databases': '/databases/overview',
      '/docs/security/ssh-keys': '/security/ssh-keys',
      '/docs/security/firewall': '/security/firewall',
      '/docs/api/authentication': '/api/keys',
      '/docs/cli': '/cli/overview',
    };
    // A self-hosted install is the dashboard only: no landing page, pricing,
    // comparisons or Symplax Cloud's legal pages, and no /admin, which is the company back-office (revenue, plans,
    // every customer). Signed out, the dashboard sends people to log in.
    const selfHosted = process.env.NEXT_PUBLIC_SYMPLAX_MODE === 'selfhosted'
      ? ['/', '/ways/:path*', '/pricing', '/compare/:path*', '/changelog', '/privacy', '/terms', '/admin', '/admin/:path*']
          .map((source) => ({ source, destination: '/dashboard', permanent: false }))
      : [];
    return [
      ...selfHosted,
      ...Object.entries(moved).map(([source, path]) => ({ source, destination: DOCS + path, permanent: true })),
      { source: '/docs/:path*', destination: DOCS, permanent: true },
      // The AI was called "Agent" before it became Buddy.
      { source: '/dashboard/agent', destination: '/dashboard/buddy', permanent: true },
    ];
  },
  async rewrites() {
    // PostHog, through this site's own address, so content blockers that list PostHog's host do not hide
    // visitors. The scripts it loads come from its assets host, the events and settings from its ingest host.
    // PostHog answers its paths with or without the trailing slash, so the redirect that drops it is harmless.
    // Not on a self-hosted install, which has no analytics and should not forward anything to anyone.
    const posthog = process.env.NEXT_PUBLIC_SYMPLAX_MODE === 'selfhosted'
      ? []
      : [
          { source: '/ingest/static/:path*', destination: 'https://eu-assets.i.posthog.com/static/:path*' },
          { source: '/ingest/array/:path*', destination: 'https://eu-assets.i.posthog.com/array/:path*' },
          { source: '/ingest/:path*', destination: 'https://eu.i.posthog.com/:path*' },
        ];
    // A link that names a way in gets that way's own preview image (app/ways). The address stays as it was.
    const ways = ['self-hosted', 'apps'].map((mode) => ({
      source: '/',
      has: [{ type: 'query', key: 'mode', value: mode }],
      destination: `/ways/${mode}`,
    }));
    const afterFiles = [
      ...posthog,
      {
        source: '/api/:path*',
        destination: 'http://localhost:3001/api/:path*',
      },
      {
        source: '/socket.io/:path*',
        destination: 'http://localhost:3001/socket.io/:path*',
      },
    ];
    // beforeFiles: "/" is a real page, so a later rewrite of it would never be reached.
    return { beforeFiles: ways, afterFiles };
  },
};

export default nextConfig;
