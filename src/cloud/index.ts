/** Stands in for the hosted-only dashboard pieces, which are not part of this copy. See lib/cloud-types.ts. */
import type { BannerProps, PurchaseModalProps, ServerPurchases } from '@/lib/cloud-types';

export const BillingTab = () => null;
export const PurchaseModal = (_props: PurchaseModalProps) => null;
export const WalletBalanceChip = () => null;
export const LowBalanceBanner = () => null;
export const GracePeriodBanner = (_props: BannerProps) => null;

const none: ServerPurchases = {
  inFlight: false,
  hiddenServerId: null,
  noteNewServer: () => {},
  panel: null,
  failed: false,
  failedBanner: null,
  buy: () => {},
};
export const useServerPurchases = (_options: { reload: () => Promise<void> | void }): ServerPurchases => none;
