-- AlterTable
ALTER TABLE "Backup" ADD COLUMN     "offsiteOnly" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "restart" BOOLEAN NOT NULL DEFAULT false;
