import { Readable } from 'node:stream';
import { MediaTrashService } from './media-trash.service';
import type { MediaStorageService } from './media-storage.service';

describe('media trash', () => {
  const id = 'a'.repeat(64);

  function record(trashed: string[] = []) {
    return Buffer.from(
      `${JSON.stringify({ version: 1, trashed, purged: [] })}\n`,
    );
  }

  it('retries a conflicting trash write after re-reading the record', async () => {
    let body = record();
    let etag = '"one"';
    let conflicts = 1;
    const storage = {
      async open() {
        return {
          body: Readable.from([body]),
          etag,
          contentLength: body.length,
        };
      },
      async put(
        _key: string,
        next: Buffer,
        options: { ifMatch?: string; ifNoneMatch?: string },
      ) {
        if (conflicts) {
          conflicts--;
          etag = '"two"';
          throw Object.assign(new Error('conflict'), {
            $metadata: { httpStatusCode: 412 },
          });
        }
        if (options.ifMatch && options.ifMatch !== etag) {
          throw Object.assign(new Error('conflict'), {
            $metadata: { httpStatusCode: 412 },
          });
        }
        body = next;
        etag = '"saved"';
        return etag;
      },
    };
    const service = new MediaTrashService(
      storage as unknown as MediaStorageService,
    );
    expect(await service.trash([id])).toEqual([id]);
    expect(JSON.parse(body.toString()).trashed).toEqual([id]);
  });

  it('hides a Disk file without deleting it on Yandex Disk', async () => {
    let body = record([id]);
    const remove = jest.fn();
    const storage = {
      async open() {
        return {
          body: Readable.from([body]),
          etag: '"1"',
          contentLength: body.length,
        };
      },
      async put(_key: string, next: Buffer) {
        body = next;
        return '"2"';
      },
      remove,
    };
    const service = new MediaTrashService(
      storage as unknown as MediaStorageService,
    );
    await expect(
      service.purge([
        {
          id,
          origin: 'yandex',
          sourcePath: 'МоиФото2026/photo.heic',
          captureDate: '2026-07-09',
          contentType: 'image/heic',
          bytes: 12,
          sha256: 'b'.repeat(64),
          key: 'disk:/МоиФото2026/photo.heic',
        },
      ]),
    ).resolves.toEqual({ removed: [id], errors: [] });
    expect(remove).not.toHaveBeenCalled();
    expect(JSON.parse(body.toString())).toMatchObject({
      trashed: [],
      purged: [id],
    });
  });

  it('keeps Disk file metadata so the archive trash can restore it later', async () => {
    let body = record();
    const storage = {
      async open() {
        return {
          body: Readable.from([body]),
          etag: '"1"',
          contentLength: body.length,
        };
      },
      async put(_key: string, next: Buffer) {
        body = next;
        return '"2"';
      },
    };
    const service = new MediaTrashService(
      storage as unknown as MediaStorageService,
    );
    const entry = {
      id,
      origin: 'yandex' as const,
      sourcePath: 'МоиФото2026/photo.heic',
      captureDate: '2026-07-09',
      contentType: 'image/heic',
      bytes: 12,
      sha256: 'b'.repeat(64),
      key: 'disk:/МоиФото2026/photo.heic',
    };
    await service.trash([id], [entry]);
    expect(await service.yandexEntry(id)).toMatchObject({
      key: entry.key,
    });
    await service.restore([id]);
    expect(await service.yandexEntry(id)).toBeUndefined();
  });
});
