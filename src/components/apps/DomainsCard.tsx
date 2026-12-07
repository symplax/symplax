'use client';

import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, ArrowRight, CheckCircle2, Clock, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { blockerNote } from '@/lib/domain-notes';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { apiCall } from '@/lib/api';
import { showToast } from '@/lib/toast-utils';
import { isTemporaryDomain } from '@/lib/free-domain';


/**
 * Every address an app answers on, one row each: its free subdomain, its
 * custom domain, and that domain's www half, which redirects to it.
 *
 * Laid out like Vercel's domain list, because that is what people moving here
 * already know: a status per row, Refresh and Edit on the right, editing inside
 * the row, and the DNS record to create shown under any row that is not set up.
 *
 * Status is checked, never read off the app: sslEnabled only means certbot once
 * issued a certificate, and DNS is not knowable from the browser at all.
 */

export interface DnsRecordShape { type: string; name: string; value: string; full: string }
interface DomainStatus {
  domain: string | null;
  subdomain: string | null;
  isCustom: boolean;
  serverIp: string | null;
  requiredRecord: DnsRecordShape | null;
  resolvedTo: string[];
  pointsHere: boolean;
  /** Proxied by Cloudflare, which hides where the record really points. */
  behindCloudflare?: boolean;
  httpsWorking: boolean;
  /** Other things that stop a certificate even when the A record is right. */
  ipv6?: string[];
  caaBlocked?: boolean;
  /** Why the last certificate request failed. */
  lastError?: string | null;
  certificateExpiresAt?: string | null;
  redirectWww?: boolean;
  alias?: {
    name: string; redirectsTo: string; requiredRecord: DnsRecordShape;
    resolvedTo: string[]; pointsHere: boolean; httpsWorking: boolean; needsAgentUpdate: boolean;
    ipv6?: string[]; caaBlocked?: boolean;
  } | null;
}

type State = 'valid' | 'pending' | 'invalid' | 'checking';


