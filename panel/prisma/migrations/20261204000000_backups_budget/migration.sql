-- AlterTable
ALTER TABLE "Stack" ADD COLUMN     "cpuLimit" DOUBLE PRECISION,
ADD COLUMN     "memoryLimitMb" INTEGER;

-- CreateTable
CREATE TABLE "Backup" (
    "id" UUID NOT NULL,
    "stackId" UUID NOT NULL,
    "scheduleId" UUID,
    "jobRunId" UUID,
    "kind" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "sizeBytes" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "sha256" TEXT,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'running',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Backup_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Backup_stackId_createdAt_idx" ON "Backup"("stackId", "createdAt");

-- CreateIndex
CREATE INDEX "Backup_scheduleId_idx" ON "Backup"("scheduleId");

-- AddForeignKey
ALTER TABLE "Backup" ADD CONSTRAINT "Backup_stackId_fkey" FOREIGN KEY ("stackId") REFERENCES "Stack"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Backup" ADD CONSTRAINT "Backup_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "Schedule"("id") ON DELETE SET NULL ON UPDATE CASCADE;
