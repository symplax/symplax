-- Read-only fields reported back by the builder: what start/build command
-- actually ran on the last successful build (auto-detected or the user's
-- own override), so the Settings tab can show real values instead of
-- generic placeholder text.
ALTER TABLE "deployments" ADD COLUMN "detectedBuildCommand" TEXT;
ALTER TABLE "deployments" ADD COLUMN "detectedStartCommand" TEXT;
