-- Which processor collected the money. NULL means Flutterwave, i.e. every
-- record written before Bachs existed, so no backfill is required.
ALTER TABLE "billing_records" ADD COLUMN "provider" TEXT;
