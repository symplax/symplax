-- AlterTable
ALTER TABLE "backups" ADD COLUMN     "expiresAt" TIMESTAMP(3),
ADD COLUMN     "isAutomatic" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "note" TEXT;

-- AlterTable
ALTER TABLE "deployments" ADD COLUMN     "autoBackupBeforeDeploy" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "backupRetentionDays" INTEGER NOT NULL DEFAULT 30,
ADD COLUMN     "backupSchedule" TEXT NOT NULL DEFAULT 'off',
ADD COLUMN     "lastBackupAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "backups_expiresAt_idx" ON "backups"("expiresAt");
