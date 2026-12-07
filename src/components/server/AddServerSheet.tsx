'use client';

import { useState, useEffect, useRef } from 'react';
import {
  Check,
  ChevronRight,
  Loader2,
  Lock,
  Key,
  ChevronDown,
  ChevronUp,
  AlertCircle,
  ArrowLeft,
  Plus,
  Tag,
  Globe,
  User,
  Hash,
  type LucideIcon,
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
import { Buddy } from '@/components/mascot';
import { useServers } from '@/hooks/useServers';
import { useSshKeys } from '@/hooks/useSshKeys';
import { useSocket } from '@/context/SocketContext';
import { showToast } from '@/lib/toast-utils';
import Image from 'next/image';

// ─── Types ───────────────────────────────────────────────────────────────────

interface FormData {
  serverName: string;
  serverIp: string;
  sshUser: string;
  authMethod: 'password' | 'ssh-key';
  sshPassword: string;
  privateKey: string;
  sshKeyId: string;
  sshPort: string;
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess: () => void;
  onPlanLimit?: (data: any) => void;
  teamId?: string | null;
}

const STEPS = ['Connect', 'Confirm'];

// ─── Component ───────────────────────────────────────────────────────────────

export default function AddServerSheet({ open, onOpenChange, onSuccess, onPlanLimit, teamId }: Props) {
  const [step, setStep] = useState(0);
  const [form, setForm] = useState<FormData>({
    serverName: '',
    serverIp: '',
    sshUser: 'root',
    authMethod: 'password',
    sshPassword: '',
    privateKey: '',
    sshKeyId: '',
    sshPort: '22',
  });
  const [errors, setErrors] = useState<Partial<Record<keyof FormData, string>>>({});
  const [connectStatus, setConnectStatus] = useState<'idle' | 'testing' | 'error'>('idle');
  const [connectError, setConnectError] = useState('');
  const [saving, setSaving] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const { testServerConnection, createServer } = useServers(teamId);
  const { keys: availableKeys, loading: loadingKeys } = useSshKeys();
  const { socket } = useSocket();

  const hasAutoSelected = useRef(false);

  // Handle auto-selection of managed key when drawer opens
  useEffect(() => {
    if (open && availableKeys.length > 0 && !hasAutoSelected.current) {
      // Auto-select managed key if it exists and no key is selected
      const managed = availableKeys.find((k: any) => k.isManaged);
      if (managed && !form.sshKeyId && !form.privateKey) {
        setForm(f => ({ 
          ...f, 
          sshKeyId: managed.id
        }));
        hasAutoSelected.current = true;
      }
    }
    
    // Reset the flag when the drawer closes
    if (!open) {
      hasAutoSelected.current = false;
    }
  }, [open, availableKeys, form.sshKeyId, form.privateKey]);

  const update = (patch: Partial<FormData>) => {
    setForm((f) => ({ ...f, ...patch }));
    const cleared = Object.fromEntries(Object.keys(patch).map((k) => [k, '']));
    setErrors((e) => ({ ...e, ...cleared }));
    if (!['serverName'].some((k) => k in patch)) {
      setConnectStatus('idle');
    }
  };

  const validate = (): boolean => {
    const newErrors: Partial<Record<keyof FormData, string>> = {};
    if (!form.serverName.trim()) newErrors.serverName = 'Server name is required';
    const ipv4Regex = /^(\d{1,3}\.){3}\d{1,3}$/;
    const domainRegex =
      /^[a-zA-Z0-9][a-zA-Z0-9-]{0,61}[a-zA-Z0-9]?(\.[a-zA-Z0-9][a-zA-Z0-9-]{0,61}[a-zA-Z0-9]?)*$/;
    if (!form.serverIp.trim()) {
      newErrors.serverIp = 'IP address or domain is required';
    } else if (!ipv4Regex.test(form.serverIp) && !domainRegex.test(form.serverIp)) {
      newErrors.serverIp = 'Invalid IP address or domain';
    }
    if (!form.sshUser.trim()) newErrors.sshUser = 'SSH username is required';
    if (form.authMethod === 'password' && !form.sshPassword.trim())
      newErrors.sshPassword = 'Password is required';
    if (form.authMethod === 'ssh-key' && !form.privateKey.trim() && !form.sshKeyId)
      newErrors.privateKey = 'Please select a key or provide a private key';
    const portNum = parseInt(form.sshPort, 10);
    if (isNaN(portNum) || portNum < 1 || portNum > 65535)
      newErrors.sshPort = 'Invalid port (1–65535)';
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleContinue = async () => {
    if (!validate()) return;
    setConnectStatus('testing');
    setConnectError('');
    try {
      const result = await testServerConnection({
        ipAddress: form.serverIp,
        port: parseInt(form.sshPort, 10),
        username: form.sshUser,
        authMethod: form.authMethod,
        password: form.authMethod === 'password' ? form.sshPassword : undefined,
        privateKey: form.authMethod === 'ssh-key' ? (form.privateKey || undefined) : undefined,
        sshKeyId: form.authMethod === 'ssh-key' ? (form.sshKeyId || undefined) : undefined,
      });
      if (result.success) {
        setConnectStatus('idle');
        setStep(1);
      } else {
        const message = 'Connection failed — check your IP, credentials, and firewall rules.';
        setConnectStatus('error');
        setConnectError(message);
        showToast.error('Connection failed', message);
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Connection failed — check your IP, credentials, and firewall rules.';
      setConnectStatus('error');
      setConnectError(message);
      showToast.error('Connection failed', message);
    }
  };

  const handleConnect = () => {
    if (saving) return; // guards against a double click while we're waiting to close
    setSaving(true);

    const payload = {
      name: form.serverName,
      ipAddress: form.serverIp,
      port: parseInt(form.sshPort, 10),
      username: form.sshUser,
      authMethod: form.authMethod,
      password: form.authMethod === 'password' ? form.sshPassword : undefined,
      privateKey: form.authMethod === 'ssh-key' ? (form.privateKey || undefined) : undefined,
      sshKeyId: form.authMethod === 'ssh-key' ? (form.sshKeyId || undefined) : undefined,
    };

    // Provisioning runs on the backend for as long as the remote bootstrap
    // takes (installing packages, generating a TLS cert, starting the
    // agent), 20-30s or more, but the server row is created (and broadcast
    // over the "server:created" socket event the servers list already
    // listens for) within about a second. Closing the instant the button is
    // clicked raced that broadcast - this sheet's own onSuccess() refetch
    // could land and overwrite the list with a stale snapshot from before
    // the row existed, right after the socket handler had already added it.
    // Waiting for the matching event instead means we only close once the
    // row is genuinely there, typically ~1s, not the full 20-30s+ wait.
    let settled = false;
    const finishSuccess = () => {
      if (settled) return;
      settled = true;
      socket?.off('server:created', onCreated);
      clearTimeout(fallbackTimer);
      showToast.success('Connecting', `${form.serverName} is being set up. This will take a moment.`);
      handleClose();
      onSuccess();
    };

    const onCreated = (newServer: any) => {
      if (newServer?.name === payload.name && newServer?.ipAddress === payload.ipAddress) {
        finishSuccess();
      }
    };
    socket?.on('server:created', onCreated);

    // Socket could be disconnected, or the event could simply be missed -
    // don't leave the sheet stuck open forever waiting for it. By this point
    // the row would already exist if creation succeeded at all.
    const fallbackTimer = setTimeout(finishSuccess, 4000);

    createServer(payload).catch((err) => {
      if (settled) return; // already closed via the socket event or fallback
      settled = true;
      socket?.off('server:created', onCreated);
      clearTimeout(fallbackTimer);

      if ((err as any).error === 'PLAN_LIMIT_REACHED' && onPlanLimit) {
        onPlanLimit((err as any).responseData);
        handleClose();
        return;
      }
      // apiCall's err.message is only ever the generic top-level label
      // (e.g. "VPS Provisioning failed") - the actually-useful text for
      // errors like this lives on err.details instead (confirmed live:
      // a customer only ever saw the generic string, never "Symplax
      // needs root access..."). Prefer it when it's a plain string.
      const details = (err as any).details;
      const message =
        typeof details === 'string' && details.trim()
          ? details
          : err instanceof Error
            ? err.message
            : 'Something went wrong';
      showToast.error('Error', message);
      setSaving(false);
    });
  };

  const handleClose = () => {
    setStep(0);
    setForm({
      serverName: '',
      serverIp: '',
      sshUser: 'root',
      authMethod: 'password',
      sshPassword: '',
      privateKey: '',
      sshKeyId: '',
      sshPort: '22',
    });
    setErrors({});
    setConnectStatus('idle');
    setConnectError('');
    setSaving(false);
    setShowAdvanced(false);
    onOpenChange(false);
  };

  return (
    <Sheet open={open} onOpenChange={handleClose}>
      <SheetContent className="flex flex-col gap-0 p-0 sm:max-w-[540px]">
        <div className="flex h-full flex-col">
          {/* Header , matches app drawer */}
          <SheetHeader className="border-b bg-muted/20 p-6">
            <SheetTitle>Connect a Server</SheetTitle>
            <SheetDescription>Secure SSH connection to your VPS</SheetDescription>

            {/* Step indicator */}
            <div className="mt-3 flex items-center gap-2">
              {STEPS.map((label, i) => (
                <div key={label} className="flex items-center gap-2">
                  <div className="flex items-center gap-1.5">
                    <div
                      className={`flex h-6 w-6 items-center justify-center rounded-full text-xs font-medium transition-all ${
                        i < step
                          ? 'bg-primary text-primary-foreground'
                          : i === step
                            ? 'border border-primary text-primary'
                            : 'border border-border text-muted-foreground'
                      }`}
                    >
                      {i < step ? <Check className="h-3 w-3" /> : i + 1}
                    </div>
                    <span
                      className={`text-xs ${i === step ? 'font-medium text-foreground' : 'text-muted-foreground'}`}
                    >
                      {label}
                    </span>
                  </div>
                  {i < STEPS.length - 1 && (
                    <ChevronRight className="h-3 w-3 text-muted-foreground" />
                  )}
                </div>
              ))}
            </div>
          </SheetHeader>

          {/* Scrollable body - step 1 (the confirm summary) never needs to
              scroll, and Radix ScrollArea's Viewport wraps children in an
              internal `display: table` div for scroll measurement, which
              breaks percentage heights like min-h-full on a direct child.
              Rendering it as a plain flex-1 sibling instead of inside
              ScrollArea sidesteps that entirely and lets justify-center
              actually resolve against the real available height. */}
          {step === 0 ? (
            <ScrollArea className="flex-1">
              <div className="space-y-5 p-6 pb-28">
                <Step1Connect
                  form={form}
                  errors={errors}
                  update={update}
                  showAdvanced={showAdvanced}
                  setShowAdvanced={setShowAdvanced}
                  connectStatus={connectStatus}
                  connectError={connectError}
                  availableKeys={availableKeys}
                  loadingKeys={loadingKeys}
                />
              </div>
            </ScrollArea>
          ) : (
            <div className="flex flex-1 flex-col justify-center p-6 pb-28">
              <Step2Confirm form={form} />
            </div>
          )}

          {/* Sticky footer , matches app drawer */}
          <SheetFooter className="absolute bottom-0 z-10 flex w-full flex-row items-center gap-4 border-t bg-card p-6">
            {step === 0 ? (
              <>
                <Button
                  variant="outline"
                  className="flex-1"
                  type="button"
                  onClick={handleClose}
                  disabled={connectStatus === 'testing'}
                >
                  Cancel
                </Button>
                <Button
                  className="flex-1 focus-ring-pulse"
                  onClick={handleContinue}
                  disabled={connectStatus === 'testing'}
                >
                  {connectStatus === 'testing' ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      Verifying...
                    </>
                  ) : (
                    <>
                      Continue
                      <ChevronRight className="ml-1.5 h-4 w-4" />
                    </>
                  )}
                </Button>
              </>
            ) : (
              <>
                <Button
                  variant="outline"
                  className="flex-1"
                  type="button"
                  onClick={() => setStep(0)}
                  disabled={saving}
                >
                  <ArrowLeft className="mr-1.5 h-4 w-4" />
                  Back
                </Button>
                <Button 
                  className="flex-1 focus-ring-pulse" 
                  onClick={handleConnect} 
                  disabled={saving}
                >
                  {saving ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <Plus className="mr-2 h-4 w-4" />
                  )}
                  {saving ? 'Connecting...' : 'Connect Server'}
                </Button>
              </>
            )}
          </SheetFooter>
        </div>
      </SheetContent>
    </Sheet>
  );
}

// ─── Step 1 body ──────────────────────────────────────────────────────────────

function Step1Connect({
  form,
  errors,
  update,
  showAdvanced,
  setShowAdvanced,
  connectStatus,
  connectError,
  availableKeys,
  loadingKeys,
}: {
  form: FormData;
  errors: Partial<Record<keyof FormData, string>>;
  update: (patch: Partial<FormData>) => void;
  showAdvanced: boolean;
  setShowAdvanced: (v: boolean) => void;
  connectStatus: 'idle' | 'testing' | 'error';
  connectError: string;
  availableKeys: any[];
  loadingKeys: boolean;
}) {
  return (
    <div className="space-y-4">
      <Field label="Server name" required error={errors.serverName}>
        <Input
          placeholder="My Production VPS"
          value={form.serverName}
          onChange={(e) => update({ serverName: e.target.value })}
          className={errors.serverName ? 'border-destructive' : ''}
          autoFocus
        />
      </Field>

      <Field label="IP address or domain" required error={errors.serverIp}>
        <Input
          placeholder="192.168.1.100 or server.example.com"
          value={form.serverIp}
          onChange={(e) => update({ serverIp: e.target.value })}
          className={errors.serverIp ? 'border-destructive' : ''}
        />
      </Field>

      <Field label="SSH username" required error={errors.sshUser}>
        <Input
          placeholder="root"
          value={form.sshUser}
          onChange={(e) => update({ sshUser: e.target.value })}
          className={errors.sshUser ? 'border-destructive' : ''}
        />
      </Field>

      <div className="space-y-2">
        <Label>Authentication</Label>
        <div className="grid grid-cols-2 gap-2">
          {(['password', 'ssh-key'] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => update({ authMethod: m })}
              className={`flex items-center justify-center gap-1.5 rounded-md border px-3 py-2 text-sm transition-all ${
                form.authMethod === m
                  ? 'border-primary bg-primary/5 font-medium text-foreground'
                  : 'border-border text-muted-foreground hover:border-primary/40'
              }`}
            >
              {m === 'password' ? (
                <Lock className="h-3.5 w-3.5" />
              ) : (
                <Key className="h-3.5 w-3.5" />
              )}
              {m === 'password' ? 'Password' : 'SSH Key'}
            </button>
          ))}
        </div>
      </div>

      {form.authMethod === 'password' && (
        <Field label="Password" required error={errors.sshPassword}>
          {/* The root password of someone else's machine, not a login to
              Symplax. type=password is what makes Chrome read this and the
              username above it as a sign-in form: it offers saved Symplax
              accounts here, and on submit asks to UPDATE the saved Symplax
              password with the SSH one. Accepting that would overwrite the
              account password with a server credential.

              autocomplete="new-password" does not prevent it, because the
              heuristic keys off the field type. So this is a text field with
              the masking done in CSS, which looks identical and is invisible
              to the password manager. The data- attributes say the same to
              1Password, LastPass and Bitwarden, which ignore autocomplete. */}
          <Input
            type="text"
            name="ssh-credential"
            placeholder="••••••••"
            value={form.sshPassword}
            onChange={(e) => update({ sshPassword: e.target.value })}
            autoComplete="off"
            spellCheck={false}
            data-1p-ignore
            data-lpignore="true"
            data-bwignore
            style={{ WebkitTextSecurity: 'disc' } as React.CSSProperties}
            className={errors.sshPassword ? 'border-destructive' : ''}
          />
        </Field>
      )}

      {form.authMethod === 'ssh-key' && (
        <div className="space-y-4 rounded-xl border border-border bg-muted/20 p-4">
          <div className="space-y-2">
            <Label className="text-xs text-muted-foreground uppercase tracking-wider">Select Account Key</Label>
            <div className="relative">
              <select
                value={form.sshKeyId}
                onChange={(e) => update({ sshKeyId: e.target.value, privateKey: '' })}
                className="w-full appearance-none rounded-md border border-input bg-background pl-10 pr-10 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
                disabled={loadingKeys}
              >
                <option value="">Paste a custom private key...</option>
                {availableKeys.map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.name} {k.isManaged ? '(Symplax Managed)' : ''}
                  </option>
                ))}
              </select>
              <div className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground">
                <Key className="h-4 w-4" />
              </div>
              <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-muted-foreground">
                <ChevronDown className="h-4 w-4" />
              </div>
            </div>
          </div>

          {!form.sshKeyId && (
            <Field label="Custom Private Key" required error={errors.privateKey}>
              <textarea
                placeholder={`-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA...\n-----END RSA PRIVATE KEY-----`}
                value={form.privateKey}
                onChange={(e) => update({ privateKey: e.target.value })}
                className={`flex min-h-[120px] w-full rounded-md border ${
                  errors.privateKey ? 'border-destructive' : 'border-input'
                } bg-background px-3 py-2 font-mono text-xs ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2`}
              />
            </Field>
          )}

          {form.sshKeyId && availableKeys.find(k => k.id === form.sshKeyId)?.isManaged && (
            <div className="flex items-center gap-2 rounded-lg bg-primary/5 px-3 py-2 text-[11px] text-primary font-medium">
              <Image src="/symplax-icon.png" alt="Symplax" width={16} height={16} className="object-contain" />
              Symplax Managed Key will be used for authentication.
            </div>
          )}
        </div>
      )}

      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-7 w-full text-[10px] uppercase tracking-wider"
        onClick={() => setShowAdvanced(!showAdvanced)}
      >
        {showAdvanced ? 'Hide' : 'Show'} Advanced Settings
        {showAdvanced ? (
          <ChevronUp className="ml-1.5 h-3 w-3" />
        ) : (
          <ChevronDown className="ml-1.5 h-3 w-3" />
        )}
      </Button>

      {showAdvanced && (
        <div className="rounded-lg bg-muted/30 p-4 animate-in fade-in zoom-in-95">
          <Field label="SSH Port" error={errors.sshPort}>
            <Input
              type="number"
              value={form.sshPort}
              onChange={(e) => update({ sshPort: e.target.value })}
              className={`w-32 ${errors.sshPort ? 'border-destructive' : ''}`}
            />
          </Field>
        </div>
      )}

      {connectStatus === 'error' && (
        <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2.5">
          <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0 text-destructive" />
          <p className="text-xs text-destructive">{connectError}</p>
        </div>
      )}
    </div>
  );
}

