import type { Metadata } from 'next';
import Home from '../../page';

/**
 * The landing page again, for links that name a way in. next.config.js serves this at /?mode=..., so the address
 * does not change; it exists only so a shared link carries that way's own preview image and words.
 */
const WAYS = {
  'self-hosted': {
    title: 'Symplax Self-Hosted',
    description: 'Free and open source. Install it on your own server.',
  },
  apps: {
    title: 'Symplax Apps',
    description: 'No servers. Connect GitHub, deploy, buy a domain.',
  },
};

export const dynamicParams = false;

export function generateStaticParams() {
  return Object.keys(WAYS).map((mode) => ({ mode }));
}

export async function generateMetadata({ params }: { params: Promise<{ mode: string }> }): Promise<Metadata> {
  const { mode } = await params;
  const { title, description } = WAYS[mode as keyof typeof WAYS];
  const image = { url: `/og/${mode}.png`, width: 1200, height: 630, alt: title, type: 'image/png' };
  return {
    // og:url keeps the ?mode, or some sites follow it to the plain address and show Cloud's image.
    openGraph: { type: 'website', locale: 'en_US', siteName: 'Symplax', url: `/?mode=${mode}`, title, description, images: [image] },
    twitter: { card: 'summary_large_image', site: '@symplax', creator: '@symplax', title, description, images: [image.url] },
  };
}

export default Home;
