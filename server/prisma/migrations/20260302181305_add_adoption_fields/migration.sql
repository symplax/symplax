/*
  Warnings:

  - A unique constraint covering the columns `[githubId]` on the table `users` will be added. If there are existing duplicate values, this will fail.

*/
-- AlterTable
ALTER TABLE "deployments" ADD COLUMN     "adoptionData" JSONB,
ADD COLUMN     "externalOrigin" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "lastCommitSha" TEXT,
ADD COLUMN     "lastImageUri" TEXT,
ADD COLUMN     "rootPath" TEXT;

-- AlterTable
ALTER TABLE "servers" ADD COLUMN     "password" TEXT;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "githubAccessToken" TEXT,
ADD COLUMN     "githubAvatar" TEXT,
ADD COLUMN     "githubId" TEXT,
ADD COLUMN     "githubUsername" TEXT;

-- CreateTable
CREATE TABLE "backups" (
    "id" TEXT NOT NULL,
    "deploymentId" TEXT NOT NULL,
    "serverId" TEXT NOT NULL,
    "bucketName" TEXT NOT NULL,
    "s3Key" TEXT NOT NULL,
    "size" BIGINT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "backups_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "backups_deploymentId_idx" ON "backups"("deploymentId");

-- CreateIndex
CREATE INDEX "backups_serverId_idx" ON "backups"("serverId");

-- CreateIndex
CREATE UNIQUE INDEX "users_githubId_key" ON "users"("githubId");

-- AddForeignKey
ALTER TABLE "backups" ADD CONSTRAINT "backups_deploymentId_fkey" FOREIGN KEY ("deploymentId") REFERENCES "deployments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "backups" ADD CONSTRAINT "backups_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "servers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
