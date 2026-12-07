-- AlterTable
ALTER TABLE "vps_instances" ADD COLUMN     "provisioningAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "nextRetryAt" TIMESTAMP(3);
