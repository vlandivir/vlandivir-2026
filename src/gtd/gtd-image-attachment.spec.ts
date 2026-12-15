import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import type { StorageService } from '../services/storage.service';
import { GTD_MAX_FILE_BYTES, GtdService } from './gtd.service';

describe('GTD original image attachments for agents', () => {
  const original = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
    'base64',
  );
  const attachment = {
    id: 'image-1',
    taskId: 'archived-task',
    storageKey: 'gtd/ws/archived-task/image.png',
    originalName: 'screen.png',
    mimeType: 'image/png',
    size: original.length,
  };
  const setup = (row: unknown = attachment, bytes = original) => {
    // Emulate the DB scope: a foreign key must behave like a missing file.
    const findFirst = jest
      .fn()
      .mockImplementation(({ where }) =>
        Promise.resolve(
          where.task.workspaceId === 'ws' && where.id === attachment.id
            ? row
            : null,
        ),
      );
    const downloadByKey = jest.fn().mockResolvedValue(bytes);
    return {
      findFirst,
      downloadByKey,
      service: new GtdService(
        { gtdAttachment: { findFirst } } as unknown as PrismaService,
        { downloadByKey } as unknown as StorageService,
      ),
    };
  };

  it('reads unmodified image bytes, including attachments in the archive', async () => {
    const { service, downloadByKey, findFirst } = setup();
    const result = await service.imageAttachmentForAgent('ws', 'image-1');
    expect(result.buffer.equals(original)).toBe(true);
    expect(result.attachment).toEqual(attachment);
    expect(downloadByKey).toHaveBeenCalledWith(attachment.storageKey);
    expect(findFirst).toHaveBeenCalledWith({
      where: { id: 'image-1', task: { workspaceId: 'ws' } },
    });
  });

  it.each([
    ['another-workspace', 'image-1'],
    ['ws', 'missing-image'],
  ])(
    'does not read storage for unavailable attachment %s/%s',
    async (ws, id) => {
      const { service, downloadByKey } = setup();
      await expect(service.imageAttachmentForAgent(ws, id)).rejects.toThrow(
        NotFoundException,
      );
      expect(downloadByKey).not.toHaveBeenCalled();
    },
  );

  it.each(['text/markdown', 'audio/mpeg', 'application/pdf', 'image/svg+xml'])(
    'rejects %s before downloading its bytes',
    async (mimeType) => {
      const { service, downloadByKey } = setup({ ...attachment, mimeType });
      await expect(
        service.imageAttachmentForAgent('ws', 'image-1'),
      ).rejects.toThrow(BadRequestException);
      expect(downloadByKey).not.toHaveBeenCalled();
    },
  );

  it.each([0, GTD_MAX_FILE_BYTES + 1])(
    'rejects invalid recorded image size %s before reading storage',
    async (size) => {
      const { service, downloadByKey } = setup({ ...attachment, size });
      await expect(
        service.imageAttachmentForAgent('ws', 'image-1'),
      ).rejects.toThrow(BadRequestException);
      expect(downloadByKey).not.toHaveBeenCalled();
    },
  );

  it.each([0, GTD_MAX_FILE_BYTES + 1])(
    'also checks actual image size %s from storage',
    async (size) => {
      const { service } = setup(attachment, Buffer.alloc(size));
      await expect(
        service.imageAttachmentForAgent('ws', 'image-1'),
      ).rejects.toThrow(BadRequestException);
    },
  );
});
