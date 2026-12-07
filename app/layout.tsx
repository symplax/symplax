import type { Metadata } from 'next';
import Script from 'next/script';
import { GeistSans } from 'geist/font/sans';
import { GeistMono } from 'geist/font/mono';
import './globals.css';
import { NotificationProvider } from '@/components/ui/NotificationToast';
import { TooltipProvider } from '@/components/ui/tooltip';
import { QueryClientProvider } from '@/components/providers/QueryClientProvider';
import { AuthProvider } from '@/context/AuthContext';
import { SocketProvider } from '@/context/SocketContext';
import { CurrencyProvider } from '@/context/CurrencyContext';
import { VpsPurchaseModalProvider } from '@/context/VpsPurchaseModalContext';
import { ThemeProvider } from '@/components/providers/ThemeProvider';
import { AnalyticsIdentity } from '@/components/AnalyticsIdentity';

const OG_IMAGE = 'https://res.cloudinary.com/dioiyb833/image/upload/f_auto,q_auto:good,w_1200,h_630,c_fill,dpr_auto/v1785447943/OG_image_fp2l3s.png';

export const metadata: Metadata = {
  title: {
    default: 'Symplax | VPS Management Made Simple',
    template: '%s | Symplax',
  },
  description:
    'Deploy, monitor, and scale apps on your own VPS — no terminal needed. Symplax gives you 60-second deployments, automated backups, cron jobs, database management, and real-time server monitoring.',
  keywords: [
    'VPS management',
    'VPS dashboard',
    'self-hosted deployment',
    'deploy to VPS',
    'server management platform',
    'automated VPS deployment',
    'server monitoring dashboard',
    'VPS control panel',
    'deploy Node.js VPS',
    'deploy Python VPS',
    'Docker container management',
    'server hardening',
    'database management VPS',
    'cron job manager',
    'VPS backup management',
  ],
  authors: [{ name: 'Symplax', url: 'https://symplax.com' }],
  creator: 'Symplax',
  publisher: 'Symplax',
  category: 'Technology',
  metadataBase: new URL('https://symplax.com'),
  alternates: {
    canonical: '/',
  },
  // A single icon candidate, deliberately - multiple simultaneous
  // <link rel="icon"> entries (this used to declare 3: 48x48, 96x96, .ico)
  // make the browser's icon-selection algorithm ambiguous enough that a
  // runtime-injected favicon (see useStatusFavicon) doesn't reliably win
  // regardless of DOM order. Proven libraries for dynamic favicon updates
  // (e.g. Tinycon) work by guaranteeing exactly one <link rel="icon"> exists
  // in the document at any time - this mirrors that for the static case.
  // /favicon.ico at the root is still picked up automatically by browsers
  // as the legacy convention fallback even with no explicit <link> for it.
  icons: {
    icon: '/favicon-96x96.png',
    apple: '/apple-touch-icon.png',
  },
  // site.webmanifest has sat in public/ unreferenced, so nothing ever linked it
  // and "Add to Home Screen" on Android had no name and no icon to work with.
  // The two android-chrome PNGs beside it were dead weight for the same reason.
  manifest: '/site.webmanifest',
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      'max-image-preview': 'large',
      'max-snippet': -1,
    },
  },
  openGraph: {
    type: 'website',
    locale: 'en_US',
    url: 'https://symplax.com',
    siteName: 'Symplax',
    title: 'Symplax | VPS Management Made Simple',
    description:
      'Deploy, monitor, and scale apps on your own VPS — no terminal needed. 60-second deployments, real-time monitoring, automated backups, and more.',
    images: [
      {
        url: OG_IMAGE,
        width: 1200,
        height: 630,
        alt: 'Symplax — VPS Management Platform',
        type: 'image/png',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    site: '@symplax',
    creator: '@symplax',
    title: 'Symplax | VPS Management Made Simple',
    description:
      'Deploy, monitor, and scale apps on your own VPS — no terminal needed. 60-second deployments for developers.',
    images: [OG_IMAGE],
  },
  other: {
    'ory-verify': 'orynth-c4fadcc6250640f1b876c245cb7e0f1d',
  },
};

const GA_MEASUREMENT_ID = process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={`${GeistSans.className} ${GeistSans.variable} ${GeistMono.variable}`}>
        {GA_MEASUREMENT_ID && process.env.NODE_ENV === 'production' && (
          <>
            <Script
              src={`https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`}
              strategy="afterInteractive"
            />
            <Script id="ga4-init" strategy="afterInteractive">
              {`
                window.dataLayer = window.dataLayer || [];
                function gtag(){dataLayer.push(arguments);}
                gtag('js', new Date());
                // Links carry one-time tokens (/login?token=), which must not reach Google.
                var clean = function (href) {
                  try {
                    var u = new URL(href);
                    Array.from(u.searchParams.keys()).forEach(function (k) { if (k.indexOf('utm_') !== 0) u.searchParams.delete(k); });
                    return u.toString();
                  } catch (e) { return ''; }
                };
                gtag('config', '${GA_MEASUREMENT_ID}', { page_location: clean(location.href), page_referrer: clean(document.referrer) });
              `}
            </Script>
          </>
        )}
        <ThemeProvider
          attribute="class"
          defaultTheme="dark"
          enableSystem
          disableTransitionOnChange
        >
          <QueryClientProvider>
            <TooltipProvider>
              <SocketProvider>
                <AuthProvider>
                  <CurrencyProvider>
                    <VpsPurchaseModalProvider>
                      <AnalyticsIdentity /><NotificationProvider>{children}</NotificationProvider>
                    </VpsPurchaseModalProvider>
                  </CurrencyProvider>
                </AuthProvider>
              </SocketProvider>
            </TooltipProvider>
          </QueryClientProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
