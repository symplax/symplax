import { useState } from 'react';
import { PlanLimitData } from '@/components/ui/UpgradeModal';

export function usePlanGate() {
  const [limitData, setLimitData] = useState<PlanLimitData | null>(null);

  const intercept = (err: unknown): boolean => {
    if ((err as any).error === 'PLAN_LIMIT_REACHED') {
      setLimitData((err as any).responseData as PlanLimitData);
      return true;
    }
    return false;
  };

  const openLimit = (data: PlanLimitData) => setLimitData(data);
  const clearLimit = () => setLimitData(null);

  return { limitData, clearLimit, openLimit, intercept };
}
