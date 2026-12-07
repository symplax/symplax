'use client';

import { useEffect, useState } from 'react';
import { Loader2, CheckCircle2, Info } from 'lucide-react';
import { apiCall } from '@/lib/api';
import { Records, type DnsRecordShape } from '@/components/apps/DomainsCard';
import { blockerNote } from '@/lib/domain-notes';

interface DomainCheck {
  domain: string;
  pointing: 'here' | 'cloudflare' | 'elsewhere' | 'missing' | 'ours';
  resolvedTo?: string[];
  requiredRecord?: DnsRecordShape;
  ipv6?: string[];
  caaBlocked?: boolean;
}

/**
 * Where a custom domain points, shown under the field while it is typed.
 *
 * A domain used to be accepted without a look at its DNS, so one still pointing at
 * the old host was set up, never got a certificate, and nothing said why. This
 * says it before the deploy, with the record to add. It never stops the deploy:
 * plenty of people add the domain first and point it afterwards.
 */
export function DomainPointingHint({ domain, serverId }: { domain: string; serverId: string }) {
  const [check, setCheck] = useState<DomainCheck | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    setCheck(null);
    if (!domain || !serverId) return;
    let cancelled = false;
    // Waits for typing to pause, so each keystroke is not a DNS lookup.
    const t = setTimeout(async () => {
      setChecking(true);
      try {
        const result = await apiCall<DomainCheck>('/deployments/check-domain', {
          method: 'POST',
          body: JSON.stringify({ domain, serverId }),
        });
        if (!cancelled) setCheck(result);
      } catch {
        if (!cancelled) setCheck(null); // a failed check says nothing, rather than something wrong
      } finally {
        if (!cancelled) setChecking(false);
      }
    }, 700);
    return () => { cancelled = true; clearTimeout(t); };
  }, [domain, serverId]);

  if (checking && !check) {
    return (
      <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        <Loader2 className="h-3 w-3 animate-spin" /> Checking where {domain} points…
      </p>
    );
  }
  if (!check || check.pointing === 'ours' || !check.requiredRecord) return null;

  const record = check.requiredRecord;
  if (check.pointing === 'here') {
    const blocker = blockerNote(domain, check);
    return blocker ? (
      <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2.5 text-[11px] leading-relaxed text-amber-700 dark:text-amber-400">
        {domain} points at this server, but: {blocker}
      </div>
    ) : (
      <p className="flex items-center gap-1.5 text-[11px] text-emerald-600 dark:text-emerald-400">
        <CheckCircle2 className="h-3.5 w-3.5" /> {domain} points at this server. HTTPS is set up when it deploys.
      </p>
    );
  }

  if (check.pointing === 'cloudflare') {
    return (
      <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-muted-foreground">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>
          {domain} goes through Cloudflare&apos;s proxy, so Symplax cannot see where it points. In Cloudflare, its A record should be <span className="font-mono text-foreground">{record.value}</span>.
        </span>
      </p>
    );
  }

  return (
    <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
      <Records
        record={record}
        note={
          check.pointing === 'elsewhere'
            ? `${domain} points at ${check.resolvedTo?.join(', ')}, not this server. Change it to the record below at your DNS provider. You can deploy now; HTTPS starts once it points here.`
            : `${domain} does not point anywhere yet. Add this record at your DNS provider. You can deploy now; HTTPS starts once it points here.`
        }
      />
    </div>
  );
}
