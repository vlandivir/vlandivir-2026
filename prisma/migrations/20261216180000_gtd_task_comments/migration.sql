CREATE TABLE "GtdTaskComment" (
    "id" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "text" VARCHAR(10000) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "GtdTaskComment_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "GtdTaskComment_taskId_clientId_key" ON "GtdTaskComment"("taskId", "clientId");
CREATE INDEX "GtdTaskComment_taskId_createdAt_id_idx" ON "GtdTaskComment"("taskId", "createdAt", "id");
ALTER TABLE "GtdTaskComment" ADD CONSTRAINT "GtdTaskComment_taskId_fkey"
    FOREIGN KEY ("taskId") REFERENCES "GtdTask"("id") ON DELETE CASCADE ON UPDATE CASCADE;
