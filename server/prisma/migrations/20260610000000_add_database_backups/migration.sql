-- CreateTable
CREATE TABLE "database_backups" (
    "id" TEXT NOT NULL,
    "databaseId" TEXT NOT NULL,
    "serverId" TEXT NOT NULL,
    "bucketName" TEXT NOT NULL,
    "s3Key" TEXT NOT NULL,
    "size" BIGINT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "engine" TEXT NOT NULL,
    "isAutomatic" BOOLEAN NOT NULL DEFAULT false,
    "note" TEXT,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "database_backups_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "database_backups_databaseId_idx" ON "database_backups"("databaseId");

-- CreateIndex
CREATE INDEX "database_backups_serverId_idx" ON "database_backups"("serverId");

-- CreateIndex
CREATE INDEX "database_backups_expiresAt_idx" ON "database_backups"("expiresAt");

-- AddForeignKey
ALTER TABLE "database_backups" ADD CONSTRAINT "database_backups_databaseId_fkey" FOREIGN KEY ("databaseId") REFERENCES "databases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "database_backups" ADD CONSTRAINT "database_backups_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "servers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
