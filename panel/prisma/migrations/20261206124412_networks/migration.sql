-- AlterTable
ALTER TABLE "Stack" ADD COLUMN     "internalPorts" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "networks" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "Network" (
    "name" TEXT NOT NULL,
    "nodeId" TEXT NOT NULL DEFAULT 'local',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Network_pkey" PRIMARY KEY ("name")
);
