-- AlterTable
ALTER TABLE "ApiToken" ADD COLUMN     "clientHost" TEXT,
ADD COLUMN     "clientIdHash" TEXT,
ADD COLUMN     "grantExpiresAt" TIMESTAMP(3),
ADD COLUMN     "kind" TEXT NOT NULL DEFAULT 'manual',
ADD COLUMN     "prevRefreshHash" TEXT,
ADD COLUMN     "refreshHash" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "ApiToken_refreshHash_key" ON "ApiToken"("refreshHash");

-- CreateIndex
CREATE UNIQUE INDEX "ApiToken_prevRefreshHash_key" ON "ApiToken"("prevRefreshHash");
