/** What each plan may do. Self-hosted installs are always TEAM (see effective-plan.ts). */
export const PLAN_LIMITS = {
  FREE: {
    maxServers: 1,
    maxProjects: 999999,
    maxContainers: 999999,  // apps unlimited on all plans
    // Two, not one. Postgres plus Redis is the ordinary shape of a web app,
    // not an upsell: the first user to hit this was mid-migration off Railway
    // with a funded wallet and a running VPS, and the thing that stopped him
    // was being unable to add a cache beside his database. A free plan should
    // let someone finish their first real deploy.
    maxDatabases: 2,
    // Fifteen, not five. The cap counts executions, so a failed deploy spends
    // the budget too, which meant it rate-limited debugging rather than usage:
    // the people most likely to hit it were the ones whose first app was not
    // working yet. Both free users who have seriously used the platform reached
    // 4 in a day on their first day, one mistake from being locked out for 24
    // hours at the worst possible moment. A build averages 124 seconds, so the
    // headroom costs cents.
    maxDeploysPerDay: 15,
    logRetentionDays: 7,
    teamMembers: 0,
    backups: false,
    ai_analysis: false,
    scheduledDeploys: false,
    autoDeploy: true,          // auto-deploy on git push is free for all
    postDeployCommands: false,
    rbac: false,
    auditLogs: false,
    maxCronJobs: 0,
    // API keys. Every plan gets them: a key acts as its owner, so it cannot exceed
    // the plan, and the CLI and MCP are how new developers find Symplax.
    maxApiKeys: 2,
  },
  PRO: {
    maxServers: 5,
    maxProjects: 999999,
    maxContainers: 999999,
    maxDatabases: 5,
    maxDeploysPerDay: 999999,
    logRetentionDays: 30,
    teamMembers: 0,
    backups: true,
    ai_analysis: true,
    scheduledDeploys: true,
    autoDeploy: true,
    postDeployCommands: true,
    rbac: false,
    auditLogs: false,
    maxCronJobs: 5,
    maxApiKeys: 10,
  },
  TEAM: {
    maxServers: 999999,
    maxProjects: 999999,
    maxContainers: 999999,
    maxDatabases: 999999,
    maxDeploysPerDay: 999999,
    logRetentionDays: 90,
    teamMembers: 999999,
    backups: true,
    ai_analysis: true,
    scheduledDeploys: true,
    autoDeploy: true,
    postDeployCommands: true,
    rbac: true,
    auditLogs: true,
    maxCronJobs: 999999,
    maxApiKeys: 10,
  },
};
