/** Stands in for Symplax's hosted-only code, which is not part of this copy. See lib/cloud-hooks.ts. */
import type { CloudHooks } from '../lib/cloud-hooks';

const absent = async (): Promise<never> => {
  throw new Error('This belongs to the hosted Symplax and is not part of this copy.');
};

export const cloud: CloudHooks = {
  available: false,
  mountRoutes: () => {},
  startSchedulers: () => {},
  startWorkers: () => {},
  cancelPlanSubscription: absent,
  trafficFor: async () => null,
  canRecover: () => false,
  recoverServer: absent,
  cancelVpsInstance: absent,
};
