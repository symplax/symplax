-- Add emailVerified column — existing users are pre-verified so they aren't locked out at deploy
ALTER TABLE "users" ADD COLUMN "emailVerified" BOOLEAN NOT NULL DEFAULT false;
UPDATE "users" SET "emailVerified" = true;
