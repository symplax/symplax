// Type definitions for API responses


export interface User {
  id: string;
  email: string;
  name: string;
  avatar?: string;
  createdAt?: string;
  securityScore?: 'Weak' | 'Good' | 'Strong';
  githubConnected?: boolean;
  githubHasInstallation?: boolean;
  githubUsername?: string;
  githubAvatar?: string;
  githubId?: string;
  notificationPrefs?: { server: boolean; deployments: boolean; billing: boolean; marketing: boolean } | null;
  isAdmin?: boolean;
  // Billing
  plan?: 'FREE' | 'PRO' | 'TEAM';
  // The plan actually enforced, including access granted by a managed VPS
  // purchase - `plan` above stays the raw direct/BYO value on purpose. Use
  // this one for any plan display (badges, etc.); use `plan` only where BYO
  // coverage specifically needs to be distinguished (see VpsOnboardingModal).
  effectivePlan?: 'FREE' | 'PRO' | 'TEAM';
  subscriptionId?: string;
  subscriptionStatus?: 'active' | 'cancelled' | 'suspended' | 'expired';
  subscriptionEndsAt?: string;
  currency?: 'USD' | 'NGN';
  mustChangePassword?: boolean;
  emailVerified?: boolean;
  graceEmail1SentAt?: string | null;
  graceEmail3SentAt?: string | null;
  lockedAt?: string | null;
  hasVps?: boolean | null;
  shouldShowOnboarding?: boolean;
  // PAYG wallet - funds hourly compute billing on Hetzner-backed servers.
  // walletCurrency is locked in on first top-up and deliberately independent
  // of `currency` above (see server/src/services/wallet.service.ts).
  walletBalance?: number;
  walletCurrency?: 'NGN' | 'USD' | null;
}

export interface WalletSummary {
  // Provided by GET /wallet, which knows which processor is active and
  // therefore what it will actually accept. Never hard-code these.
  minTopup?: number;
  maxTopup?: number;
  balance: number;
  currency: string;
  burnPerHour: number;
  runwayHours: number | null;
  suggestedTopups: number[];
  hasPaygInstance: boolean;
}

export interface WalletTransaction {
  id: string;
  userId: string;
  vpsInstanceId?: string | null;
  kind: 'topup' | 'debit' | 'refund' | 'adjustment';
  amount: number;
  currency: string;
  balanceAfter: number;
  periodStart?: string | null;
  periodEnd?: string | null;
  hours?: number | null;
  createdAt: string;
  vpsInstance?: { customName: string | null } | null;
}

export interface BillingUsage {
  plan: 'FREE' | 'PRO' | 'TEAM';
  // Which record grants the plan above - 'vps' means it comes from a managed
  // VPS purchase, not a direct subscription, so there's nothing to cancel via
  // /billing/cancel (see effective-plan.ts on the server).
  planSource?: 'byo' | 'vps' | null;
  usage: {
    servers: number;
    projects: number;
    containers: number;
    deploymentsToday: number;
    teamMembers: number;
    databases: number;
  };
  limits: {
    maxServers: number;
    maxProjects: number;
    maxContainers: number;
    maxDeploysPerDay: number;
    maxDatabases: number;
    logRetentionDays: number;
    teamMembers: number;
    backups: boolean;
  };
  subscriptionStatus?: string;
  subscriptionEndsAt?: string;
  // Whether anything charges this customer again on its own. False for naira
  // plans, which settle as one-time payments, so subscriptionEndsAt is the date
  // access stops rather than the date a card gets billed.
  autoRenews?: boolean;
  currency?: 'USD' | 'NGN';
}

export interface AuthResponse {
  message: string;
  user: User;
  token: string;
}


export interface Server {
  id: string;
  name: string;
  ipAddress: string;
  port: number;
  username: string;
  status: 'connecting' | 'online' | 'offline' | 'unreachable' | 'error' | 'restarting';
  os?: string;
  cpuCores?: number;
  memoryMb?: number;
  diskGb?: number;
  createdAt: string;
  updatedAt: string;
  lastSeen?: string;
  metrics?: ServerMetric[];
  isLocked?: boolean;
  isPlanDowngraded?: boolean;
  // Rescue-mode recovery for Contabo-provisioned servers - see
  // vps-recovery.service.ts on the server. canRecover reflects both
  // eligibility (Contabo-provisioned, active) and no recovery already in
  // flight.
  canRecover?: boolean;
  recoveryStatus?: 'triggering_rescue' | 'waiting_for_rescue' | 'applying_fixes' | 'rebooting' | 'verifying' | 'succeeded' | 'failed' | null;
  recoveryStartedAt?: string | null;
  recoveryError?: string | null;
  recoveryLog?: Array<{ at: string; step: string; detail: string | null }> | null;
  // Only ever non-null for a PAYG (Hetzner, wallet-billed) server - see
  // payg-billing.service.ts. null for monthly/BYO servers, where the
  // underlying VpsInstance.status means something else entirely
  // (provisioning lifecycle, not "paused for non-payment").
  paygStatus?: 'pending_payment' | 'provisioning' | 'active' | 'pausing' | 'paused' | 'resuming' | 'deprovisioning' | 'deprovisioned_unpaid' | 'failed' | null;
  // True for a Hetzner PAYG or Contabo monthly server Symplax provisioned -
  // false/undefined for a BYO server the customer connected themselves.
  // Deleting a provisioned one destroys a real, billed VM; deleting a BYO
  // one just unlinks it, the Danger Zone copy has to say which is which.
  isProvisioned?: boolean;
}

