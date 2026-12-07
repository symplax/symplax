-- AlterTable
ALTER TABLE "billing_records" ADD COLUMN     "type" TEXT NOT NULL DEFAULT 'subscription';

-- CreateTable
CREATE TABLE "vps_instances" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "serverId" TEXT,
    "tier" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'contabo',
    "providerInstanceId" TEXT,
    "providerProductId" TEXT NOT NULL,
    "region" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending_payment',
    "failureReason" TEXT,
    "costEur" DOUBLE PRECISION,
    "priceNgn" DOUBLE PRECISION NOT NULL,
    "rootPassword" TEXT,
    "subscriptionId" TEXT,
    "subscriptionStatus" TEXT,
    "subscriptionEndsAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vps_instances_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "vps_instances_serverId_key" ON "vps_instances"("serverId");

-- CreateIndex
CREATE INDEX "vps_instances_userId_idx" ON "vps_instances"("userId");

-- AddForeignKey
ALTER TABLE "vps_instances" ADD CONSTRAINT "vps_instances_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vps_instances" ADD CONSTRAINT "vps_instances_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "servers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
