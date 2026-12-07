-- Marketplace installs deploy a published image and have no repository, so
-- gitUrl can no longer be required. Dropping NOT NULL is safe on a live table:
-- every existing row already has a value and no reader treats NULL specially
-- yet.
ALTER TABLE "deployments" ALTER COLUMN "gitUrl" DROP NOT NULL;

-- Which catalog entry an install came from, and the image tag running now.
-- NULL on every git-backed deployment, so no backfill is required.
ALTER TABLE "deployments" ADD COLUMN "marketplaceApp" TEXT;
ALTER TABLE "deployments" ADD COLUMN "marketplaceVersion" TEXT;
