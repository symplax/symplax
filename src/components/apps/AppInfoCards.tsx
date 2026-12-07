'use client';

import { useState } from 'react';
import { Clock, Copy, Check, GitBranch, Server as ServerIcon, Layers } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { Deployment } from '@/lib/api-types';

interface AppInfoCardsProps {
  app: Deployment;
  serverName?: string;
}

function formatRelativeTime(dateStr?: string | null) {
  if (!dateStr) return '—';
  const diff = Date.now() - new Date(dateStr).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return new Date(dateStr).toLocaleDateString();
}

export default function AppInfoCards({ app, serverName }: AppInfoCardsProps) {
  const [copied, setCopied] = useState(false);

  const handleCopyAll = async () => {
    const text = `App Name: ${app.name}\nDomain: ${app.domain || 'N/A'}\nID: ${app.id}`;
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="flex flex-col gap-4">
      {/* ── Environment & Source ── */}
      <div className="rounded-2xl border border-border bg-card p-6 shadow-sm">
        <div className="mb-5 flex items-center justify-between border-b border-border pb-4">
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4 text-primary" />
            <h3 className="text-sm font-semibold text-foreground">Environment & Source</h3>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={handleCopyAll}
            className="h-7 gap-1.5 text-xs text-muted-foreground hover:text-foreground"
          >
            {copied ? (
              <>
                <Check className="h-3 w-3 text-primary" />
                Copied
              </>
            ) : (
              <>
                <Copy className="h-3 w-3" />
                Copy info
              </>
            )}
          </Button>
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
          {[
            { label: 'FRAMEWORK', value: app.framework || 'Detected', icon: Layers },
            { label: 'BRANCH', value: app.branch || 'main', icon: GitBranch },
            { label: 'RUNNING ON', value: serverName || (app.serverId ? app.serverId.slice(0, 8) : '—'), icon: ServerIcon },
          ].map(({ label, value }) => (
            <div key={label}>
              <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                {label}
              </p>
              <div className="rounded-lg border border-border bg-muted/30 px-3 py-2.5">
                <span className="font-mono text-xs font-medium text-foreground truncate block">
                  {value}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* ── Metadata ── */}
      <div className="rounded-2xl border border-border bg-card p-6 shadow-sm">
        <div className="mb-5 flex items-center gap-2 border-b border-border pb-4">
          <Clock className="h-4 w-4 text-primary" />
          <h3 className="text-sm font-semibold text-foreground">Lifecycle Metadata</h3>
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-3 gap-4">
          <div>
            <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Created
            </p>
            <p className="text-sm font-medium text-foreground">
              {new Date(app.createdAt).toLocaleDateString('en-US', {
                month: 'short',
                day: 'numeric',
                year: 'numeric',
              })}
            </p>
          </div>
          <div>
            <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Last Deployment
            </p>
            <p className="text-sm font-medium text-foreground">
              {new Date(app.updatedAt).toLocaleDateString('en-US', {
                month: 'short',
                day: 'numeric',
                year: 'numeric',
              })}
            </p>
          </div>
          <div>
            <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              ID Reference
            </p>
            <p className="font-mono text-xs text-muted-foreground truncate">
              {app.id}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
