-- Add missing index on servers.userId (most dashboard queries filter by userId)
CREATE INDEX IF NOT EXISTS "servers_userId_idx" ON "servers"("userId");

-- Add missing indexes on deployments (no indexes existed at all)
CREATE INDEX IF NOT EXISTS "deployments_userId_idx" ON "deployments"("userId");
CREATE INDEX IF NOT EXISTS "deployments_serverId_idx" ON "deployments"("serverId");