export interface DockerContainerStat {
  id: string;
  name: string;
  cpu: string;
  mem: string;    // e.g. "128MiB / 2GiB"
  memPerc: string; // e.g. "6.25%"
  netIO?: string; // e.g. "1.2kB / 456B" (in / out)
}

export interface ServerMetric {
  id: string;
  serverId: string;
  cpuUsage: number;
  memoryUsage: number;
  diskUsage: number;
  networkIn?: number;
  networkOut?: number;
  dockerStats?: DockerContainerStat[];
  timestamp: string;
}


export interface Deployment {
  id: string;
  name: string;
  /** No website: no domain or port, healthy when it keeps running. */
  background?: boolean;
  gitUrl: string;
  branch: string;
  framework?: string;
  status: 'pending' | 'deploying' | 'building' | 'deployed' | 'failed' | 'rolling_back';
  domain?: string;
  rootPath?: string;
  port?: number;
  publicPort?: number;
  healthCheckPath?: string;
  healthCheckStatus?: number;
  envVars?: any;
  serverId: string;
  createdAt: string;
  updatedAt: string;
  deployedAt?: string;
  volumes?: string[];
  // Adoption & Conversion
  externalOrigin?: boolean;
  adoptionData?: any;
  originType?: 'native' | 'external' | 'converted' | 'marketplace' | 'image';
  isManaged?: boolean;
  conversionState?: string | null;
  conversionError?: string | null;
  isConversionLocked?: boolean;
  backupImageTag?: string | null;

  // Uptime, measured from outside against the public URL. Distinct from
  // `status`, which only says what the last deploy did: an app can be
  // 'deployed' and 'down' at the same time, and that combination is exactly
  // the one worth showing, because it is what the dashboard used to hide.
  uptimeStatus?: 'up' | 'down' | 'unknown' | null;
  uptimeLastCheckedAt?: string | null;
  uptimeLastStatusCode?: number | null;
  uptimeResponseMs?: number | null;
  uptimeDownSince?: string | null;

  sslEnabled?: boolean;
  sslIssuedAt?: string;
  sslExpiresAt?: string;
}

export interface DeploymentLog {
  id: string;
  deploymentId: string;
  message: string;
  level: 'info' | 'warning' | 'error';
  timestamp: string;
}

export interface RuntimeLog {
  msg: string;
  src: 'stdout' | 'stderr';
}

export type FailureInsightCategory =
  | 'port'
  | 'crash'
  | 'timeout'
  | 'http_error'
  | 'post_swap_crash'
  | 'unknown';

export interface FailureInsight {
  category: FailureInsightCategory;
  title: string;
  description: string;
  suggestion: string;
  /** Guessed from the health check rather than read from the app output. */
  inferred?: boolean;
}

export interface HealthCheckResult {
  attempts: number;
  timeToHealthy: string | null;
  finalStatus: 'success' | 'failed';
  failReason: string | null;
  mode?: 'custom' | 'auto-health' | 'fallback-root';
  resolvedPath?: string;
  expectedStatus?: number;
  checks: {
    timestamp: string;
    tcp: 'ok' | 'fail';
    httpStatus: number | null;
    responseTimeMs: number | null;
    result: 'pass' | 'fail';
    error?: string | null;
  }[];
}

export interface DeploymentExecution {
  id: string;
  deploymentId: string;
  type: string;
  status: 'PREPARING' | 'BUILDING' | 'STARTING' | 'VERIFYING' | 'SUCCESS' | 'FAILED';
  startedAt: string;
  completedAt?: string | null;
  healthCheckResult?: HealthCheckResult | null;
  runtimeLogs?: RuntimeLog[] | null;
  failureInsight?: FailureInsight | null;
}

export interface DeploymentHistory {
  id: string;
  deploymentId: string;
  imageUri: string;
  commitSha?: string | null;
  commitMessage?: string | null;
  branch?: string | null;
  triggeredBy?: string | null;
  duration?: number | null;
  createdAt: string;
  isSuccessful: boolean;
  type: 'deploy' | 'rollback';
}


export interface Notification {
  id: string;
  title: string;
  message: string;
  type: 'success' | 'warning' | 'error' | 'info';
  category?: string;
  isRead: boolean;
  createdAt: string;
}


export interface Project {
  id: string;
  name: string;
  rootPath: string;
  serverId: string;
  createdAt: string;
  updatedAt: string;
  server?: {
    id: string;
    name: string;
    status: Server['status'];
  };
}


export interface FileEntry {
  name: string;
  type: 'file' | 'directory';
  size?: number;
}

// Teams
export interface Team {
  id: string;
  name: string;
  slug: string;
  description?: string;
  role: 'admin' | 'member' | 'viewer';
  membersCount: number;
  createdAt: string;
}

export interface TeamMember {
  id: string;
  userId: string;
  email: string;
  name: string;
  role: 'admin' | 'member' | 'viewer';
  joinedAt: string;
}
