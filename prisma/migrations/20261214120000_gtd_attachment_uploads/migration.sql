CREATE TABLE "GtdAttachmentUpload" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "originalName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "stagingKey" TEXT NOT NULL,
    "storagePrefix" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sourceETag" TEXT,
    "leaseToken" TEXT,
    "leaseExpiresAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "completedAttachmentId" TEXT,
    CONSTRAINT "GtdAttachmentUpload_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "GtdAttachmentUpload_size_check" CHECK ("size" > 0 AND "size" <= 104857600)
);
CREATE UNIQUE INDEX "GtdAttachmentUpload_stagingKey_key" ON "GtdAttachmentUpload"("stagingKey");
CREATE UNIQUE INDEX "GtdAttachmentUpload_storagePrefix_key" ON "GtdAttachmentUpload"("storagePrefix");
CREATE INDEX "GtdAttachmentUpload_workspaceId_id_idx" ON "GtdAttachmentUpload"("workspaceId", "id");
CREATE INDEX "GtdAttachmentUpload_createdAt_idx" ON "GtdAttachmentUpload"("createdAt");
