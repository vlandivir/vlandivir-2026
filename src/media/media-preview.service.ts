import {
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { addAbortSignal } from 'node:stream';
import * as sharp from 'sharp';
import type { MediaEntry } from './media-catalog.service';
import { MediaRotationService } from './media-rotation.service';
import { MediaStorageService } from './media-storage.service';

const maxSourceBytes = 24 * 1024 * 1024;
const photoTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);

export function hasPhotoPreview(entry: MediaEntry) {
  return (
    entry.bytes > 0 &&
    entry.bytes <= maxSourceBytes &&
    (photoTypes.has(entry.contentType) ||
      /\.(?:gif|tiff?)$/i.test(entry.sourcePath))
  );
}

@Injectable()
export class MediaPreviewService {
  private readonly cache = new Map<string, Buffer>();
  private readonly pending = new Map<string, Promise<Buffer>>();
  private readonly queue: Array<() => void> = [];
  private active = 0;

  constructor(
    private readonly storage: MediaStorageService,
    private readonly rotations: MediaRotationService,
  ) {}

  async thumbnail(entry: MediaEntry) {
    if (!hasPhotoPreview(entry))
      throw new NotFoundException('No image preview');
    const degrees = (await this.rotations.snapshot()).get(entry.sha256) ?? 0;
    const key = `${entry.sha256}:${degrees}`;
    const cached = this.cache.get(key);
    if (cached) {
      this.cache.delete(key);
      this.cache.set(key, cached);
      return cached;
    }
    const pending = this.pending.get(key);
    if (pending) return pending;
    if (this.pending.size >= 64) {
      throw new ServiceUnavailableException(
        'Too many image previews in progress',
      );
    }
    const task = this.generate(entry, degrees)
      .then((thumbnail) => {
        this.cache.set(key, thumbnail);
        const oldest = this.cache.keys().next();
        if (this.cache.size > 128 && !oldest.done) {
          this.cache.delete(oldest.value);
        }
        return thumbnail;
      })
      .finally(() => this.pending.delete(key));
    this.pending.set(key, task);
    return task;
  }

  private async generate(entry: MediaEntry, degrees: number) {
    if (this.active < 2) this.active++;
    else await new Promise<void>((ready) => this.queue.push(ready));
    try {
      const input = await this.readSource(entry).catch(() => {
        throw new ServiceUnavailableException(
          'Image preview source is unavailable',
        );
      });
      const oriented = sharp(input, {
        limitInputPixels: 60_000_000,
        pages: 1,
      }).autoOrient();
      return await (degrees ? oriented.rotate(degrees) : oriented)
        .resize(384, 384, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 76 })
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

  private async readSource(entry: MediaEntry) {
    const signal = AbortSignal.timeout(20_000);
    const { body, contentLength } = await this.storage.open(entry.key, {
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
}
