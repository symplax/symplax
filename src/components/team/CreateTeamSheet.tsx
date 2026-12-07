'use client';

import { useState } from 'react';
import { Icon } from '@iconify/react';
import {
  Shield,
  Zap,
  Plus,
  Loader2,
  Info,
  Globe,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { ScrollArea } from '@/components/ui/scroll-area';
import { showToast } from '@/lib/toast-utils';
import { useTeam } from '@/hooks/useTeam';
import type { Team } from '@/hooks/useTeam';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess: (team: Team) => void;
}

export default function CreateTeamSheet({ open, onOpenChange, onSuccess }: Props) {
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<{ name?: string }>({});
  const { createTeam } = useTeam();

  // Only the name is asked for. The sheet used to ask for a slug and a
  // description too, but neither was ever sent: the server makes the slug itself
  // and keeps no description.
  const validate = () => {
    const newErrors: { name?: string } = {};
    if (!name.trim()) newErrors.name = 'Team name is required';
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleCreate = async () => {
    if (!validate()) return;
    setSaving(true);
    try {
      const team = await createTeam(name);
      if (team) {
        showToast.success('Team Created', `${team.name} is ready for collaboration.`);
        onSuccess(team);
        handleClose();
      } else {
        showToast.error('Error', 'Failed to create team. Please try again.');
      }
    } catch (err) {
      showToast.error('Error', 'Failed to create team. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const handleClose = () => {
    setName('');
    setErrors({});
    onOpenChange(false);
  };

  return (
    <Sheet open={open} onOpenChange={handleClose}>
      <SheetContent className="flex flex-col gap-0 p-0 sm:max-w-[540px] bg-background backdrop-blur-none">
        <div className="flex h-full flex-col">
          <SheetHeader className="border-b bg-muted/20 p-6">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <Icon icon="ri:team-line" className="h-5 w-5" />
              </div>
              <div>
                <SheetTitle>Create a New Team</SheetTitle>
                <SheetDescription>Collaborate with others on your infrastructure</SheetDescription>
              </div>
            </div>
          </SheetHeader>

          <ScrollArea className="flex-1">
            <div className="space-y-8 p-6 pb-28">
              {/* Form Section */}
              <div className="space-y-4">
                <div className="grid gap-2">
                  <Label htmlFor="team-name">Team Name</Label>
                  <Input
                    id="team-name"
                    placeholder="e.g. Acme Engineering"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className={errors.name ? 'border-destructive' : ''}
                    autoFocus
                  />
                  {errors.name && <p className="text-xs text-destructive">{errors.name}</p>}
                </div>
              </div>

              {/* Educational Section */}
              <div className="rounded-2xl border border-primary/20 bg-primary/5 p-6">
                <h4 className="flex items-center gap-2 text-sm font-bold text-foreground mb-4 uppercase tracking-wider">
                  <Info className="h-4 w-4 text-primary" />
                  How teams work in Symplax
                </h4>
                
                <div className="space-y-4">
                  <div className="flex gap-4">
                    <div className="mt-1 h-5 w-5 shrink-0 rounded-full bg-primary/10 flex items-center justify-center">
                      <Globe className="h-3 w-3 text-primary" />
                    </div>
                    <div>
                      <p className="text-xs font-bold text-foreground">Shared Infrastructure</p>
                      <p className="text-[11px] text-muted-foreground leading-relaxed mt-0.5">
                        All servers, applications, and backups connected to this team are accessible by all members according to their roles.
                      </p>
                    </div>
                  </div>

                  <div className="flex gap-4">
                    <div className="mt-1 h-5 w-5 shrink-0 rounded-full bg-primary/10 flex items-center justify-center">
                      <Shield className="h-3 w-3 text-primary" />
                    </div>
                    <div>
                      <p className="text-xs font-bold text-foreground">RBAC Security</p>
                      <p className="text-[11px] text-muted-foreground leading-relaxed mt-0.5">
                        <span className="text-foreground font-medium underline decoration-primary/30">Admins</span> can manage servers and members. <span className="text-foreground font-medium underline decoration-primary/30">Developers</span> can deploy apps. <span className="text-foreground font-medium underline decoration-primary/30">Viewers</span> have read-only access.
                      </p>
                    </div>
                  </div>

                  <div className="flex gap-4">
                    <div className="mt-1 h-5 w-5 shrink-0 rounded-full bg-primary/10 flex items-center justify-center">
                      <Zap className="h-3 w-3 text-primary" />
                    </div>
                    <div>
                      <p className="text-xs font-bold text-foreground">Real-time Sync</p>
                      <p className="text-[11px] text-muted-foreground leading-relaxed mt-0.5">
                        Experience instant updates and collaborative logs. See who's deploying what in real-time across your entire infrastructure.
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </ScrollArea>

          <SheetFooter className="absolute bottom-0 z-10 flex w-full flex-row items-center gap-4 border-t bg-card p-6">
            <Button
              variant="outline"
              className="flex-1"
              type="button"
              onClick={handleClose}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button
              className="flex-1 focus-ring-pulse"
              onClick={handleCreate}
              disabled={saving}
            >
              {saving ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Creating...
                </>
              ) : (
                <>
                  <Plus className="mr-2 h-4 w-4" />
                  Create Team
                </>
              )}
            </Button>
          </SheetFooter>
        </div>
      </SheetContent>
    </Sheet>
  );
}
