'use client';

import { ServerCog, Wrench, RotateCw, KeyRound, CheckCircle2 } from 'lucide-react';
import { Buddy } from '@/components/mascot';
import { Button } from '@/components/ui/button';
import { VpsProvisioningPanel } from '@/components/vps/VpsProvisioningPanel';

const RECOVERY_STEPS = [
  { label: 'Booting into rescue mode', logLine: 'Booting into rescue mode...', icon: ServerCog, statuses: ['triggering_rescue', 'waiting_for_rescue'] },
  { label: 'Repairing firewall and SSH', logLine: 'Repairing firewall and SSH...', icon: Wrench, statuses: ['applying_fixes'] },
  { label: 'Restarting your server', logLine: 'Restarting your server...', icon: RotateCw, statuses: ['rebooting'] },
  { label: 'Checking access is restored', logLine: 'Checking access is restored...', icon: KeyRound, statuses: ['verifying'] },
  { label: 'Done', logLine: 'Done', icon: CheckCircle2, statuses: ['succeeded'] },
];

function stepIndexForRecoveryStatus(status: string | null): number {
  if (!status) return 0;
  const idx = RECOVERY_STEPS.findIndex((s) => s.statuses.includes(status));
  return idx === -1 ? 0 : idx;
}

interface ServerRecoveryPanelProps {
  recoveryStatus: string | null;
  recoveryError?: string | null;
  onRetry: () => void;
  retrying?: boolean;
}

export function ServerRecoveryPanel({ recoveryStatus, recoveryError, onRetry, retrying }: ServerRecoveryPanelProps) {
  if (recoveryStatus === 'failed') {
    return (
      <div className="mx-auto flex max-w-xl flex-col items-center gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 px-6 py-8 text-center">
        <Buddy pose="server" size={100} />
        <div>
          <h3 className="font-display text-lg text-foreground">Recovery didn't work</h3>
          <p className="text-sm text-muted-foreground">
            {recoveryError || "We couldn't restore access to your server automatically."}
          </p>
        </div>
        <Button onClick={onRetry} disabled={retrying} className="h-10 rounded-xl px-6 font-semibold">
          {retrying ? 'Retrying…' : 'Try again'}
        </Button>
      </div>
    );
  }

  return (
    <VpsProvisioningPanel
      steps={RECOVERY_STEPS}
      stepIndex={stepIndexForRecoveryStatus(recoveryStatus)}
      variant="storyboard"
      title="Restoring access to your server"
      className="mx-auto max-w-xl"
    />
  );
}
