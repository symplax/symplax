-- AlterTable
ALTER TABLE "users" ADD COLUMN     "walletBalance" DECIMAL(14,4) NOT NULL DEFAULT 0,
ADD COLUMN     "walletCurrency" TEXT,
ADD COLUMN     "lowBalanceNotifiedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "vps_instances" ADD COLUMN     "billingMode" TEXT NOT NULL DEFAULT 'monthly',
ADD COLUMN     "hourlyRate" DECIMAL(12,6),
ADD COLUMN     "billingCurrency" TEXT,
ADD COLUMN     "lastBilledAt" TIMESTAMP(3),
ADD COLUMN     "pausedAt" TIMESTAMP(3),
ADD COLUMN     "pauseNotifiedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "wallet_transactions" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "vpsInstanceId" TEXT,
    "kind" TEXT NOT NULL,
    "amount" DECIMAL(14,4) NOT NULL,
    "currency" TEXT NOT NULL,
    "balanceAfter" DECIMAL(14,4) NOT NULL,
    "periodStart" TIMESTAMP(3),
    "periodEnd" TIMESTAMP(3),
    "hours" INTEGER,
    "billingRecordId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wallet_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "wallet_transactions_vpsInstanceId_periodEnd_key" ON "wallet_transactions"("vpsInstanceId", "periodEnd");

-- CreateIndex
CREATE INDEX "wallet_transactions_userId_createdAt_idx" ON "wallet_transactions"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "vps_instances_billingMode_status_idx" ON "vps_instances"("billingMode", "status");

-- CreateIndex
CREATE INDEX "billing_records_userId_createdAt_idx" ON "billing_records"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "billing_records_createdAt_idx" ON "billing_records"("createdAt");

-- AddForeignKey
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_vpsInstanceId_fkey" FOREIGN KEY ("vpsInstanceId") REFERENCES "vps_instances"("id") ON DELETE SET NULL ON UPDATE CASCADE;
