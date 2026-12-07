/**
 * What the shared dashboard asks of the hosted-only pieces in src/cloud. The public copy of Symplax gets
 * selfhost/cloud-stubs/web in their place, typed by the same shapes.
 */
import type { ReactNode } from 'react';
import type { User } from './api-types';

export interface PurchaseModalProps {
  forceOpen?: boolean;
  onForceOpenChange?: (open: boolean) => void;
  initialBillingMode?: 'monthly' | 'payg';
  onPlanLimit?: (data: any) => void;
}

export interface BannerProps {
  user: User;
}

export interface ServerPurchases {
  /** A bought server is being set up right now. */
  inFlight: boolean;
  /** Its row, to leave out of the list while the progress panel stands for it. */
  hiddenServerId: string | null;
  noteNewServer: (serverId: string) => void;
  panel: ReactNode;
  failed: boolean;
  failedBanner: ReactNode;
  buy: () => void;
}
