import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import * as sharp from 'sharp';
import type { MediaEntry } from './media-catalog.service';
import { MediaPreviewService } from './media-preview.service';
import type { MediaObjectsService } from './media-objects.service';
import type { MediaStorageService } from './media-storage.service';
import type { MediaYandexDiskService } from './media-yandex-disk.service';

function fixture(bytes: Buffer, degrees = 0) {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const sourcePath = 'selected/example.jpg';
  const entry: MediaEntry = {
    id: 'preview-image',
    sha256,
    sourcePath,
    captureDate: null,
    contentType: 'image/jpeg',
    bytes: bytes.length,
    key: `originals/${sha256}/${sourcePath}`,
  };
  const open = jest.fn(async () => ({
    body: Readable.from([bytes]),
    contentLength: bytes.length,
  }));
  const service = new MediaPreviewService(
    { open } as unknown as MediaObjectsService,
    {
      snapshot: async () =>
        new Map(degrees ? [[sha256, degrees] as const] : []),
    } as unknown as import('./media-rotation.service').MediaRotationService,
    { preview: jest.fn() } as unknown as MediaYandexDiskService,
    {
      stat: jest.fn(async () => undefined),
      open: jest.fn(),
      put: jest.fn(async () => '"1"'),
    } as unknown as MediaStorageService,
  );
  return { entry, open, service };
}

describe('Media preview generation', () => {
  it('coalesces requests, honors EXIF orientation, and strips metadata', async () => {
    const bytes = await sharp({
      create: { width: 1000, height: 600, channels: 3, background: '#367a99' },
    })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const { entry, open, service } = fixture(bytes);
    const [preview, concurrent] = await Promise.all([
      service.thumbnail(entry),
      service.thumbnail(entry),
    ]);
    expect(concurrent).toBe(preview);
    const metadata = await sharp(preview).metadata();
    expect(metadata).toMatchObject({ format: 'webp', width: 230, height: 384 });
    expect(metadata.exif).toBeUndefined();
    expect(await service.thumbnail(entry)).toBe(preview);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('applies the saved quarter turn after the original EXIF orientation', async () => {
    const bytes = await sharp({
      create: { width: 40, height: 10, channels: 3, background: '#367a99' },
    })
      .jpeg()
      .toBuffer();
    const { entry, service } = fixture(bytes, 90);
    const metadata = await sharp(await service.thumbnail(entry)).metadata();
    expect(metadata).toMatchObject({ width: 10, height: 40 });
  });

  it('does not read oversized inputs and handles unreadable images', async () => {
    const { entry, open, service } = fixture(Buffer.from('not an image'));
    await expect(
      service.thumbnail({ ...entry, bytes: 25 * 1024 * 1024 }),
    ).rejects.toThrow('No image preview');
    expect(open).not.toHaveBeenCalled();
    await expect(service.thumbnail(entry)).rejects.toThrow(
      'Image cannot be previewed',
    );
  });

  it('builds a WebP thumbnail from a Yandex JPEG preview', async () => {
    const jpeg = await sharp({
      create: { width: 80, height: 40, channels: 3, background: '#367a99' },
    })
      .jpeg()
      .toBuffer();
    const preview = jest.fn(async () => jpeg);
    const service = new MediaPreviewService(
      { open: jest.fn() } as unknown as MediaObjectsService,
      { snapshot: async () => new Map() } as never,
      { preview } as unknown as MediaYandexDiskService,
      {
        stat: jest.fn(async () => undefined),
        open: jest.fn(),
        put: jest.fn(async () => '"1"'),
      } as unknown as MediaStorageService,
    );
    const entry: MediaEntry = {
      id: 'd'.repeat(64),
      origin: 'yandex',
      sourcePath: 'МоиФото2026/2026-07-09 19-26-03.HEIC',
      captureDate: '2026-07-09',
      contentType: 'image/heic',
      bytes: 1200,
      sha256: 'e'.repeat(64),
      key: 'disk:/МоиФото2026/2026-07-09 19-26-03.HEIC',
    };
    const thumbnail = await service.thumbnail(entry);
    expect(await sharp(thumbnail).metadata()).toMatchObject({
      format: 'webp',
      width: 80,
      height: 40,
    });
    expect(preview).toHaveBeenCalledWith(entry.key, 'M');
    const movie: MediaEntry = {
      ...entry,
      sourcePath: 'МоиФото2026/2026-07-09 19-26-03.MOV',
      contentType: 'video/quicktime',
      sha256: 'f'.repeat(64),
      key: 'disk:/МоиФото2026/2026-07-09 19-26-03.MOV',
    };
    await expect(service.thumbnail(movie)).resolves.toBeInstanceOf(Buffer);
    expect(preview).toHaveBeenCalledWith(movie.key, 'M');
  });

  it('reuses a stored WebP thumbnail without reading the original', async () => {
    const stored = await sharp({
      create: { width: 12, height: 8, channels: 3, background: '#367a99' },
    })
      .webp()
      .toBuffer();
    const open = jest.fn();
    const storageOpen = jest.fn(async () => ({
      body: Readable.from([stored]),
      contentLength: stored.length,
    }));
    const service = new MediaPreviewService(
      { open } as unknown as MediaObjectsService,
      { snapshot: async () => new Map() } as never,
      { preview: jest.fn() } as unknown as MediaYandexDiskService,
      {
        stat: jest.fn(async () => ({
          bytes: stored.length,
          contentType: 'image/webp',
          metadata: {},
        })),
        open: storageOpen,
        put: jest.fn(),
      } as unknown as MediaStorageService,
    );
    const sha256 = 'a'.repeat(64);
    const thumbnail = await service.thumbnail({
      id: 'stored-image',
      sha256,
      sourcePath: 'selected/example.jpg',
      captureDate: null,
      contentType: 'image/jpeg',
      bytes: 1200,
      key: `originals/${sha256}/selected/example.jpg`,
    });
    expect(thumbnail.equals(stored)).toBe(true);
    expect(open).not.toHaveBeenCalled();
    expect(storageOpen).toHaveBeenCalledWith(
      `previews/webp/thumb/${sha256}-0.webp`,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });
});
