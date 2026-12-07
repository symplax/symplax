-- CreateTable
CREATE TABLE "server_action_logs" (
    "id" TEXT NOT NULL,
    "actionId" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "level" TEXT NOT NULL DEFAULT 'info',
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "server_action_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "server_action_logs_actionId_timestamp_idx" ON "server_action_logs"("actionId", "timestamp");

-- AddForeignKey
ALTER TABLE "server_action_logs" ADD CONSTRAINT "server_action_logs_actionId_fkey" FOREIGN KEY ("actionId") REFERENCES "server_actions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
