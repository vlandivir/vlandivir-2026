import {
  BadRequestException,
  ConflictException,
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { GtdTaskEventType, GtdTaskStatus } from '../generated/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../services/storage.service';
import { GtdSearchService } from './gtd-search.service';
import {
  assertMp3Frames,
  audioUploadMetadata,
  GTD_UPLOAD_TTL_SECONDS,
  mp3AudioOffset,
} from './gtd-audio';

const LEASE_MS = 5 * 60_000;
const RETENTION_MS = 24 * 60 * 60_000;

@Injectable()
export class GtdAttachmentUploadsService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(GtdAttachmentUploadsService.name);
  private timer?: ReturnType<typeof setInterval>;
  private cleaning = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly search: GtdSearchService,
  ) {}

  onModuleInit() {
    const cleanup = () => {
      void this.cleanupExpired().catch(() =>
        this.logger.warn('GTD upload cleanup failed; will retry'),
      );
    };
    cleanup();
    this.timer = setInterval(cleanup, 60 * 60_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async prepare(
    workspaceId: string,
    taskId: string,
    input: { name?: unknown; mimeType?: unknown; size?: unknown },
  ) {
    const metadata = audioUploadMetadata(input);
    await this.requireActiveTask(workspaceId, taskId);
    const id = randomUUID();
    // No user-controlled filename is used in an object key.
    const stagingKey = `gtd-uploads/${workspaceId}/${taskId}/${id}.mp3`;
    const storagePrefix = `gtd/${workspaceId}/${taskId}/${id}/`;
    const expiresAt = new Date(Date.now() + GTD_UPLOAD_TTL_SECONDS * 1000);
    const signed = await this.storage.presignPrivateUpload(
      stagingKey,
      metadata.mimeType,
      metadata.size,
      GTD_UPLOAD_TTL_SECONDS,
    );
    await this.prisma.gtdAttachmentUpload.create({
      data: {
        id,
        workspaceId,
        taskId,
        ...metadata,
        stagingKey,
        storagePrefix,
        expiresAt,
      },
    });
    return {
      uploadId: id,
      method: 'PUT',
      ...signed,
      expiresAt: expiresAt.toISOString(),
    };
  }

  async complete(workspaceId: string, uploadId: string) {
    const upload = await this.prisma.gtdAttachmentUpload.findFirst({
      where: { id: uploadId, workspaceId },
    });
    if (!upload) throw new NotFoundException('Upload not found');
    if (upload.completedAt)
      return this.completedAttachment(workspaceId, upload.id);
    if (upload.expiresAt <= new Date())
      throw new GoneException('Upload expired; prepare a new upload');
    await this.requireActiveTask(workspaceId, upload.taskId);
    const leaseToken = randomUUID();
    const now = new Date();
    const claimed = await this.prisma.gtdAttachmentUpload.updateMany({
      where: {
        id: uploadId,
        workspaceId,
        completedAt: null,
        expiresAt: { gt: now },
        OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }],
      },
      data: { leaseToken, leaseExpiresAt: new Date(now.getTime() + LEASE_MS) },
    });
    if (!claimed.count) {
      const latest = await this.prisma.gtdAttachmentUpload.findFirst({
        where: { id: uploadId, workspaceId },
      });
      if (latest?.completedAt)
        return this.completedAttachment(workspaceId, uploadId);
      throw new ConflictException(
        'Upload is being finalized; retry complete shortly',
      );
    }
    const finalKey = `${upload.storagePrefix}${leaseToken}.mp3`;
    try {
      const object = await this.storage.headPrivateObject(upload.stagingKey);
      if (!object)
        throw new BadRequestException('Upload the MP3 bytes before completing');
      if (
        object.size !== upload.size ||
        object.mimeType !== upload.mimeType ||
        !object.etag
      ) {
        throw new BadRequestException(
          'Uploaded file size or content type does not match',
        );
      }
      if (upload.sourceETag && upload.sourceETag !== object.etag) {
        throw new ConflictException(
          'Uploaded file changed; prepare a new upload',
        );
      }
      // Freeze the expected source across retries/lease takeovers. Only a
      // verified snapshot of those bytes may become an attached original.
      const frozen = await this.prisma.gtdAttachmentUpload.updateMany({
        where: {
          id: uploadId,
          leaseToken,
          leaseExpiresAt: { gt: new Date() },
          completedAt: null,
          OR: [{ sourceETag: null }, { sourceETag: object.etag }],
        },
        data: { sourceETag: object.etag },
      });
      if (!frozen.count)
        throw new ConflictException('Upload finalization lease expired; retry');
      await this.storage.copyPrivateObject(
        upload.stagingKey,
        finalKey,
        object.etag,
        upload.mimeType,
      );
      // Spaces may ignore CopySourceIfMatch. Validate an attempt-specific private
      // snapshot, never a final key that another successful attempt can reference.
      const snapshot = await this.storage.headPrivateObject(finalKey);
      if (
        !snapshot ||
        snapshot.etag !== object.etag ||
        snapshot.size !== upload.size ||
        snapshot.mimeType !== upload.mimeType
      ) {
        throw new ConflictException(
          'Uploaded file changed during copy; prepare a new upload',
        );
      }
      const header = await this.storage.readPrivateRange(
        finalKey,
        0,
        Math.min(9, upload.size - 1),
        snapshot.etag,
      );
      const offset = mp3AudioOffset(header, upload.size);
      const frames = await this.storage.readPrivateRange(
        finalKey,
        offset,
        Math.min(offset + 65535, upload.size - 1),
        snapshot.etag,
      );
      assertMp3Frames(frames);
      await this.prisma.$transaction(async (tx) => {
        const commitAt = new Date();
        const finished = await tx.gtdAttachmentUpload.updateMany({
          where: {
            id: uploadId,
            workspaceId,
            leaseToken,
            leaseExpiresAt: { gt: commitAt },
            expiresAt: { gt: commitAt },
            completedAt: null,
          },
          data: {
            completedAt: commitAt,
            completedAttachmentId: uploadId,
            leaseToken: null,
            leaseExpiresAt: null,
          },
        });
        if (!finished.count)
          throw new ConflictException('Upload finalization expired; retry');
        const updated = await tx.gtdTask.updateMany({
          where: {
            id: upload.taskId,
            workspaceId,
            status: GtdTaskStatus.ACTIVE,
          },
          data: { updatedAt: commitAt },
        });
        if (!updated.count)
          throw new BadRequestException('Task is no longer active');
        await tx.gtdAttachment.create({
          data: {
            id: uploadId,
            taskId: upload.taskId,
            storageKey: finalKey,
            originalName: upload.originalName,
            mimeType: upload.mimeType,
            size: upload.size,
          },
        });
        await tx.gtdTaskEvent.create({
          data: {
            taskId: upload.taskId,
            type: GtdTaskEventType.ATTACHMENT_ADDED,
            metadata: { originalName: upload.originalName, size: upload.size },
          },
        });
      });
      // Keep staging until the PUT URL has expired. A client can still write to
      // that URL; hourly cleanup removes it together with the short-lived ticket.
      void this.search
        .indexTask(workspaceId, upload.taskId)
        .catch(() => this.logger.warn('Could not index task after MP3 upload'));
      return this.completedAttachment(workspaceId, uploadId);
    } catch (error) {
      // Never remove a final object here: another worker may have just committed it.
      await this.prisma.gtdAttachmentUpload
        .updateMany({
          where: { id: uploadId, leaseToken, completedAt: null },
          data: { leaseToken: null, leaseExpiresAt: null },
        })
        .catch(() => undefined);
      throw error;
    }
  }

  private async requireActiveTask(workspaceId: string, taskId: string) {
    const task = await this.prisma.gtdTask.findFirst({
      where: { id: taskId, workspaceId },
      select: { status: true },
    });
    if (!task) throw new NotFoundException('Task not found');
    if (task.status !== GtdTaskStatus.ACTIVE)
      throw new BadRequestException('Task is not active');
  }

  private async completedAttachment(workspaceId: string, id: string) {
    const attachment = await this.prisma.gtdAttachment.findFirst({
      where: { id, task: { workspaceId } },
      select: {
        id: true,
        taskId: true,
        originalName: true,
        mimeType: true,
        size: true,
        createdAt: true,
      },
    });
    if (!attachment) throw new NotFoundException('Attachment not found');
    return { attachment };
  }

  async cleanupExpired(now = new Date()) {
    if (this.cleaning) return;
    this.cleaning = true;
    try {
      const uploads = await this.prisma.gtdAttachmentUpload.findMany({
        where: {
          createdAt: { lt: new Date(now.getTime() - RETENTION_MS) },
          OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }],
        },
        orderBy: { createdAt: 'asc' },
        take: 100,
      });
      for (const upload of uploads) {
        try {
          await this.storage.deletePrivateObject(upload.stagingKey);
          const attached = upload.completedAt
            ? await this.prisma.gtdAttachment.findFirst({
                where: { id: upload.completedAttachmentId ?? upload.id },
                select: { storageKey: true },
              })
            : null;
          await this.storage.deletePrivateObjectsWithPrefix(
            upload.storagePrefix,
            attached?.storageKey,
          );
          await this.prisma.gtdAttachmentUpload.delete({
            where: { id: upload.id },
          });
        } catch {
          this.logger.warn(
            `Could not clean GTD upload ${upload.id}; will retry`,
          );
        }
      }
    } finally {
      this.cleaning = false;
    }
  }
}
