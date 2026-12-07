import {
  LucideIcon,
  Brain,
  Construction,
  Package,
  Truck,
  Replace,
  HeartPulse,
  Route,
  CheckCircle2,
  XCircle,
} from 'lucide-react';

export type NarratorState =
  | 'PREPARING'
  | 'BUILDING'
  | 'PACKAGING'
  | 'DELIVERING'
  | 'REPLACING'
  | 'VERIFYING'
  | 'ROUTING'
  | 'SUCCESS'
  | 'FAILED'
  | 'UNKNOWN';

export interface DeploymentStateConfig {
  icon: LucideIcon;
  headline: string;
  subtext: string;
  colorClass: string;
  isPulsing: boolean;
  isSpinning: boolean;
}

export const DEPLOYMENT_STATES: Record<NarratorState, DeploymentStateConfig> = {
  PREPARING: {
    icon: Brain,
    headline: 'Preparing deployment',
    subtext: 'Validating repository and environment.',
    colorClass: 'text-zinc-400',
    isPulsing: true,
    isSpinning: false,
  },
  BUILDING: {
    icon: Construction,
    headline: 'Building your application',
    subtext: 'Compiling and optimizing your release.',
    colorClass: 'text-zinc-300',
    isPulsing: false,
    isSpinning: false,
  },
  PACKAGING: {
    icon: Package,
    headline: 'Finalizing release',
    subtext: 'Preparing your application image.',
    colorClass: 'text-zinc-300',
    isPulsing: true,
    isSpinning: false,
  },
  DELIVERING: {
    icon: Truck,
    headline: 'Delivering to your server',
    subtext: 'Securely transferring release to your VPS.',
    colorClass: 'text-zinc-300',
    isPulsing: false,
    isSpinning: false,
  },
  REPLACING: {
    icon: Replace,
    headline: 'Updating application',
    subtext: 'Switching to the new version safely.',
    colorClass: 'text-zinc-200',
    isPulsing: true,
    isSpinning: false,
  },
  VERIFYING: {
    icon: HeartPulse,
    headline: 'Verifying health',
    subtext: 'Ensuring your app is responding correctly.',
    colorClass: 'text-zinc-200',
    isPulsing: true,
    isSpinning: false,
  },
  ROUTING: {
    icon: Route,
    headline: 'Updating routing',
    subtext: 'Applying network configuration.',
    colorClass: 'text-zinc-200',
    isPulsing: true,
    isSpinning: false,
  },
  SUCCESS: {
    icon: CheckCircle2,
    headline: 'Deployment complete',
    subtext: 'Your application is live.',
    colorClass: 'text-emerald-500', // Use existing emerald accent theme, but kept subtle
    isPulsing: false,
    isSpinning: false,
  },
  FAILED: {
    icon: XCircle,
    headline: 'Deployment failed',
    subtext: 'Something went wrong. Check logs below.',
    colorClass: 'text-red-400',
    isPulsing: false,
    isSpinning: false,
  },
  UNKNOWN: {
    icon: Brain,
    headline: 'Processing...',
    subtext: 'Working on your deployment.',
    colorClass: 'text-zinc-400',
    isPulsing: true,
    isSpinning: false,
  },
};

export function determineNarratorState(
  status: string,
  eventOverride?: string | null
): NarratorState {
  if (status === 'failed') return 'FAILED';
  if (status === 'deployed' || status === 'success') return 'SUCCESS';

  if (eventOverride && eventOverride in DEPLOYMENT_STATES) {
    return eventOverride as NarratorState;
  }

  return 'PREPARING'; // Default starting state for 'deploying'/'pending' status
}
