import { Navigation } from '@/components/landing/navigation';
import { SmoothScroll } from '@/components/landing/smooth-scroll';
import { ScrollVelocity } from '@/components/landing/scroll-speed';
import { HeroSection } from '@/components/landing/hero-section';
import { ModeProvider } from '@/components/landing/mode-context';
import { ModePrompt } from '@/components/landing/mode-prompt';
import { StartSection } from '@/components/landing/start-section';
import { FeaturesSection } from '@/components/landing/features-section';
import { CatalogSection } from '@/components/landing/catalog-section';
import { MigrateSection } from '@/components/landing/migrate-section';
import { SecuritySection } from '@/components/landing/security-section';
import { FaqSection } from '@/components/landing/faq-section';
import { DevelopersSection } from '@/components/landing/developers-section';
import { CtaSection } from '@/components/landing/cta-section';
import { FooterSection } from '@/components/landing/footer-section';
import AiChat from '@/components/landing/AiChat';

export default function Home() {
  return (
    <main className="noise-overlay relative min-h-screen overflow-x-clip">
      <SmoothScroll />
      <ScrollVelocity />
      <ModeProvider>
        <ModePrompt />
        <Navigation />
        <HeroSection />
        <StartSection />
        <FeaturesSection />
        <CatalogSection />
        <MigrateSection />
        <SecuritySection />
        <DevelopersSection />
        <FaqSection />
        {/* <TestimonialsSection /> */}
        <CtaSection />
      </ModeProvider>
      <FooterSection />
      <AiChat />
    </main>
  );
}
