import React from 'react';
import { Check } from 'lucide-react';

/**
 * One rung of a setup flow: a numbered marker, a rail joining it to the next,
 * and the step's own controls.
 *
 * Shared rather than copied because it is the product's language for "you are
 * partway through setting something up", and a second flow drawing its own
 * version is how two things that should look identical slowly stop matching.
 * The deploy flow had it first; the Railway import is the second caller.
 *
 * Steps stay visible once passed rather than collapsing to a summary line, so
 * someone can look back at what they chose without unwinding the flow.
 */

export type StepState = 'todo' | 'active' | 'done';

export function Step({
  index,
  total,
  title,
  description,
  state,
  isLast,
  action,
  children,
}: {
  index: number;
  total: number;
  title: string;
  description?: string;
  state: StepState;
  isLast?: boolean;
  /**
   * A control for the step itself rather than for anything inside it, sat at
   * the end of its heading. A refresh belongs here and not in the body: it acts
   * on the whole step, and in the body it reads as one more thing to decide
   * about alongside the things it would reload.
   */
  action?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex gap-4 sm:gap-6">
      {/* Rail: the marker plus the line joining it to the next step. */}
      <div className="flex flex-col items-center">
        <div
          className={[
            'flex h-8 w-8 shrink-0 items-center justify-center rounded-full border text-xs font-semibold transition-colors',
            state === 'done'
              ? 'border-primary/40 bg-primary/15 text-primary'
              : state === 'active'
                ? 'border-primary/50 bg-background text-foreground ring-4 ring-primary/10'
                : 'border-border bg-background text-muted-foreground',
          ].join(' ')}
        >
          {state === 'done' ? <Check className="h-4 w-4" /> : index}
        </div>
        {!isLast && <div className="mt-2 w-px flex-1 bg-border" />}
      </div>

      <div
        className={`min-w-0 flex-1 pb-10 transition-opacity ${
          state === 'todo' ? 'opacity-45' : ''
        }`}
      >
        <div className="flex items-start justify-between gap-3">
          <p className="text-sm">
            <span className="text-muted-foreground">
              Step {index} of {total}
            </span>
            <span className="mx-2 text-muted-foreground">·</span>
            <span className="font-semibold text-foreground">{title}</span>
          </p>
          {action && <div className="-mt-1 shrink-0">{action}</div>}
        </div>
        {description && <p className="mt-1 text-xs text-muted-foreground">{description}</p>}
        {children && <div className="mt-4">{children}</div>}
      </div>
    </div>
  );
}
