'use client';

import { useState } from 'react';
import { Plus, FolderRoot } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useProjects } from '@/hooks/useProjects';

interface AddProjectDialogProps {
  serverId: string;
  onCreated: () => void;
  onPlanLimit?: (data: any) => void;
  fab?: boolean;
}

export default function AddProjectDialog({ serverId, onCreated, onPlanLimit, fab }: AddProjectDialogProps) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [rootPath, setRootPath] = useState('');
  const { createProject, loading, error } = useProjects();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const project = await createProject({ name, rootPath, serverId });
      if (project) {
        setName('');
        setRootPath('');
        setOpen(false);
        onCreated();
      }
    } catch (err) {
      if ((err as any).error === 'PLAN_LIMIT_REACHED' && onPlanLimit) {
        setOpen(false);
        onPlanLimit((err as any).responseData);
      }
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {fab ? (
          <button className="flex h-14 w-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg hover:bg-primary/90 active:scale-95 transition-all">
            <Plus className="h-6 w-6" />
          </button>
        ) : (
          <Button size="sm" variant="outline" className="gap-2">
            <Plus className="h-4 w-4" />
            Add Project
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FolderRoot className="h-5 w-5" />
            Add Project
          </DialogTitle>
          <DialogDescription>
            Define a project with an absolute root path on your server. File browsing will be scoped
            to this directory.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="project-name">Project Name</Label>
            <Input
              id="project-name"
              placeholder="e.g., My App"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              autoFocus
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="root-path">Root Path (absolute)</Label>
            <Input
              id="root-path"
              placeholder="e.g., /home/ubuntu/myapp"
              value={rootPath}
              onChange={(e) => setRootPath(e.target.value)}
              className="font-mono text-sm"
              required
            />
            <p className="text-xs text-muted-foreground">
              The absolute path on your server where this project lives.
            </p>
          </div>

          {error && (
            <div className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button 
              type="submit" 
              disabled={loading || !name || !rootPath}
              className="focus-ring-pulse"
            >
              {loading ? 'Creating…' : 'Create Project'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
