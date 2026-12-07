-- SMTP credentials for one installed app, so a marketplace app that sends email
-- gets its variables injected instead of hand-typed.
--
-- Keyed per deployment rather than per user: each app sends as itself, and an
-- account-level credential would mean editing one app's sender silently changed
-- every other app's too.
CREATE TABLE "mail_credentials" (
    "id" TEXT NOT NULL,
    "deploymentId" TEXT NOT NULL,
    "host" TEXT NOT NULL,
    "port" INTEGER NOT NULL DEFAULT 587,
    "secure" BOOLEAN NOT NULL DEFAULT false,
    "username" TEXT NOT NULL,
    -- Encrypted at rest, same as Server.password and Database.password.
    "password" TEXT NOT NULL,
    "fromEmail" TEXT NOT NULL,
    "fromName" TEXT,
    "lastTestedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mail_credentials_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "mail_credentials_deploymentId_key" ON "mail_credentials"("deploymentId");

ALTER TABLE "mail_credentials" ADD CONSTRAINT "mail_credentials_deploymentId_fkey"
    FOREIGN KEY ("deploymentId") REFERENCES "deployments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
