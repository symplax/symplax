-- AlterTable
ALTER TABLE "deployments" ADD COLUMN     "sslEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "sslExpiresAt" TIMESTAMP(3),
ADD COLUMN     "sslIssuedAt" TIMESTAMP(3);
