import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { comparisons, getComparison } from '@/data/comparisons';
import { ComparePageClient } from '@/components/compare/ComparePageClient';

const OG_IMAGE = 'https://res.cloudinary.com/dioiyb833/image/upload/f_auto,q_auto:good,w_1200,h_630,c_fill,dpr_auto/v1785447943/OG_image_fp2l3s.png';

export function generateStaticParams() {
  return Object.keys(comparisons).map((slug) => ({ slug }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const config = getComparison(slug);
  if (!config) return {};

  const url = `https://symplax.com/compare/${slug}`;

  return {
    title: config.metaTitle,
    description: config.metaDescription,
    alternates: {
      canonical: url,
    },
    openGraph: {
      type: 'website',
      url,
      siteName: 'Symplax',
      title: config.metaTitle,
      description: config.metaDescription,
      images: [
        {
          url: OG_IMAGE,
          width: 1200,
          height: 630,
          alt: config.metaTitle,
          type: 'image/png',
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      site: '@symplax',
      creator: '@symplax',
      title: config.metaTitle,
      description: config.metaDescription,
      images: [OG_IMAGE],
    },
  };
}

export default async function ComparePage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const config = getComparison(slug);
  if (!config) notFound();

  return <ComparePageClient config={config} />;
}
