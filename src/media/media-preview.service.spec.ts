import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import * as sharp from 'sharp';
import type { MediaEntry } from './media-catalog.service';
import { MediaPreviewService } from './media-preview.service';
import type { MediaStorageService } from './media-storage.service';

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
    { open } as unknown as MediaStorageService,
    {
      snapshot: async () =>
        new Map(degrees ? [[sha256, degrees] as const] : []),
    } as unknown as import('./media-rotation.service').MediaRotationService,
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
});
