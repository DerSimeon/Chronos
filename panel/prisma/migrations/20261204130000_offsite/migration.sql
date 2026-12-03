-- AlterTable
ALTER TABLE "Backup" ADD COLUMN     "offsiteAt" TIMESTAMP(3),
ADD COLUMN     "offsiteSnapshot" TEXT;

-- CreateTable
CREATE TABLE "OffsiteRepo" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "repository" TEXT NOT NULL,
    "accessKeyId" TEXT NOT NULL,
    "secretAccessKey" TEXT NOT NULL,
    "password" TEXT NOT NULL,
    "region" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OffsiteRepo_pkey" PRIMARY KEY ("id")
);
