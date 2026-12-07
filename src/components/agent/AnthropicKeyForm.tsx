'use client';

import { useEffect, useState } from 'react';
import { Eye, EyeOff, Loader2 } from 'lucide-react';
import { Icon } from '@iconify/react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { apiCall } from '@/lib/api';
import { showToast } from '@/lib/toast-utils';

export interface AgentKeyStatus { hasKey: boolean; hint: string | null }

/**
 * The person's own Anthropic key for the Agent. Symplax pays for no model, so the
 * Agent works only with one. Checked against Anthropic before it is saved, stored
 * encrypted, and never shown again: only its last four characters come back.
 */
export function AnthropicKeyForm({ onChange }: { onChange?: (s: AgentKeyStatus) => void }) {
  const [status, setStatus] = useState<AgentKeyStatus | null>(null);
  const [value, setValue] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    apiCall<AgentKeyStatus>('/assistant/key').then(setStatus).catch(() => setStatus({ hasKey: false, hint: null }));
  }, []);

  const update = (s: AgentKeyStatus) => { setStatus(s); onChange?.(s); };

  const save = async () => {
    setBusy('save'); setError('');
    try {
      update(await apiCall<AgentKeyStatus>('/assistant/key', { method: 'PUT', body: JSON.stringify({ key: value }) }));
      setValue('');
      showToast.success('Key saved', 'Buddy is ready.');
    } catch (e: any) {
      setError(e?.message || 'Could not save the key.');
    } finally { setBusy(null); }
  };

  const remove = async () => {
    setBusy('remove'); setError('');
    try {
      update(await apiCall<AgentKeyStatus>('/assistant/key', { method: 'DELETE' }));
      showToast.success('Key removed');
    } catch (e: any) {
      setError(e?.message || 'Could not remove the key.');
    } finally { setBusy(null); }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="flex h-10 shrink-0 items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 text-sm sm:w-40">
          <Icon icon="simple-icons:anthropic" className="h-4 w-4" />
          Anthropic
        </div>
        <div className="relative flex-1">
          <Input
            type={show ? 'text' : 'password'}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={status?.hasKey ? `Saved key ending ${status.hint}. Paste a new one to replace it.` : 'sk-ant-...'}
            className="h-10 pr-10 font-mono text-sm"
            autoComplete="off"
            spellCheck={false}
            onKeyDown={(e) => { if (e.key === 'Enter' && value.trim()) void save(); }}
          />
          <button type="button" onClick={() => setShow((v) => !v)} className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground" aria-label={show ? 'Hide key' : 'Show key'}>
            {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          </button>
        </div>
        <Button onClick={save} disabled={!value.trim() || !!busy} className="h-10">
          {busy === 'save' && <Loader2 className="h-4 w-4 animate-spin" />} Save
        </Button>
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <p className="text-xs text-muted-foreground">
        {status?.hasKey
          ? <>Key ending <span className="font-mono">{status.hint}</span> saved. <button type="button" onClick={remove} disabled={!!busy} className="font-medium text-destructive hover:underline">Remove</button></>
          : <>Get one at <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noreferrer" className="font-medium text-primary hover:underline">console.anthropic.com</a>. Stored encrypted.</>}
      </p>
    </div>
  );
}
