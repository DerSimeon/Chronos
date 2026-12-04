-- Roles move from a Postgres enum to a table. Written by hand: the generated diff dropped "User"."role" (data loss).

-- AlterTable first: the enum type "Role" must be gone before the table "Role" can exist.
-- AlterTable: keep every user's role, enum value -> text
ALTER TABLE "User" ALTER COLUMN "role" DROP DEFAULT;
ALTER TABLE "User" ALTER COLUMN "role" TYPE TEXT USING "role"::text;
ALTER TABLE "User" ALTER COLUMN "role" SET DEFAULT 'viewer';
ALTER TABLE "User" ADD COLUMN "resourceIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- DropEnum
DROP TYPE "Role";

-- CreateTable
CREATE TABLE "Role" (
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "scopes" TEXT[],
    "builtin" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Role_pkey" PRIMARY KEY ("name")
);

-- Built-in roles with the scopes of shared/utils/scopes.ts DEFAULT_ROLE_SCOPES (admin's list is ignored: always all).
INSERT INTO "Role" ("name", "description", "scopes", "builtin", "updatedAt") VALUES
  ('admin', '', ARRAY['server:power','server:console','server:files:read','server:files:write','stack:read','stack:create','stack:edit','stack:deploy','stack:secrets','stack:delete','stack:unsafe','schedule:read','schedule:write','schedule:run','backup:read','backup:create','backup:restore','backup:delete','template:read','template:write','node:read','admin:users','admin:tokens','admin:audit','admin:offsite'], true, CURRENT_TIMESTAMP),
  ('operator', '', ARRAY['server:power','server:console','server:files:read','server:files:write','stack:read','stack:create','stack:edit','stack:deploy','stack:secrets','stack:delete','schedule:read','schedule:write','schedule:run','backup:read','backup:create','backup:restore','backup:delete','template:read','node:read'], true, CURRENT_TIMESTAMP),
  ('viewer', '', ARRAY['server:files:read','stack:read','schedule:read','backup:read','template:read','node:read'], true, CURRENT_TIMESTAMP);

-- CreateTable
CREATE TABLE "Invite" (
    "id" UUID NOT NULL,
    "hash" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "resourceIds" TEXT[],
    "note" TEXT NOT NULL DEFAULT '',
    "createdById" UUID,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "usedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Invite_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Invite_hash_key" ON "Invite"("hash");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_role_fkey" FOREIGN KEY ("role") REFERENCES "Role"("name") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invite" ADD CONSTRAINT "Invite_role_fkey" FOREIGN KEY ("role") REFERENCES "Role"("name") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invite" ADD CONSTRAINT "Invite_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invite" ADD CONSTRAINT "Invite_usedById_fkey" FOREIGN KEY ("usedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
