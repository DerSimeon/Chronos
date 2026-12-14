-- AlterTable
ALTER TABLE "Stack" ADD COLUMN     "backupRecipients" TEXT[] DEFAULT ARRAY[]::TEXT[];
