import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { readFile } from 'fs/promises';
import { pipeline } from 'node:stream/promises';
import * as path from 'path';
import { MediaOwnerGuard } from './auth/media-owner.guard';
import { mediaKind, parseCalendarDay } from './media/media-calendar';
import { renderCalendar } from './media/media-calendar.view';
import {
  isInlineMedia,
  MediaCatalogService,
  MediaFilters,
} from './media/media-catalog.service';
import { renderCatalog } from './media/media-catalog.view';
import { MediaFavoritesService } from './media/media-favorites.service';
import { MediaMusicService } from './media/media-music.service';
import { MediaNoteService } from './media/media-note.service';
import { MediaSlideshowService } from './media/media-slideshow.service';
import { renderFavorites } from './media/media-favorites.view';
import { MediaObjectsService } from './media/media-objects.service';
import { MediaPreviewService } from './media/media-preview.service';
import { MediaRotationService } from './media/media-rotation.service';
import { MediaTrashService } from './media/media-trash.service';
import { renderTrash } from './media/media-trash.view';
import { MediaStorageService } from './media/media-storage.service';
import { needsBrowserCopy, playbackPreviewKey } from './media/media-playback';
import { renderViewer } from './media/media-viewer.view';
import { isYandexEntry } from './media/media-yandex';
import { MediaYandexDiskService } from './media/media-yandex-disk.service';

function bodyIds(body: unknown) {
  if (!body || typeof body !== 'object') return [];
  const value = body as { id?: unknown; ids?: unknown };
  const ids = Array.isArray(value.ids) ? value.ids : [value.id];
  return ids.filter((id): id is string => typeof id === 'string').slice(0, 100);
}

function isForm(request: Request) {
  return (request.headers['content-type'] ?? '').includes(
    'application/x-www-form-urlencoded',
  );
}

function readFilters(params: Record<string, unknown>): MediaFilters {
  const { q, year: yearFilter, day: dayFilter } = params;
  const day = parseCalendarDay(dayFilter);
  if (dayFilter !== undefined && !day) {
    throw new BadRequestException('Expected an archive day in MM-DD format');
  }
  return {
    query: typeof q === 'string' ? q.trim().slice(0, 160) : '',
    year:
      typeof yearFilter === 'string' && /^(?:\d{4}|undated)$/.test(yearFilter)
        ? yearFilter
        : '',
    day,
  };
}

@UseGuards(MediaOwnerGuard)
@Controller('media')
export class MediaPagesController {
  constructor(
    private readonly catalog: MediaCatalogService,
    private readonly storage: MediaStorageService,
    private readonly objects: MediaObjectsService,
    private readonly previews: MediaPreviewService,
    private readonly rotations: MediaRotationService,
    private readonly favorites: MediaFavoritesService,
    private readonly trash: MediaTrashService,
    private readonly yandex: MediaYandexDiskService,
    private readonly notes: MediaNoteService,
    private readonly music: MediaMusicService,
    private readonly slideshows: MediaSlideshowService,
  ) {}

  @Get()
  async page(@Query() params: Record<string, unknown>, @Res() res: Response) {
    const filters = readFilters(params);
    const requestedPage = params.page;
    const number =
      typeof requestedPage === 'string' ? Number(requestedPage) : 1;
    const page = Number.isSafeInteger(number) && number > 0 ? number : 1;
    return this.renderPage(res, async () => {
      const hidden = await this.trash.hiddenIds();
      return renderCatalog(
        await this.catalog.list({ ...filters, page, hidden }),
        filters,
        await this.rotations.snapshot(),
        filters.day ? await this.favorites.folders() : [],
      );
    });
  }

