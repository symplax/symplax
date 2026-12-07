-- Every database an app uses, not just its primary one.
--
-- deployments."linkedDatabaseId" is one-to-many, which was enough while an app
-- got at most one database: a marketplace entry declares a single engine, and a
-- git deploy provisions none. A compose file routinely describes two, since an
-- app with Postgres alongside Redis is one of the commonest shapes there is,
-- and there was nowhere to record the second.
--
-- Added alongside rather than replacing it. "linkedDatabaseId" keeps its
-- meaning as the primary database, which is how backups and marketplace
-- reconciliation already read it, so existing call sites are untouched.
CREATE TABLE "deployment_database_links" (
    "deploymentId" TEXT NOT NULL,
    "databaseId"   TEXT NOT NULL,
    "serviceName"  TEXT,
    "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "deployment_database_links_pkey" PRIMARY KEY ("deploymentId","databaseId")
);

CREATE INDEX "deployment_database_links_databaseId_idx" ON "deployment_database_links"("databaseId");

ALTER TABLE "deployment_database_links"
  ADD CONSTRAINT "deployment_database_links_deploymentId_fkey"
  FOREIGN KEY ("deploymentId") REFERENCES "deployments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "deployment_database_links"
  ADD CONSTRAINT "deployment_database_links_databaseId_fkey"
  FOREIGN KEY ("databaseId") REFERENCES "databases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill, so the new table is the complete answer from day one rather than
-- only knowing about apps created after it existed.
INSERT INTO "deployment_database_links" ("deploymentId", "databaseId")
SELECT "id", "linkedDatabaseId" FROM "deployments" WHERE "linkedDatabaseId" IS NOT NULL
ON CONFLICT DO NOTHING;
