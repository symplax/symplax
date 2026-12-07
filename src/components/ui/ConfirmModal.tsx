'use client';

import * as React from 'react';
import * as AlertDialogPrimitive from '@radix-ui/react-alert-dialog';
import { cn } from '@/lib/utils';
import { X, AlertCircle, AlertTriangle, Info, CheckCircle2, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

interface ConfirmModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string | React.ReactNode;
  variant?: 'danger' | 'warning' | 'info' | 'success';
  confirmText?: string;
  cancelText?: string;
  requireTyped?: string;
  loading?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel?: () => void;
  icon?: React.ReactNode;
  noPulse?: boolean;
  /**
   * Fields the confirmation needs, under the description. `requireTyped` is a
   * gate on a dangerous action; this is for a modal that asks for something,
   * such as the new name an import needs before it can run.
   */
  children?: React.ReactNode;
  /** Blocks confirm while the fields in `children` are not yet valid. */
  confirmDisabled?: boolean;
  /**
   * What to focus when the modal opens. The confirm button by default, which
   * is right when the only decision is yes or no, and wrong when there is a
   * field to fill in first.
   */
  autoFocusRef?: React.RefObject<HTMLElement | null>;
}

const variantConfig = {
  danger: {
    bg: 'bg-destructive',
    text: 'text-destructive',
    icon: <AlertCircle className="h-6 w-6 text-destructive-foreground" />,
    btn: 'bg-destructive hover:bg-destructive/90 text-destructive-foreground border-none',
  },
  warning: {
    bg: 'bg-warning',
    text: 'text-warning',
    icon: <AlertTriangle className="h-6 w-6 text-warning-foreground" />,
    btn: 'bg-warning hover:bg-warning/90 text-warning-foreground border-none',
  },
  info: {
    bg: 'bg-primary',
    text: 'text-primary',
    icon: <Info className="h-6 w-6 text-primary-foreground" />,
    btn: 'bg-primary hover:bg-primary/90 text-primary-foreground border-none',
  },
  success: {
    bg: 'bg-success',
    text: 'text-success',
    icon: <CheckCircle2 className="h-6 w-6 text-success-foreground" />,
    btn: 'bg-success hover:bg-success/90 text-success-foreground border-none',
  },
};

