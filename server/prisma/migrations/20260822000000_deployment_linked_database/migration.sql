-- Links a marketplace app to the managed database provisioned for it. Until now
-- the relationship existed only as a naming convention, which broke on rename.
-- Nullable and additive: every existing row keeps NULL.
ALTER TABLE "deployments" ADD COLUMN "linkedDatabaseId" TEXT;

-- SetNull, not Cascade: deleting a database must not delete the app that used
-- it, only clear the link.
ALTER TABLE "deployments"
  ADD CONSTRAINT "deployments_linkedDatabaseId_fkey"
  FOREIGN KEY ("linkedDatabaseId") REFERENCES "databases"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "deployments_linkedDatabaseId_idx" ON "deployments"("linkedDatabaseId");
