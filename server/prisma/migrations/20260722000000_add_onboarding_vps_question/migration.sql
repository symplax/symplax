-- One-time post-verification onboarding question: does this user already
-- have a VPS? hasVps is nullable (unanswered until they interact with the
-- modal); hasSeenOnboarding gates the modal from ever showing twice.
ALTER TABLE "users" ADD COLUMN "hasVps" BOOLEAN;
ALTER TABLE "users" ADD COLUMN "hasSeenOnboarding" BOOLEAN NOT NULL DEFAULT false;
