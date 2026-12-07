'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Icon } from '@iconify/react';
import { HardDrive, Loader2, Pencil, Plus, Unplug } from 'lucide-react';
import { apiCall } from '@/lib/api';
import { showToast } from '@/lib/toast-utils';
import { Buddy } from '@/components/mascot';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import InstanceBackupCard from '@/components/settings/InstanceBackupCard';
import { Sheet, SheetContent, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

/**
 * Settings > Storage, on a self-hosted install, for its admin: where backups are kept.
 * Laid out like SSH keys and API keys. See server/src/routes/instance-storage.routes.ts.
 */
const SERVICES = [
  { id: 'aws', name: 'AWS S3' },
  { id: 'r2', name: 'Cloudflare R2' },
  { id: 'b2', name: 'Backblaze B2' },
  { id: 'wasabi', name: 'Wasabi' },
  { id: 'spaces', name: 'DigitalOcean Spaces' },
  { id: 'hetzner', name: 'Hetzner' },
  { id: 'other', name: 'Other S3-compatible' },
] as const;
type ServiceId = (typeof SERVICES)[number]['id'];

/** The one thing besides bucket and keys that each service needs. */
const WHERE: Record<ServiceId, { field: 'region' | 'accountId' | 'endpoint'; label: string; placeholder: string }> = {
  aws: { field: 'region', label: 'Region', placeholder: 'eu-central-1' },
  r2: { field: 'accountId', label: 'Account ID', placeholder: 'From your Cloudflare dashboard' },
  b2: { field: 'region', label: 'Region', placeholder: 'us-west-004' },
  wasabi: { field: 'region', label: 'Region', placeholder: 'eu-central-1' },
  spaces: { field: 'region', label: 'Region', placeholder: 'fra1' },
  hetzner: { field: 'region', label: 'Region', placeholder: 'fsn1' },
  other: { field: 'endpoint', label: 'Endpoint', placeholder: 'https://s3.example.com' },
};

type State = {
  source: 'env' | 'dashboard' | null;
  storage: null | { provider: ServiceId; bucket: string; region: string; endpoint: string | null; accessKeyHint: string };
  cloudBackups: number;
};

const serviceName = (id: string) => SERVICES.find((s) => s.id === id)?.name ?? 'S3';

const LOGOS: Partial<Record<ServiceId, string>> = {
  aws: 'logos:aws-s3',
  r2: 'logos:cloudflare-icon',
  b2: 'simple-icons:backblaze',
  wasabi: 'simple-icons:wasabi',
  spaces: 'logos:digital-ocean-icon',
  hetzner: 'simple-icons:hetzner',
};

export default function StorageTab() {
  const [state, setState] = useState<State | null>(null);
  const [open, setOpen] = useState(false);
  const [service, setService] = useState<ServiceId>('aws');
  const [values, setValues] = useState({ bucket: '', region: '', accountId: '', endpoint: '', accessKeyId: '', secretAccessKey: '' });
  const [busy, setBusy] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const [picking, setPicking] = useState(false);

  const load = useCallback(async () => {
    try { setState(await apiCall<State>('/instance/storage')); }
    catch (e) { showToast.error('Could not load storage', e instanceof Error ? e.message : 'Try again.'); }
  }, []);
  useEffect(() => { load(); }, [load]);

  if (!state) {
    return <div className="rounded-2xl border border-border bg-card p-4 sm:p-6"><Skeleton className="h-5 w-40" /><Skeleton className="mt-3 h-4 w-64" /></div>;
  }

  const { storage, source } = state;
  const where = WHERE[service];

  const edit = () => {
    if (storage) {
      setService(storage.provider);
      const account = storage.endpoint?.match(/\/\/([a-f0-9]{32})\.r2\./)?.[1] ?? '';
      setValues({ bucket: storage.bucket, region: storage.region, accountId: account, endpoint: storage.endpoint ?? '', accessKeyId: '', secretAccessKey: '' });
    }
    if (!storage) setValues({ bucket: '', region: '', accountId: '', endpoint: '', accessKeyId: '', secretAccessKey: '' });
    setOpen(true);
  };

  const connect = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      setState(await apiCall<State>('/instance/storage', { method: 'POST', body: JSON.stringify({ provider: service, ...values }) }));
      setOpen(false);
      setValues((v) => ({ ...v, accessKeyId: '', secretAccessKey: '' }));
      showToast.success('Storage connected', 'New backups will be kept there.');
    } catch (e) {
      showToast.error('Could not connect', e instanceof Error ? e.message : 'Try again.');
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    setBusy(true);
    try {
      setState(await apiCall<State>('/instance/storage', { method: 'DELETE' }));
      showToast.success('Storage disconnected', "New backups stay on each server's disk.");
    } catch (e) {
      showToast.error('Could not disconnect', e instanceof Error ? e.message : 'Try again.');
    } finally {
      setBusy(false);
      setConfirmOff(false);
    }
  };

  const field = (name: keyof typeof values, label: string, extra: { placeholder?: string; type?: string } = {}) => (
    <div className="space-y-1.5">
      <Label htmlFor={`storage-${name}`}>{label}</Label>
      <Input id={`storage-${name}`} required autoComplete={extra.type === 'password' ? 'new-password' : 'off'} spellCheck={false}
        value={values[name]} onChange={(e) => setValues((v) => ({ ...v, [name]: e.target.value }))} {...extra} />
    </div>
  );

  const iconButton = 'rounded-xl p-2.5 text-muted-foreground transition-colors sm:rounded-md sm:p-1.5';

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-border bg-card p-4 sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-foreground">Backup Storage</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">Where your backups are kept.</p>
          </div>
          {!storage && (
            <Button size="sm" onClick={edit} className="h-11 w-full shrink-0 gap-1.5 sm:h-9 sm:w-auto">
              <Plus className="h-4 w-4" />
              Connect Storage
            </Button>
          )}
        </div>

        <div className="mt-5">
          {!storage ? (
            <div className="flex flex-col items-center justify-center rounded-xl py-4 text-center">
              <Buddy pose="backups" size={150} className="-mb-9 -mt-6" />
              <p className="mx-auto max-w-xs text-xs text-muted-foreground">
                Backups stay on each server&apos;s own disk. Connect storage so they survive losing a server.
              </p>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-border p-4">
              <div className="flex min-w-0 items-center gap-3.5">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-muted">
                  {LOGOS[storage.provider]
                    ? <Icon icon={LOGOS[storage.provider]!} className="h-5 w-5 text-foreground" />
                    : <HardDrive className="h-4.5 w-4.5 text-muted-foreground" />}
                </div>
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-foreground">{storage.bucket}</p>
                  <p className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                    <span>{serviceName(storage.provider)}</span>
                    <span>·</span>
                    <span className="font-mono">••••{storage.accessKeyHint}</span>
                    {source === 'env' && <><span>·</span><span>Set in .env</span></>}
                  </p>
                </div>
              </div>
              {source !== 'env' && (
                <div className="flex shrink-0 items-center gap-1">
                  <button type="button" onClick={edit} className={`${iconButton} hover:bg-muted hover:text-foreground`} title="Edit" aria-label="Edit storage">
                    <Pencil className="h-4 w-4" />
                  </button>
                  <button type="button" onClick={() => setConfirmOff(true)} className={`${iconButton} hover:bg-red-500/10 hover:text-red-400`} title="Disconnect" aria-label="Disconnect storage">
                    <Unplug className="h-4 w-4" />
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <InstanceBackupCard storageKey={storage ? `${storage.provider}:${storage.bucket}` : ''} />

      <ConfirmModal
        open={confirmOff}
        onOpenChange={setConfirmOff}
        variant="danger"
        title="Disconnect storage?"
        description="New backups will stay on each server's own disk."
        confirmText="Disconnect"
        loading={busy}
        onConfirm={disconnect}
      />

      <Sheet open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }}>
        <SheetContent
          side="right"
          className="flex w-full flex-col sm:max-w-md"
          // The drawer and the dropdown each think they are on top (the app carries two copies of
          // Radix's layer tracking), so one Escape would close both. Close only the dropdown.
          onEscapeKeyDown={(e) => { if (picking) { e.preventDefault(); setPicking(false); } }}
          // A refusal is shown as a toast, outside the drawer: closing the toast must not close it.
          onInteractOutside={(e) => { if ((e.target as Element | null)?.closest?.('[aria-label="Notifications"]')) e.preventDefault(); }}
        >
          <SheetHeader className="border-b border-border pb-4">
            <SheetTitle className="text-base font-bold tracking-tight">{storage ? 'Edit Storage' : 'Connect Storage'}</SheetTitle>
            <p className="text-xs text-muted-foreground">It is tested before it is saved.</p>
          </SheetHeader>
          <form onSubmit={connect} className="flex min-h-0 flex-1 flex-col">
            <div className="flex-1 overflow-y-auto px-1 py-4">
              <div className="grid gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="storage-service">Service</Label>
                  <Select open={picking} onOpenChange={setPicking} value={service} onValueChange={(v) => setService(v as ServiceId)}>
                    <SelectTrigger id="storage-service" className="h-10"><SelectValue /></SelectTrigger>
                    <SelectContent>{SERVICES.map((s) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                {field('bucket', 'Bucket')}
                {field(where.field, where.label, { placeholder: where.placeholder })}
                {field('accessKeyId', 'Access key')}
                {field('secretAccessKey', 'Secret key', { type: 'password' })}
              </div>
            </div>
            <SheetFooter className="border-t border-border pt-4">
              <Button type="submit" className="w-full gap-1.5 font-bold" disabled={busy}>
                {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                {busy ? 'Testing' : storage ? 'Save' : 'Connect'}
              </Button>
            </SheetFooter>
          </form>
        </SheetContent>
      </Sheet>
    </div>
  );
}
