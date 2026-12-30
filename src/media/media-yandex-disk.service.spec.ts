import { ConfigService } from '@nestjs/config';
import { Readable } from 'node:stream';
import { MediaYandexDiskService } from './media-yandex-disk.service';
import type { MediaStorageService } from './media-storage.service';
import { yandexMediaEntry } from './media-yandex';

const file = (name: string, sha256: string) => ({
  name,
  path: `disk:/МоиФото2026/${name}`,
  type: 'file',
  size: 10,
  mime_type: 'image/jpeg',
  media_type: 'image',
  sha256,
});

function memoryStorage(initial?: Buffer) {
  let record = initial;
  return {
    stat: jest.fn(async () =>
      record
        ? {
            bytes: record.length,
            contentType: 'application/json',
            metadata: {},
          }
        : undefined,
    ),
    open: jest.fn(async () => {
      if (!record) {
        throw Object.assign(new Error('missing'), {
          $metadata: { httpStatusCode: 404 },
        });
      }
      return { body: Readable.from([record]), contentLength: record.length };
    }),
    put: jest.fn(async (_key: string, body: Buffer) => {
      record = Buffer.from(body);
      return '"1"';
    }),
  } as unknown as MediaStorageService & {
    put: jest.Mock;
  };
}

describe('Yandex Disk media index', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
  });

  function service(storage = memoryStorage()) {
    return new MediaYandexDiskService(
      {
        get: (key: string) =>
          key === 'YANDEX_DISK_OAUTH_TOKEN' ? 'token' : undefined,
      } as ConfigService,
      storage,
    );
  }

  async function waitForCalls(getCalls: () => number, expected: number) {
    await waitUntil(() => getCalls() >= expected);
  }

  async function waitUntil(ready: () => boolean | Promise<boolean>) {
    for (let i = 0; i < 40; i += 1) {
      if (await ready()) return;
      await Promise.resolve();
    }
  }

  it('walks the folder, serves a stale index immediately, and keeps the last index if Disk fails', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-30T12:00:00Z'));
    const pages = [
      [file('2026-07-09 19-26-03.jpg', 'a'.repeat(64))],
      [
        file('2026-07-09 19-26-03.jpg', 'a'.repeat(64)),
        file('2026-07-10 08-00-00.jpg', 'b'.repeat(64)),
      ],
    ];
    let calls = 0;
    global.fetch = jest.fn(async () => {
      const items = pages[Math.min(calls, pages.length - 1)];
      calls += 1;
      if (calls === 3) {
        return { ok: false, status: 503, text: async () => 'down' } as Response;
      }
      return {
        ok: true,
        json: async () => ({ _embedded: { total: items.length, items } }),
      } as Response;
    }) as typeof fetch;

    const index = service();
    expect((await index.entries()).map((entry) => entry.sourcePath)).toEqual([
      'МоиФото2026/2026-07-09 19-26-03.jpg',
    ]);
    expect(await index.entries()).toHaveLength(1);
    expect(calls).toBe(1);

    jest.setSystemTime(new Date('2026-12-30T12:01:31Z'));
    expect(await index.entries()).toHaveLength(1);
    await waitForCalls(() => calls, 2);
    await waitUntil(async () => (await index.entries()).length === 2);
    expect((await index.entries()).map((entry) => entry.sha256)).toEqual([
      'a'.repeat(64),
      'b'.repeat(64),
    ]);
    expect(calls).toBe(2);

    jest.setSystemTime(new Date('2026-12-30T12:03:02Z'));
    expect(await index.entries()).toHaveLength(2);
    await waitForCalls(() => calls, 3);
    expect(await index.entries()).toHaveLength(2);
    expect(calls).toBe(3);
  });

  it('serves a persisted index before the Disk walk finishes', async () => {
    const saved = yandexMediaEntry(
      file('2026-07-09 19-26-03.jpg', 'a'.repeat(64)),
    )!;
    const storage = memoryStorage(
      Buffer.from(
        JSON.stringify({
          version: 1,
          savedAt: '2026-12-30T11:00:00.000Z',
          entries: [saved],
        }),
      ),
    );
    let release: (() => void) | undefined;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    global.fetch = jest.fn(async () => {
      await blocked;
      const items = [
        file('2026-07-09 19-26-03.jpg', 'a'.repeat(64)),
        file('2026-07-10 08-00-00.jpg', 'b'.repeat(64)),
      ];
      return {
        ok: true,
        json: async () => ({ _embedded: { total: items.length, items } }),
      } as Response;
    }) as typeof fetch;

    const index = service(storage);
    expect((await index.entries()).map((entry) => entry.sha256)).toEqual([
      'a'.repeat(64),
    ]);
    expect(global.fetch).toHaveBeenCalled();
    release?.();
    await waitUntil(async () => (await index.entries()).length === 2);
    expect(storage.put).toHaveBeenCalled();
    expect(await index.entries()).toHaveLength(2);
  });

  it('moves a file to Disk trash and restores it by the original path', async () => {
    const calls: Array<{ url: string; method: string }> = [];
    let trashed = false;
    global.fetch = jest.fn(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      calls.push({ url, method });
      if (method === 'DELETE') {
        trashed = true;
        return { ok: true, status: 204, text: async () => '' } as Response;
      }
      if (
        trashed &&
        url.includes('/resources?') &&
        !url.includes('/trash/') &&
        url.includes('photo.heic')
      ) {
        return {
          ok: false,
          status: 404,
          text: async () => 'missing',
        } as Response;
      }
      if (url.includes('/trash/resources?')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              _embedded: {
                total: 1,
                items: [
                  {
                    path: 'trash:/photo.heic',
                    origin_path: 'disk:/МоиФото2026/photo.heic',
                  },
                ],
              },
            }),
          json: async () => ({
            _embedded: {
              total: 1,
              items: [
                {
                  path: 'trash:/photo.heic',
                  origin_path: 'disk:/МоиФото2026/photo.heic',
                },
              ],
            },
          }),
        } as Response;
      }
      if (method === 'PUT') {
        trashed = false;
        return { ok: true, status: 201, text: async () => '{}' } as Response;
      }
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            _embedded: {
              total: 1,
              items: [file('photo.heic', 'c'.repeat(64))],
            },
          }),
        json: async () => ({
          _embedded: {
            total: 1,
            items: [file('photo.heic', 'c'.repeat(64))],
          },
        }),
      } as Response;
    }) as typeof fetch;

    const index = service();
    await index.entries();
    await index.moveToTrash('disk:/МоиФото2026/photo.heic');
    expect(calls.some((call) => call.method === 'DELETE')).toBe(true);
    expect(calls.find((call) => call.method === 'DELETE')?.url).toContain(
      'permanently=false',
    );
    expect(await index.entries()).toEqual([]);

    await index.restoreFromTrash('disk:/МоиФото2026/photo.heic');
    expect(calls.some((call) => call.method === 'PUT')).toBe(true);
    expect(calls.find((call) => call.method === 'PUT')?.url).toContain(
      'trash%3A%2Fphoto.heic',
    );
  });
});
