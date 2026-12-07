'use client';

import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';
import { Lock, Check, X } from 'lucide-react';

const PlanBadge = ({ plan }: { plan: 'PRO' | 'TEAM' }) => (
  <svg
    viewBox="0 0 24 24"
    aria-label={plan === 'PRO' ? 'Pro plan' : 'Team plan'}
    className={`h-4 w-4 shrink-0 ${plan === 'TEAM' ? 'fill-amber-400' : 'fill-emerald-500'}`}
  >
    <g>
      <path d="M22.5 12.5c0-1.58-.88-2.95-2.18-3.66.54-1.27.43-2.76-.36-3.92-1.16-1.16-2.65-1.27-3.92-.36C15.45 3.38 14.08 2.5 12.5 2.5c-1.58 0-2.95.88-3.66 2.18-1.27-.54-2.76-.43-3.92.36-1.16 1.16-1.27 2.65-.36 3.92C3.38 9.55 2.5 10.92 2.5 12.5c0 1.58.88 2.95 2.18 3.66-.54 1.27-.43 2.76.36 3.92 1.16 1.16 2.65 1.27 3.92.36C9.55 21.62 10.92 22.5 12.5 22.5c1.58 0 2.95-.88 3.66-2.18 1.27.54 2.76.43 3.92-.36 1.16-1.16 1.27-2.65.36-3.92 1.3-1.07 2.18-2.44 2.18-4.02zM17.74 8.74l-6.12 6.12-3.1-3.1 1.41-1.41 1.69 1.69 4.71-4.71 1.41 1.41z" />
    </g>
  </svg>
);
import { Button } from '@/components/ui/button';
import { PRICING } from '@/config/pricing';
import { useCurrency } from '@/context/CurrencyContext';

export interface PlanLimitData {
  resource: string;
  currentPlan: string;
  limit: number | boolean;
  current: number | boolean;
  upgradeRequired: 'PRO' | 'TEAM';
}

const RESOURCE_LABELS: Record<string, string> = {
  maxServers: 'VPS Connections',
  maxContainers: 'App Containers',
  maxProjects: 'Projects',
  maxDeploysPerDay: 'Daily Deploys',
  maxDatabases: 'Databases',
  backups: 'Automated Backups',
  ai_analysis: 'AI Failure Analysis',
  teamMembers: 'Team Workspaces',
  scheduledDeploys: 'Scheduled Deployments',
  autoDeploy: 'Auto-Deploy',
};

// 3 punchy highlights per resource per plan
const HIGHLIGHTS: Record<string, Record<string, string[]>> = {
  PRO: {
    maxServers:       ['5 VPS connections',         'Unlimited containers',   'AI failure analysis'],
    maxContainers:    ['Unlimited containers',       'Unlimited daily deploys','Automated backups'],
    maxProjects:      ['Unlimited projects',         'Unlimited containers',   'Automated backups'],
    maxDeploysPerDay: ['Unlimited daily deploys',    'Automated backups',      'AI failure analysis'],
    maxDatabases:     ['5 databases',               'Unlimited containers',   'Automated backups'],
    backups:          ['Automated backups',          '5 VPS connections',      '3 team members'],
    ai_analysis:      ['AI failure analysis',        'Automated backups',      'Unlimited deploys'],
  },
  TEAM: {
    maxServers:       ['Unlimited VPS',              'Unlimited team members', 'RBAC & Audit logs'],
    maxContainers:    ['Unlimited containers',       'Unlimited team members', 'Priority support'],
    maxProjects:      ['Unlimited projects',         'Unlimited team members', 'RBAC & Audit logs'],
    maxDeploysPerDay: ['Unlimited daily deploys',    'Unlimited team members', 'Priority support'],
    backups:          ['Automated backups',          'Unlimited team members', 'RBAC & Audit logs'],
    ai_analysis:      ['AI failure analysis',        'Unlimited team members', 'Priority support'],
    teamMembers:      ['Unlimited team members',     'Role-based access control', 'Shared environment variables'],
    scheduledDeploys: ['Scheduled deployments',      'Unlimited team members', 'RBAC & Audit logs'],
    autoDeploy:       ['Auto-deploy on git push',    'Automated backups',      'AI failure analysis'],
  },
};

