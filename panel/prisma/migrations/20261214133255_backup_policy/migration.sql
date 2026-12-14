-- AlterTable
ALTER TABLE "Backup" ADD COLUMN     "exclude" JSONB;

-- AlterTable
ALTER TABLE "Stack" ADD COLUMN     "backupPolicy" JSONB NOT NULL DEFAULT '{}';
