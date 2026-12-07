import React from 'react';
import { Info } from 'lucide-react';
import { Label } from '@/components/ui/label';
import {
  Tooltip, TooltipContent, TooltipProvider, TooltipTrigger,
} from '@/components/ui/tooltip';

/**
 * An explanation behind a hover target.
 *
 * Matches the hint trigger used elsewhere (see DatabaseManagePage): a span with
 * cursor-help rather than a button, so the pointer says "explanation" instead
 * of "this does something". tabIndex keeps it reachable without a mouse, which
 * the shared pattern otherwise loses.
 *
 * Separate from LabelWithHint because not everything that needs a hint is a
 * form field. The Railway import's "Will be created" list is a section heading,
 * and its caveat was a whole paragraph panel until it moved in here.
 */
export function Hint({ children }: { children: string }) {
  return (
    <TooltipProvider delayDuration={100}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
            role="note"
            aria-label={children}
            className="cursor-help text-muted-foreground/70 transition-colors hover:text-foreground"
          >
            <Info className="h-3 w-3" />
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-xs text-xs leading-relaxed">
          {children}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/**
 * A label with its explanation behind a hover target.
 *
 * The image fields each needed a sentence of context, and two sentences of grey
 * text under two inputs made a three-field step look like documentation. The
 * guidance still has to exist - "no tag means :latest" is genuinely surprising -
 * so it moves out of the default view rather than being deleted.
 */
export function LabelWithHint({
  htmlFor,
  children,
  hint,
}: {
  htmlFor?: string;
  children: React.ReactNode;
  hint: string;
}) {
  return (
    <div className="flex items-center gap-1.5">
      <Label htmlFor={htmlFor}>{children}</Label>
      <Hint>{hint}</Hint>
    </div>
  );
}
