import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Readable } from 'node:stream';
import type { MediaEntry } from './media-catalog.service';
import { MediaStorageService } from './media-storage.service';
import {
  YANDEX_MEDIA_ROOT,
  yandexMediaEntry,
  type YandexDiskItem,
} from './media-yandex';

const YANDEX_API = 'https://cloud-api.yandex.net/v1/disk';
const INDEX_TTL_MS = 90_000;
const LIST_LIMIT = 1000;
const INDEX_KEY = 'edits/yandex-media-index.json';
const MAX_INDEX_BYTES = 8 * 1024 * 1024;
const PREVIEW_URL_TTL_MS = 10 * 60_000;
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
  '_embedded.items.preview',
].join(',');

type FolderPage = {
  _embedded?: { total?: number; items?: YandexDiskItem[] };
};

type IndexCache = { at: number; entries: MediaEntry[] };

@Injectable()
export class MediaYandexDiskService implements OnModuleInit {
  private readonly logger = new Logger(MediaYandexDiskService.name);
  private cache?: IndexCache;
  private ready?: Promise<void>;
  private refresh?: Promise<void>;
  private readonly empty: MediaEntry[] = [];
  private readonly previewLinks = new Map<
    string,
    { href: string; at: number }
  >();

  constructor(
    private readonly config: ConfigService,
    private readonly storage: MediaStorageService,
  ) {}

  configured() {
    return Boolean(this.token());
  }

  onModuleInit() {
    if (!this.configured()) return;
    void this.entries().catch(() => {
      this.logger.warn('Could not warm the Yandex Disk media index');
    });
  }

  async entries() {
    if (!this.configured()) return this.empty;
    await this.ensureReady();
    if (this.cache && Date.now() - this.cache.at >= INDEX_TTL_MS) {
      void this.refreshIndex();
    }
    return this.cache?.entries ?? this.empty;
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
    const cached = this.previewLinks.get(`${diskPath}:${size}`);
    if (cached && Date.now() - cached.at < PREVIEW_URL_TTL_MS) {
      try {
        return await this.fetchPreview(cached.href);
      } catch {
        this.previewLinks.delete(`${diskPath}:${size}`);
      }
    }
    const resource = await this.apiJson<YandexDiskItem>('/resources', {
      path: diskPath,
      preview_size: size,
      fields: 'preview',
    });
    if (!resource.preview)
      throw new Error('Yandex Disk preview is unavailable');
    this.rememberPreview(diskPath, size, resource.preview);
    return this.fetchPreview(resource.preview);
  }

  private async ensureReady() {
    if (this.cache) return;
    this.ready ??= this.restoreOrLoad().finally(() => {
      this.ready = undefined;
    });
    await this.ready;
  }

  private async restoreOrLoad() {
    const restored = await this.restore();
    if (restored) {
      this.cache = restored;
      void this.refreshIndex();
      return;
    }
    const entries = await this.load();
    this.cache = { at: Date.now(), entries };
    await this.persist(entries);
  }

  private refreshIndex() {
    this.refresh ??= this.load()
      .then(async (entries) => {
        this.cache = { at: Date.now(), entries };
        await this.persist(entries);
      })
      .catch(() => {
        this.logger.warn('Could not refresh the Yandex Disk media index');
      })
      .finally(() => {
        this.refresh = undefined;
      });
    return this.refresh;
  }

  private async restore(): Promise<IndexCache | undefined> {
    try {
      const meta = await this.storage.stat(INDEX_KEY);
      if (!meta || meta.bytes <= 0 || meta.bytes > MAX_INDEX_BYTES) {
        return undefined;
      }
      const raw = await readStorageObject(
        this.storage,
        INDEX_KEY,
        MAX_INDEX_BYTES,
      );
      const parsed = JSON.parse(raw.toString('utf8')) as {
        version?: unknown;
        savedAt?: unknown;
        entries?: unknown;
      };
      if (parsed.version !== 1 || !Array.isArray(parsed.entries)) {
        return undefined;
      }
      const entries = parsed.entries.filter(isPersistedEntry);
      if (!entries.length) return undefined;
      const savedAt =
        typeof parsed.savedAt === 'string' ? Date.parse(parsed.savedAt) : 0;
      return {
        at: Number.isFinite(savedAt) ? savedAt : 0,
        entries,
      };
    } catch {
      return undefined;
    }
  }

  private async persist(entries: MediaEntry[]) {
    try {
      await this.storage.put(
        INDEX_KEY,
        Buffer.from(
          `${JSON.stringify({
            version: 1,
            savedAt: new Date().toISOString(),
            entries,
          })}\n`,
        ),
        { contentType: 'application/json' },
      );
    } catch {
      this.logger.warn('Could not persist the Yandex Disk media index');
    }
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
          preview_size: 'M',
          fields: LIST_FIELDS,
        });
        const items = page._embedded?.items ?? [];
        for (const item of items) {
          if (item.type === 'dir' && item.path) queue.push(item.path);
          else {
            files.push(item);
            if (item.path && item.preview) {
              this.rememberPreview(item.path, 'M', item.preview);
            }
          }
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

  private rememberPreview(
    diskPath: string,
    size: 'M' | 'XXXL' | '1280',
    href: string,
  ) {
    this.previewLinks.set(`${diskPath}:${size}`, { href, at: Date.now() });
  }

  private async fetchPreview(href: string) {
    const response = await fetch(href, {
      headers: { Authorization: `OAuth ${this.requireToken()}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      throw new Error(`Yandex Disk preview failed (${response.status})`);
    }
    return Buffer.from(await response.arrayBuffer());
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

function isPersistedEntry(value: unknown): value is MediaEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as MediaEntry;
  return (
    entry.origin === 'yandex' &&
    typeof entry.id === 'string' &&
    /^[a-f0-9]{64}$/.test(entry.id) &&
    typeof entry.sha256 === 'string' &&
    /^[a-f0-9]{64}$/.test(entry.sha256) &&
    typeof entry.sourcePath === 'string' &&
    typeof entry.contentType === 'string' &&
    typeof entry.bytes === 'number' &&
    typeof entry.key === 'string' &&
    entry.key.startsWith('disk:/') &&
    (entry.captureDate === null || typeof entry.captureDate === 'string')
  );
}

async function readStorageObject(
  storage: MediaStorageService,
  key: string,
  maxBytes: number,
) {
  const { body, contentLength } = await storage.open(key, {
    signal: AbortSignal.timeout(15_000),
  });
  const chunks: Buffer[] = [];
  let bytes = 0;
  try {
    if (contentLength !== undefined && contentLength > maxBytes) {
      throw new Error('Stored object too large');
    }
    for await (const chunk of body as AsyncIterable<Buffer>) {
      bytes += chunk.length;
      if (bytes > maxBytes) throw new Error('Stored object too large');
      chunks.push(chunk);
    }
  } finally {
    body.destroy();
  }
  return Buffer.concat(chunks, bytes);
}

function numberHeader(value: string | null) {
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}
