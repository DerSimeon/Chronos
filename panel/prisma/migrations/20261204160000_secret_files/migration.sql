-- CreateTable
CREATE TABLE "SecretShare" (
    "ownerStackId" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "targetStackId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SecretShare_pkey" PRIMARY KEY ("ownerStackId","key","targetStackId")
);

-- CreateTable
CREATE TABLE "SecretFile" (
    "stackId" UUID NOT NULL,
    "path" TEXT NOT NULL,
    "writable" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "SecretFile_pkey" PRIMARY KEY ("stackId","path")
);

-- CreateIndex
CREATE INDEX "SecretShare_targetStackId_idx" ON "SecretShare"("targetStackId");

-- AddForeignKey
ALTER TABLE "SecretShare" ADD CONSTRAINT "SecretShare_ownerStackId_fkey" FOREIGN KEY ("ownerStackId") REFERENCES "Stack"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecretShare" ADD CONSTRAINT "SecretShare_targetStackId_fkey" FOREIGN KEY ("targetStackId") REFERENCES "Stack"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SecretFile" ADD CONSTRAINT "SecretFile_stackId_fkey" FOREIGN KEY ("stackId") REFERENCES "Stack"("id") ON DELETE CASCADE ON UPDATE CASCADE;
