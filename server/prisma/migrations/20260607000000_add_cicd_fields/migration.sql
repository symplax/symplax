ALTER TABLE "deployments" ADD COLUMN IF NOT EXISTS "deployHookSecret" TEXT;
ALTER TABLE "deployments" ADD COLUMN IF NOT EXISTS "watchPaths" JSONB;
ALTER TABLE "deployments" ADD COLUMN IF NOT EXISTS "slackWebhook" TEXT;
ALTER TABLE "deployments" ALTER COLUMN "autoDeploy" SET DEFAULT true;
