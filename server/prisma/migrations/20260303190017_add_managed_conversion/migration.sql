-- AlterTable
ALTER TABLE "deployments" ADD COLUMN     "backupImageTag" TEXT,
ADD COLUMN     "conversionError" TEXT,
ADD COLUMN     "conversionState" TEXT,
ADD COLUMN     "isConversionLocked" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "isManaged" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "originType" TEXT NOT NULL DEFAULT 'native',
ADD COLUMN     "originalContainerName" TEXT;
