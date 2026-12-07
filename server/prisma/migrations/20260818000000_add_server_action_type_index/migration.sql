-- CreateIndex
-- Serves the "latest server_setup_core action per server" lookup in
-- GET /servers, which filters on (serverId, type) and orders by createdAt.
-- The existing (serverId, status, createdAt) index can't serve it because
-- `type` isn't a member, so that query was doing a full sequential scan of
-- the table on every servers-list fetch.
-- Deliberately NOT using CONCURRENTLY: Prisma wraps each migration in a
-- transaction and CREATE INDEX CONCURRENTLY is not allowed inside one.
CREATE INDEX IF NOT EXISTS "server_actions_serverId_type_createdAt_idx"
  ON "server_actions" ("serverId", "type", "createdAt");
