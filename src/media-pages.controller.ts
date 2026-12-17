import {
  BadRequestException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { readFile } from 'fs/promises';
import { pipeline } from 'node:stream/promises';
import * as path from 'path';
import { MediaOwnerGuard } from './auth/media-owner.guard';
import { parseCalendarDay } from './media/media-calendar';
import { renderCalendar } from './media/media-calendar.view';
import {
  isInlineMedia,
  MediaCatalogService,
  MediaFilters,
} from './media/media-catalog.service';
import { renderCatalog } from './media/media-catalog.view';
import { MediaPreviewService } from './media/media-preview.service';
import { MediaStorageService } from './media/media-storage.service';
import { renderViewer } from './media/media-viewer.view';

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
    private readonly previews: MediaPreviewService,
  ) {}

  @Get()
  async page(@Query() params: Record<string, unknown>, @Res() res: Response) {
    const filters = readFilters(params);
    const requestedPage = params.page;
    const number =
      typeof requestedPage === 'string' ? Number(requestedPage) : 1;
    const page = Number.isSafeInteger(number) && number > 0 ? number : 1;
    return this.renderPage(res, async () =>
      renderCatalog(await this.catalog.list({ ...filters, page }), filters),
    );
  }

  @Get('view/:id')
  async viewer(
    @Param('id') id: string,
    @Query() params: Record<string, unknown>,
    @Res() res: Response,
  ) {
    const filters = readFilters(params);
    return this.renderPage(res, async () => {
      const view = await this.catalog.viewer(id, filters);
      if (!view) throw new NotFoundException('Media file not found');
      return renderViewer(view, filters);
    });
  }

  @Get('thumbnails/:id')
  async thumbnail(@Param('id') id: string, @Res() res: Response) {
    const entry = await this.catalog.find(id);
    if (!entry) throw new NotFoundException('Media file not found');
    const thumbnail = await this.previews.thumbnail(entry);
    res
      .set('X-Content-Type-Options', 'nosniff')
      .type('image/webp')
      .send(thumbnail);
  }

  @Get('calendar')
  async calendar(@Query('month') value: unknown, @Res() res: Response) {
    const today = new Date();
    const month =
      typeof value === 'string' && /^(?:[1-9]|1[0-2])$/.test(value)
        ? Number(value)
        : today.getMonth() + 1;
    return this.renderPage(res, async () =>
      renderCalendar(await this.catalog.calendar(), month, today),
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

  @Get('files/:id')
  async file(
    @Param('id') id: string,
    @Query('download') download: unknown,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const entry = await this.catalog.find(id);
    if (!entry) throw new NotFoundException('Media file not found');
    let range: { start: number; end: number } | undefined;
    if (req.method === 'GET' && req.headers.range) {
      const parsed = req.range(entry.bytes);
      if (
        !/^bytes=(?:\d+-\d*|-\d+)$/.test(req.headers.range) ||
        parsed === undefined ||
        typeof parsed === 'number' ||
        parsed.length !== 1 ||
        entry.bytes === 0
      ) {
        res.set('Content-Range', `bytes */${entry.bytes}`).status(416).end();
        return;
      }
      range = parsed[0];
    }

    const inline = download !== '1' && isInlineMedia(entry);
    const basename = path.posix.basename(entry.sourcePath);
    const filename = encodeURIComponent(basename).replace(
      /[!'()*]/g,
      (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
    );
    const contentRange = range
      ? `bytes ${range.start}-${range.end}/${entry.bytes}`
      : undefined;
    const length = range ? range.end - range.start + 1 : entry.bytes;
    const headers = {
      'Accept-Ranges': 'bytes',
      'Content-Length': String(length),
      'Content-Type': inline ? entry.contentType : 'application/octet-stream',
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="original"; filename*=UTF-8''${filename}`,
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
      const object = await this.storage.open(entry.key, {
        range: range && `bytes=${range.start}-${range.end}`,
        signal: abort.signal,
      });
      if (
        object.contentLength !== length ||
        object.contentRange !== contentRange
      ) {
        object.body.destroy();
        throw new ServiceUnavailableException('Invalid storage response');
      }
      if (contentRange) res.set('Content-Range', contentRange);
      res.status(range ? 206 : 200).set(headers);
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
