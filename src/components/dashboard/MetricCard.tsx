import { LucideIcon } from 'lucide-react';
import { Icon as IconifyIcon } from '@iconify/react';
import { Skeleton } from '@/components/ui/skeleton';

interface MetricCardProps {
  label: string;
  value: string | number;
  icon: LucideIcon | string;
  description?: string;
  color?: 'primary' | 'success' | 'destructive' | 'amber';
  loading?: boolean;
}

export default function MetricCard({
  label,
  value,
  icon: iconProp,
  description,
  color = 'primary',
  loading = false
}: MetricCardProps) {
  const LucideComp = iconProp as LucideIcon;
  const renderIcon = (cls: string) =>
    typeof iconProp === 'string'
      ? <IconifyIcon icon={iconProp} className={cls} />
      : <LucideComp className={cls} />;

  // The big icon behind the number is the card's only icon. It carries the status as a faint tint.
  const tint = {
    primary: 'text-primary',
    success: 'text-emerald-500',
    destructive: 'text-red-500',
    amber: 'text-amber-500',
  };

  return (
    // The theme's solid card colour, the same as every other card in the dashboard (the Overview's panels too).
    <div className="relative min-h-28 overflow-hidden rounded-2xl border border-border bg-card p-4 shadow-sm transition-shadow hover:shadow-md sm:min-h-0 sm:p-5">
      {/* Shallow Background Icon */}
      <div className={`absolute -bottom-4 -right-4 opacity-[0.05] dark:opacity-[0.07] ${tint[color]}`}>
        {renderIcon('h-32 w-32 rotate-12')}
      </div>

      {/* Content */}
      <div className="relative z-10 flex items-start justify-between">
        <div className="flex-1">
          <p className="text-[11px] font-medium leading-tight text-muted-foreground sm:text-sm">{label}</p>
          {loading ? (
            <Skeleton className="mt-3 h-9 w-24" />
          ) : (
            <p className="mt-2 text-2xl font-bold tracking-tight text-foreground sm:text-3xl">{value}</p>
          )}
          {description && (
            <p className="mt-1.5 text-xs text-emerald-600 dark:text-emerald-400">{description}</p>
          )}
        </div>
      </div>
    </div>
  );
}