const PLAN_STYLES = {
  PRO:  { btn: 'bg-emerald-500 hover:bg-emerald-600 text-white', label: 'text-emerald-400' },
  TEAM: { btn: 'bg-amber-500 hover:bg-amber-600 text-white', label: 'text-amber-400' },
};

interface UpgradeModalProps {
  data: PlanLimitData | null;
  onClose: () => void;
}

export function UpgradeModal({ data, onClose }: UpgradeModalProps) {
  const router = useRouter();
  const { currency, formatPrice } = useCurrency();

  if (!data) return null;

  const plan      = data.upgradeRequired;
  const styles    = PLAN_STYLES[plan];
  const label     = RESOURCE_LABELS[data.resource] || data.resource;
  const price     = PRICING[currency]?.[plan.toLowerCase() as 'pro' | 'team']?.monthly;
  const highlights = HIGHLIGHTS[plan]?.[data.resource] ?? [];
  const planName  = plan.charAt(0) + plan.slice(1).toLowerCase();

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={onClose} />

      <div className="relative w-full max-w-[360px] rounded-2xl border border-border bg-card shadow-2xl overflow-hidden">

        {/* Close */}
        <button
          onClick={onClose}
          className="absolute right-4 top-4 rounded-md p-1 text-muted-foreground/60 hover:text-foreground transition-colors z-10"
        >
          <X className="h-4 w-4" />
        </button>

        {/* Body */}
        <div className="px-7 pt-8 pb-7 flex flex-col items-center text-center gap-5">

          {/* Icon */}
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-border bg-muted/40">
            <Lock className="h-5 w-5 text-muted-foreground" />
          </div>

          {/* Headline */}
          <div className="space-y-1.5">
            <h2 className="text-lg font-bold text-foreground">
              {typeof data.limit === 'boolean' || data.resource === 'teamMembers'
                ? `${label} require${data.resource === 'teamMembers' ? 's' : ''} ${planName}`
                : `You've reached your ${label} limit`}
            </h2>
            <p className="text-sm text-muted-foreground leading-relaxed">
              {typeof data.limit === 'boolean' || data.resource === 'teamMembers'
                ? `Upgrade to ${planName} to unlock this feature and more.`
                : `Your ${data.currentPlan.charAt(0) + data.currentPlan.slice(1).toLowerCase()} plan allows ${data.limit}. Upgrade to get more.`}
            </p>
          </div>

          {/* Plan card */}
          <div className="w-full rounded-xl border border-border bg-muted/20 p-4 text-left space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-border bg-background">
                  <PlanBadge plan={plan} />
                </div>
                <span className={`text-sm font-semibold ${styles.label}`}>{planName}</span>
              </div>
              {price !== undefined && (
                <div className="text-right">
                  <span className="text-base font-bold text-foreground">{formatPrice(price)}</span>
                  <span className="text-xs text-muted-foreground">/mo</span>
                </div>
              )}
            </div>

            <div className="space-y-2 pt-1">
              {highlights.map((h, i) => (
                <div key={i} className="flex items-center gap-2.5">
                  <Check className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                  <span className="text-xs text-muted-foreground">{h}</span>
                </div>
              ))}
            </div>
          </div>

          {/* CTA */}
          <div className="w-full space-y-2">
            <Button
              className={`w-full font-semibold ${styles.btn}`}
              onClick={() => { onClose(); router.push('/dashboard/settings?tab=billing'); }}
            >
              Upgrade to {planName}
            </Button>
            <button
              onClick={onClose}
              className="w-full text-xs text-muted-foreground hover:text-foreground transition-colors py-1"
            >
              Maybe later
            </button>
          </div>

        </div>
      </div>
    </div>,
    document.body
  );
}
