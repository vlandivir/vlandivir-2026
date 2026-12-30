import { ConfigService } from '@nestjs/config';
import { MediaYandexDiskService } from './media-yandex-disk.service';

const file = (name: string, sha256: string) => ({
  name,
  path: `disk:/МоиФото2026/${name}`,
  type: 'file',
  size: 10,
  mime_type: 'image/jpeg',
  media_type: 'image',
  sha256,
});

describe('Yandex Disk media index', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
  });

  function service() {
    return new MediaYandexDiskService({
      get: (key: string) =>
        key === 'YANDEX_DISK_OAUTH_TOKEN' ? 'token' : undefined,
    } as ConfigService);
  }

  it('walks the folder, refreshes after TTL, and keeps the last index if Disk fails', async () => {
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
    expect((await index.entries()).map((entry) => entry.sha256)).toEqual([
      'a'.repeat(64),
      'b'.repeat(64),
    ]);
    expect(calls).toBe(2);

    jest.setSystemTime(new Date('2026-12-30T12:03:02Z'));
    expect(await index.entries()).toHaveLength(2);
    expect(calls).toBe(3);
  });
});
