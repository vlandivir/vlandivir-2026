import { readFileSync } from 'fs';
import { resolve } from 'path';
import { GtdTaskStatus, PrismaClient } from '../generated/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import type { StorageService } from '../services/storage.service';
import type { GtdSearchService } from './gtd-search.service';
import { GtdAttachmentUploadsService } from './gtd-attachment-uploads.service';

// Explicit opt-in, never DATABASE_URL/POSTGRES_CONNECTION_STRING or the shared DB.
const databaseUrl = process.env.GTD_UPLOAD_TEST_DATABASE_URL;
if (databaseUrl) {
  const parsed = new URL(databaseUrl);
  if (
    parsed.hostname !== '127.0.0.1' ||
    parsed.pathname !== '/gtd_mp3_upload_test'
  ) {
    throw new Error(
      'Upload integration checks require the isolated local gtd_mp3_upload_test database',
    );
  }
}
const suite = databaseUrl ? describe : describe.skip;
const mp3 = () => {
  const data = Buffer.alloc(834);
  Buffer.from([255, 251, 144, 0]).copy(data);
  Buffer.from([255, 251, 144, 0]).copy(data, 417);
  return data;
};

suite('GTD uploads with isolated PostgreSQL', () => {
  const prisma = new PrismaClient({
    datasources: { db: { url: databaseUrl || 'postgresql://unused' } },
  });
  const objects = new Map<
    string,
    { bytes: Buffer; size: number; mimeType: string; etag: string }
  >();
  const storage = {
    presignPrivateUpload: jest.fn(async () => ({
      uploadUrl: 'https://storage.invalid/signed',
      headers: { 'Content-Type': 'audio/mpeg' },
    })),
    headPrivateObject: jest.fn(async (key: string) => objects.get(key) ?? null),
    readPrivateRange: jest.fn(
      async (key: string, start: number, end: number, etag: string) => {
        const object = objects.get(key)!;
        if (object.etag !== etag) throw new Error('PreconditionFailed');
        return object.bytes.subarray(start, end + 1);
      },
    ),
    copyPrivateObject: jest.fn(async (source: string, key: string) => {
      const object = objects.get(source)!;
      // Simulate Spaces ignoring CopySourceIfMatch; validate the private snapshot.
      objects.set(key, { ...object, bytes: Buffer.from(object.bytes) });
    }),
    deletePrivateObject: jest.fn(async (key: string) => {
      objects.delete(key);
    }),
    deletePrivateObjectsWithPrefix: jest.fn(
      async (prefix: string, keepKey?: string) => {
        for (const key of objects.keys())
          if (key.startsWith(prefix) && key !== keepKey) objects.delete(key);
      },
    ),
  };
  const search = { indexTask: jest.fn().mockResolvedValue(undefined) };
  const service = new GtdAttachmentUploadsService(
    prisma as PrismaService,
    storage as unknown as StorageService,
    search as unknown as GtdSearchService,
  );

  beforeAll(async () => {
    // Minimal pre-existing GTD tables; apply the actual new migration unchanged.
    await prisma.$executeRawUnsafe(
      `CREATE TYPE "GtdTaskStatus" AS ENUM ('ACTIVE', 'COMPLETED', 'CANCELED')`,
    );
    await prisma.$executeRawUnsafe(
      `CREATE TYPE "GtdTaskEventType" AS ENUM ('ATTACHMENT_ADDED')`,
    );
    await prisma.$executeRawUnsafe(
      `CREATE TABLE "GtdTask" ("id" TEXT PRIMARY KEY, "workspaceId" TEXT NOT NULL, "status" "GtdTaskStatus" NOT NULL, "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
    );
    await prisma.$executeRawUnsafe(
      `CREATE TABLE "GtdAttachment" ("id" TEXT PRIMARY KEY, "taskId" TEXT NOT NULL REFERENCES "GtdTask"("id") ON DELETE CASCADE, "storageKey" TEXT NOT NULL UNIQUE, "originalName" TEXT NOT NULL, "mimeType" TEXT NOT NULL, "size" INTEGER NOT NULL, "description" TEXT, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
    );
    await prisma.$executeRawUnsafe(
      `CREATE TABLE "GtdTaskEvent" ("id" TEXT PRIMARY KEY, "taskId" TEXT NOT NULL REFERENCES "GtdTask"("id") ON DELETE CASCADE, "type" "GtdTaskEventType" NOT NULL, "metadata" JSONB NOT NULL DEFAULT '{}', "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
    );
    const sql = readFileSync(
      resolve(
        __dirname,
        '../../prisma/migrations/20261214120000_gtd_attachment_uploads/migration.sql',
      ),
      'utf8',
    );
    for (const statement of sql.split(';').filter((value) => value.trim()))
      await prisma.$executeRawUnsafe(statement);
  });
  beforeEach(async () => {
    await prisma.$executeRawUnsafe(
      'TRUNCATE "GtdAttachmentUpload", "GtdTask", "GtdAttachment", "GtdTaskEvent"',
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO "GtdTask" ("id", "workspaceId", "status") VALUES ('task', 'ws', 'ACTIVE'), ('foreign', 'other', 'ACTIVE'), ('closed', 'ws', 'COMPLETED')`,
    );
    objects.clear();
    jest.clearAllMocks();
  });
  afterAll(async () => {
    await prisma.$executeRawUnsafe(
      'DROP TABLE IF EXISTS "GtdAttachmentUpload", "GtdAttachment", "GtdTaskEvent", "GtdTask"',
    );
    await prisma.$executeRawUnsafe(
      'DROP TYPE IF EXISTS "GtdTaskStatus", "GtdTaskEventType"',
    );
    await prisma.$disconnect();
  });

  async function uploaded() {
    const ticket = await service.prepare('ws', 'task', {
      name: 'interview.mp3',
      mimeType: 'audio/mpeg',
      size: 834,
    });
    const row = await prisma.gtdAttachmentUpload.findUniqueOrThrow({
      where: { id: ticket.uploadId },
    });
    objects.set(row.stagingKey, {
      bytes: mp3(),
      size: 834,
      mimeType: 'audio/mpeg',
      etag: 'original',
    });
    return row;
  }

  it('prepares a private upload with the exact size and 15-minute lifetime', async () => {
    const now = Date.now();
    const result = await service.prepare('ws', 'task', {
      name: 'interview.mp3',
      mimeType: 'audio/mp3',
      size: 104857600,
    });
    const row = await prisma.gtdAttachmentUpload.findUniqueOrThrow({
      where: { id: result.uploadId },
    });
    expect(row.size).toBe(104857600);
    expect(row.mimeType).toBe('audio/mpeg');
    expect(row.expiresAt.getTime() - now).toBeGreaterThanOrEqual(899000);
    expect(row.expiresAt.getTime() - now).toBeLessThanOrEqual(901000);
    expect(storage.presignPrivateUpload).toHaveBeenCalledWith(
      row.stagingKey,
      'audio/mpeg',
      104857600,
      900,
    );
  });

  it('completes once, emits one event, updates sync timestamp and returns metadata', async () => {
    const row = await uploaded();
    const old = new Date('2020-01-01');
    await prisma.gtdTask.updateMany({
      where: { id: 'task' },
      data: { updatedAt: old },
    });
    const result = await service.complete('ws', row.id);
    const attached = await prisma.gtdAttachment.findUniqueOrThrow({
      where: { id: row.id },
    });
    expect(result.attachment.id).toBe(row.id);
    expect(objects.has(attached.storageKey)).toBe(true);
    // A still-live staging URL cannot replace the committed file.
    objects.set(row.stagingKey, {
      bytes: Buffer.from('changed'),
      size: 7,
      mimeType: 'audio/mpeg',
      etag: 'changed',
    });
    expect(await service.complete('ws', row.id)).toEqual(result);
    expect(objects.get(attached.storageKey)!.bytes).toEqual(mp3());
    expect(await prisma.gtdAttachment.count()).toBe(1);
    expect(await prisma.gtdTaskEvent.count()).toBe(1);
    const task = await prisma.gtdTask.findFirst({
      where: { id: 'task' },
      select: { updatedAt: true },
    });
    expect(task!.updatedAt > old).toBe(true);
    expect(storage.copyPrivateObject).toHaveBeenCalledTimes(1);
    expect(search.indexTask).toHaveBeenCalledWith('ws', 'task');
  });

  it('prevents cross-workspace, unknown and closed-task uploads', async () => {
    for (const task of ['foreign', 'missing', 'closed']) {
      await expect(
        service.prepare('ws', task, {
          name: 'a.mp3',
          mimeType: 'audio/mpeg',
          size: 834,
        }),
      ).rejects.toThrow();
    }
    const row = await uploaded();
    await expect(service.complete('other', row.id)).rejects.toThrow(
      'Upload not found',
    );
    expect(storage.headPrivateObject).not.toHaveBeenCalled();
  });

  it('rejects expired and missing uploads before touching storage', async () => {
    const row = await uploaded();
    await prisma.gtdAttachmentUpload.update({
      where: { id: row.id },
      data: { expiresAt: new Date(0) },
    });
    await expect(service.complete('ws', row.id)).rejects.toThrow('expired');
    await expect(service.complete('ws', 'unknown')).rejects.toThrow(
      'Upload not found',
    );
    expect(storage.headPrivateObject).not.toHaveBeenCalled();
  });

  it.each(['missing', 'wrong-size', 'wrong-mime', 'not-mp3'])(
    'does not attach an invalid object: %s',
    async (mode) => {
      const row = await uploaded();
      if (mode === 'missing') objects.delete(row.stagingKey);
      else if (mode === 'wrong-size') objects.get(row.stagingKey)!.size++;
      else if (mode === 'wrong-mime')
        objects.get(row.stagingKey)!.mimeType = 'text/plain';
      else objects.get(row.stagingKey)!.bytes = Buffer.alloc(834);
      await expect(service.complete('ws', row.id)).rejects.toThrow();
      expect(await prisma.gtdAttachment.count()).toBe(0);
      expect(await prisma.gtdTaskEvent.count()).toBe(0);
      if (mode !== 'not-mp3')
        expect(storage.copyPrivateObject).not.toHaveBeenCalled();
      expect(
        (
          await prisma.gtdAttachmentUpload.findUniqueOrThrow({
            where: { id: row.id },
          })
        ).leaseToken,
      ).toBeNull();
    },
  );

  it('allows only one concurrent finalization', async () => {
    const row = await uploaded();
    const results = await Promise.allSettled([
      service.complete('ws', row.id),
      service.complete('ws', row.id),
    ]);
    expect(results.some((result) => result.status === 'fulfilled')).toBe(true);
    expect(await prisma.gtdAttachment.count()).toBe(1);
    expect(await prisma.gtdTaskEvent.count()).toBe(1);
    expect(storage.copyPrivateObject).toHaveBeenCalledTimes(1);
    await expect(service.complete('ws', row.id)).resolves.toHaveProperty(
      'attachment.id',
      row.id,
    );
  });

  it('recovers an expired lease but refuses replacement bytes after a failed finalize', async () => {
    const row = await uploaded();
    storage.copyPrivateObject.mockRejectedValueOnce(
      new Error('storage unavailable'),
    );
    await expect(service.complete('ws', row.id)).rejects.toThrow(
      'storage unavailable',
    );
    const frozen = await prisma.gtdAttachmentUpload.findUniqueOrThrow({
      where: { id: row.id },
    });
    expect(frozen.sourceETag).toBe('original');
    await prisma.gtdAttachmentUpload.update({
      where: { id: row.id },
      data: { leaseToken: 'crashed', leaseExpiresAt: new Date(0) },
    });
    objects.get(row.stagingKey)!.etag = 'replacement';
    await expect(service.complete('ws', row.id)).rejects.toThrow('changed');
    objects.get(row.stagingKey)!.etag = 'original';
    await expect(service.complete('ws', row.id)).resolves.toHaveProperty(
      'attachment.id',
      row.id,
    );
  });

  it('rejects a changed copy even when storage ignores the ETag condition', async () => {
    const row = await uploaded();
    storage.copyPrivateObject.mockImplementationOnce(async (_source, key) => {
      objects.set(key, {
        bytes: mp3(),
        size: 834,
        mimeType: 'audio/mpeg',
        etag: 'changed',
      });
    });
    await expect(service.complete('ws', row.id)).rejects.toThrow(
      'changed during copy',
    );
    expect(await prisma.gtdAttachment.count()).toBe(0);
    await expect(service.complete('ws', row.id)).resolves.toHaveProperty(
      'attachment.id',
      row.id,
    );
    const calls = storage.copyPrivateObject.mock.calls;
    expect(calls[0][1]).not.toBe(calls[1][1]);
  });

  it('does not attach when a task closes during the copy; transaction rolls back', async () => {
    const row = await uploaded();
    storage.copyPrivateObject.mockImplementationOnce(async (source, key) => {
      objects.set(key, objects.get(source)!);
      await prisma.gtdTask.updateMany({
        where: { id: 'task' },
        data: { status: GtdTaskStatus.COMPLETED },
      });
    });
    await expect(service.complete('ws', row.id)).rejects.toThrow(
      'no longer active',
    );
    expect(await prisma.gtdAttachment.count()).toBe(0);
    expect(
      (
        await prisma.gtdAttachmentUpload.findUniqueOrThrow({
          where: { id: row.id },
        })
      ).completedAt,
    ).toBeNull();
  });

  it('cleans expired tickets and uncommitted final objects, keeping attached originals', async () => {
    const completed = await uploaded();
    await service.complete('ws', completed.id);
    const attached = await prisma.gtdAttachment.findUniqueOrThrow({
      where: { id: completed.id },
    });
    const pending = await uploaded();
    const abandonedKey = `${pending.storagePrefix}abandoned.mp3`;
    objects.set(abandonedKey, objects.get(pending.stagingKey)!);
    const recent = await uploaded();
    await prisma.gtdAttachmentUpload.updateMany({
      where: { id: { in: [completed.id, pending.id] } },
      data: { createdAt: new Date(Date.now() - 25 * 3600000) },
    });
    await service.cleanupExpired();
    expect(objects.has(completed.stagingKey)).toBe(false);
    expect(objects.has(attached.storageKey)).toBe(true);
    expect(objects.has(pending.stagingKey)).toBe(false);
    expect(objects.has(abandonedKey)).toBe(false);
    expect(objects.has(recent.stagingKey)).toBe(true);
    expect(await prisma.gtdAttachmentUpload.count()).toBe(1);
    expect(await prisma.gtdAttachment.count()).toBe(1);
  });
  it('keeps cleanup tickets for retry after storage failure', async () => {
    const row = await uploaded();
    await prisma.gtdAttachmentUpload.update({
      where: { id: row.id },
      data: { createdAt: new Date(Date.now() - 25 * 3600000) },
    });
    storage.deletePrivateObject.mockRejectedValueOnce(
      new Error('storage unavailable'),
    );
    await service.cleanupExpired();
    expect(await prisma.gtdAttachmentUpload.count()).toBe(1);
    await service.cleanupExpired();
    expect(await prisma.gtdAttachmentUpload.count()).toBe(0);
  });
});
