/**
 * Everything the shared server may ask of the parts that exist only in the hosted product: plans
 * that are paid for, the wallet, buying servers and the back office.
 *
 * Shared code imports `cloud` from '../cloud' and nothing else from that folder. The public copy of
 * Symplax gets selfhost/cloud-stubs in its place, which does nothing, so neither folder may grow a
 * member the other lacks: both are typed by this interface.
 */
import type { Express, RequestHandler } from 'express';

export interface ServerTraffic {
  /** Monthly allowance included with the server, in bytes. */
  includedBytes: number;
  /** Used so far this billing month. */
  outgoingBytes: number;
  ingoingBytes: number;
}

export interface CloudHooks {
  /** False in the public copy. A hosted install refuses to start without it. */
  available: boolean;
  /** Paid plans, wallet, server purchases, admin and payment webhooks. */
  mountRoutes(app: Express, requireEmailVerified: RequestHandler): void;
  startSchedulers(options: { live: boolean }): void;
  /** Background workers, once the job queue is up. */
  startWorkers(): void;
  cancelPlanSubscription(subscriptionId: string): Promise<unknown>;
  /** Null for a server whose provider Symplax cannot ask. */
  trafficFor(vps: { provider?: string | null; providerInstanceId?: string | null } | null | undefined): Promise<ServerTraffic | null>;
  /** Whether a server bought from this provider can be repaired from the dashboard. */
  canRecover(provider: string | null | undefined): boolean;
  recoverServer(serverId: string): Promise<unknown>;
  /** Stops a bought server at its provider. */
  cancelVpsInstance(vpsInstanceId: string): Promise<unknown>;
}
