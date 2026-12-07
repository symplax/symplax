-- AlterTable
ALTER TABLE "users" ADD COLUMN "githubInstallationId" TEXT,
ADD COLUMN "githubInstallationToken" TEXT,
ADD COLUMN "githubInstallationTokenExpiry" TIMESTAMP(3);
