import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { readFile } from 'fs/promises';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import * as path from 'path';
import { runInNewContext } from 'vm';
import * as sharp from 'sharp';
import * as request from 'supertest';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { DiaryPagesController } from './diary-pages.controller';
import { MediaPagesController } from './media-pages.controller';
import { renderCalendar } from './media/media-calendar.view';
import { MediaCatalogService } from './media/media-catalog.service';
import { MediaFavoritesService } from './media/media-favorites.service';
import { MediaNoteService } from './media/media-note.service';
import { MediaMusicService } from './media/media-music.service';
import { MediaSlideshowService } from './media/media-slideshow.service';
import { MediaTrashService } from './media/media-trash.service';
import { MediaObjectsService } from './media/media-objects.service';
import { MediaPreviewService } from './media/media-preview.service';
import { MediaRotationService } from './media/media-rotation.service';
import { MediaStorageService } from './media/media-storage.service';
import { MediaYandexDiskService } from './media/media-yandex-disk.service';

const owner = 'owner@example.test';
const anotherAdmin = 'admin@example.test';
const regularUser = 'user@example.test';

const hash = (value: string | Buffer) =>
  createHash('sha256').update(value).digest('hex');
const originalBytes = Buffer.from('0123456789');
const makeEntry = (
  sourcePath: string,
  captureDate: string | null,
  contentType: string,
  body = originalBytes,
) => {
  const sha256 = hash(body);
  return {
    sourcePath,
    captureDate,
    contentType,
    bytes: body.length,
    sha256,
    key: `originals/${sha256}/${sourcePath}`,
  };
};
const movie = makeEntry(
  'aaa-media-archive/03.06/2017/каникулы & <видео>.mp4',
  '2017-03-06',
  'video/mp4',
);
const legacy = makeEntry(
  'aaa-media-archive/04.02/2006/camera.AVI',
  '2006-04-02',
  'video/x-msvideo',
);
const undated = makeEntry(
  'aaa-media-archive/00-unsorted/original.nar',
  null,
  'application/octet-stream',
);
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZsAAAAASUVORK5CYII=',
  'base64',
);
const photoPreview = makeEntry(
  'aaa-media-archive/07.29/2020/thumbnail.png',
  '2020-07-29',
  'image/png',
  png,
);
const catalogBytes = Buffer.from(
  JSON.stringify({
    version: 1,
    scope: 'full',
    entries: [
      movie,
      legacy,
      undated,
      photoPreview,
      makeEntry(
        'aaa-media-archive/03.06/2015/old-photo.jpg',
        '2015-03-06',
        'image/jpeg',
      ),
      makeEntry(
        'aaa-media-archive/02.29/2020/leap-photo.jpg',
        '2020-02-29',
        'image/jpeg',
      ),
      ...Array.from({ length: 51 }, (_, i) =>
        makeEntry(`selected/photo-${i}.jpg`, '2018-03-06', 'image/jpeg'),
      ),
    ],
  }),
);
const catalogKey = `catalogs/full/${hash(catalogBytes)}.json`;
const fileUrl = (entry: typeof movie) => `/media/files/${hash(entry.key)}`;
const viewUrl = (entry: typeof movie) => `/media/view/${hash(entry.key)}`;

