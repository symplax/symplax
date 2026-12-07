-- The exact image a deployment is running (repo@sha256:...), so "update
-- available" can compare against what the tag resolves to today. The tag alone
-- cannot: catalog tags are floating majors, so the stored tag and the catalog
-- tag match forever while the image behind them is rebuilt every few weeks.
ALTER TABLE "deployments" ADD COLUMN "imageDigest" TEXT;
