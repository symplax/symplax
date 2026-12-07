-- Let a deployment have no declared health contract at all.
--
-- These two were NOT NULL with defaults of '/' and 200, which was right while
-- every deployment either came from a repository Symplax built or a marketplace
-- entry whose status someone had measured against a running container. A
-- user-supplied Docker image is neither: nobody has measured what it serves, and
-- it need not speak HTTP at all.
--
-- Assuming 200 on / for those is not a harmless default. Ghost answers 301 and
-- Uptime Kuma 302 when probed by container IP, and guessing 200 killed two
-- healthy rollouts before the catalog started recording measured values. NULL
-- now means "check the port is open and stop there", which is the strongest
-- claim that can be made without measuring.
--
-- Widening only: every existing row keeps its value, and the defaults still
-- apply to inserts that omit these columns, so the repository and marketplace
-- paths are untouched.
ALTER TABLE "deployments" ALTER COLUMN "healthCheckPath" DROP NOT NULL;
ALTER TABLE "deployments" ALTER COLUMN "healthCheckStatus" DROP NOT NULL;
