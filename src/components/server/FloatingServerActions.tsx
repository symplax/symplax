'use client';

import { FileText, RotateCw, FolderSearch } from 'lucide-react';
import { Button } from '@/components/ui/button';
import Link from 'next/link';
import type { Server } from '@/lib/api-types';

interface FloatingServerActionsProps {
  server: Server;
  onRestartClick?: () => void;
  onViewLogsClick?: () => void;
}

export default function FloatingServerActions({
  server,
  onRestartClick,
  onViewLogsClick,
}: FloatingServerActionsProps) {
  return (
    <div className="fixed bottom-8 left-1/2 z-50 flex -translate-x-1/2 items-center gap-1 rounded-2xl border bg-background/95 p-1.5 shadow-[0_20px_50px_rgba(0,0,0,0.15)] ring-1 ring-border/50 backdrop-blur-md duration-500 animate-in fade-in slide-in-from-bottom-4">
      <Button
        variant="ghost"
        onClick={onViewLogsClick}
        className="h-10 gap-2.5 rounded-xl px-5 text-sm font-semibold transition-all hover:bg-muted/50 active:scale-95"
      >
        <FileText className="h-4 w-4 text-muted-foreground" />
        <span className="text-foreground">View Logs</span>
      </Button>

      <div className="mx-1 h-5 w-px bg-border/60" />

      <Button
        variant="ghost"
        asChild
        className="h-10 gap-2.5 rounded-xl px-5 text-sm font-semibold transition-all hover:bg-muted/50 active:scale-95"
      >
        <Link href={`/dashboard/servers/${server.id}/files`}>
          <FolderSearch className="h-4 w-4 text-primary" />
          <span className="text-foreground">Server Explorer</span>
        </Link>
      </Button>

      <div className="mx-1 h-5 w-px bg-border/60" />

      <Button
        variant="default"
        onClick={onRestartClick}
        disabled={server.status !== 'online'}
        className="ml-1 h-10 gap-2.5 rounded-xl bg-foreground/10 px-6 text-sm font-semibold text-foreground shadow-inner transition-all hover:bg-foreground/15 hover:shadow-lg active:scale-95 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <RotateCw
          className={`h-4 w-4 ${server.status === 'online' ? 'text-amber-400' : 'text-foreground/40'}`}
        />
        Restart
      </Button>
    </div>
  );
}
