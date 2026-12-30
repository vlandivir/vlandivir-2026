import {
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { addAbortSignal } from 'node:stream';
import * as sharp from 'sharp';
import type { MediaEntry } from './media-catalog.service';
import { mediaKind } from './media-calendar';
import { MediaObjectsService } from './media-objects.service';
import { MediaRotationService } from './media-rotation.service';
import { MediaStorageService } from './media-storage.service';
import { isYandexEntry } from './media-yandex';
import { MediaYandexDiskService } from './media-yandex-disk.service';

const maxSourceBytes = 24 * 1024 * 1024;
const maxStoredPreviewBytes = 4 * 1024 * 1024;
const photoTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
const memoryCacheLimit = 1024;
const pendingLimit = 512;
const generateConcurrency = 4;

export function hasPhotoPreview(entry: MediaEntry) {
  if (isYandexEntry(entry)) {
    return entry.bytes > 0 && ['photo', 'video'].includes(mediaKind(entry));
  }
  return (
    entry.bytes > 0 &&
    entry.bytes <= maxSourceBytes &&
    (photoTypes.has(entry.contentType) ||
      /\.(?:gif|tiff?)$/i.test(entry.sourcePath))
  );
}

export function hasViewerPreview(entry: MediaEntry) {
  return isYandexEntry(entry) && mediaKind(entry) === 'photo';
}

export function storedPreviewKey(
  sha256: string,
  degrees: number,
  kind: 'thumb' | 'viewer',
) {
  return `previews/webp/${kind}/${sha256}-${degrees}.webp`;
}

@Injectable()
export class MediaPreviewService {
  private readonly cache = new Map<string, Buffer>();
  private readonly pending = new Map<string, Promise<Buffer>>();
  private readonly queue: Array<() => void> = [];
  private active = 0;

  constructor(
    private readonly objects: MediaObjectsService,
    private readonly rotations: MediaRotationService,
    private readonly yandex: MediaYandexDiskService,
    private readonly storage: MediaStorageService,
  ) {}

  async thumbnail(entry: MediaEntry) {
    if (!hasPhotoPreview(entry))
      throw new NotFoundException('No image preview');
    return this.render(entry, 'thumb');
  }

  async viewerPreview(entry: MediaEntry) {
    if (!hasViewerPreview(entry) && !hasPhotoPreview(entry)) {
      throw new NotFoundException('No image preview');
    }
    return this.render(entry, 'viewer');
  }

  private async render(entry: MediaEntry, kind: 'thumb' | 'viewer') {
    const degrees = (await this.rotations.snapshot()).get(entry.sha256) ?? 0;
    const key = `${entry.sha256}:${degrees}:${kind}`;
    const cached = this.cache.get(key);
    if (cached) {
      this.cache.delete(key);
      this.cache.set(key, cached);
      return cached;
    }
    const pending = this.pending.get(key);
    if (pending) return pending;
    if (this.pending.size >= pendingLimit) {
      throw new ServiceUnavailableException(
        'Too many image previews in progress',
      );
    }
    const task = this.loadOrGenerate(entry, degrees, kind)
      .then((thumbnail) => {
        this.cache.set(key, thumbnail);
        const oldest = this.cache.keys().next();
        if (this.cache.size > memoryCacheLimit && !oldest.done) {
          this.cache.delete(oldest.value);
        }
        return thumbnail;
      })
      .finally(() => this.pending.delete(key));
    this.pending.set(key, task);
    return task;
  }

  private async loadOrGenerate(
    entry: MediaEntry,
    degrees: number,
    kind: 'thumb' | 'viewer',
  ) {
    const stored = await this.readStored(
      storedPreviewKey(entry.sha256, degrees, kind),
    );
    if (stored) return stored;
    const generated = await this.generate(entry, degrees, kind);
    await this.writeStored(
      storedPreviewKey(entry.sha256, degrees, kind),
      generated,
    );
    return generated;
  }

  private async generate(
    entry: MediaEntry,
    degrees: number,
    kind: 'thumb' | 'viewer',
  ) {
    if (this.active < generateConcurrency) this.active++;
    else await new Promise<void>((ready) => this.queue.push(ready));
    try {
      const input = await this.readSource(entry, kind).catch(() => {
        throw new ServiceUnavailableException(
          'Image preview source is unavailable',
        );
      });
      const oriented = sharp(input, {
        limitInputPixels: 60_000_000,
        pages: 1,
      }).autoOrient();
      const resized = degrees ? oriented.rotate(degrees) : oriented;
      const pipeline =
        kind === 'thumb'
          ? resized.resize(384, 384, {
              fit: 'inside',
              withoutEnlargement: true,
            })
          : resized.resize(1600, 1600, {
              fit: 'inside',
              withoutEnlargement: true,
            });
      return await pipeline
        .webp({ quality: kind === 'thumb' ? 76 : 82 })
        .timeout({ seconds: 10 })
        .toBuffer()
        .catch(() => {
          throw new NotFoundException('Image cannot be previewed');
        });
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.active--;
    }
  }

  private async readSource(entry: MediaEntry, kind: 'thumb' | 'viewer') {
    if (isYandexEntry(entry)) {
      return this.yandex.preview(entry.key, kind === 'thumb' ? 'M' : 'XXXL');
    }
    const signal = AbortSignal.timeout(20_000);
    const { body, contentLength } = await this.objects.open(entry, {
      signal,
    });
    const chunks: Buffer[] = [];
    let bytes = 0;
    try {
      if (contentLength !== entry.bytes)
        throw new Error('Unexpected image length');
      for await (const chunk of addAbortSignal(
        signal,
        body,
      ) as AsyncIterable<Buffer>) {
        bytes += chunk.length;
        if (bytes > entry.bytes) throw new Error('Image exceeded its length');
        chunks.push(chunk);
      }
      if (bytes !== entry.bytes) throw new Error('Incomplete image');
      return Buffer.concat(chunks, bytes);
    } finally {
      body.destroy();
    }
  }

  private async readStored(key: string) {
    try {
      const meta = await this.storage.stat(key);
      if (!meta || meta.bytes <= 0 || meta.bytes > maxStoredPreviewBytes) {
        return undefined;
      }
      const { body, contentLength } = await this.storage.open(key, {
        signal: AbortSignal.timeout(10_000),
      });
      const chunks: Buffer[] = [];
      let bytes = 0;
      try {
        if (
          contentLength !== undefined &&
          contentLength > maxStoredPreviewBytes
        ) {
          throw new Error('Stored preview too large');
        }
        for await (const chunk of body as AsyncIterable<Buffer>) {
          bytes += chunk.length;
          if (bytes > maxStoredPreviewBytes) {
            throw new Error('Stored preview too large');
          }
          chunks.push(chunk);
        }
      } finally {
        body.destroy();
      }
      return Buffer.concat(chunks, bytes);
    } catch {
      return undefined;
    }
  }

  private async writeStored(key: string, body: Buffer) {
    try {
      await this.storage.put(key, body, { contentType: 'image/webp' });
    } catch {
      // Memory cache still serves the generated preview.
    }
  }
}
