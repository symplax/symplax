import type { MetadataRoute } from 'next';
import { comparisons } from '@/data/comparisons';

// Static pages kept in sync manually. Comparison pages are pulled straight
// from src/data/comparisons.ts - add a new competitor there and it shows up
// here automatically, no edits needed in this file.
interface StaticPage {
  path: string;
  lastModified: string;
  changeFrequency: MetadataRoute.Sitemap[number]['changeFrequency'];
  priority: number;
}

const STATIC_PAGES: StaticPage[] = [
  { path: '/', lastModified: '2026-07-18', changeFrequency: 'weekly', priority: 1.0 },
  { path: '/signup', lastModified: '2026-07-18', changeFrequency: 'monthly', priority: 0.8 },
  { path: '/changelog', lastModified: '2026-07-18', changeFrequency: 'weekly', priority: 0.6 },
  { path: '/help', lastModified: '2026-07-18', changeFrequency: 'monthly', priority: 0.6 },
  { path: '/status', lastModified: '2026-07-18', changeFrequency: 'daily', priority: 0.4 },
  { path: '/privacy', lastModified: '2026-07-18', changeFrequency: 'yearly', priority: 0.3 },
  { path: '/terms', lastModified: '2026-07-18', changeFrequency: 'yearly', priority: 0.3 },
];

export default function sitemap(): MetadataRoute.Sitemap {
  const baseUrl = 'https://symplax.com';

  const staticEntries: MetadataRoute.Sitemap = STATIC_PAGES.map(({ path, ...rest }) => ({
    url: `${baseUrl}${path}`,
    ...rest,
  }));

  const comparisonEntries: MetadataRoute.Sitemap = Object.keys(comparisons).map((slug) => ({
    url: `${baseUrl}/compare/${slug}`,
    lastModified: '2026-07-22',
    changeFrequency: 'monthly',
    priority: 0.6,
  }));

  return [...staticEntries, ...comparisonEntries];
}
