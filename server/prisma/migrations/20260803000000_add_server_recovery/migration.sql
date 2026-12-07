-- AlterTable
ALTER TABLE "servers" ADD COLUMN     "recoveryStatus" TEXT,
ADD COLUMN     "recoveryStartedAt" TIMESTAMP(3),
ADD COLUMN     "recoveryError" TEXT,
ADD COLUMN     "recoveryLog" JSONB;

-- CreateIndex
CREATE INDEX "servers_recoveryStatus_idx" ON "servers"("recoveryStatus");
