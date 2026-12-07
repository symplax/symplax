'use client';

import React from 'react';
import { Icon } from '@iconify/react';

/**
 * Something to deal with before anything can be created.
 *
 * Its own state rather than an error: nothing is broken, the shape of what was
 * found is the problem. Amber rather than red, because red is kept for answers
 * that mean something is actually wrong.
 *
 * Shared by the compose import and the Railway import. They reach this from
 * different directions, and while each drew its own version the same kind of
 * problem looked like two different kinds depending on which flow you arrived
 * through: a card in one, a bare grey sentence or a thin box in the other.
 *
 * The body is either a `message` or `children`. A message is split on its last
 * sentence, because every one of these is written as "here is the problem.
 * Here is what to do instead", and the second half earns its own strip rather
 * than trailing off the end of a paragraph where it gets skimmed. `footer`
 * overrides that strip when the thing to do is a control rather than a
 * sentence.
 */
export function AttentionNotice({
  title,
  message,
  children,
  footer,
  action,
  icon = 'tabler:plug-connected-x',
}: {
  title: string;
  message?: string;
  children?: React.ReactNode;
  footer?: React.ReactNode;
  /**
   * A control for the one thing this card is asking for, floated top right.
   * Out of the text so the card still reads as a sentence, and close enough
   * to the title that what it acts on is never in question.
   */
  action?: React.ReactNode;
  icon?: string;
}) {
  const sentences = message ? message.split(/(?<=\.)\s+/) : [];
  const reason = message && sentences.length > 1 ? sentences.slice(0, -1).join(' ') : message;
  const suggestion = sentences.length > 1 ? sentences[sentences.length - 1] : null;

  return (
    <div className="relative overflow-hidden rounded-xl border border-amber-500/30 bg-amber-500/[0.07]">
      {action && <div className="absolute right-2.5 top-2.5">{action}</div>}
      <div className="flex gap-3 p-4">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/15">
          <Icon icon={icon} className="h-4 w-4 text-amber-600 dark:text-amber-400" />
        </span>
        <div className="min-w-0 flex-1">
          <p className={`text-xs font-semibold text-amber-700 dark:text-amber-300 ${action ? 'pr-8' : ''}`}>
            {title}
          </p>
          {reason && (
            <p className="mt-1 text-[11px] leading-relaxed text-amber-800/80 dark:text-amber-200/70">
              {reason}
            </p>
          )}
          {children && <div className="mt-2.5">{children}</div>}
        </div>
      </div>
      {(footer ?? suggestion) && (
        <div className="border-t border-amber-500/20 bg-amber-500/[0.06] px-4 py-2.5">
          {footer ?? (
            <p className="text-[11px] font-medium leading-relaxed text-amber-800 dark:text-amber-200">
              {suggestion}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
