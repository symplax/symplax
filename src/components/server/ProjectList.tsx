'use client';

import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import Link from 'next/link';
import { Icon } from '@iconify/react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useProjects } from '@/hooks/useProjects';
import AddProjectDialog from './AddProjectDialog';
import type { Project } from '@/lib/api-types';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { usePlanGate } from '@/hooks/usePlanGate';
import { UpgradeModal } from '@/components/ui/UpgradeModal';

interface ProjectListProps {
  serverId: string;
}

export default function ProjectList({ serverId }: ProjectListProps) {
  const { limitData, clearLimit, openLimit } = usePlanGate();
  const { getProjects, deleteProject, loading } = useProjects();
  const [projects, setProjects] = useState<Project[]>([]);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [projectToDelete, setProjectToDelete] = useState<string | null>(null);

  const load = async () => {
    const data = await getProjects(serverId);
    setProjects(data);
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId]);

  const requestDelete = (id: string) => {
    setProjectToDelete(id);
    setIsDeleteModalOpen(true);
  };

  const handleConfirmDelete = async () => {
    if (!projectToDelete) return;
    const ok = await deleteProject(projectToDelete);
    if (ok) load();
    setProjectToDelete(null);
  };

  return (
    <div className="relative space-y-4 pb-16">

      {loading && projects.length === 0 ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {[...Array(3)].map((_, i) => (
            <div key={i} className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4">
              <Skeleton className="h-10 w-10 rounded-xl" />
              <div className="space-y-1.5">
                <Skeleton className="h-4 w-28" />
                <Skeleton className="h-3 w-36" />
              </div>
              <Skeleton className="h-8 w-full rounded-xl" />
            </div>
          ))}
        </div>
      ) : projects.length === 0 ? (
        <div className="flex flex-col items-center py-12 text-center">
          <Icon icon="mdi:folder-plus-outline" className="mb-3 h-10 w-10 text-muted-foreground/30" />
          <p className="text-sm font-medium text-muted-foreground">No projects yet</p>
          <p className="mt-1 text-xs text-muted-foreground/60">Use the + button to register a project folder.</p>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {projects.map((project) => (
            <motion.div key={project.id}
              initial={{ opacity: 0, scale: 0.98 }} animate={{ opacity: 1, scale: 1 }}
              className="group relative flex flex-col gap-3 rounded-2xl border border-border bg-card p-4 shadow-sm transition-all hover:border-primary/30 hover:bg-card hover:shadow-md">
              {/* Folder icon */}
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-muted">
                <Icon icon="mdi:folder" className="h-5 w-5 text-muted-foreground group-hover:text-primary transition-colors" />
              </div>

              {/* Info */}
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-foreground group-hover:text-primary transition-colors truncate">
                  {project.name}
                </p>
                <p className="mt-0.5 font-mono text-xs text-muted-foreground truncate">{project.rootPath}</p>
              </div>

              {/* Actions */}
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" asChild className="h-8 flex-1 rounded-xl text-[11px] font-bold uppercase tracking-widest">
                  <Link href={`/dashboard/servers/${serverId}/projects/${project.id}/files`}>
                    Browse Files
                  </Link>
                </Button>
                <button
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-border text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive hover:border-destructive/30"
                  onClick={() => requestDelete(project.id)}>
                  <Icon icon="mdi:delete-outline" className="h-4 w-4" />
                </button>
              </div>
            </motion.div>
          ))}
        </div>
      )}

      {/* ── Delete Confirmation ── */}
      {/* ── FAB ── */}
      <div className="fixed bottom-8 right-8 z-40">
        <AddProjectDialog serverId={serverId} onCreated={load} onPlanLimit={openLimit} fab />
      </div>

      <ConfirmModal
        open={isDeleteModalOpen}
        onOpenChange={setIsDeleteModalOpen}
        variant="danger"
        title="Remove Project from Symplax?"
        description={
          <>
            Are you sure you want to remove <strong>{projects.find(p => p.id === projectToDelete)?.name}</strong>? This will clear its configuration from the dashboard but won't delete files on the server.
          </>
        }
        confirmText="Remove Project"
        onConfirm={handleConfirmDelete}
      />
      <UpgradeModal data={limitData} onClose={clearLimit} />
    </div>
  );
}
