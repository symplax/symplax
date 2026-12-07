'use client';

import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ENGINE_VERSIONS, hasVersionChoice } from '@/lib/db-engine-versions';

/**
 * The version picker. Always on the form so the layout does not jump: disabled
 * until an engine is chosen, and again for an engine with only one version, where
 * it just shows that version.
 * Fixed once the database exists: changing an image tag does not upgrade a
 * database, the new version refuses the old data directory.
 */
export function DbVersionField({
  engineId,
  value,
  onChange,
}: {
  engineId: string | undefined | null;
  value: string;
  onChange: (v: string) => void;
}) {
  const versions = engineId ? ENGINE_VERSIONS[engineId] ?? [] : [];
  return (
    <div className="grid gap-2 w-36 shrink-0">
      <Label>Version</Label>
      <Select value={value} onValueChange={onChange} disabled={!hasVersionChoice(engineId)}>
        <SelectTrigger className="h-10">
          <SelectValue placeholder="Version" />
        </SelectTrigger>
        <SelectContent>
          {versions.map((v) => (
            <SelectItem key={v} value={v}>
              {v}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
