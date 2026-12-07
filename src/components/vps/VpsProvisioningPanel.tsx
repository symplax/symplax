'use client';

import { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Check } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Buddy, BuddyRig } from '@/components/mascot';

export interface VpsProvisioningStep {
  label: string;
  logLine: string;
  icon: LucideIcon;
}

export type VpsProvisioningVariant = 'full' | 'terminal' | 'storyboard';

interface VpsProvisioningPanelProps {
  steps: VpsProvisioningStep[];
  stepIndex: number;
  variant?: VpsProvisioningVariant;
  className?: string;
  title?: string;
  /**
   * A line under the step label for something the steps alone cannot say.
   * Used while a purchase waits between attempts: that state shares the
   * "Creating your server" step with a healthy start, so without this the
   * screen looks identical for the twelve minutes a purchase spends failing.
   */
  notice?: string | null;
}

const RING_SIZE = 220;
const RING_RADIUS = 100;
const RING_STROKE = 5;
const CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function badgeOffset(index: number, total: number) {
  const angleDeg = (360 / total) * index + 360 / total / 2 - 90;
  const rad = (angleDeg * Math.PI) / 180;
  return {
    x: RING_SIZE / 2 + RING_RADIUS * Math.cos(rad),
    y: RING_SIZE / 2 + RING_RADIUS * Math.sin(rad),
  };
}

function GlowBackground({ intensity = 1 }: { intensity?: number }) {
  return (
    <div className="pointer-events-none absolute inset-0">
      <motion.div
        className="absolute left-1/2 top-1/2 h-[420px] w-[420px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary/20 blur-[90px]"
        animate={{ opacity: [0.25 * intensity, 0.5 * intensity, 0.25 * intensity], scale: [1, 1.15, 1] }}
        transition={{ duration: 5, repeat: Infinity, ease: 'easeInOut' }}
      />
      <motion.div
        className="absolute left-1/3 top-2/3 h-[260px] w-[260px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-emerald-400/10 blur-[70px]"
        animate={{ opacity: [0.15 * intensity, 0.35 * intensity, 0.15 * intensity] }}
        transition={{ duration: 4, repeat: Infinity, ease: 'easeInOut', delay: 0.6 }}
      />
    </div>
  );
}

function useLogLines(steps: VpsProvisioningStep[], stepIndex: number) {
  const [lines, setLines] = useState<string[]>([steps[0]?.logLine ?? '']);
  const logEndRef = useRef<HTMLDivElement>(null);
  const lastIndexRef = useRef(0);

  useEffect(() => {
    if (stepIndex > lastIndexRef.current) {
      const newLines = steps.slice(lastIndexRef.current + 1, stepIndex + 1).map((s) => s.logLine);
      setLines((prev) => [...prev, ...newLines]);
      lastIndexRef.current = stepIndex;
    }
  }, [stepIndex, steps]);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [lines]);

  return { lines, logEndRef };
}

function TerminalFeed({
  steps,
  stepIndex,
  big,
}: {
  steps: VpsProvisioningStep[];
  stepIndex: number;
  big?: boolean;
}) {
  const { lines, logEndRef } = useLogLines(steps, stepIndex);
  return (
    <div
      className={`w-full rounded-xl border border-border bg-black/90 font-mono text-emerald-400 shadow-inner ${
        big ? 'max-w-lg p-5 text-sm' : 'max-w-md p-4 text-xs'
      }`}
    >
      <AnimatePresence initial={false}>
        {lines.map((line, i) => (
          <motion.div
            key={`${i}-${line}`}
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.3 }}
            className="flex items-center gap-1.5 leading-relaxed"
          >
            <span className="text-emerald-600">&gt;</span>
            <span>{line}</span>
            {i === lines.length - 1 && stepIndex < steps.length - 1 && (
              <motion.span
                className={`inline-block bg-emerald-400 ${big ? 'h-4 w-2' : 'h-3 w-1.5'}`}
                animate={{ opacity: [1, 0, 1] }}
                transition={{ duration: 0.8, repeat: Infinity }}
              />
            )}
          </motion.div>
        ))}
      </AnimatePresence>
      <div ref={logEndRef} />
    </div>
  );
}

function RingWithBadges({ steps, stepIndex }: { steps: VpsProvisioningStep[]; stepIndex: number }) {
  const progressFraction = steps.length > 1 ? stepIndex / (steps.length - 1) : 0;
  return (
    <div style={{ width: RING_SIZE, height: RING_SIZE }} className="relative shrink-0">
      <svg width={RING_SIZE} height={RING_SIZE} className="absolute inset-0 -rotate-90">
        <circle
          cx={RING_SIZE / 2}
          cy={RING_SIZE / 2}
          r={RING_RADIUS}
          fill="none"
          stroke="currentColor"
          strokeWidth={RING_STROKE}
          className="text-muted/30"
        />
        <motion.circle
          cx={RING_SIZE / 2}
          cy={RING_SIZE / 2}
          r={RING_RADIUS}
          fill="none"
          stroke="currentColor"
          strokeWidth={RING_STROKE}
          strokeLinecap="round"
          className="text-primary"
          strokeDasharray={CIRCUMFERENCE}
          animate={{ strokeDashoffset: CIRCUMFERENCE * (1 - progressFraction) }}
          transition={{ duration: 0.8, ease: 'easeInOut' }}
        />
      </svg>

      <div className="absolute inset-0 flex items-center justify-center">
        <BuddyRig size={110} />
      </div>

      {steps.map((step, i) => {
        const { x, y } = badgeOffset(i, steps.length);
        const done = i < stepIndex;
        const active = i === stepIndex;
        const Icon = step.icon;
        return (
          <motion.div
            key={step.label}
            className={`absolute flex h-9 w-9 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 ${
              done
                ? 'border-primary bg-primary text-primary-foreground'
                : active
                  ? 'border-primary bg-card text-primary'
                  : 'border-muted bg-card text-muted-foreground/50'
            }`}
            style={{ left: x, top: y }}
            animate={active ? { scale: [1, 1.12, 1] } : { scale: 1 }}
            transition={{ duration: 1.2, repeat: active ? Infinity : 0, ease: 'easeInOut' }}
          >
            <Icon className="h-4 w-4" />
          </motion.div>
        );
      })}
    </div>
  );
}

