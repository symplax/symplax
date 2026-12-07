'use client';

import { createContext, useContext, useState, ReactNode } from 'react';

// Lets any dashboard page trigger the VPS purchase modal (rendered once, in
// the dashboard layout) independent of the one-time onboarding gate.
// hasSeenOnboarding is set true the moment the "do you have a VPS" question
// is first answered - win or lose - so without this, a purchase interrupted
// partway through (e.g. insufficient PAYG wallet balance) has no way back
// into the flow at all. This context is the shared trigger between the
// layout (which owns the actual modal) and any page that needs to open it
// (a "Buy a VPS" button, a post-top-up redirect handler, etc).
type BillingMode = 'monthly' | 'payg';

interface VpsPurchaseModalContextType {
  isOpen: boolean;
  billingMode: BillingMode | undefined;
  openPurchaseModal: (billingMode?: BillingMode) => void;
  closePurchaseModal: () => void;
}

const VpsPurchaseModalContext = createContext<VpsPurchaseModalContextType | null>(null);

export function VpsPurchaseModalProvider({ children }: { children: ReactNode }) {
  const [isOpen, setIsOpen] = useState(false);
  const [billingMode, setBillingMode] = useState<BillingMode | undefined>(undefined);

  const openPurchaseModal = (mode?: BillingMode) => {
    setBillingMode(mode);
    setIsOpen(true);
  };
  const closePurchaseModal = () => setIsOpen(false);

  return (
    <VpsPurchaseModalContext.Provider value={{ isOpen, billingMode, openPurchaseModal, closePurchaseModal }}>
      {children}
    </VpsPurchaseModalContext.Provider>
  );
}

export function useVpsPurchaseModal() {
  const ctx = useContext(VpsPurchaseModalContext);
  if (!ctx) throw new Error('useVpsPurchaseModal must be used within VpsPurchaseModalProvider');
  return ctx;
}