  @Get('view/:id')
  async viewer(
    @Param('id') id: string,
    @Query() params: Record<string, unknown>,
    @Res() res: Response,
  ) {
    const filters = readFilters(params);
    return this.renderPage(res, async () => {
      const hidden =
        params.trash === '1' ? new Set<string>() : await this.trash.hiddenIds();
      const view = await this.catalog.viewer(id, filters, hidden);
      const favorite = view ? undefined : await this.favorites.find(id);
      const trashed =
        view || favorite ? undefined : await this.trash.yandexEntry(id);
      if (!view && !favorite && !trashed)
        throw new NotFoundException('Media file not found');
      const shown = (view ?? {
        entry: (favorite ?? trashed)!,
        previous: undefined,
        next: undefined,
        position: 1,
        total: 1,
        page: 1,
      }) as NonNullable<Awaited<ReturnType<MediaCatalogService['viewer']>>>;
      const browserCopyReady =
        needsBrowserCopy(shown.entry) &&
        Boolean(await this.readyPreview(shown.entry.sha256));
      return renderViewer(
        shown,
        filters,
        browserCopyReady,
        (await this.rotations.snapshot()).get(shown.entry.sha256) ?? 0,
      );
    });
  }

  @Get('thumbnails/:id')
  async thumbnail(@Param('id') id: string, @Res() res: Response) {
    const entry = await this.resolve(id);
    if (!entry) throw new NotFoundException('Media file not found');
    const thumbnail = await this.previews.thumbnail(entry);
    res
      .set('Cache-Control', 'private, max-age=86400')
      .set('X-Content-Type-Options', 'nosniff')
      .type('image/webp')
      .send(thumbnail);
  }

  @Get('preview/:id')
  async preview(@Param('id') id: string, @Res() res: Response) {
    const entry = await this.resolve(id);
    if (!entry) throw new NotFoundException('Media file not found');
    const preview = await this.previews.viewerPreview(entry);
    res
      .set('Cache-Control', 'private, max-age=86400')
      .set('X-Content-Type-Options', 'nosniff')
      .type('image/webp')
      .send(preview);
  }

  @Get('favorites')
  async favoritesPage(@Query('folder') folder: unknown, @Res() res: Response) {
    const name = typeof folder === 'string' ? folder : '';
    return this.renderPage(res, async () =>
      renderFavorites(
        await this.favorites.folders(),
        name,
        name ? await this.favorites.files(name) : [],
      ),
    );
  }

  @Post('favorites/folders')
  @HttpCode(200)
  async createFavoriteFolder(@Body() body: unknown) {
    const name =
      body && typeof body === 'object' && 'name' in body
        ? (body as { name?: unknown }).name
        : undefined;
    try {
      return { folder: await this.favorites.createFolder(name) };
    } catch {
      throw new BadRequestException('Invalid favorite folder name');
    }
  }

  @Post('favorites')
  @HttpCode(200)
  async copyFavorites(@Body() body: unknown) {
    const folder =
      body && typeof body === 'object' && 'folder' in body
        ? (body as { folder?: unknown }).folder
        : undefined;
    const ids =
      body && typeof body === 'object' && 'ids' in body
        ? (body as { ids?: unknown }).ids
        : undefined;
    if (!Array.isArray(ids) || ids.length > 100) {
      throw new BadRequestException('Expected at most 100 selected files');
    }
    const entries: NonNullable<
      Awaited<ReturnType<MediaCatalogService['find']>>
    >[] = [];
    for (const id of ids) {
      const entry = typeof id === 'string' ? await this.resolve(id) : undefined;
      if (entry) entries.push(entry);
    }
    try {
      const result = await this.favorites.copyPhotos(folder, entries);
      return {
        copied: result.copied.map((entry) => ({
          id: entry.id,
          filename: entry.sourcePath.split('/').at(-1),
        })),
        errors: result.errors,
      };
    } catch {
      throw new BadRequestException('Favorite folder does not exist');
    }
  }

