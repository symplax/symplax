-- How long the agent should wait for this app to become healthy. NULL keeps
-- the agent's existing 60s default, so nothing changes for existing rows.
ALTER TABLE "deployments" ADD COLUMN "healthTimeoutSeconds" INTEGER;
