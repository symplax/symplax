/*
  Warnings:

  - You are about to drop the column `deploymentId` on the `deployment_logs` table. All the data in the column will be lost.
  - Added the required column `executionId` to the `deployment_logs` table without a default value. This is not possible if the table is not empty.

*/
-- DropForeignKey
ALTER TABLE "deployment_logs" DROP CONSTRAINT "deployment_logs_deploymentId_fkey";

-- DropIndex
DROP INDEX "deployment_logs_deploymentId_timestamp_idx";

-- Clear ephemeral build logs (they will be re-created by DeploymentExecution)
DELETE FROM "deployment_logs";

-- AlterTable
ALTER TABLE "deployment_logs" DROP COLUMN "deploymentId",
ADD COLUMN     "executionId" TEXT NOT NULL;

-- AlterTable
ALTER TABLE "deployments" ADD COLUMN     "activeExecutionId" TEXT;

-- CreateTable
CREATE TABLE "deployment_executions" (
    "id" TEXT NOT NULL,
    "deploymentId" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'deploy',
    "imageUri" TEXT,
    "commitSha" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PREPARING',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "deployment_executions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "deployment_executions_deploymentId_startedAt_idx" ON "deployment_executions"("deploymentId", "startedAt");

-- CreateIndex
CREATE INDEX "deployment_logs_executionId_timestamp_idx" ON "deployment_logs"("executionId", "timestamp");

-- AddForeignKey
ALTER TABLE "deployment_executions" ADD CONSTRAINT "deployment_executions_deploymentId_fkey" FOREIGN KEY ("deploymentId") REFERENCES "deployments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deployment_logs" ADD CONSTRAINT "deployment_logs_executionId_fkey" FOREIGN KEY ("executionId") REFERENCES "deployment_executions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
