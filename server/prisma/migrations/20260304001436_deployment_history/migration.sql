-- CreateTable
CREATE TABLE "deployment_history" (
    "id" TEXT NOT NULL,
    "deploymentId" TEXT NOT NULL,
    "imageUri" TEXT NOT NULL,
    "commitSha" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "isSuccessful" BOOLEAN NOT NULL DEFAULT true,
    "type" TEXT NOT NULL DEFAULT 'deploy',

    CONSTRAINT "deployment_history_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "deployment_history_deploymentId_createdAt_idx" ON "deployment_history"("deploymentId", "createdAt");

-- AddForeignKey
ALTER TABLE "deployment_history" ADD CONSTRAINT "deployment_history_deploymentId_fkey" FOREIGN KEY ("deploymentId") REFERENCES "deployments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