const HOST = /^(?=.{1,253}$)([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$/;
const cleanHost = (v: string) => v.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');

/** The other half of a root domain, mirrored from the API's rule for the "Add" row. */
function otherHalf(domain: string): string | null {
  const labels = domain.split('.');
  const isRoot = (l: string[]) => l.length === 2 || (l.length === 3 && l[2].length === 2 && ['co', 'com', 'org', 'net', 'gov', 'edu', 'ac', 'ltd', 'plc', 'sch', 'mil', 'nom', 'me'].includes(l[1]));
  if (labels[0] === 'www') return isRoot(labels.slice(1)) ? labels.slice(1).join('.') : null;
  return isRoot(labels) ? `www.${domain}` : null;
}

export function DomainsCard({ deploymentId, subdomain, onSaved }: {
  deploymentId: string;
  subdomain: string | null;
  onSaved: () => void;
}) {
  const [status, setStatus] = useState<DomainStatus | null>(null);
  const [checking, setChecking] = useState(true);
  const [editing, setEditing] = useState<'domain' | 'alias' | 'add' | null>(null);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const refresh = useCallback(async () => {
    setChecking(true);
    try {
      setStatus(await apiCall<DomainStatus>(`/deployments/${deploymentId}/domain-status`));
    } catch {
      setStatus(null);
    } finally {
      setChecking(false);
    }
  }, [deploymentId]);

  useEffect(() => { void refresh(); }, [refresh]);

  // While a name is still on its way, keep looking, so the row turns green on
  // its own. Quiet: no spinner, and a failed look keeps what is on screen.
  const settled = !status?.domain || !status.isCustom || (status.httpsWorking && (!status.alias || status.alias.httpsWorking || !status.alias.pointsHere));
  useEffect(() => {
    if (settled) return;
    const timer = setInterval(() => {
      apiCall<DomainStatus>(`/deployments/${deploymentId}/domain-status`).then(setStatus).catch(() => {});
    }, 20_000);
    return () => clearInterval(timer);
  }, [settled, deploymentId]);

  const patch = async (data: Record<string, unknown>, done: string) => {
    setSaving(true);
    try {
      await apiCall(`/deployments/${deploymentId}`, { method: 'PATCH', body: JSON.stringify(data) });
      showToast.success('Saved', done);
      setEditing(null);
      onSaved();
      await refresh();
    } catch (e) {
      showToast.error('Not saved', (e as Error)?.message || 'Could not change the domain. Try again.');
    } finally {
      setSaving(false);
    }
  };

  const saveDomain = () => {
    const host = cleanHost(draft);
    if (!HOST.test(host)) return showToast.error('Not a domain', 'Use something like example.com or app.example.com.');
    void patch({ domain: host }, `${host} is now this app's domain.`);
  };

  const custom = status?.isCustom ? status.domain : null;
  const alias = status?.alias ?? null;
  const addable = custom && status?.redirectWww === false ? otherHalf(custom) : null;

  const customState: State = checking && !status ? 'checking' : status?.httpsWorking ? 'valid' : status?.caaBlocked ? 'invalid' : status?.pointsHere ? 'pending' : 'invalid';
  const customLabel = customState === 'valid' ? 'Valid Configuration'
    : customState === 'checking' ? 'Checking'
    : status?.caaBlocked ? 'Certificate blocked'
    : customState === 'pending' ? (status?.lastError ? 'Certificate failed, retrying' : 'Issuing certificate')
    : 'Waiting for DNS';
  const aliasState: State = !alias ? 'checking' : alias.httpsWorking && alias.pointsHere ? 'valid' : alias.pointsHere ? 'pending' : 'invalid';

  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
      <div className="flex items-center justify-between gap-3 border-b border-border/60 px-5 py-3.5">
        <p className="text-sm font-semibold text-foreground">Domains</p>
        {!custom && editing !== 'add' && (
          <Button size="sm" className="h-8 text-xs" onClick={() => { setDraft(''); setEditing('add'); }}>Add domain</Button>
        )}
      </div>

      <div className="divide-y divide-border/60">
        {editing === 'add' && (
          <div className="space-y-3 px-5 py-4">
            <label htmlFor="add-domain" className="text-xs font-medium text-muted-foreground">Domain</label>
            <Input id="add-domain" autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="example.com"
              onKeyDown={(e) => { if (e.key === 'Enter') saveDomain(); }} className="h-9 text-sm" />
            <p className="text-[11px] text-muted-foreground">Adding example.com also sets up www.example.com, redirecting to it.</p>
            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setEditing(null)}>Cancel</Button>
              <Button size="sm" className="h-8 text-xs" disabled={saving || !draft.trim()} onClick={saveDomain}>
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Add'}
              </Button>
            </div>
          </div>
        )}

        {/* The custom domain */}
        {custom && (
          <Row
            name={custom}
            state={customState}
            label={customLabel}
            tag="Serves this app"
            checking={checking}
            onRefresh={refresh}
            onEdit={() => { setDraft(custom); setEditing(editing === 'domain' ? null : 'domain'); }}
          >
            {editing === 'domain' ? (
              <EditPanel
                draft={draft} setDraft={setDraft} saving={saving}
                onSave={saveDomain} onCancel={() => setEditing(null)} onRemove={() => setConfirmRemove(true)}
              />
            ) : customState !== 'valid' && status?.requiredRecord ? (
              <Records
                record={status.requiredRecord}
                note={
                  status.pointsHere
                    ? blockerNote(custom, status) ?? `${custom} points at this server. Its certificate is being issued, usually within a couple of minutes.`
                    : status.behindCloudflare
                      ? `${custom} goes through Cloudflare's proxy, so Symplax cannot see where it points. In Cloudflare, its A record should be the value below.`
                    : status.resolvedTo.length
                      ? `${custom} points at ${status.resolvedTo.join(', ')}, not this server. Change it to the record below. A CNAME will not work: the certificate is issued on this server, so the domain has to reach it directly.`
                      : `Add this record at your DNS provider. It can take a few minutes to reach everyone.`
                }
              />
            ) : customState === 'valid' && status?.certificateExpiresAt ? (
              <p className="text-xs text-muted-foreground">
                Certificate renews automatically. Expires {new Date(status.certificateExpiresAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}.
              </p>
            ) : null}
          </Row>
        )}

        {/* Its www half, redirecting to it */}
        {custom && alias && (
          <Row
            name={alias.name}
            state={alias.needsAgentUpdate ? 'invalid' : aliasState}
            label={alias.needsAgentUpdate ? 'Needs an agent update' : aliasState === 'valid' ? 'Valid Configuration' : aliasState === 'pending' ? 'Issuing certificate' : 'Not set up yet'}
            tag={<><ArrowRight className="h-3 w-3" /> {custom} <span className="text-muted-foreground/60">301</span></>}
            checking={checking}
            onRefresh={refresh}
            onEdit={() => setEditing(editing === 'alias' ? null : 'alias')}
          >
            {editing === 'alias' ? (
              <div className="space-y-3">
                <p className="text-xs text-muted-foreground">
                  Visitors to <span className="font-medium text-foreground">{alias.name}</span> are sent to <span className="font-medium text-foreground">{custom}</span> with a permanent (301) redirect, keeping the page they asked for.
                </p>
                <div className="flex items-center justify-between gap-2">
                  <Button variant="destructive" size="sm" className="h-8 text-xs" disabled={saving}
                    onClick={() => void patch({ redirectWww: false }, `${alias.name} no longer redirects.`)}>Remove</Button>
                  <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => setEditing(null)}>Cancel</Button>
                </div>
              </div>
            ) : alias.needsAgentUpdate ? (
              <p className="text-xs text-muted-foreground">Update this server&apos;s agent from its Settings, and {alias.name} starts redirecting.</p>
            ) : aliasState !== 'valid' ? (
              <Records
                record={alias.requiredRecord}
                note={
                  alias.pointsHere
                    ? blockerNote(alias.name, alias) ?? `${alias.name} points at this server. Its certificate is being issued, usually within ten minutes.`
                    : alias.resolvedTo.length
                      ? `${alias.name} points at ${alias.resolvedTo.join(', ')}, not this server. Change it to the record below.`
                      : `Optional. Add this record so ${alias.name} works too. ${custom} works without it.`
                }
              />
            ) : null}
          </Row>
        )}

        {/* Turned off: offer it back */}
        {addable && (
          <div className="flex items-center justify-between gap-3 px-5 py-3.5">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-muted-foreground">{addable}</p>
              <p className="text-xs text-muted-foreground/70">Not redirecting to {custom}</p>
            </div>
            <Button variant="outline" size="sm" className="h-8 text-xs" disabled={saving}
              onClick={() => void patch({ redirectWww: true }, `${addable} now redirects to ${custom}.`)}>Add redirect</Button>
          </div>
        )}

        {/* The free address, ours and always there */}
        {subdomain && (
          isTemporaryDomain(subdomain)
            ? <Row name={subdomain} state="valid" label="Works now, but rests on a free public service. Add your own domain for an address that lasts." tag="Temporary address" checking={checking} onRefresh={refresh} />
            : <Row name={subdomain} state="valid" label="Valid Configuration" tag="Free address" checking={checking} onRefresh={refresh} />
        )}
      </div>

      <ConfirmModal
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        variant="danger"
        title={`Remove ${custom}?`}
        description={`The app stops answering on ${custom}${alias ? ` and ${alias.name}` : ''}. It stays reachable at ${subdomain ?? 'its free address'}.`}
        confirmText="Remove"
        loading={saving}
        onConfirm={async () => {
          await patch({ domain: subdomain ?? null }, `${custom} removed.`);
          setConfirmRemove(false);
        }}
      />
    </div>
  );
}

