'use client';

import { FileText, RotateCw, FolderSearch } from 'lucide-react';
import { Button } from '@/components/ui/button';
import Link from 'next/link';
import type { Server } from '@/lib/api-types';

interface ProjectOverviewCardProps {
  server: Server;
  onRestartClick?: () => void;
  onViewLogsClick?: () => void;
}

export default function ProjectOverviewCard({
  server,
  onRestartClick,
  onViewLogsClick,
}: ProjectOverviewCardProps) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        variant="outline"
        onClick={onViewLogsClick}
        className="gap-2 bg-background/50 backdrop-blur-sm sm:flex-1"
      >
        <FileText className="h-4 w-4 text-muted-foreground" />
        View Logs
      </Button>

      <Button
        variant="outline"
        asChild
        className="gap-2 bg-background/50 backdrop-blur-sm sm:flex-1"
      >
        <Link href={`/dashboard/servers/${server.id}/files`}>
          <FolderSearch className="h-4 w-4 text-primary" />
          Server Explorer
        </Link>
      </Button>

      <Button
        variant="outline"
        onClick={onRestartClick}
        disabled={server.status !== 'online'}
        className="gap-2 bg-background/50 backdrop-blur-sm sm:flex-1"
      >
        <RotateCw className="h-4 w-4 text-warning" />
        Restart
      </Button>
    </div>
  );
}