export function ConfirmModal({
  open,
  onOpenChange,
  title,
  description,
  variant = 'info',
  confirmText = 'Confirm',
  cancelText = 'Cancel',
  requireTyped,
  loading = false,
  onConfirm,
  onCancel,
  icon,
  noPulse = false,
  children,
  confirmDisabled = false,
  autoFocusRef,
}: ConfirmModalProps) {
  const [typedValue, setTypedValue] = React.useState('');
  const [openPulse, setOpenPulse] = React.useState(false);
  const [isConfirming, setIsConfirming] = React.useState(false);
  const confirmBtnRef = React.useRef<HTMLButtonElement>(null);
  const config = variantConfig[variant];
  const isDestructive = variant === 'danger' || variant === 'warning';
  const busy = loading || isConfirming;
  const canConfirm = !busy && !confirmDisabled && (!requireTyped || typedValue === requireTyped);

  React.useEffect(() => {
    if (open && !requireTyped && !noPulse) {
      setOpenPulse(true);
    } else {
      setOpenPulse(false);
    }
  }, [open, requireTyped, noPulse]);

  // Reset typed value when modal closes
  React.useEffect(() => {
    if (!open) {
      setTypedValue('');
    }
  }, [open]);

  // Force reset body styles on unmount to prevent "stuck" pointer-events
  React.useEffect(() => {
    return () => {
      document.body.style.pointerEvents = 'auto';
      document.body.style.overflow = 'auto';
    };
  }, []);

  const handleConfirm = async () => {
    if (canConfirm) {
      setIsConfirming(true);
      try {
        await onConfirm();
        onOpenChange(false);
      } finally {
        setIsConfirming(false);
      }
    }
  };

  return (
    <AlertDialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialogPrimitive.Portal>
        <AlertDialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
        <AlertDialogPrimitive.Content
          className={cn(
            'fixed left-[50%] top-[50%] z-50 w-full max-w-[440px] translate-x-[-50%] translate-y-[-50%] overflow-hidden border-[0.5px] border-border/50 bg-popover shadow-2xl outline-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 sm:rounded-2xl'
          )}
          {...({
            onOpenAutoFocus: (e: any) => {
              e.preventDefault();
              // Focus the confirm button (or the typed input if requireTyped)
              if (autoFocusRef?.current) {
                autoFocusRef.current.focus();
              } else if (!requireTyped) {
                confirmBtnRef.current?.focus();
              }
            },
            onPointerDownOutside: (e: any) => {
              if (isDestructive || busy) e.preventDefault();
            },
            onEscapeKeyDown: (e: any) => {
              if (isDestructive || busy) e.preventDefault();
            },
            onKeyDown: (e: any) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleConfirm();
              }
            },
          } as any)}
        >

          <div className="p-6">
            <div className="flex items-start gap-4">
              {/* Icon Circle */}
              <div className={cn('flex h-12 w-12 shrink-0 items-center justify-center rounded-full', config.bg)}>
                {icon || config.icon}
              </div>

              <div className="flex-1 pt-1">
                <AlertDialogPrimitive.Title className="text-base font-medium text-popover-foreground">
                  {title}
                </AlertDialogPrimitive.Title>
                <AlertDialogPrimitive.Description asChild>
                  <div className="mt-2 text-[13px] leading-relaxed text-muted-foreground">
                    {description}
                  </div>
                </AlertDialogPrimitive.Description>

                {children && <div className="mt-4">{children}</div>}

                {requireTyped && (
                  <div className="mt-4 space-y-3">
                    <p className="text-[12px] font-medium text-[var(--color-text-secondary)]">
                      Please type <span className="font-bold text-destructive">{requireTyped}</span> to confirm.
                    </p>
                    <Input
                      value={typedValue}
                      onChange={(e) => setTypedValue(e.target.value)}
                      placeholder={requireTyped}
                      className="h-9 border-border bg-transparent font-mono text-sm focus-visible:ring-offset-0"
                      autoFocus
                    />
                  </div>
                )}
              </div>
            </div>

            <div className="mt-8 flex items-center justify-end gap-3">
              <AlertDialogPrimitive.Cancel asChild>
                <Button
                  variant="outline"
                  onClick={onCancel}
                  disabled={busy}
                  className="h-9 rounded-lg border-[var(--color-border-secondary)] bg-transparent px-4 text-xs font-medium text-muted-foreground transition-all hover:bg-accent hover:text-foreground disabled:opacity-50"
                >
                  {cancelText}
                </Button>
              </AlertDialogPrimitive.Cancel>
              
              <Button
                ref={confirmBtnRef}
                disabled={!canConfirm}
                onClick={handleConfirm}
                onBlur={() => setOpenPulse(false)}
                className={cn(
                  'h-9 rounded-lg px-6 text-xs font-semibold transition-all shadow-sm',
                  openPulse && 'focus-ring-pulse-active',
                  'focus-ring-pulse',
                  config.btn,
                  !canConfirm && 'opacity-50 grayscale cursor-not-allowed'
                )}
              >
                {busy && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />}
                {confirmText}
              </Button>
            </div>
          </div>

          {/* Close button for non-destructive modals */}
          {!isDestructive && (
            <AlertDialogPrimitive.Cancel asChild>
              <button className="absolute right-4 top-4 rounded-full p-1 text-muted-foreground/50 transition-colors hover:bg-accent hover:text-foreground">
                <X className="h-4 w-4" />
              </button>
            </AlertDialogPrimitive.Cancel>
          )}
        </AlertDialogPrimitive.Content>
      </AlertDialogPrimitive.Portal>
    </AlertDialogPrimitive.Root>
  );
}