function Storyboard({ steps, stepIndex }: { steps: VpsProvisioningStep[]; stepIndex: number }) {
  return (
    <div className="flex w-full max-w-xl items-start justify-between">
      {steps.map((step, i) => {
        const done = i < stepIndex;
        const active = i === stepIndex;
        const Icon = step.icon;
        return (
          <div key={step.label} className="flex flex-1 flex-col items-center gap-2 text-center">
            <div className="flex w-full items-center">
              <div className={`h-0.5 flex-1 ${i === 0 ? 'opacity-0' : done || active ? 'bg-primary' : 'bg-muted'}`} />
              <div
                className={`relative flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl ${
                  done
                    ? 'border-2 border-primary bg-primary text-primary-foreground'
                    : active
                      ? 'bg-card text-primary'
                      : 'border-2 border-muted bg-card text-muted-foreground/40'
                }`}
              >
                {done ? <Check className="h-5 w-5" /> : <Icon className="h-5 w-5" />}
                {active && (
                  <svg className="absolute inset-0" width={48} height={48} viewBox="0 0 48 48" fill="none">
                    <rect
                      x={1.5}
                      y={1.5}
                      width={45}
                      height={45}
                      rx={14.5}
                      stroke="currentColor"
                      strokeWidth={2}
                      className="text-muted/30"
                    />
                    <motion.rect
                      x={1.5}
                      y={1.5}
                      width={45}
                      height={45}
                      rx={14.5}
                      stroke="currentColor"
                      strokeWidth={2}
                      strokeLinecap="round"
                      pathLength={1}
                      strokeDasharray={1}
                      animate={{ strokeDashoffset: [1, 0] }}
                      transition={{ duration: 1.6, repeat: Infinity, ease: 'linear' }}
                      className="text-primary"
                    />
                  </svg>
                )}
              </div>
              <div
                className={`h-0.5 flex-1 ${i === steps.length - 1 ? 'opacity-0' : done ? 'bg-primary' : 'bg-muted'}`}
              />
            </div>
            <span className={`text-xs ${done || active ? 'text-foreground' : 'text-muted-foreground/50'}`}>
              {step.label}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function VpsProvisioningPanel({ steps, stepIndex, variant = 'full', className, title = 'Setting up your new VPS', notice }: VpsProvisioningPanelProps) {
  // The storyboard variant sits directly on the page instead of inside a
  // card - clipping the glow to a rounded box made it read as a distinct
  // boxed/gradient panel instead of blending into the surrounding page.
  const boxed = variant !== 'storyboard';
  return (
    <div className={`relative ${boxed ? 'overflow-hidden rounded-2xl border border-border' : ''} ${className ?? ''}`}>
      <GlowBackground intensity={variant === 'terminal' ? 0.6 : variant === 'storyboard' ? 0.5 : 1} />

      <div
        className={`relative flex flex-col items-center px-6 py-10 ${
          variant === 'storyboard' ? 'gap-3' : 'gap-6'
        }`}
      >
        {variant === 'full' && (
          <>
            <RingWithBadges steps={steps} stepIndex={stepIndex} />
            <div className="text-center">
              <h3 className="font-display text-lg text-foreground">{title}</h3>
              <p className="text-sm text-muted-foreground">{steps[stepIndex]?.label ?? 'Working on it...'}</p>
            </div>
          </>
        )}

        {variant === 'terminal' && (
          <>
            <BuddyRig size={110} />
            <div className="text-center">
              <h3 className="font-display text-lg text-foreground">{title}</h3>
              <p className="text-sm text-muted-foreground">{steps[stepIndex]?.label ?? 'Working on it...'}</p>
            </div>
            <TerminalFeed steps={steps} stepIndex={stepIndex} big />
          </>
        )}

        {variant === 'storyboard' && (
          <>
            <Buddy pose="server" size={120} />
            <div className="text-center">
              <h3 className="font-display text-lg text-foreground">{title}</h3>
              <p className="text-sm text-muted-foreground">{steps[stepIndex]?.label ?? 'Working on it...'}</p>
              {notice && <p className="mt-1.5 text-xs text-warning">{notice}</p>}
            </div>
            <Storyboard steps={steps} stepIndex={stepIndex} />
          </>
        )}
      </div>
    </div>
  );
}
