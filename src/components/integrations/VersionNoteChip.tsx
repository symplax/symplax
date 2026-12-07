import { AlertTriangle } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';

/**
 * Shown on an imported database's row when the version Symplax creates is not
 * the one the source runs. The row says what will be created; this says why it
 * differs, short enough to sit beside the name, with the full sentence behind
 * hover so the list does not read as a wall of warnings.
 */
export function VersionNoteChip({
  note,
  source,
  sourceVersion,
}: {
  note: string | null;
  source: string;
  sourceVersion: string | null;
}) {
  if (!note) return null;
  return (
    <TooltipProvider delayDuration={100}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
            role="note"
            aria-label={note}
            className="inline-flex shrink-0 cursor-help items-center gap-1 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400"
          >
            <AlertTriangle className="h-3 w-3" />
            {sourceVersion ? `${source} runs ${sourceVersion}` : 'Version unknown'}
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-xs text-xs leading-relaxed">
          {note}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
