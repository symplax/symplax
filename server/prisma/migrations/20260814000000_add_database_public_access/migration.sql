-- AlterTable
ALTER TABLE "databases" ADD COLUMN "publicAccess" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "databases" ADD COLUMN "publicAccessExpiresAt" TIMESTAMP(3);