function Row({ name, state, label, tag, checking, onRefresh, onEdit, children }: {
  name: string; state: State; label: string; tag: React.ReactNode; checking: boolean;
  onRefresh: () => void; onEdit?: () => void; children?: React.ReactNode;
}) {
  const icon = state === 'valid'
    ? <CheckCircle2 className="h-5 w-5 text-primary" />
    : state === 'pending'
      ? <Clock className="h-5 w-5 text-amber-500" />
      : state === 'checking'
        ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        : <AlertCircle className="h-5 w-5 text-destructive" />;
  return (
    <div className="px-5 py-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <span className="shrink-0">{icon}</span>
          <div className="min-w-0">
            {state === 'valid'
              ? <a href={`https://${name}`} target="_blank" rel="noreferrer" className="block truncate text-sm font-semibold text-foreground hover:underline">{name}</a>
              : <p className="truncate text-sm font-semibold text-foreground">{name}</p>}
            <p className={`text-xs ${state === 'invalid' ? 'text-destructive' : 'text-muted-foreground'}`}>{label}</p>
          </div>
        </div>
        <span className="hidden min-w-0 items-center gap-1.5 font-mono text-xs text-muted-foreground sm:inline-flex sm:w-56">{tag}</span>
        <div className="flex shrink-0 justify-end gap-2 sm:w-[9.5rem]">
          <Button variant="outline" size="sm" className="h-8 text-xs" disabled={checking} onClick={onRefresh}>
            {checking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Refresh'}
          </Button>
          {onEdit && <Button variant="outline" size="sm" className="h-8 text-xs" onClick={onEdit}>Edit</Button>}
        </div>
      </div>
      {children && <div className="mt-4 sm:pl-8">{children}</div>}
    </div>
  );
}

function EditPanel({ draft, setDraft, saving, onSave, onCancel, onRemove }: {
  draft: string; setDraft: (v: string) => void; saving: boolean;
  onSave: () => void; onCancel: () => void; onRemove: () => void;
}) {
  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <label htmlFor="edit-domain" className="text-xs font-medium text-muted-foreground">Domain</label>
        <Input id="edit-domain" autoFocus value={draft} onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') onSave(); }} className="h-9 text-sm" />
      </div>
      <div className="flex items-center justify-between gap-2">
        <Button variant="destructive" size="sm" className="h-8 text-xs" disabled={saving} onClick={onRemove}>Remove</Button>
        <div className="flex gap-2">
          <Button variant="outline" size="sm" className="h-8 text-xs" onClick={onCancel}>Cancel</Button>
          <Button size="sm" className="h-8 text-xs" disabled={saving || !draft.trim()} onClick={onSave}>
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'Save'}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** The record to create, as a provider's form asks for it, with what is wrong today. */
export function Records({ record, note }: { record: DnsRecordShape; note: string }) {
  return (
    <div className="space-y-2.5">
      <p className="text-xs leading-relaxed text-muted-foreground">{note}</p>
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-left font-mono text-xs">
          <thead className="bg-muted/40 text-muted-foreground">
            <tr><th className="px-3 py-2 font-medium">Type</th><th className="px-3 py-2 font-medium">Name</th><th className="px-3 py-2 font-medium">Value</th></tr>
          </thead>
          <tbody>
            <tr className="border-t border-border">
              <td className="px-3 py-2">{record.type}</td>
              <td className="px-3 py-2">{record.name}</td>
              <td className="px-3 py-2">{record.value}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}