// ─── Step 2 body ──────────────────────────────────────────────────────────────

function Step2Confirm({ form }: { form: FormData }) {
  return (
    <div className="space-y-5">
      <div className="flex flex-col items-center gap-2 py-4 text-center">
        <div className="flex h-16 w-16 items-center justify-center overflow-hidden rounded-2xl">
          <Buddy pose="email-verified" size={150} className="mt-4" />
        </div>
        <p className="text-sm font-medium text-foreground">Connection verified!</p>
        <p className="text-xs text-muted-foreground">Review your configuration before saving.</p>
      </div>

      <div className="divide-y divide-border rounded-xl border border-border bg-muted/10">
        <Row icon={Tag} label="Server name" value={form.serverName} />
        <Row icon={Globe} label="IP / Domain" value={form.serverIp} />
        <Row icon={User} label="SSH user" value={form.sshUser} />
        <Row icon={Hash} label="SSH port" value={form.sshPort} />
        <Row
          icon={form.authMethod === 'ssh-key' ? Key : Lock}
          label="Authentication"
          value={form.authMethod === 'ssh-key' ? 'SSH Key' : 'Password'}
        />
      </div>
    </div>
  );
}

// ─── Helpers ───────────────────────────────────────────────────────────────

function Field({
  label,
  required,
  error,
  children,
}: {
  label: string;
  required?: boolean;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid gap-2">
      <Label>
        {label}
        {required && <span className="ml-0.5 text-destructive">*</span>}
      </Label>
      {children}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

function Row({
  icon: Icon,
  label,
  value,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
      <span className="flex items-center gap-2 text-muted-foreground">
        <Icon className="h-3.5 w-3.5 shrink-0" />
        {label}
      </span>
      <span className="truncate font-medium text-foreground">{value}</span>
    </div>
  );
}
