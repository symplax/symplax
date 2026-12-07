import type { Metadata } from "next";
import { PricingPageClient } from "./PricingPageClient";

export const metadata: Metadata = {
  title: "Pricing — VPS Management Plans",
  description:
    "Bring your own server or get one from Symplax. Pay-as-you-go from ₦20/hour, or manage any VPS from $4.50/month. No credit card required to start.",
  alternates: {
    canonical: "/pricing",
  },
};

export default function PricingPage() {
  return <PricingPageClient />;
}
