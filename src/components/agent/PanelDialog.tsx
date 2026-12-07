'use client';

import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';

/**
 * A dialog that is not a yes or no question (a list to manage, a form with its own
 * button), dressed like ConfirmModal so it reads as the same family: the icon
 * circle, title beside it, the blurred backdrop and the rounded popover.
 */
export function PanelDialog({ open, onOpenChange, icon, title, description, children }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  icon: React.ReactNode;
  title: string;
  description: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
        <DialogPrimitive.Content className="fixed left-[50%] top-[50%] z-50 w-full max-w-[480px] translate-x-[-50%] translate-y-[-50%] overflow-hidden border-[0.5px] border-border/50 bg-popover shadow-2xl outline-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 sm:rounded-2xl">
          <div className="p-6">
            <div className="flex items-start gap-4">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">{icon}</div>
              <div className="min-w-0 flex-1 pt-1">
                <DialogPrimitive.Title className="text-base font-medium text-popover-foreground">{title}</DialogPrimitive.Title>
                <DialogPrimitive.Description className="mt-2 text-[13px] leading-relaxed text-muted-foreground">{description}</DialogPrimitive.Description>
                <div className="mt-4">{children}</div>
              </div>
            </div>
          </div>
          <DialogPrimitive.Close className="absolute right-4 top-4 rounded-full p-1 text-muted-foreground/50 transition-colors hover:bg-accent hover:text-foreground">
            <X className="h-4 w-4" />
          </DialogPrimitive.Close>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
