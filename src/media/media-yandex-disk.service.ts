import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Readable } from 'node:stream';
import type { MediaEntry } from './media-catalog.service';
import {
  YANDEX_MEDIA_ROOT,
  yandexMediaEntry,
  type YandexDiskItem,
} from './media-yandex';

const YANDEX_API = 'https://cloud-api.yandex.net/v1/disk';
const INDEX_TTL_MS = 90_000;
const LIST_LIMIT = 200;
const LIST_FIELDS = [
  'name',
  'path',
  'type',
  '_embedded.total',
  '_embedded.items.name',
  '_embedded.items.path',
  '_embedded.items.type',
  '_embedded.items.size',
  '_embedded.items.mime_type',
  '_embedded.items.media_type',
  '_embedded.items.sha256',
  '_embedded.items.created',
  '_embedded.items.photoslice_time',
  '_embedded.items.exif.date_time',
].join(',');

type FolderPage = {
  _embedded?: { total?: number; items?: YandexDiskItem[] };
};

@Injectable()
export class MediaYandexDiskService {
  private readonly logger = new Logger(MediaYandexDiskService.name);
  private cache?: { at: number; entries: MediaEntry[] };
  private pending?: Promise<MediaEntry[]>;
  private readonly empty: MediaEntry[] = [];

  constructor(private readonly config: ConfigService) {}

  configured() {
    return Boolean(this.token());
  }

  async entries() {
    if (!this.configured()) return this.empty;
    if (this.cache && Date.now() - this.cache.at < INDEX_TTL_MS) {
      return this.cache.entries;
    }
    this.pending ??= this.load()
      .then((entries) => {
        this.cache = { at: Date.now(), entries };
        return entries;
      })
      .catch((error: unknown) => {
        this.logger.warn('Could not refresh the Yandex Disk media index');
        if (this.cache) return this.cache.entries;
        throw error;
      })
      .finally(() => {
        this.pending = undefined;
      });
    return this.pending;
  }

  async open(
    diskPath: string,
    options: { range?: string; signal?: AbortSignal } = {},
  ) {
    const link = await this.apiJson<{ href?: string }>('/resources/download', {
      path: diskPath,
    });
    if (!link.href)
      throw new Error('Yandex Disk did not provide a download link');
    const response = await fetch(link.href, {
      headers: options.range ? { Range: options.range } : undefined,
      signal: options.signal,
    });
    if (!response.ok || !response.body) {
      throw new Error(`Yandex Disk download failed (${response.status})`);
    }
    return {
      body: Readable.fromWeb(response.body as never),
      contentType: response.headers.get('content-type') ?? undefined,
      contentLength: numberHeader(response.headers.get('content-length')),
      contentRange: response.headers.get('content-range') ?? undefined,
      status: response.status,
    };
  }

  async preview(diskPath: string, size: 'M' | 'XXXL' | '1280') {
    const resource = await this.apiJson<YandexDiskItem>('/resources', {
      path: diskPath,
      preview_size: size,
      fields: 'preview',
    });
    if (!resource.preview)
      throw new Error('Yandex Disk preview is unavailable');
    const response = await fetch(resource.preview, {
      headers: { Authorization: `OAuth ${this.requireToken()}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      throw new Error(`Yandex Disk preview failed (${response.status})`);
    }
    return Buffer.from(await response.arrayBuffer());
  }

  private async load() {
    const files: YandexDiskItem[] = [];
    const queue = [YANDEX_MEDIA_ROOT];
    while (queue.length) {
      const path = queue.shift()!;
      let offset = 0;
      while (true) {
        const page = await this.apiJson<FolderPage>('/resources', {
          path,
          limit: String(LIST_LIMIT),
          offset: String(offset),
          fields: LIST_FIELDS,
        });
        const items = page._embedded?.items ?? [];
        for (const item of items) {
          if (item.type === 'dir' && item.path) queue.push(item.path);
          else files.push(item);
        }
        offset += items.length;
        const total = page._embedded?.total ?? offset;
        if (!items.length || offset >= total) break;
      }
    }
    return files
      .map((item) => yandexMediaEntry(item))
      .filter((entry): entry is MediaEntry => Boolean(entry));
  }

  private token() {
    return this.config.get<string>('YANDEX_DISK_OAUTH_TOKEN')?.trim();
  }

  private requireToken() {
    const token = this.token();
    if (!token) throw new Error('Yandex Disk is not configured');
    return token;
  }

  private async apiJson<T>(
    endpoint: string,
    params: Record<string, string>,
  ): Promise<T> {
    const url = new URL(`${YANDEX_API}${endpoint}`);
    Object.entries(params).forEach(([key, value]) =>
      url.searchParams.set(key, value),
    );
    const response = await fetch(url, {
      headers: {
        Accept: 'application/json',
        Authorization: `OAuth ${this.requireToken()}`,
      },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      throw new Error(
        `Yandex Disk API (${response.status}): ${(await response.text()).slice(0, 300)}`,
      );
    }
    return (await response.json()) as T;
  }
}

function numberHeader(value: string | null) {
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}
