-- How each user's currency was determined, so a weak signal (IP geolocation)
-- can never overwrite a strong one (an actual payment). Existing rows are
-- backfilled to 'ip' because that is genuinely how they were set.
ALTER TABLE "users" ADD COLUMN "currencySource" TEXT NOT NULL DEFAULT 'ip';
