-- AlterTable
ALTER TABLE "GtdTask" ADD COLUMN "pomodoroCompletedCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "GtdTask" ADD COLUMN "pomodoroIncompleteSeconds" INTEGER NOT NULL DEFAULT 0;

-- CreateEnum
CREATE TYPE "GtdPomodoroOutcome" AS ENUM ('COMPLETED', 'STOPPED');

-- CreateTable
CREATE TABLE "GtdPomodoroSession" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "outcome" "GtdPomodoroOutcome" NOT NULL,
    "elapsedSeconds" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GtdPomodoroSession_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "GtdPomodoroSession_taskId_clientId_key" ON "GtdPomodoroSession"("taskId", "clientId");

-- CreateIndex
CREATE INDEX "GtdPomodoroSession_taskId_createdAt_idx" ON "GtdPomodoroSession"("taskId", "createdAt");

-- AddForeignKey
ALTER TABLE "GtdPomodoroSession" ADD CONSTRAINT "GtdPomodoroSession_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "GtdTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;
