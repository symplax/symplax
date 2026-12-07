'use client';

import { useMemo } from 'react';
import type { ServerMetric } from '@/lib/api-types';

interface MetricsCirclesProps {
  metrics: ServerMetric[];
  cpuCores?: number;
  status?: string;
}

export default function MetricsCircles({ metrics, cpuCores = 1, status }: MetricsCirclesProps) {
  const isOffline = status === 'offline' || status === 'restarting';
  const overlayText = status === 'restarting' ? "Server is being restarted" : "Agent Offline";

  const latestMetric = useMemo(() => {
    return metrics?.[metrics.length - 1];
  }, [metrics]);

  if (!latestMetric && !isOffline) {
    return (
      <div className="glass-card flex h-full items-center justify-center p-6">
        <p className="text-center text-sm text-muted-foreground">No metrics available yet</p>
      </div>
    );
  }

  const getStrokeColor = (percentage: number) => {
    if (isOffline) return '#94a3b8'; // muted slate for offline
    if (percentage < 50) return '#22c55e'; // green
    if (percentage < 75) return '#f59e0b'; // amber
    return '#ef4444'; // red
  };

  const CircleMetric = ({
    label,
    percentage,
  }: {
    label: string;
    percentage: number;
  }) => {
    // Force zero if offline
    const displayPercentage = isOffline ? 0 : percentage;
    
    const r = 45;
    const circumference = 2 * Math.PI * r;
    const offset = circumference - (Math.min(displayPercentage, 100) / 100) * circumference;
    const strokeColor = getStrokeColor(displayPercentage);

    return (
      <div className={`flex min-w-0 flex-col items-center gap-2 text-center transition-opacity duration-500 md:flex-row md:gap-5 md:text-left ${isOffline ? 'opacity-50' : 'opacity-100'}`}>
        {/* Circle */}
        <div className="relative h-[72px] w-[72px] flex-shrink-0 sm:h-20 sm:w-20 md:h-24 md:w-24">
          <svg className="h-full w-full -rotate-90" viewBox="0 0 100 100">
            <circle
              cx="50" cy="50" r={r}
              fill="none"
              stroke="currentColor"
              strokeWidth="5"
              className="text-muted/40"
            />
            <circle
              cx="50" cy="50" r={r}
              fill="none"
              stroke={strokeColor}
              strokeWidth="5"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={offset}
              className="transition-all duration-700"
            />
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center">
            <span className="text-lg font-bold text-foreground sm:text-xl md:text-2xl">{displayPercentage.toFixed(0)}%</span>
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</span>
          </div>
        </div>

        {/* Side stats */}
        <div className="min-w-0 space-y-1 text-sm">
          <div className="hidden text-xs uppercase tracking-wide text-muted-foreground md:block">{label}</div>
          <div className="text-sm font-semibold text-foreground sm:text-base md:text-lg">{displayPercentage.toFixed(1)}%</div>
          <div className="mx-auto h-1.5 w-14 overflow-hidden rounded-full bg-muted/40 sm:w-20 md:mx-0 md:w-28">
            <div
              className={`h-full rounded-full transition-all duration-700 ${isOffline ? 'bg-slate-400' : ''}`}
              style={{ 
                width: `${Math.min(displayPercentage, 100)}%`, 
                backgroundColor: isOffline ? undefined : strokeColor 
              }}
            />
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="relative grid h-full grid-cols-3 gap-2 overflow-hidden rounded-2xl border border-border bg-card p-4 shadow-sm sm:gap-4 sm:p-5 md:flex md:flex-col md:justify-center md:gap-6 md:p-8">
      {isOffline && (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-background/5 backdrop-blur-[1px]">
          <div className="rounded-full bg-muted/80 px-4 py-1.5 text-[10px] font-bold uppercase tracking-widest text-muted-foreground border border-border shadow-sm">
            {overlayText}
          </div>
        </div>
      )}
      <CircleMetric label="CPU" percentage={latestMetric?.cpuUsage || 0} />
      <CircleMetric label="Memory" percentage={latestMetric?.memoryUsage || 0} />
      <CircleMetric label="Disk" percentage={latestMetric?.diskUsage || 0} />
    </div>
  );
}
