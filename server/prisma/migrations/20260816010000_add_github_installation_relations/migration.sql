-- CreateTable
CREATE TABLE "github_installations" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "installationId" TEXT NOT NULL,
    "accountLogin" TEXT,
    "accountType" TEXT,
    "token" TEXT,
    "tokenExpiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "github_installations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "github_repo_installations" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "repoFullName" TEXT NOT NULL,
    "installationId" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "github_repo_installations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "github_installations_installationId_key" ON "github_installations"("installationId");
CREATE INDEX "github_installations_userId_idx" ON "github_installations"("userId");
CREATE UNIQUE INDEX "github_repo_installations_userId_repoFullName_key" ON "github_repo_installations"("userId", "repoFullName");
CREATE INDEX "github_repo_installations_userId_idx" ON "github_repo_installations"("userId");

-- AddForeignKey
ALTER TABLE "github_installations" ADD CONSTRAINT "github_installations_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "github_repo_installations" ADD CONSTRAINT "github_repo_installations_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Migrate any existing single installation off the old flat User columns.
-- Row id is derived from userId (not a real cuid) — fine, it's an internal
-- primary key, doesn't need to look like Prisma's own generated ids.
INSERT INTO "github_installations" ("id", "userId", "installationId", "token", "tokenExpiresAt", "createdAt")
SELECT 'legacy_' || "id", "id", "githubInstallationId", "githubInstallationToken", "githubInstallationTokenExpiry", CURRENT_TIMESTAMP
FROM "users"
WHERE "githubInstallationId" IS NOT NULL;

-- AlterTable
ALTER TABLE "users" DROP COLUMN "githubInstallationId",
DROP COLUMN "githubInstallationToken",
DROP COLUMN "githubInstallationTokenExpiry";
