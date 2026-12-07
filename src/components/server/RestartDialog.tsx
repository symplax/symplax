'use client';

import { useState } from 'react';

const API_BASE = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api').replace(/\/api\/?$/, '');
import { AlertTriangle, RefreshCw } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Label } from '@/components/ui/label';
import { showToast } from '@/lib/toast-utils';

interface RestartDialogProps {
  open: boolean;
  onClose: () => void;
  serverId: string;
  onSuccess?: (target: string) => void;
}

const RESTART_TARGETS = [
  { value: 'nginx', label: 'Nginx Web Server', warning: 'Will restart nginx service' },
  { value: 'pm2', label: 'PM2 Processes', warning: 'Will restart all PM2 apps' },
  { value: 'docker', label: 'Docker Service', warning: 'Will restart Docker daemon' },
  { value: 'server', label: 'Entire Server', warning: 'Server will reboot (~30s downtime)' },
];

export default function RestartDialog({ open, onClose, serverId, onSuccess }: RestartDialogProps) {
  const [target, setTarget] = useState('nginx');
  const [loading, setLoading] = useState(false);

  const handleRestart = async () => {
    setLoading(true);

    try {
      const token = localStorage.getItem('token');
      const response = await fetch(`${API_BASE}/api/servers/${serverId}/restart`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ target }),
      });

      const data = await response.json();

      if (!data.success) {
        showToast.error('Operation Failed', data.message || 'Failed to queue restart');
        setLoading(false);
        return;
      }

      const actionId = data.actionId;
      showToast.info(`Restarting ${target}`, 'Waiting for server confirmation...');

      // Poll for result
      let attempts = 0;
      const pollInterval = setInterval(async () => {
        attempts++;
        if (attempts > 20) {
          clearInterval(pollInterval);
          showToast.error('Timeout', 'Agent did not respond in time');
          setLoading(false);
          return;
        }

        const statusRes = await fetch(`${API_BASE}/api/servers/${serverId}/actions/${actionId}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const statusData = await statusRes.json();

        if (statusData.action?.status === 'completed') {
          clearInterval(pollInterval);
          showToast.success('Success', `${target} restarted successfully!`);
          setLoading(false);
          onSuccess?.(target);
          onClose();
        } else if (statusData.action?.status === 'failed') {
          clearInterval(pollInterval);
          showToast.error('Restart Failed', statusData.action.result?.message || 'Agent failed to complete target restart');
          setLoading(false);
        }
      }, 2000);
    } catch (err) {
      showToast.error('Network Error', err instanceof Error ? err.message : 'Failed to reach the server');
      setLoading(false);
    }
  };

  const selectedTarget = RESTART_TARGETS.find((t) => t.value === target);

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Restart Service</DialogTitle>
          <DialogDescription>Choose what to restart on your server</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div>
            <Label htmlFor="target">Restart Target</Label>
            <Select value={target} onValueChange={setTarget}>
              <SelectTrigger id="target">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {RESTART_TARGETS.map((t) => (
                  <SelectItem key={t.value} value={t.value}>
                    {t.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {selectedTarget && (
            <div className="flex items-start gap-2 rounded-lg bg-orange-500/10 p-3 text-sm">
              <AlertTriangle className="mt-0.5 h-4 w-4 text-orange-500" />
              <span className="text-zinc-400">{selectedTarget.warning}</span>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={loading}>
            Cancel
          </Button>
          <Button 
            onClick={handleRestart} 
            disabled={loading} 
            variant="destructive"
            className="focus-ring-pulse"
          >
            {loading ? (
              <>
                <RefreshCw className="mr-2 h-4 w-4 animate-spin" />
                Restarting...
              </>
            ) : (
              'Restart'
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
