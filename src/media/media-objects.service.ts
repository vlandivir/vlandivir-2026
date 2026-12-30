import { Injectable } from '@nestjs/common';
import type { Readable } from 'node:stream';
import type { MediaEntry } from './media-catalog.service';
import { MediaStorageService } from './media-storage.service';
import { isYandexEntry } from './media-yandex';
import { MediaYandexDiskService } from './media-yandex-disk.service';

export type MediaObject = {
  body: Readable;
  contentType?: string;
  contentLength?: number;
  contentRange?: string;
  status?: number;
};

@Injectable()
export class MediaObjectsService {
  constructor(
    private readonly storage: MediaStorageService,
    private readonly yandex: MediaYandexDiskService,
  ) {}

  async open(
    entry: MediaEntry,
    options: { range?: string; signal?: AbortSignal } = {},
  ): Promise<MediaObject> {
    if (isYandexEntry(entry)) return this.yandex.open(entry.key, options);
    return this.storage.open(entry.key, options);
  }

  async read(entry: MediaEntry, maxBytes?: number) {
    const source = await this.open(entry);
    const chunks: Buffer[] = [];
    let bytes = 0;
    try {
      for await (const chunk of source.body as AsyncIterable<Buffer>) {
        bytes += chunk.length;
        if (maxBytes !== undefined && bytes > maxBytes) {
          throw new Error('Media object exceeded its size limit');
        }
        chunks.push(chunk);
      }
    } finally {
      source.body.destroy();
    }
    return Buffer.concat(chunks, bytes);
  }
}
