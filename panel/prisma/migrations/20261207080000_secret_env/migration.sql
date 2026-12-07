-- CreateTable
CREATE TABLE "SecretEnv" (
    "stackId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "ref" TEXT NOT NULL,

    CONSTRAINT "SecretEnv_pkey" PRIMARY KEY ("stackId","name")
);

-- AddForeignKey
ALTER TABLE "SecretEnv" ADD CONSTRAINT "SecretEnv_stackId_fkey" FOREIGN KEY ("stackId") REFERENCES "Stack"("id") ON DELETE CASCADE ON UPDATE CASCADE;