async function openSite(ownerEmail: string, pinnedCatalog = catalogKey) {
  const config: Record<string, string> = {
    GOOGLE_CLIENT_ID: 'test-client',
    GOOGLE_CLIENT_SECRET: 'test-oauth-secret',
    SESSION_SECRET: 'test-session-secret',
    ALLOWED_GOOGLE_EMAILS: `${anotherAdmin},${owner}`,
    MEDIA_OWNER_EMAIL: ownerEmail,
    MEDIA_S3_CATALOG_KEY: pinnedCatalog,
  };
  let rotationRecord: Buffer | undefined;
  let rotationEtag = '';
  let favoriteRecord: Buffer | undefined;
  let favoriteEtag = '';
  let trashRecord: Buffer | undefined;
  let trashEtag = '';
  const storage = {
    stat: jest.fn(
      async (): Promise<
        | {
            bytes: number;
            contentType?: string;
            metadata: Record<string, string>;
          }
        | undefined
      > => undefined,
    ),
    put: jest.fn(
      async (
        objectKey: string,
        body: Buffer,
        options: { ifMatch?: string; ifNoneMatch?: string },
      ) => {
        if (
          objectKey.startsWith('previews/webp/') ||
          objectKey === 'edits/yandex-media-index.json'
        ) {
          return '"1"';
        }
        const favorite = objectKey === 'edits/favorites.json';
        const trashed = objectKey === 'edits/trash.json';
        const currentEtag = favorite
          ? favoriteEtag
          : trashed
            ? trashEtag
            : rotationEtag;
        const currentRecord = favorite
          ? favoriteRecord
          : trashed
            ? trashRecord
            : rotationRecord;
        if (
          (options.ifMatch && options.ifMatch !== currentEtag) ||
          (options.ifNoneMatch === '*' && currentRecord)
        ) {
          throw Object.assign(new Error('conflict'), {
            $metadata: { httpStatusCode: 412 },
          });
        }
        const nextEtag = currentEtag === '"1"' ? '"2"' : '"1"';
        if (favorite) {
          favoriteRecord = Buffer.from(body);
          favoriteEtag = nextEtag;
        } else if (trashed) {
          trashRecord = Buffer.from(body);
          trashEtag = nextEtag;
        } else {
          rotationRecord = Buffer.from(body);
          rotationEtag = nextEtag;
        }
        return nextEtag;
      },
    ),
    copy: jest.fn(async () => undefined),
    remove: jest.fn(async (objectKey: string) => {
      if (objectKey === 'edits/favorites.json') {
        favoriteRecord = undefined;
        favoriteEtag = '';
      } else if (objectKey !== 'edits/rotations.json') {
        return;
      } else {
        rotationRecord = undefined;
        rotationEtag = '';
      }
    }),
    open: jest.fn(async (key: string, options?: { range?: string }) => {
      if (key === 'edits/trash.json') {
        if (!trashRecord) {
          throw Object.assign(new Error('missing'), {
            $metadata: { httpStatusCode: 404 },
          });
        }
        return {
          body: Readable.from([trashRecord]),
          contentLength: trashRecord.length,
          etag: trashEtag,
        };
      }
      if (key === 'edits/favorites.json') {
        if (!favoriteRecord) {
          throw Object.assign(new Error('missing'), {
            $metadata: { httpStatusCode: 404 },
          });
        }
        return {
          body: Readable.from([favoriteRecord]),
          contentLength: favoriteRecord.length,
          etag: favoriteEtag,
        };
      }
      if (key === 'edits/rotations.json') {
        if (!rotationRecord) {
          throw Object.assign(new Error('missing'), {
            $metadata: { httpStatusCode: 404 },
          });
        }
        return {
          body: Readable.from([rotationRecord]),
          contentLength: rotationRecord.length,
          etag: rotationEtag,
        };
      }
      if (key === catalogKey) {
        return {
          body: Readable.from([catalogBytes]),
          contentLength: catalogBytes.length,
        };
      }
      if (key === photoPreview.key) {
        return { body: Readable.from([png]), contentLength: png.length };
      }
      if (key.startsWith('previews/h264/')) {
        const preview = Buffer.from('abcdef');
        const previewRange = /^bytes=(\d+)-(\d+)$/.exec(options?.range ?? '');
        const previewBytes = previewRange
          ? preview.subarray(
              Number(previewRange[1]),
              Number(previewRange[2]) + 1,
            )
          : preview;
        return {
          body: Readable.from([previewBytes]),
          contentLength: previewBytes.length,
          contentRange: previewRange
            ? `bytes ${previewRange[1]}-${previewRange[2]}/${preview.length}`
            : undefined,
        };
      }
      const range = /^bytes=(\d+)-(\d+)$/.exec(options?.range ?? '');
      const bytes = range
        ? originalBytes.subarray(Number(range[1]), Number(range[2]) + 1)
        : originalBytes;
      return {
        body: Readable.from([bytes]),
        contentLength: bytes.length,
        contentRange:
          (range && `bytes ${range[1]}-${range[2]}/10`) || undefined,
      };
    }),
  };
  const module = await Test.createTestingModule({
    controllers: [AuthController, DiaryPagesController, MediaPagesController],
    providers: [
      AuthService,
      MediaCatalogService,
      MediaPreviewService,
      MediaRotationService,
      MediaFavoritesService,
      MediaTrashService,
      {
        provide: MediaNoteService,
        useValue: {
          send: jest.fn(async () => ({ noteId: 7, telegramSent: false })),
        },
      },
      {
        provide: MediaMusicService,
        useValue: { tracks: jest.fn(async () => []), find: jest.fn() },
      },
      {
        provide: MediaSlideshowService,
        useValue: {
          start: jest.fn(() => ({
            id: 'job-1',
            status: 'running',
            format: 'horizontal',
            photoCount: 1,
          })),
          get: jest.fn(),
        },
      },
      { provide: MediaStorageService, useValue: storage },
      MediaObjectsService,
      {
        provide: MediaYandexDiskService,
        useValue: {
          entries: jest.fn(async () => []),
          open: jest.fn(),
          preview: jest.fn(),
          exists: jest.fn(async () => true),
          moveToTrash: jest.fn(async () => undefined),
          restoreFromTrash: jest.fn(async () => undefined),
          remember: jest.fn(async () => undefined),
        },
      },
      {
        provide: ConfigService,
        useValue: { get: (key: string) => config[key] },
      },
    ],
  }).compile();
  const app = module.createNestApplication<NestExpressApplication>();
  app.useStaticAssets(path.resolve('web/home'), { prefix: '/home' });
  app.useStaticAssets(path.resolve('web/diary'), {
    prefix: '/diary',
    index: false,
    redirect: false,
  });
  await app.init();
  const auth = app.get(AuthService);
  return {
    app,
    storage,
    http: request(app.getHttpServer()),
    cookie: (email: string) =>
      `${auth.sessionCookieName}=${auth.issueSessionToken({ email })}`,
  };
}

