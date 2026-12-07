-- Add isTestMode flag so pre-launch Flutterwave test-key transactions never
-- get counted as real revenue on the admin dashboard.
ALTER TABLE "billing_records" ADD COLUMN "isTestMode" BOOLEAN NOT NULL DEFAULT false;

-- Backfill: every record created before the live Flutterwave key swap
-- (2026-07-09 01:14 UTC) was necessarily created under test-mode keys.
UPDATE "billing_records" SET "isTestMode" = true WHERE "createdAt" < '2026-07-09T01:14:09Z';
