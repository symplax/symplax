'use client';

import { useState, useEffect, useRef } from 'react';
import { Plus, Trash2, HardDrive } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ConfirmModal } from '@/components/ui/ConfirmModal';

interface VolumesManagerProps {
  initialVolumes?: string[];
  onChange: (volumes: string[]) => void;
}

export default function VolumesManager({ initialVolumes = [], onChange }: VolumesManagerProps) {
  const [paths, setPaths] = useState<{ id: string; value: string }[]>([]);
  // The row awaiting a typed confirmation, if any.
  const [pendingRemoval, setPendingRemoval] = useState<{ id: string; value: string } | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  // The paths that already have a volume on the server holding real files.
  // A row the user just added has no data behind it yet, so deleting it is
  // only undoing a typo and must not demand a ceremony.
  const persisted = useRef<Set<string>>(new Set());

  useEffect(() => {
    const filtered = initialVolumes.filter(Boolean);
    persisted.current = new Set(filtered);
    setPaths(
      filtered.length > 0
        ? filtered.map((v) => ({ id: Math.random().toString(36).slice(2), value: v }))
        : [{ id: Math.random().toString(36).slice(2), value: '' }]
    );
  }, []);

  useEffect(() => {
    onChangeRef.current(paths.map((p) => p.value.trim()).filter(Boolean));
  }, [paths]);

  const addRow = () =>
    setPaths((prev) => [...prev, { id: Math.random().toString(36).slice(2), value: '' }]);

  const dropRow = (id: string) => setPaths((prev) => prev.filter((p) => p.id !== id));

  /**
   * Removing a saved volume destroys whatever is in it, which on a CMS is the
   * client's uploaded files, so it asks for the mount path to be typed out.
   * A row that was only just added, or is still blank, has nothing behind it
   * and goes quietly.
   */
  const requestRemove = (row: { id: string; value: string }) => {
    const path = row.value.trim();
    if (!path || !persisted.current.has(path)) {
      dropRow(row.id);
      return;
    }
    setPendingRemoval({ id: row.id, value: path });
  };

  const updateRow = (id: string, value: string) =>
    setPaths((prev) => prev.map((p) => (p.id === id ? { ...p, value } : p)));

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <Label className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
          Persistent Volumes
        </Label>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-[10px] text-primary hover:text-primary/80"
          onClick={addRow}
        >
          <Plus className="mr-1 h-3 w-3" />
          Add Path
        </Button>
      </div>

      {paths.length > 0 && (
        <div className="space-y-2">
          {paths.map((p) => (
            <div key={p.id} className="flex items-center gap-2">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/30">
                <HardDrive className="h-3.5 w-3.5 text-muted-foreground/50" />
              </div>
              <Input
                placeholder="/app/data"
                value={p.value}
                onChange={(e) => updateRow(p.id, e.target.value)}
                className="h-9 flex-1 bg-background/50 font-mono text-xs focus-visible:ring-1 focus-visible:ring-primary/20"
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-9 w-9 shrink-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                onClick={() => requestRemove(p)}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          ))}
        </div>
      )}

      <ConfirmModal
        open={!!pendingRemoval}
        onOpenChange={(open) => { if (!open) setPendingRemoval(null); }}
        variant="danger"
        title="Delete this volume and its contents?"
        description={
          <>
            Everything stored at{' '}
            <span className="font-mono font-semibold">{pendingRemoval?.value}</span>{' '}
            will be removed from the server when you save. Uploaded files, generated
            assets and anything else written there cannot be recovered.
          </>
        }
        requireTyped={pendingRemoval?.value}
        confirmText="Delete volume"
        onConfirm={() => {
          if (pendingRemoval) dropRow(pendingRemoval.id);
          setPendingRemoval(null);
        }}
      />

      <div className="rounded-lg border border-dashed border-border/60 bg-muted/10 p-3">
        <p className="flex items-center gap-1.5 text-[10px] leading-tight text-muted-foreground">
          <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[9px] font-bold text-primary">
            ?
          </span>
          Paths listed here are mounted from the VPS and survive redeployments. Auto-detected volumes from your Dockerfile are added automatically.
        </p>
      </div>
    </div>
  );
}