  @Post('music')
  @HttpCode(200)
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 15 * 1024 * 1024 } }),
  )
  async uploadMusic(
    @UploadedFile()
    file: { buffer?: Buffer; originalname?: string } | undefined,
    @Body('title') title: unknown,
  ) {
    if (!file?.buffer) throw new BadRequestException('Expected an MP3 file');
    try {
      const track = await this.music.add(
        { bytes: file.buffer, filename: file.originalname },
        title,
      );
      return { id: track.id, title: track.title };
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error ? error.message : 'Track was not saved',
      );
    }
  }

  @Get('music')
  async musicCatalog() {
    return { tracks: await this.music.tracks() };
  }

  @Get('music/:id/file')
  async musicFile(
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const track = await this.music.find(id);
    if (!track) throw new NotFoundException('Track not found');
    return this.streamStored(
      req,
      res,
      { key: track.key, bytes: track.bytes },
      {
        contentType: 'audio/mpeg',
        filename: `${track.title}.mp3`,
        inline: true,
      },
    );
  }

  @Post('slideshow')
  @HttpCode(200)
  async startSlideshow(@Body() body: unknown) {
    const value =
      body && typeof body === 'object'
        ? (body as { format?: unknown; musicId?: unknown })
        : {};
    const entries = (
      await Promise.all(bodyIds(body).map((id) => this.resolve(id)))
    ).filter((entry) => entry !== undefined);
    try {
      return await this.slideshows.start(
        entries,
        value.format,
        typeof value.musicId === 'string' && value.musicId
          ? value.musicId
          : undefined,
      );
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error ? error.message : 'Slideshow was not started',
      );
    }
  }

  @Get('slideshow/:id')
  async slideshowStatus(@Param('id') id: string) {
    const job = this.slideshows.get(id);
    if (!job) throw new NotFoundException('Slideshow not found');
    return job;
  }

  @Get('slideshow/:id/file')
  async slideshowFile(
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const job = this.slideshows.get(id);
    const stat = job?.key ? await this.storage.stat(job.key) : undefined;
    if (!job || job.status !== 'ready' || !job.key || !stat?.bytes) {
      throw new NotFoundException('Slideshow not found');
    }
    return this.streamStored(
      req,
      res,
      { key: job.key, bytes: stat.bytes },
      { contentType: 'video/mp4', filename: 'slideshow.mp4', inline: true },
    );
  }

  @Get('trash')
  async trashPage(@Res() res: Response) {
    return this.renderPage(res, async () => {
      const ids = await this.trash.trashedIds();
      const entries: NonNullable<
        Awaited<ReturnType<MediaPagesController['resolve']>>
      >[] = [];
      for (const id of ids) {
        const entry =
          (await this.resolve(id)) ?? (await this.trash.yandexEntry(id));
        if (entry) entries.push(entry);
      }
      return renderTrash(entries);
    });
  }

  @Post('trash')
  @HttpCode(200)
  async moveToTrash(@Body() body: unknown) {
    const ids = bodyIds(body);
    const entries = (
      await Promise.all(ids.map((id) => this.resolve(id)))
    ).filter((entry) => entry !== undefined);
    const moved: typeof entries = [];
    try {
      for (const entry of entries) {
        if (isYandexEntry(entry)) await this.yandex.moveToTrash(entry.key);
        moved.push(entry);
      }
    } catch (error) {
      if (moved.length) {
        await this.trash.trash(
          moved.map((entry) => entry.id),
          moved.filter((entry) => isYandexEntry(entry)),
        );
      }
      throw new ServiceUnavailableException(
        error instanceof Error
          ? error.message
          : 'Yandex Disk did not move the file to trash',
      );
    }
    const accepted = await this.trash.trash(
      moved.map((entry) => entry.id),
      moved.filter((entry) => isYandexEntry(entry)),
    );
    return { trashed: accepted };
  }

  @Post('trash/restore')
  @HttpCode(200)
  async restoreTrash(
    @Body() body: unknown,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const ids = bodyIds(body);
    for (const id of ids) {
      const entry =
        (await this.trash.yandexEntry(id)) ?? (await this.resolve(id));
      if (!entry || !isYandexEntry(entry)) continue;
      await this.yandex.restoreFromTrash(entry.key);
      await this.yandex.remember(entry);
    }
    const restored = await this.trash.restore(ids);
    if (isForm(req)) {
      res.redirect('/media/trash');
      return;
    }
    res.json({ restored });
  }

  @Post('trash/purge')
  @HttpCode(200)
  async purgeTrash(
    @Body() body: unknown,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const entries = (
      await Promise.all(
        bodyIds(body).map(
          async (id) =>
            (await this.resolve(id)) ?? (await this.trash.yandexEntry(id)),
        ),
      )
    ).filter((entry) => entry !== undefined);
    for (const entry of entries) {
      if (isYandexEntry(entry) && (await this.yandex.exists(entry.key))) {
        await this.yandex.moveToTrash(entry.key);
      }
    }
    const result = await this.trash.purge(entries);
    if (isForm(req)) {
      res.redirect('/media/trash');
      return;
    }
    res.json(result);
  }

  @Get('calendar')
  async calendar(@Query('month') value: unknown, @Res() res: Response) {
    const today = new Date();
    const month =
      typeof value === 'string' && /^(?:[1-9]|1[0-2])$/.test(value)
        ? Number(value)
        : today.getMonth() + 1;
    return this.renderPage(res, async () =>
      renderCalendar(
        await this.catalog.calendar(await this.trash.hiddenIds()),
        month,
        today,
      ),
    );
  }

  private async renderPage(res: Response, view: () => Promise<string>) {
    const html = await readFile(
      path.join(process.cwd(), 'web', 'media', 'index.html'),
      'utf8',
    );
    let content: string;
    try {
      content = await view();
    } catch (error) {
      if (!(error instanceof ServiceUnavailableException)) throw error;
      res.status(503);
      content =
        '<p class="editor-card" role="status">Каталог пока недоступен. Попробуйте обновить страницу позже.</p>';
    }
    res.type('html').send(html.replace('<!-- catalog -->', () => content));
  }

  @Post('files/:id/note')
  @HttpCode(200)
  async sendNote(@Param('id') id: string, @Body() body: unknown) {
    const entry = await this.resolve(id);
    if (!entry || mediaKind(entry) !== 'photo') {
      throw new NotFoundException('Media file cannot be sent as a note');
    }
    const value =
      body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
    const date = typeof value.date === 'string' ? value.date : '';
    const parsed = new Date(`${date}T00:00:00Z`);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      parsed.toISOString().slice(0, 10) !== date
    ) {
      throw new BadRequestException(
        'Expected a note date in YYYY-MM-DD format',
      );
    }
    const idempotencyKey = value.idempotencyKey;
    if (
      typeof idempotencyKey !== 'string' ||
      !/^[a-zA-Z0-9_-]{16,80}$/.test(idempotencyKey)
    ) {
      throw new BadRequestException('Expected an idempotency key');
    }
    const text =
      typeof value.text === 'string' ? value.text.trim().slice(0, 4000) : '';
    return this.notes.send(entry, { text, date, idempotencyKey });
  }

  @Post('files/:id/rotation')
  @HttpCode(200)
  async rotate(@Param('id') id: string, @Body() body: unknown) {
    const delta =
      body && typeof body === 'object' && 'delta' in body
        ? (body as { delta?: unknown }).delta
        : undefined;
    if (delta !== 90 && delta !== -90) {
      throw new BadRequestException(
        'Expected a clockwise or counterclockwise quarter turn',
      );
    }
    const entry = await this.resolve(id);
    if (!entry || mediaKind(entry) !== 'photo') {
      throw new NotFoundException('Media file cannot be rotated');
    }
    return { degrees: await this.rotations.turn(entry.sha256, delta) };
  }

  @Get('files/:id')
  async file(
    @Param('id') id: string,
    @Query('download') download: unknown,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const entry = await this.resolve(id);
    if (!entry) throw new NotFoundException('Media file not found');
    const inline = download !== '1' && isInlineMedia(entry);
    return this.streamStored(
      req,
      res,
      { key: entry.key, bytes: entry.bytes, entry },
      {
        contentType: inline ? entry.contentType : 'application/octet-stream',
        filename: path.posix.basename(entry.sourcePath),
        inline,
      },
    );
  }

  @Get('play/:id')
  async play(
    @Param('id') id: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const entry = await this.resolve(id);
    if (!entry || !needsBrowserCopy(entry)) {
      throw new NotFoundException('Media preview not found');
    }
    const preview = await this.readyPreview(entry.sha256);
    if (!preview) throw new NotFoundException('Media preview not found');
    const basename = path.posix.basename(entry.sourcePath);
    return this.streamStored(
      req,
      res,
      { key: playbackPreviewKey(entry.sha256), bytes: preview.bytes },
      {
        contentType: 'video/mp4',
        filename: basename.replace(/\.[^.]+$/, '.mp4'),
        inline: true,
      },
    );
  }

  private async resolve(id: string) {
    return (
      (await this.catalog.find(id)) ??
      (await this.favorites.find(id)) ??
      (await this.trash.yandexEntry(id))
    );
  }

  private async readyPreview(sha256: string) {
    const preview = await this.storage.stat(playbackPreviewKey(sha256));
    if (
      !preview ||
      preview.bytes <= 0 ||
      preview.contentType !== 'video/mp4' ||
      preview.metadata['source-sha256'] !== sha256
    ) {
      return undefined;
    }
    return preview;
  }

  private async streamStored(
    req: Request,
    res: Response,
    stored: {
      key: string;
      bytes: number;
      entry?: NonNullable<Awaited<ReturnType<MediaPagesController['resolve']>>>;
    },
    response: { contentType: string; filename: string; inline: boolean },
  ) {
    let range: { start: number; end: number } | undefined;
    if (req.method === 'GET' && req.headers.range) {
      const parsed = req.range(stored.bytes);
      if (
        !/^bytes=(?:\d+-\d*|-\d+)$/.test(req.headers.range) ||
        parsed === undefined ||
        typeof parsed === 'number' ||
        parsed.length !== 1 ||
        stored.bytes === 0
      ) {
        res.set('Content-Range', `bytes */${stored.bytes}`).status(416).end();
        return;
      }
      range = parsed[0];
    }

    const filename = encodeURIComponent(response.filename).replace(
      /[!'()*]/g,
      (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
    );
    const contentRange = range
      ? `bytes ${range.start}-${range.end}/${stored.bytes}`
      : undefined;
    const length = range ? range.end - range.start + 1 : stored.bytes;
    const headers = {
      'Accept-Ranges': 'bytes',
      'Content-Length': String(length),
      'Content-Type': response.contentType,
      'Content-Disposition': `${response.inline ? 'inline' : 'attachment'}; filename="original"; filename*=UTF-8''${filename}`,
      'X-Content-Type-Options': 'nosniff',
    };
    if (req.method === 'HEAD') {
      res.set(headers).end();
      return;
    }

    if (res.destroyed) return;
    const abort = new AbortController();
    const onClose = () => abort.abort();
    res.once('close', onClose);
    try {
      const object = stored.entry
        ? await this.objects.open(stored.entry, {
            range: range && `bytes=${range.start}-${range.end}`,
            signal: abort.signal,
          })
        : await this.storage.open(stored.key, {
            range: range && `bytes=${range.start}-${range.end}`,
            signal: abort.signal,
          });
      const remote = stored.entry ? isYandexEntry(stored.entry) : false;
      if (
        !remote &&
        (object.contentLength !== length ||
          object.contentRange !== contentRange)
      ) {
        object.body.destroy();
        throw new ServiceUnavailableException('Invalid storage response');
      }
      const yandexFull =
        remote && Boolean(range) && 'status' in object && object.status === 200;
      if (
        remote &&
        !yandexFull &&
        object.contentLength !== undefined &&
        object.contentLength !== length
      ) {
        object.body.destroy();
        throw new ServiceUnavailableException('Invalid storage response');
      }
      if (yandexFull) {
        res
          .status(200)
          .set({ ...headers, 'Content-Length': String(stored.bytes) });
      } else {
        if (contentRange) res.set('Content-Range', contentRange);
        res.status(range ? 206 : 200).set(headers);
      }
      await pipeline(object.body, res, { signal: abort.signal });
    } catch (error) {
      if (res.destroyed || abort.signal.aborted) return;
      if (res.headersSent) {
        res.destroy();
        return;
      }
      const status = (error as { $metadata?: { httpStatusCode?: number } })
        ?.$metadata?.httpStatusCode;
      if (status === 404) throw new NotFoundException('Media file not found');
      throw new ServiceUnavailableException('Media file is unavailable');
    } finally {
      res.off('close', onClose);
    }
  }
}
