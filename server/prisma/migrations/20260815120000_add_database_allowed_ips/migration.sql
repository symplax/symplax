-- AlterTable
ALTER TABLE "databases" ADD COLUMN "allowedIps" JSONB NOT NULL DEFAULT '[]'::jsonb;
