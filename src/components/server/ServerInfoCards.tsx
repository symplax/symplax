'use client';

import { useState } from 'react';
import { Link2, Cpu, Clock, Copy, Check } from 'lucide-react';
import { Progress } from '@/components/ui/progress';
import { Button } from '@/components/ui/button';
import type { Server } from '@/lib/api-types';

interface ServerInfoCardsProps {
  server: Server;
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

export default function ServerInfoCards({ server }: ServerInfoCardsProps) {
  const [copied, setCopied] = useState(false);
  const latestMetric = server.metrics?.[server.metrics.length - 1];

  const totalMemoryGb = server.memoryMb ? server.memoryMb / 1024 : null;
  const usedMemoryGb =
    latestMetric?.memoryUsage && totalMemoryGb
      ? ((latestMetric.memoryUsage / 100) * totalMemoryGb).toFixed(2)
      : null;

  const totalDiskGb = server.diskGb ?? null;
  const usedDiskGb =
    latestMetric?.diskUsage && totalDiskGb
      ? ((latestMetric.diskUsage / 100) * totalDiskGb).toFixed(1)
      : null;

  const handleCopyAll = async () => {
    const text = `IP: ${server.ipAddress}\nPort: ${server.port ?? 22}\nUsername: ${server.username ?? 'root'}`;
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="flex flex-col gap-4">
      {/* ── Connection Details ── */}
      <div className="rounded-2xl border border-border bg-card p-4 shadow-sm sm:p-6">
        <div className="mb-4 flex items-center justify-between gap-3 border-b border-border pb-4 sm:mb-5">
          <div className="flex items-center gap-2">
            <Link2 className="h-4 w-4 text-primary" />
            <h3 className="text-sm font-semibold text-foreground">Connection Details</h3>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={handleCopyAll}
            className="h-9 shrink-0 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground sm:h-7"
          >
            {copied ? (
              <>
                <Check className="h-3 w-3 text-primary" />
                Copied
              </>
            ) : (
              <>
                <Copy className="h-3 w-3" />
                Copy all
              </>
            )}
          </Button>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {[
            { label: 'IP ADDRESS', value: server.ipAddress },
            { label: 'PORT', value: String(server.port ?? '22') },
            { label: 'USERNAME', value: server.username ?? 'root' },
          ].map(({ label, value }) => (
            <div key={label} className={label === 'IP ADDRESS' ? 'col-span-2 min-w-0 sm:col-span-1' : 'min-w-0'}>
              <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                {label}
              </p>
              <div className="min-w-0 rounded-lg border border-border bg-muted/30 px-3 py-2.5">
                <span className="block truncate font-mono text-sm font-medium text-foreground" title={value}>
                  {value}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* ── Resource Allocation ── */}
      <div className="rounded-2xl border border-border bg-card p-4 shadow-sm sm:p-6">
        <div className="mb-5 flex items-center gap-2 border-b border-border pb-4">
          <Cpu className="h-4 w-4 text-primary" />
          <h3 className="text-sm font-semibold text-foreground">Resource Allocation</h3>
        </div>
        <div className="divide-y divide-border">
          {/* CPU */}
          <div className="py-4 first:pt-0 last:pb-0">
            <div className="mb-2 flex items-center justify-between text-sm">
              <span className="font-medium text-muted-foreground">CPU Capacity</span>
              <span className="font-semibold text-foreground">
                {server.cpuCores ? `${server.cpuCores} Core${server.cpuCores > 1 ? 's' : ''}` : '—'}
              </span>
            </div>
            <Progress value={latestMetric?.cpuUsage ?? 0} className="h-2" />
          </div>

          {/* Memory */}
          <div className="py-4 first:pt-0 last:pb-0">
            <div className="mb-2 flex items-center justify-between text-sm">
              <span className="font-medium text-muted-foreground">Memory (RAM)</span>
              <span className="font-semibold text-foreground">
                {usedMemoryGb && totalMemoryGb
                  ? `${usedMemoryGb}GB / ${totalMemoryGb.toFixed(0)}GB`
                  : totalMemoryGb
                  ? `${totalMemoryGb.toFixed(1)} GB`
                  : '—'}
              </span>
            </div>
            <Progress value={latestMetric?.memoryUsage ?? 0} className="h-2" />
          </div>

          {/* Disk */}
          <div className="py-4 first:pt-0 last:pb-0">
            <div className="mb-2 flex items-center justify-between text-sm">
              <span className="font-medium text-muted-foreground">Storage (SSD)</span>
              <span className="font-semibold text-foreground">
                {usedDiskGb && totalDiskGb
                  ? `${usedDiskGb}GB / ${totalDiskGb}GB`
                  : totalDiskGb
                  ? `${totalDiskGb} GB`
                  : '—'}
              </span>
            </div>
            <Progress value={latestMetric?.diskUsage ?? 0} className="h-2" />
          </div>
        </div>
      </div>

      {/* ── Metadata ── */}
      <div className="rounded-2xl border border-border bg-card p-4 shadow-sm sm:p-6">
        <div className="mb-5 flex items-center gap-2 border-b border-border pb-4">
          <Clock className="h-4 w-4 text-primary" />
          <h3 className="text-sm font-semibold text-foreground">Metadata</h3>
        </div>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
          <div>
            <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Created
            </p>
            <p className="text-sm font-medium text-foreground">
              {new Date(server.createdAt).toLocaleDateString('en-US', {
                month: 'short',
                day: 'numeric',
                year: 'numeric',
              })}
            </p>
          </div>
          <div>
            <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Last Updated
            </p>
            <p className="text-sm font-medium text-foreground">
              {new Date(server.updatedAt).toLocaleDateString('en-US', {
                month: 'short',
                day: 'numeric',
                year: 'numeric',
              })}
            </p>
          </div>
          <div className="col-span-2 sm:col-span-1">
            <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              Last Seen
            </p>
            <p className="flex items-center gap-1 text-sm font-semibold text-primary">
              <span className="h-1.5 w-1.5 rounded-full bg-primary" />
              {formatRelativeTime(server.lastSeen)}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