describe('Independent media section', () => {
  let site: Awaited<ReturnType<typeof openSite>>;

  beforeAll(async () => {
    site = await openSite(' Owner@Example.Test ');
  });

  afterAll(async () => site?.app.close());

  it('serves /media only to the owner and leaves Diary unchanged', async () => {
    const cookie = site.cookie(owner);
    const media = await site.http
      .get('/media')
      .set('Cookie', cookie)
      .expect('Cache-Control', 'private, no-store')
      .expect(200);
    expect(media.text).toContain('<h1>Медиаархив</h1>');
    expect(media.text).not.toContain('/diary');
    const diary = await site.http
      .get('/diary')
      .set('Cookie', cookie)
      .expect(200);
    expect(diary.text).not.toContain('href="/media"');
    await site.http
      .get('/diary/media')
      .set('Cookie', cookie)
      .expect('Location', '/diary')
      .expect(302);
  });

  it('redirects guests to Google and rejects direct access by non-owners', async () => {
    await site.http
      .get('/media')
      .set('Accept', 'text/html')
      .expect('Location', '/auth/google?redirect=%2Fmedia')
      .expect(302);
    await site.http.get('/media').set('x-note-api-key', 'test').expect(401);
    for (const email of [anotherAdmin, regularUser]) {
      await site.http
        .get('/media')
        .set('Cookie', site.cookie(email))
        .expect(403);
    }
    await site.http.get('/media/index.html').expect(404);
  });

  it('paginates the catalog, filters dates and names, and never exposes storage keys', async () => {
    const cookie = site.cookie(owner);
    const first = await site.http
      .get('/media?year=2018')
      .set('Cookie', cookie)
      .expect(200);
    expect(first.text).not.toContain('data-media-select');
    expect(first.text.match(/<li id="media-/g)).toHaveLength(50);
    expect(first.text).toContain('/media?page=2&amp;year=2018');
    const second = await site.http
      .get('/media?year=2018&page=2')
      .set('Cookie', cookie)
      .expect(200);
    expect(second.text.match(/<li id="media-/g)).toHaveLength(1);
    const filter = await site.http
      .get('/media')
      .query({ q: 'КАНИКУЛЫ', year: '2017' })
      .set('Cookie', cookie)
      .expect(200);
    expect(filter.text).toContain('каникулы &amp; &lt;видео&gt;.mp4');
    expect(filter.text).toContain(fileUrl(movie));
    expect(filter.text).toContain('Hetzner');
    expect(filter.text).not.toContain(movie.key);
    const missingDate = await site.http
      .get('/media?year=undated')
      .set('Cookie', cookie)
      .expect(200);
    expect(missingDate.text).toContain('original.nar');
    expect(missingDate.text).not.toContain(fileUrl(movie));
    expect(
      site.storage.open.mock.calls.filter(([key]) => key === catalogKey),
    ).toHaveLength(1);
  });

  it('uses the owner-only calendar to open one day across all archive years, without selected copies', async () => {
    const cookie = site.cookie(owner);
    await site.http.get('/media/calendar?month=3').expect(401);
    await site.http
      .get('/media/calendar?month=3')
      .set('Cookie', site.cookie(anotherAdmin))
      .expect(403);
    const calendar = await site.http
      .get('/media/calendar?month=3')
      .set('Cookie', cookie)
      .expect('Cache-Control', 'private, no-store')
      .expect(200);
    expect(calendar.text).toContain('href="/media?day=03-06"');
    expect(calendar.text).toContain('2 шт. · 20 Б');
    expect(calendar.text).toContain('href="/media/calendar?month=12"');
    expect(calendar.text).not.toContain('href="/media?day=03-07"');

    const day = await site.http
      .get('/media?day=03-06')
      .set('Cookie', cookie)
      .expect(200);
    expect(day.text).toContain('6 марта — все годы');
    expect(day.text).toContain('data-media-selection="day"');
    expect(day.text).toContain('data-select-year="2017"');
    expect(day.text).toContain('data-select-year="2015"');
    expect(day.text).toContain(`data-media-id="${hash(movie.key)}"`);
    expect(day.text).toContain('<h3>2017</h3>');
    expect(day.text).toContain('Фото: 0 · Видео: 1');
    expect(day.text).toContain('<h3>2015</h3>');
    expect(day.text).toContain('Фото: 1 · Видео: 0');
    expect(day.text).not.toContain('<h3>2018</h3>');
    expect(day.text).toContain('href="/media/calendar?month=3"');

    const filtered = await site.http
      .get('/media?day=03-06&year=2015')
      .set('Cookie', cookie)
      .expect(200);
    expect(filtered.text).toContain('data-media-selection="filtered"');
    expect(filtered.text).toContain('name="day" value="03-06"');
    expect(filtered.text).toContain('old-photo.jpg');
    expect(filtered.text).not.toContain(fileUrl(movie));
    await site.http.get('/media?day=02-30').set('Cookie', cookie).expect(400);
    const empty = await site.http
      .get('/media?day=03-07')
      .set('Cookie', cookie)
      .expect(200);
    expect(empty.text).toContain('Найдено: 0 из 0');
  });

  it('retains the leap-day shortcut in a non-leap year and marks today', async () => {
    const february = await site.http
      .get('/media/calendar?month=2')
      .set('Cookie', site.cookie(owner))
      .expect(200);
    expect(february.text).toContain('href="/media?day=02-29"');
    const leap = await site.http
      .get('/media?day=02-29')
      .set('Cookie', site.cookie(owner))
      .expect(200);
    expect(leap.text).toContain('leap-photo.jpg');
    const rendered = renderCalendar(
      new Map([['02-29', { count: 1, bytes: 10, photos: 1, videos: 0 }]]),
      2,
      new Date(2026, 1, 28),
    );
    expect(rendered).toContain('class="media-leap-day"');
    expect(rendered).toContain('aria-current="date">28</div>');
  });

  it('protects originals directly, supports single byte ranges, and makes legacy files downloads', async () => {
    const url = fileUrl(movie);
    const cookie = site.cookie(owner);
    const calls = site.storage.open.mock.calls.length;
    await site.http.get(url).expect(401);
    await site.http
      .get(url)
      .set('Cookie', site.cookie(anotherAdmin))
      .expect(403);
    await site.http
      .get('/media/files/unknown')
      .set('Cookie', cookie)
      .expect(404);
    await site.http
      .head(url)
      .set('Cookie', cookie)
      .expect('Content-Length', '10')
      .expect(200);
    await site.http
      .get(url)
      .set('Cookie', cookie)
      .set('Range', 'bytes=100-')
      .expect('Content-Range', 'bytes */10')
      .expect(416);
    expect(site.storage.open.mock.calls).toHaveLength(calls);

    await site.http
      .get(url)
      .set('Cookie', cookie)
      .set('Range', 'bytes=-3')
      .buffer(true)
      .expect('Cache-Control', 'private, no-store')
      .expect('Content-Range', 'bytes 7-9/10')
      .expect('Content-Type', 'video/mp4')
      .expect('Content-Disposition', /^inline;.*filename\*=UTF-8''%/)
      .expect(206, Buffer.from('789'));
    expect(site.storage.open).toHaveBeenLastCalledWith(
      movie.key,
      expect.objectContaining({ range: 'bytes=7-9' }),
    );
    await site.http
      .get(`${url}?download=1`)
      .set('Cookie', cookie)
      .expect('Content-Type', 'application/octet-stream')
      .expect('Content-Disposition', /^attachment;/)
      .expect(200, originalBytes);
    await site.http
      .get(fileUrl(undated))
      .set('Cookie', cookie)
      .expect('Content-Disposition', /attachment;.*original\.nar$/)
      .expect(200, originalBytes);
  });

  it('opens the day playlist privately, with video controls, safe titles, and neighbouring files', async () => {
    const cookie = site.cookie(owner);
    const url = `${viewUrl(movie)}?day=03-06`;
    await site.http.get(url).expect(401);
    await site.http
      .get(url)
      .set('Cookie', site.cookie(anotherAdmin))
      .expect(403);
    const day = await site.http
      .get('/media?day=03-06')
      .set('Cookie', cookie)
      .expect(200);
    expect(day.text).toContain(`href="${url}">`);
    const calls = site.storage.open.mock.calls.length;
    const viewer = await site.http
      .get(url)
      .set('Cookie', cookie)
      .expect('Cache-Control', 'private, no-store')
      .expect(200);
    expect(viewer.text).toContain(
      `<video data-viewer-media src="${fileUrl(movie)}" controls preload="metadata" playsinline`,
    );
    expect(viewer.text).toContain('каникулы &amp; &lt;видео&gt;.mp4');
    expect(viewer.text).not.toContain('data-viewer-previous');
    expect(viewer.text).toContain('1 из 2');
    const [, next] = /data-viewer-next href="([^"]+)"/.exec(viewer.text)!;
    const photo = await site.http.get(next).set('Cookie', cookie).expect(200);
    expect(photo.text).toContain('<img data-viewer-media');
    expect(photo.text).toContain(`data-viewer-previous href="${url}"`);
    expect(photo.text).not.toContain('data-viewer-next');
    expect(photo.text).toContain('2 из 2');
    expect(site.storage.open.mock.calls).toHaveLength(calls);
    await site.http
      .get(`${viewUrl(movie)}?day=03-07`)
      .set('Cookie', cookie)
      .expect(404);
    const legacy = await site.http
      .get(viewUrl(undated))
      .set('Cookie', cookie)
      .expect(200);
    expect(legacy.text).toContain('предпросмотр пока недоступен');
    expect(legacy.text).toContain(`${fileUrl(undated)}?download=1`);
    expect(legacy.text).not.toContain('data-viewer-media');
  });

  it('streams a private H.264 viewing copy for a legacy video and keeps the original downloadable', async () => {
    const cookie = site.cookie(owner);
    const view = `${viewUrl(legacy)}?day=04-02`;
    const play = `/media/play/${hash(legacy.key)}`;
    const pending = await site.http.get(view).set('Cookie', cookie).expect(200);
    expect(pending.text).toContain(
      'Копия для просмотра в браузере ещё готовится',
    );
    expect(pending.text).not.toContain('data-viewer-media');
    site.storage.stat.mockResolvedValue({
      bytes: 6,
      contentType: 'video/mp4',
      metadata: { 'source-sha256': legacy.sha256 },
    });
    const ready = await site.http.get(view).set('Cookie', cookie).expect(200);
    expect(ready.text).toContain(
      `data-media-select data-media-id="${hash(legacy.key)}"`,
    );
    expect(ready.text).toContain(`<video data-viewer-media src="${play}"`);
    expect(ready.text).toContain(`${fileUrl(legacy)}?download=1`);
    await site.http.get(play).expect(401);
    await site.http
      .get(play)
      .set('Cookie', site.cookie(anotherAdmin))
      .expect(403);
    const calls = site.storage.open.mock.calls.length;
    await site.http
      .get(play)
      .set('Cookie', cookie)
      .set('Range', 'bytes=0-2')
      .expect('Content-Type', 'video/mp4')
      .expect('Content-Range', 'bytes 0-2/6')
      .expect(206, Buffer.from('abc'));
    expect(site.storage.open).toHaveBeenLastCalledWith(
      `previews/h264/${legacy.sha256}.mp4`,
      expect.objectContaining({ range: 'bytes=0-2' }),
    );
    expect(
      site.storage.open.mock.calls.slice(calls).map(([key]) => key),
    ).not.toContain(legacy.key);
    site.storage.stat.mockResolvedValue(undefined);
    await site.http.get(play).set('Cookie', cookie).expect(404);
  });

  it('saves a photo quarter turn without opening or replacing the original', async () => {
    const cookie = site.cookie(owner);
    const url = `/media/files/${hash(photoPreview.key)}/rotation`;
    await site.http.post(url).send({ delta: 90 }).expect(401);
    await site.http
      .post(url)
      .set('Cookie', site.cookie(anotherAdmin))
      .send({ delta: 90 })
      .expect(403);
    await site.http
      .post(`/media/files/${hash(movie.key)}/rotation`)
      .set('Cookie', cookie)
      .send({ delta: 90 })
      .expect(404);
    const originalReads = () =>
      site.storage.open.mock.calls.filter(([key]) => key === photoPreview.key)
        .length;
    const reads = originalReads();
    const turned = await site.http
      .post(url)
      .set('Cookie', cookie)
      .send({ delta: 90 })
      .expect(200);
    expect(turned.body).toEqual({ degrees: 90 });
    expect(originalReads()).toBe(reads);
    const view = await site.http
      .get(`${viewUrl(photoPreview)}?day=07-29`)
      .set('Cookie', cookie)
      .expect(200);
    expect(view.text).toContain('data-rotation="90"');
    expect(view.text).toContain('data-rotate="90"');
    expect(view.text).toContain('data-rotate="-90"');
    const restored = await site.http
      .post(url)
      .set('Cookie', cookie)
      .send({ delta: -90 })
      .expect(200);
    expect(restored.body).toEqual({ degrees: 0 });
  });

  it('copies a selected photo into a favorite folder without changing the original object', async () => {
    const cookie = site.cookie(owner);
    const photo = makeEntry(
      'aaa-media-archive/03.06/2015/old-photo.jpg',
      '2015-03-06',
      'image/jpeg',
    );
    await site.http
      .post('/media/favorites/folders')
      .send({ name: 'family' })
      .expect(401);
    await site.http
      .post('/media/favorites/folders')
      .set('Cookie', cookie)
      .send({ name: 'bad name' })
      .expect(400);
    await site.http
      .post('/media/favorites/folders')
      .set('Cookie', cookie)
      .send({ name: 'family' })
      .expect(200, { folder: 'family' });
    const result = await site.http
      .post('/media/favorites')
      .set('Cookie', cookie)
      .send({ folder: 'family', ids: [hash(photo.key), hash(movie.key)] })
      .expect(200);
    expect(result.body.copied).toEqual([
      {
        id: expect.stringMatching(/^[a-f0-9]{64}$/),
        filename: 'photo.2015.03.06.001.jpg',
      },
    ]);
    expect(result.body.errors).toEqual([
      { name: 'каникулы & <видео>.mp4', message: 'только фото' },
    ]);
    expect(site.storage.copy).toHaveBeenCalledWith(
      photo.key,
      'favorites/family/photo.2015.03.06.001.jpg',
      expect.objectContaining({ sha256: photo.sha256 }),
    );
    const page = await site.http
      .get('/media/favorites?folder=family')
      .set('Cookie', cookie)
      .expect(200);
    expect(page.text).toContain('photo.2015.03.06.001.jpg');
    await site.http
      .get(`/media/view/${result.body.copied[0].id}`)
      .set('Cookie', cookie)
      .expect(200);
  });

  it('hides a trashed file until restore and deletes only that object when purged', async () => {
    const cookie = site.cookie(owner);
    const id = hash(legacy.key);
    await site.http
      .post('/media/trash')
      .send({ ids: [id] })
      .expect(401);
    await site.http
      .post('/media/trash')
      .set('Cookie', cookie)
      .send({ ids: [id] })
      .expect(200, { trashed: [id] });
    const day = await site.http
      .get('/media?day=04-02')
      .set('Cookie', cookie)
      .expect(200);
    expect(day.text).not.toContain('camera.AVI');
    const calendar = await site.http
      .get('/media/calendar?month=4')
      .set('Cookie', cookie)
      .expect(200);
    expect(calendar.text).not.toContain('href="/media?day=04-02"');
    await site.http
      .post('/media/trash/restore')
      .set('Cookie', cookie)
      .send({ ids: [id] })
      .expect(200, { restored: [id] });
    const restored = await site.http
      .get('/media?day=04-02')
      .set('Cookie', cookie)
      .expect(200);
    expect(restored.text).toContain('camera.AVI');
    await site.http
      .post('/media/trash')
      .set('Cookie', cookie)
      .send({ ids: [id] })
      .expect(200);
    const purged = await site.http
      .post('/media/trash/purge')
      .set('Cookie', cookie)
      .send({ ids: [id] })
      .expect(200);
    expect(purged.body.removed).toEqual([id]);
    expect(site.storage.remove).toHaveBeenCalledWith(legacy.key);
    expect(site.storage.remove).not.toHaveBeenCalledWith(
      'favorites/family/photo.2015.03.06.001.jpg',
    );
  });

  it('sends a photo to notes only for the owner and keeps the idempotency key', async () => {
    const cookie = site.cookie(owner);
    const photo = makeEntry(
      'aaa-media-archive/03.06/2015/old-photo.jpg',
      '2015-03-06',
      'image/jpeg',
    );
    const url = `/media/files/${hash(photo.key)}/note`;
    await site.http
      .post(url)
      .send({
        date: '2015-03-06',
        text: 'привет',
        idempotencyKey: 'a'.repeat(16),
      })
      .expect(401);
    await site.http
      .post(`/media/files/${hash(movie.key)}/note`)
      .set('Cookie', cookie)
      .send({ date: '2015-03-06', text: '', idempotencyKey: 'a'.repeat(16) })
      .expect(404);
    const sent = await site.http
      .post(url)
      .set('Cookie', cookie)
      .send({
        date: '2015-03-06',
        text: 'привет',
        idempotencyKey: 'a'.repeat(16),
      })
      .expect(200);
    expect(sent.body).toEqual({ noteId: 7, telegramSent: false });
    const notes = site.app.get(MediaNoteService);
    const started = await site.http
      .post('/media/slideshow')
      .set('Cookie', cookie)
      .send({ ids: [hash(photo.key)], format: 'horizontal' })
      .expect(200);
    expect(started.body).toMatchObject({
      id: 'job-1',
      status: 'running',
      photoCount: 1,
    });
    expect(notes.send).toHaveBeenCalledWith(
      expect.objectContaining({ id: hash(photo.key) }),
      { text: 'привет', date: '2015-03-06', idempotencyKey: 'a'.repeat(16) },
    );
  });

  it('renders lazy photo tiles and streams small thumbnails only to the owner', async () => {
    const cookie = site.cookie(owner);
    const thumbnailUrl = `/media/thumbnails/${hash(photoPreview.key)}`;
    const list = await site.http
      .get('/media?day=07-29')
      .set('Cookie', cookie)
      .expect(200);
    expect(list.text).toContain(
      `<img data-media-thumb src="${thumbnailUrl}" loading="lazy"`,
    );
    expect(list.text).toContain(viewUrl(photoPreview));
    expect(list.text).not.toContain(`<img src="${fileUrl(photoPreview)}`);
    const requests = () =>
      site.storage.open.mock.calls.filter(([key]) => key === photoPreview.key);
    expect(requests()).toHaveLength(0);
    await site.http.get(thumbnailUrl).expect(401);
    await site.http
      .get(thumbnailUrl)
      .set('Cookie', site.cookie(anotherAdmin))
      .expect(403);
    await site.http
      .get('/media/thumbnails/unknown')
      .set('Cookie', cookie)
      .expect(404);
    await site.http
      .get(`/media/thumbnails/${hash(movie.key)}`)
      .set('Cookie', cookie)
      .expect(404);
    expect(requests()).toHaveLength(0);
    const response = await site.http
      .get(thumbnailUrl)
      .set('Cookie', cookie)
      .expect('Content-Type', 'image/webp')
      .expect('Cache-Control', 'private, max-age=86400')
      .expect(200);
    expect(await sharp(response.body).metadata()).toMatchObject({
      format: 'webp',
      width: 1,
      height: 1,
    });
    await site.http.get(thumbnailUrl).set('Cookie', cookie).expect(200);
    expect(requests()).toHaveLength(1);
  });

  it('moves across list pages and returns to the current file with its filters', async () => {
    const cookie = site.cookie(owner);
    const list = await site.http
      .get('/media?q=photo-&year=2018')
      .set('Cookie', cookie)
      .expect(200);
    const links = [
      ...list.text.matchAll(/href="(\/media\/view\/[a-f0-9]{64}[^"]*)"/g),
    ];
    expect(links).toHaveLength(50);
    const lastOnPage = await site.http
      .get(links[49][1].replaceAll('&amp;', '&'))
      .set('Cookie', cookie)
      .expect(200);
    const [, next] = /data-viewer-next href="([^"]+)"/.exec(lastOnPage.text)!;
    const firstOnNextPage = await site.http
      .get(next.replaceAll('&amp;', '&'))
      .set('Cookie', cookie)
      .expect(200);
    expect(firstOnNextPage.text).toContain('51 из 51');
    expect(firstOnNextPage.text).toMatch(
      /data-viewer-back href="\/media\?page=2&amp;q=photo-&amp;year=2018#media-[a-f0-9]{64}"/,
    );
  });

  it('numbers a day selection in click order and restores it without dropping hidden files', async () => {
    const ids = ['a', 'b', 'c'].map((char) => char.repeat(64));
    const hidden = 'd'.repeat(64);
    const store = new Map<string, string>([
      ['vlandivir-media-selection:03-06', JSON.stringify([hidden, ids[1]])],
    ]);
    const badge = (id: string) => ({ id, textContent: '' });
    const badges = new Map(ids.map((id) => [id, badge(id)]));
    const buttons = ids.map((id) => ({
      dataset: { mediaId: id },
      pressed: 'false',
      listeners: new Map<
        string,
        (event: { preventDefault(): void; stopPropagation(): void }) => void
      >(),
      addEventListener(
        type: string,
        listener: (event: {
          preventDefault(): void;
          stopPropagation(): void;
        }) => void,
      ) {
        this.listeners.set(type, listener);
      },
      setAttribute(name: string, value: string) {
        if (name === 'aria-pressed') this.pressed = value;
      },
      querySelector: () => badges.get(id),
      closest: () => ({ classList: { toggle() {} } }),
    }));
    const items = ids.map((id, index) => ({
      dataset: { mediaId: id, mediaYear: index === 2 ? '2015' : '2017' },
    }));
    const yearButton = {
      dataset: { selectYear: '2017' },
      listeners: new Map<string, () => void>(),
      addEventListener(type: string, listener: () => void) {
        this.listeners.set(type, listener);
      },
    };
    const status = { textContent: '' };
    const clearButton = {
      listeners: new Map<string, () => void>(),
      addEventListener(type: string, listener: () => void) {
        this.listeners.set(type, listener);
      },
    };
    const root = {
      dataset: { mediaDay: '03-06', mediaSelection: 'day' },
      querySelectorAll(selector: string) {
        if (selector === '[data-media-select]') return buttons;
        if (selector === 'li[data-media-id]') return items;
        if (selector === '[data-select-year]') return [yearButton];
        if (selector === 'li[data-media-year="2017"]') return items.slice(0, 2);
        return [];
      },
      querySelector(selector: string) {
        if (selector === '[data-selection-count]') return status;
        if (selector === '[data-clear-selection]') return clearButton;
        return null;
      },
    };
    const script = await readFile(
      path.resolve('web/shared/media-grid.js'),
      'utf8',
    );
    runInNewContext(script, {
      CSS: { escape: (value: string) => value },
      document: {
        querySelectorAll: () => [],
        querySelector: (selector: string) =>
          selector === '[data-media-day]' ? root : null,
      },
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => store.set(key, value),
        removeItem: (key: string) => store.delete(key),
      },
    });
    expect(JSON.parse(store.get('vlandivir-media-selection:03-06')!)).toEqual([
      ids[1],
    ]);
    expect(badges.get(ids[1])!.textContent).toBe('1');
    expect(buttons[1].pressed).toBe('true');
    yearButton.listeners.get('click')!();
    expect(JSON.parse(store.get('vlandivir-media-selection:03-06')!)).toEqual([
      ids[1],
      ids[0],
    ]);
    expect(badges.get(ids[0])!.textContent).toBe('2');
    buttons[1].listeners.get('click')!({
      preventDefault() {},
      stopPropagation() {},
    });
    expect(JSON.parse(store.get('vlandivir-media-selection:03-06')!)).toEqual([
      ids[0],
    ]);
    expect(status.textContent).toBe('Выбрано: 1');
    clearButton.listeners.get('click')!();
    expect(store.has('vlandivir-media-selection:03-06')).toBe(false);

    root.dataset.mediaSelection = 'filtered';
    store.set(
      'vlandivir-media-selection:03-06',
      JSON.stringify([hidden, ids[2]]),
    );
    runInNewContext(script, {
      CSS: { escape: (value: string) => value },
      document: {
        querySelectorAll: () => [],
        querySelector: (selector: string) =>
          selector === '[data-media-day]' ? root : null,
      },
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => store.set(key, value),
        removeItem: (key: string) => store.delete(key),
      },
    });
    expect(JSON.parse(store.get('vlandivir-media-selection:03-06')!)).toEqual([
      hidden,
      ids[2],
    ]);
  });

  it('shows an error when moving selected files to trash fails', async () => {
    const id = 'a'.repeat(64);
    const store = new Map<string, string>([
      ['vlandivir-media-selection:03-06', JSON.stringify([id])],
    ]);
    const trashButton = {
      disabled: true,
      listeners: new Map<string, () => Promise<void>>(),
      addEventListener(type: string, listener: () => Promise<void>) {
        this.listeners.set(type, listener);
      },
    };
    const trashResult = { textContent: '' };
    const status = { textContent: '' };
    const root = {
      dataset: { mediaDay: '03-06', mediaSelection: 'day' },
      querySelectorAll(selector: string) {
        if (selector === '[data-media-select]') return [];
        if (selector === 'li[data-media-id]') {
          return [{ dataset: { mediaId: id } }];
        }
        if (selector === '[data-select-year]') return [];
        if (selector === '[data-needs-selection]') return [trashButton];
        return [];
      },
      querySelector(selector: string) {
        if (selector === '[data-selection-count]') return status;
        if (selector === '[data-trash-selection]') return trashButton;
        if (selector === '[data-trash-result]') return trashResult;
        return null;
      },
    };
    const script = await readFile(
      path.resolve('web/shared/media-grid.js'),
      'utf8',
    );
    const reload = jest.fn();
    runInNewContext(script, {
      CSS: { escape: (value: string) => value },
      confirm: () => true,
      fetch: async () => ({ ok: false }),
      location: { reload },
      document: {
        querySelectorAll: () => [],
        querySelector: (selector: string) =>
          selector === '[data-media-day]' ? root : null,
      },
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => store.set(key, value),
        removeItem: (key: string) => store.delete(key),
      },
    });
    await trashButton.listeners.get('click')!();
    expect(trashResult.textContent).toBe(
      'Не удалось перенести файлы в корзину.',
    );
    expect(reload).not.toHaveBeenCalled();
  });

  it('uses arrows and Escape without overriding video keyboard controls', async () => {
    const previous = { click: jest.fn() };
    const next = { click: jest.fn() };
    const back = { click: jest.fn() };
    const controls = new Map([
      ['[data-viewer-previous]', previous],
      ['[data-viewer-next]', next],
      ['[data-viewer-back]', back],
    ]);
    const viewer = {
      querySelector: (selector: string) => controls.get(selector),
    };
    const addEventListener = jest.fn();
    const script = await readFile(
      path.resolve('web/shared/media-viewer.js'),
      'utf8',
    );
    runInNewContext(script, {
      document: { querySelector: () => viewer, addEventListener },
    });
    const [, onKey] = addEventListener.mock.calls.find(
      ([event]) => event === 'keydown',
    )!;
    const preventDefault = jest.fn();
    const key = (name: string, editing = false) =>
      onKey({ key: name, target: { closest: () => editing }, preventDefault });
    key('ArrowRight', true);
    key('ArrowRight');
    key('ArrowLeft');
    key('Escape');
    expect(next.click).toHaveBeenCalledTimes(1);
    expect(previous.click).toHaveBeenCalledTimes(1);
    expect(back.click).toHaveBeenCalledTimes(1);
    expect(preventDefault).toHaveBeenCalledTimes(3);
  });

  it('rejects a partial catalog and can retry a failed full catalog read', async () => {
    const partial = await openSite(
      owner,
      catalogKey.replace('/full/', '/partial/'),
    );
    const retry = await openSite(owner);
    try {
      await partial.http
        .get('/media')
        .set('Cookie', partial.cookie(owner))
        .expect(503);
      expect(partial.storage.open.mock.calls.map(([key]) => key)).toEqual([
        'edits/trash.json',
      ]);
      retry.storage.open.mockResolvedValueOnce({
        body: Readable.from([Buffer.from('{}')]),
        contentLength: 2,
      });
      await retry.http
        .get('/media')
        .set('Cookie', retry.cookie(owner))
        .expect(503);
      await retry.http
        .get('/media')
        .set('Cookie', retry.cookie(owner))
        .expect(200);
    } finally {
      await partial.app.close();
      await retry.app.close();
    }
  });

  it.each([
    [owner, true, true],
    [anotherAdmin, true, false],
    [regularUser, false, false],
  ])(
    'only reveals the home shortcut for the owner (%s)',
    async (email, admin, allowed) => {
      const home = await site.http.get('/home/index.html').expect(200);
      expect(home.text).toContain('href="/media" data-media-owner-tool hidden');
      const me = await site.http
        .get('/auth/me')
        .set('Cookie', site.cookie(email))
        .expect('Cache-Control', 'private, no-store')
        .expect(200);
      expect(me.body).toMatchObject({
        isAdmin: admin,
        canAccessMedia: allowed,
      });

      const mediaLink = { hidden: true };
      const adminTools = { hidden: true };
      const script = await readFile(path.resolve('web/home/app.js'), 'utf8');
      runInNewContext(script, {
        fetch: async () => ({ ok: true, json: async () => me.body }),
        document: {
          querySelectorAll: (selector: string) =>
            selector === '[data-admin-tools]' ? [adminTools] : [mediaLink],
        },
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(mediaLink.hidden).toBe(!allowed);
      expect(adminTools.hidden).toBe(!admin);
    },
  );

  it('does not open the section when the owner is not configured', async () => {
    const disabled = await openSite('');
    try {
      const cookie = disabled.cookie(owner);
      const me = await disabled.http
        .get('/auth/me')
        .set('Cookie', cookie)
        .expect(200);
      expect(me.body.canAccessMedia).toBe(false);
      await disabled.http.get('/media').set('Cookie', cookie).expect(403);
    } finally {
      await disabled.app.close();
    }
  });
});
