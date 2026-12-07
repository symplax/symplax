'use client';

import { useState } from 'react';
import { Icon } from '@iconify/react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { showToast } from '@/lib/toast-utils';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { useServers } from '@/hooks/useServers';
import { useSshKeys } from '@/hooks/useSshKeys';
import type { Server } from '@/lib/api-types';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import SecurePasswordChangeModal from './SecurePasswordChangeModal';

interface ServerSettingsProps {
  server: Server;
  onDelete: () => void;
}

export default function ServerSettings({ server, onDelete }: ServerSettingsProps) {
  const { updateServer, requestPasswordOtp, loading: serverLoading } = useServers();
  const { keys: sshKeys, addKey, deleteKey, loading: keysLoading } = useSshKeys();
  
  const [name, setName] = useState(server.name);
  const [isUpdatingName, setIsUpdatingName] = useState(false);

  const [isAddingKey, setIsAddingKey] = useState(false);
  const [newKeyName, setNewKeyName] = useState('');
  const [newPublicKey, setNewPublicKey] = useState('');

  const [showKeyConfirm, setShowKeyConfirm] = useState(false);
  const [keyToDelete, setKeyToDelete] = useState<string | null>(null);
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const handleUpdateName = async () => {
    if (name === server.name) return;
    setIsUpdatingName(true);
    const success = await updateServer(server.id, { name });
    setIsUpdatingName(false);
    if (success) {
      showToast.success('Success', 'Server name updated successfully.');
    }
  };

  const handleAddKey = async () => {
    if (!newKeyName || !newPublicKey) return;
    const key = await addKey({ name: newKeyName, publicKey: newPublicKey });
    if (key) {
      setNewKeyName('');
      setNewPublicKey('');
      setIsAddingKey(false);
      showToast.success('Success', 'SSH key added to your account.');
    }
  };

  const handleDeleteKey = async (id: string) => {
    setKeyToDelete(id);
    setShowKeyConfirm(true);
  };

  const confirmDeleteKey = async () => {
    if (!keyToDelete) return;
    const success = await deleteKey(keyToDelete);
    if (success) {
      showToast.success('Deleted', 'SSH key removed.');
      setKeyToDelete(null);
    }
  };

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    showToast.success('Copied', 'IP address copied to clipboard.');
  };

  const timeAgo = (date: string) => {
    const seconds = Math.floor((new Date().getTime() - new Date(date).getTime()) / 1000);
    if (seconds < 60) return 'just now';
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    return `${Math.floor(hours / 24)}d ago`;
  };

  return (
    <div className="grid gap-6">
      {/* General Settings */}
      <div className="rounded-2xl border border-border bg-card p-6 shadow-sm">
        <div className="mb-6 flex items-start gap-4">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-500">
            <Icon icon="mdi:cog-outline" className="h-6 w-6" />
          </div>
          <div>
            <h3 className="text-lg font-bold text-foreground">General Settings</h3>
            <p className="text-sm text-muted-foreground">Core server identifiers and metadata</p>
          </div>
        </div>

        <div className="space-y-5">
          <div className="space-y-2">
            <Label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Server Name</Label>
            <div className="flex gap-2">
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Enter server name"
                className="h-11 rounded-xl border-border bg-muted/50 focus-visible:ring-emerald-500"
              />
              <Button 
                onClick={handleUpdateName} 
                className="h-11 rounded-xl bg-emerald-500 hover:bg-emerald-600 px-6 font-semibold"
                disabled={serverLoading || isUpdatingName || name === server.name}
              >
                {isUpdatingName ? 'Saving...' : 'Save'}
              </Button>
            </div>
          </div>

          <div className="space-y-2">
            <Label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">IP Address</Label>
            <div className="relative group">
              <Input
                value={server.ipAddress}
                readOnly
                className="h-11 rounded-xl border-border bg-muted/30 pr-10 font-mono text-sm"
              />
              <button
                onClick={() => copyToClipboard(server.ipAddress)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-emerald-500 transition-colors"
                title="Copy IP"
              >
                <Icon icon="mdi:content-copy" className="h-4 w-4" />
              </button>
            </div>
          </div>

          {server.os && (
            <div className="space-y-2">
              <Label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Operating System</Label>
              <div className="flex h-11 items-center gap-3 rounded-xl border border-border bg-muted/30 px-3 text-sm text-foreground">
                <Icon icon="logos:linux-tux" className="h-4 w-4" />
                <span>{server.os}</span>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Connection Details */}
      <div className="rounded-2xl border border-border bg-card p-6 shadow-sm">
        <div className="mb-6 flex items-start justify-between">
          <div className="flex items-start gap-4">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-500">
              <Icon icon="mdi:key-outline" className="h-6 w-6" />
            </div>
            <div>
              <h3 className="text-lg font-bold text-foreground">Connection Details</h3>
              <p className="text-sm text-muted-foreground">Manage SSH keys and authentication</p>
            </div>
          </div>
          <Button size="sm" variant="outline" onClick={() => setIsAddingKey(true)} className="mt-1 h-8 gap-1.5 text-xs">
            <Icon icon="mdi:plus" className="h-3.5 w-3.5" />
            Add Key
          </Button>
        </div>

        <div className="space-y-5">
          <div className="space-y-2">
            <Label className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">Account SSH Keys</Label>
            <div className="divide-y divide-border/60 rounded-xl border border-border bg-muted/30 overflow-hidden">
              {sshKeys.length > 0 ? (
                sshKeys.map((key) => (
                  <div key={key.id} className="flex items-center justify-between p-3.5 group hover:bg-muted/50 transition-colors">
                    <div className="flex items-center gap-3">
                      <Icon icon={key.isManaged ? "solar:shield-check-bold-duotone" : "mdi:key-variant"} className={`h-4 w-4 ${key.isManaged ? 'text-emerald-500' : 'text-emerald-500/70'}`} />
                      <span className="text-sm font-medium">{key.name}</span>
                      {key.isManaged && (
                        <span className="rounded-md border border-emerald-500/30 bg-emerald-500/5 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-500">MANAGED</span>
                      )}
                    </div>
                    <div className="flex items-center gap-4">
                      <span className="text-xs text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap">
                        Created {timeAgo(key.createdAt)}
                      </span>
                      <button 
                        onClick={() => handleDeleteKey(key.id)}
                        className="text-muted-foreground hover:text-destructive transition-colors"
                      >
                        <Icon icon="mdi:delete-outline" className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                ))
              ) : (
                <div className="p-8 text-center text-sm text-muted-foreground italic">
                  No SSH keys found in your account.
                </div>
              )}
            </div>
          </div>

          <div className="pt-4 space-y-4">
            <div className="flex items-center justify-between p-4 rounded-xl border border-border bg-muted/30">
              <div className="space-y-1">
                <h4 className="text-sm font-semibold">Root Password</h4>
                <p className="text-xs text-muted-foreground">Change the VPS root password. Requires email verification.</p>
              </div>
              <Button 
                onClick={() => setShowPasswordModal(true)}
                className="h-10 rounded-xl bg-foreground text-background hover:bg-foreground/90 font-bold px-6 shadow-lg shadow-foreground/10"
              >
                <Icon icon="mdi:lock-reset" className="mr-2 h-4 w-4" />
                Change VPS Password
              </Button>
            </div>
            
            <SecurePasswordChangeModal 
              open={showPasswordModal}
              onOpenChange={setShowPasswordModal}
              server={server}
            />
          </div>
        </div>
      </div>

      {/* Advanced */}
      {/* Danger Zone */}
      <div className="overflow-hidden rounded-2xl border border-destructive/20 bg-card shadow-sm">
        <div className="p-6">
          <div className="mb-4 flex items-center gap-3">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-destructive/10">
              <Icon icon="tabler:alert-triangle" className="h-4 w-4 text-destructive" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-foreground">Danger Zone</h3>
              <p className="text-xs text-muted-foreground">Irreversible actions — proceed with caution</p>
            </div>
          </div>

          <div className="flex items-center justify-between rounded-xl border border-destructive/15 bg-destructive/5 px-4 py-3">
            <div className="space-y-0.5">
              <p className="text-sm font-semibold text-foreground">
                {server.isProvisioned ? 'Destroy Server' : 'Remove Server'}
              </p>
              <p className="text-xs text-muted-foreground">
                {server.isProvisioned
                  ? 'Permanently destroys the real VPS and cancels its billing. This cannot be undone.'
                  : 'Removes this server from your dashboard. The actual VPS is not affected.'}
              </p>
            </div>
            <Button variant="destructive" onClick={onDelete} size="sm"
              className="ml-6 shrink-0 rounded-xl px-5 font-semibold">
              {server.isProvisioned ? 'Destroy Server' : 'Remove Server'}
            </Button>
          </div>
        </div>
      </div>


      <ConfirmModal
        open={showKeyConfirm}
        onOpenChange={setShowKeyConfirm}
        variant="danger"
        title="Delete SSH Key?"
        description={
          <>
            This action will remove the key from your account. If this is a <strong>Symplax Managed Key</strong>, you may lose seamless access to your servers.
          </>
        }
        confirmText="Delete Key"
        onConfirm={confirmDeleteKey}
      />

      {/* Add SSH Key Modal */}
      <Dialog open={isAddingKey} onOpenChange={(o) => { if (!o) { setIsAddingKey(false); setNewKeyName(''); setNewPublicKey(''); } }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Add SSH Key</DialogTitle>
            <DialogDescription>Add a public key to your account for server access.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 pt-2">
            <div className="space-y-2">
              <Label>Key Name</Label>
              <Input value={newKeyName} onChange={(e) => setNewKeyName(e.target.value)}
                placeholder="e.g. My MacBook Pro" autoFocus />
            </div>
            <div className="space-y-2">
              <Label>Public Key</Label>
              <textarea value={newPublicKey} onChange={(e) => setNewPublicKey(e.target.value)}
                placeholder="ssh-rsa AAAAB3Nza..."
                className="w-full min-h-[120px] rounded-lg border border-border bg-background p-3 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-ring resize-none" />
            </div>
            <div className="flex gap-2 pt-1">
              <Button variant="outline" className="flex-1" onClick={() => { setIsAddingKey(false); setNewKeyName(''); setNewPublicKey(''); }}>
                Cancel
              </Button>
              <Button className="flex-1" onClick={handleAddKey} disabled={keysLoading || !newKeyName || !newPublicKey}>
                {keysLoading ? 'Adding…' : 'Add Key'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
