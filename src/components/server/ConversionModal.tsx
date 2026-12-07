'use client';

import { useState, useEffect, useCallback } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import {
  Loader2,
  ShieldCheck,
  ShieldAlert,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  ArrowRight,
  Zap,
  RefreshCw,
} from 'lucide-react';
import { useServers } from '@/hooks/useServers';
import { useToast } from '@/hooks/use-toast';

interface ConversionModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  serverId: string;
  deploymentId: string;
  containerName: string;
}

type Step = 'preflight' | 'confirm' | 'converting' | 'done' | 'failed';

const CONVERSION_LABELS: Record<string, { label: string; icon: string }> = {
  PRECHECK: { label: 'Analyzing container', icon: '🔍' },
  SHADOW_START: { label: 'Preparing managed instance', icon: '🧪' },
  HEALTHCHECK: { label: 'Verifying health', icon: '💓' },
  SWITCH_PROXY: { label: 'Switching traffic', icon: '🔁' },
  RETIRE_ORIGINAL: { label: 'Finalizing migration', icon: '🧹' },
  COMPLETE: { label: 'Conversion complete', icon: '🎉' },
  FAILED: { label: 'Conversion failed', icon: '❌' },
};

export default function ConversionModal({
  open,
  onOpenChange,
  serverId,
  deploymentId,
  containerName,
}: ConversionModalProps) {
  const { runPreflight, startConversion, getConversionStatus, getActionStatus, reclaimContainer } =
    useServers();
  const { toast } = useToast();

  const [step, setStep] = useState<Step>('preflight');
  const [preflightReport, setPreflightReport] = useState<any>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [conversionState, setConversionState] = useState<string | null>(null);
  const [conversionError, setConversionError] = useState<string | null>(null);
  const [completedStates, setCompletedStates] = useState<string[]>([]);

  // Reset state when modal opens
  useEffect(() => {
    if (open) {
      setStep('preflight');
      setPreflightReport(null);
      setConversionState(null);
      setConversionError(null);
      setCompletedStates([]);
      doPreflight();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Force reset body styles on unmount to prevent "stuck" pointer-events
  useEffect(() => {
    return () => {
      document.body.style.pointerEvents = 'auto';
      document.body.style.overflow = 'auto';
    };
  }, []);

  const doPreflight = async () => {
    setIsLoading(true);
    const res = await runPreflight(serverId, deploymentId);
    if (!res?.actionId) {
      setStep('failed');
      setConversionError('Failed to initiate preflight check.');
      setIsLoading(false);
      return;
    }

    // Poll for preflight result
    let cleared = false;
    const poll = setInterval(async () => {
      const status = await getActionStatus(serverId, res.actionId);
      if (status?.action?.status === 'completed') {
        clearInterval(poll);
        cleared = true;
        setPreflightReport(status.action.result);
        setStep('confirm');
        setIsLoading(false);
      } else if (status?.action?.status === 'failed') {
        clearInterval(poll);
        cleared = true;
        setConversionError(status.action.result?.message || 'Preflight check failed.');
        setStep('failed');
        setIsLoading(false);
      }
    }, 1500);

    // Timeout after 15s
    setTimeout(() => {
      if (!cleared) {
        clearInterval(poll);
        setStep('failed');
        setConversionError('Preflight check timed out.');
        setIsLoading(false);
      }
    }, 15000);
  };

  const doReclaim = async () => {
    setIsLoading(true);
    const res = await reclaimContainer(serverId, deploymentId);
    if (res?.success) {
      setStep('done');
      toast({
        title: 'Container reclaimed',
        description: `${containerName} is now fully managed.`,
      });
    } else {
      setStep('failed');
      setConversionError('Reclaim failed.');
    }
    setIsLoading(false);
  };

  const doConvert = async () => {
    setStep('converting');
    setCompletedStates([]);
    const res = await startConversion(serverId, deploymentId);
    if (!res?.success) {
      setStep('failed');
      setConversionError('Failed to start conversion.');
      return;
    }

    pollConversionStatus();
  };

  const pollConversionStatus = useCallback(() => {
    const poll = setInterval(async () => {
      const status = await getConversionStatus(serverId, deploymentId);
      if (!status) return;

      const state = status.conversionState;
      setConversionState(state);

      const stateOrder = [
        'PRECHECK',
        'SHADOW_START',
        'HEALTHCHECK',
        'SWITCH_PROXY',
        'RETIRE_ORIGINAL',
      ];
      const currentIdx = stateOrder.indexOf(state);
      if (currentIdx > 0) {
        setCompletedStates(stateOrder.slice(0, currentIdx));
      }

      if (state === 'COMPLETE') {
        clearInterval(poll);
        setCompletedStates(stateOrder);
        setStep('done');
        toast({
          title: 'Conversion complete',
          description: `${containerName} is now fully managed.`,
        });
      } else if (state === 'FAILED') {
        clearInterval(poll);
        setConversionError(status.conversionError || 'Conversion failed.');
        setStep('failed');
      }
    }, 2000);

    setTimeout(() => clearInterval(poll), 120000);
  }, [serverId, deploymentId, getConversionStatus, containerName, toast]);

  const allStates = ['PRECHECK', 'SHADOW_START', 'HEALTHCHECK', 'SWITCH_PROXY', 'RETIRE_ORIGINAL'];

  const canReclaim = preflightReport?.canReclaim === true;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent 
        className="sm:max-w-lg"
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            if (step === 'confirm') {
              e.preventDefault();
              canReclaim ? doReclaim() : doConvert();
            } else if (step === 'done' || step === 'failed') {
              e.preventDefault();
              onOpenChange(false);
            }
          }
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Zap className="h-5 w-5 text-primary" />
            Convert to Managed
          </DialogTitle>
          <DialogDescription>
            Blue-green migration for <strong>{containerName}</strong>
          </DialogDescription>
        </DialogHeader>

        <div className="mt-4 space-y-4">
          {/* Loading / Preflight */}
          {step === 'preflight' && (
            <div className="flex flex-col items-center py-8 text-center">
              <Loader2 className="mb-4 h-8 w-8 animate-spin text-primary" />
              <p className="text-sm font-medium">Running Preflight Analysis</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Inspecting container configuration...
              </p>
            </div>
          )}

          {/* Preflight Results + Confirm */}
          {step === 'confirm' && preflightReport && (
            <div className="space-y-4">
              {/* Reclaim Banner */}
              {canReclaim && (
                <div className="flex items-start gap-3 rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-4">
                  <RefreshCw className="mt-0.5 h-5 w-5 shrink-0 text-emerald-500" />
                  <div>
                    <p className="text-sm font-semibold text-emerald-700 dark:text-emerald-400">
                      Instant Reclaim Available
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      This container is already on the Symplax network. No migration needed — we can
                      reclaim it instantly.
                    </p>
                  </div>
                </div>
              )}

              {/* Blockers */}
              {preflightReport.blockers?.length > 0 && (
                <div className="space-y-2">
                  <h4 className="flex items-center gap-2 text-sm font-semibold text-destructive">
                    <XCircle className="h-4 w-4" />
                    Blockers
                  </h4>
                  {preflightReport.blockers.map((b: string, i: number) => (
                    <div
                      key={i}
                      className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
                    >
                      {b}
                    </div>
                  ))}
                </div>
              )}

              {/* Warnings */}
              {preflightReport.warnings?.length > 0 && (
                <div className="space-y-2">
                  <h4 className="flex items-center gap-2 text-sm font-semibold text-yellow-600">
                    <AlertTriangle className="h-4 w-4" />
                    Warnings
                  </h4>
                  {preflightReport.warnings.map((w: string, i: number) => (
                    <div
                      key={i}
                      className="rounded-md border border-yellow-500/30 bg-yellow-500/5 px-3 py-2 text-xs text-yellow-700 dark:text-yellow-400"
                    >
                      {w}
                    </div>
                  ))}
                </div>
              )}

              {/* Summary */}
              <div className="rounded-lg border border-border bg-muted/20 p-3">
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div>
                    <span className="text-muted-foreground">Image:</span>{' '}
                    <span className="font-mono">{preflightReport.image?.split('/').pop()}</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">Network:</span>{' '}
                    <span>{preflightReport.networkMode}</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">Mounts:</span>{' '}
                    <span>{preflightReport.mounts?.length || 0}</span>
                  </div>
                  <div>
                    <span className="text-muted-foreground">Ports:</span>{' '}
                    <span>{preflightReport.ports?.length || 0}</span>
                  </div>
                </div>
              </div>

              {/* Actions */}
              <div className="flex justify-end gap-2 pt-2">
                <Button variant="outline" onClick={() => onOpenChange(false)}>
                  Cancel
                </Button>
                {canReclaim ? (
                  <Button
                    onClick={doReclaim}
                    disabled={isLoading}
                    className="gap-2 bg-emerald-600 hover:bg-emerald-700 focus-ring-pulse"
                    autoFocus
                  >
                    {isLoading ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <RefreshCw className="h-4 w-4" />
                    )}
                    Reclaim Now
                  </Button>
                ) : (
                  <Button 
                    onClick={doConvert} 
                    disabled={!preflightReport.ready} 
                    className="gap-2 focus-ring-pulse" 
                    autoFocus
                  >
                    <ArrowRight className="h-4 w-4" />
                    Convert Now
                  </Button>
                )}
              </div>
            </div>
          )}

          {/* Live Conversion Terminal */}
          {step === 'converting' && (
            <div className="space-y-3 py-4">
              {allStates.map((state) => {
                const info = CONVERSION_LABELS[state];
                const isCompleted = completedStates.includes(state);
                const isActive = conversionState === state;

                return (
                  <div
                    key={state}
                    className={`flex items-center gap-3 rounded-lg border px-4 py-2.5 transition-all ${
                      isActive
                        ? 'border-primary/40 bg-primary/5'
                        : isCompleted
                          ? 'border-emerald-500/30 bg-emerald-500/5'
                          : 'border-border/50 opacity-40'
                    }`}
                  >
                    {isCompleted ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                    ) : isActive ? (
                      <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" />
                    ) : (
                      <div className="h-4 w-4 shrink-0 rounded-full border-2 border-muted-foreground/20" />
                    )}
                    <span className="text-sm">
                      {info?.icon} {info?.label}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {/* Done */}
          {step === 'done' && (
            <div className="flex flex-col items-center py-8 text-center">
              <div className="mb-4 rounded-full bg-emerald-500/10 p-4">
                <ShieldCheck className="h-8 w-8 text-emerald-500" />
              </div>
              <p className="text-lg font-semibold text-foreground">
                {canReclaim ? 'Container Reclaimed' : 'Conversion Complete'}
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                {containerName} is now fully managed by Symplax.
              </p>
              <p className="mt-2 text-xs text-muted-foreground/60">
                {canReclaim
                  ? 'Re-registered as a managed container.'
                  : 'Original container preserved. Zero downtime achieved.'}
              </p>
              <Button 
                className="mt-6 focus-ring-pulse" 
                onClick={() => onOpenChange(false)} 
                autoFocus
              >
                Done
              </Button>
            </div>
          )}

          {/* Failed */}
          {step === 'failed' && (
            <div className="flex flex-col items-center py-8 text-center">
              <div className="mb-4 rounded-full bg-destructive/10 p-4">
                <ShieldAlert className="h-8 w-8 text-destructive" />
              </div>
              <p className="text-lg font-semibold text-foreground">
                {canReclaim ? 'Reclaim Failed' : 'Conversion Failed'}
              </p>
              <p className="mt-2 max-w-[300px] text-sm text-muted-foreground">{conversionError}</p>
              <p className="mt-2 text-xs text-muted-foreground/60">
                No changes were made. Your container is untouched.
              </p>
              <Button 
                variant="outline" 
                className="mt-6 focus-ring-pulse" 
                onClick={() => onOpenChange(false)} 
                autoFocus
              >
                Close
              </Button>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
