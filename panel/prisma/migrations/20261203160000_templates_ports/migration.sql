-- AlterTable
ALTER TABLE "Stack" ADD COLUMN     "primaryService" TEXT,
ADD COLUMN     "templateSlug" TEXT;

-- CreateTable
CREATE TABLE "PortAllocation" (
    "nodeId" TEXT NOT NULL,
    "port" INTEGER NOT NULL,
    "protocol" TEXT NOT NULL,
    "stackId" UUID NOT NULL,
    "varKey" TEXT NOT NULL,

    CONSTRAINT "PortAllocation_pkey" PRIMARY KEY ("nodeId","port","protocol")
);

-- CreateIndex
CREATE INDEX "PortAllocation_stackId_idx" ON "PortAllocation"("stackId");

-- AddForeignKey
ALTER TABLE "PortAllocation" ADD CONSTRAINT "PortAllocation_stackId_fkey" FOREIGN KEY ("stackId") REFERENCES "Stack"("id") ON DELETE CASCADE ON UPDATE CASCADE;
