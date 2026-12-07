'use client';

import * as React from 'react';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

export type StatusType = 'online' | 'connecting' | 'restarting' | 'warning' | 'error' | 'offline' | string;

interface StatusDotProps {
  status: StatusType;
  label?: string;
  className?: string;
  // Overrides the dot+ping with a small ring spinner, same footprint - for a
  // known in-flight transition (PAYG pause/resume) where the underlying
  // connectivity `status` hasn't caught up yet and would otherwise sit on a
  // stale or misleading static color for the few seconds the transition takes.
  spinning?: boolean;
}

export function StatusDot({ status, label, className, spinning }: StatusDotProps) {
  const s = status.toLowerCase();
  
  let dotColor = 'bg-muted-foreground';
  let pingColor = 'bg-muted-foreground';
  let shouldAnimate = false;
  const displayLabel = label || status.charAt(0).toUpperCase() + status.slice(1);

  if (s === 'online' || s === 'healthy' || s === 'deployed') {
    dotColor = 'bg-emerald-500';
    pingColor = 'bg-emerald-400';
    shouldAnimate = true;
  } else if (s === 'connecting' || s === 'restarting' || s === 'warning' || s === 'deploying' || s === 'building' || s === 'preparing' || s === 'rolling_back' || s === 'deleting') {
    dotColor = 'bg-amber-500';
    pingColor = 'bg-amber-400';
    shouldAnimate = true;
  } else if (s === 'error' || s === 'failed' || s === 'unreachable' || s === 'down') {
    dotColor = 'bg-destructive';
    pingColor = 'bg-red-400';
    shouldAnimate = true;
  } else if (s === 'offline' || s === 'stopped' || s === 'pending') {
    dotColor = 'bg-muted-foreground/40';
    shouldAnimate = false;
  }

  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <div className={cn("relative flex h-2 w-2 shrink-0 cursor-help", className)}>
            {spinning ? (
              <span className="inline-flex h-2 w-2 animate-spin rounded-full border-[1.5px] border-muted-foreground border-t-transparent" />
            ) : (
              <>
                {shouldAnimate && (
                  <span className={cn("animate-ping absolute inline-flex h-full w-full rounded-full opacity-75", pingColor)} />
                )}
                <span className={cn("relative inline-flex h-2 w-2 rounded-full", dotColor)} />
              </>
            )}
          </div>
        </TooltipTrigger>
        <TooltipContent side="top" className="text-[10px] font-bold uppercase tracking-widest">
          {displayLabel}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
