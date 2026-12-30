import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { MediaCatalogService } from './media-catalog.service';
import type { MediaStorageService } from './media-storage.service';
import type { MediaYandexDiskService } from './media-yandex-disk.service';
import { yandexMediaEntry } from './media-yandex';

const hash = (value: string | Buffer) =>
  createHash('sha256').update(value).digest('hex');

describe('Merged media catalog', () => {
  it('adds Disk files to the calendar and skips a duplicate sha256', async () => {
    const archiveBytes = Buffer.from('archive-photo');
    const archive = {
      sourcePath: 'aaa-media-archive/07.09/2020/old.jpg',
      captureDate: '2020-07-09',
      contentType: 'image/jpeg',
      bytes: archiveBytes.length,
      sha256: hash(archiveBytes),
      key: `originals/${hash(archiveBytes)}/aaa-media-archive/07.09/2020/old.jpg`,
    };
    const catalogBytes = Buffer.from(
      JSON.stringify({ version: 1, scope: 'full', entries: [archive] }),
    );
    const catalogKey = `catalogs/full/${hash(catalogBytes)}.json`;
    const duplicate = yandexMediaEntry({
      name: '2026-07-09 10-00-00.jpg',
      path: 'disk:/МоиФото2026/2026-07-09 10-00-00.jpg',
      type: 'file',
      size: 11,
      mime_type: 'image/jpeg',
      media_type: 'image',
      sha256: archive.sha256,
    })!;
    const fresh = yandexMediaEntry({
      name: '2026-07-09 19-26-03.HEIC',
      path: 'disk:/МоиФото2026/2026-07-09 19-26-03.HEIC',
      type: 'file',
      size: 22,
      mime_type: 'image/heic',
      media_type: 'image',
      sha256: 'c'.repeat(64),
      exif: { date_time: '2026-07-09T17:26:03+00:00' },
    })!;
    const catalog = new MediaCatalogService(
      {
        get: (key: string) =>
          key === 'MEDIA_S3_CATALOG_KEY' ? catalogKey : undefined,
      } as ConfigService,
      {
        open: async () => ({
          body: Readable.from([catalogBytes]),
          contentLength: catalogBytes.length,
        }),
      } as unknown as MediaStorageService,
      {
        entries: async () => [duplicate, fresh],
      } as unknown as MediaYandexDiskService,
    );

    const day = await catalog.list({
      query: '',
      year: '',
      day: '07-09',
      page: 1,
    });
    expect(day.entries.map((entry) => entry.sourcePath)).toEqual([
      fresh.sourcePath,
      archive.sourcePath,
    ]);
    expect((await catalog.calendar()).get('07-09')).toMatchObject({
      count: 2,
      photos: 2,
    });
    expect(await catalog.find(duplicate.id)).toBeUndefined();
    expect(await catalog.find(fresh.id)).toMatchObject({ origin: 'yandex' });
  });
});
