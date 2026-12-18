import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { RotationDegrees } from './media-rotation';
import {
  parseRotations,
  serializeRotations,
  turnDegrees,
} from './media-rotation';
import { MediaStorageService } from './media-storage.service';

const key = 'edits/rotations.json';

type StoredDegrees = Exclude<RotationDegrees, 0>;
type RotationState = { etag: string; items: Map<string, StoredDegrees> };

function status(error: unknown) {
  return (error as { $metadata?: { httpStatusCode?: number } }).$metadata
    ?.httpStatusCode;
}

@Injectable()
export class MediaRotationService {
  private state?: Promise<RotationState>;

  constructor(private readonly storage: MediaStorageService) {}

  async snapshot() {
    return new Map((await this.current()).items);
  }

  async turn(checksum: string, delta: 90 | -90) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const state = await this.current();
      const degrees = turnDegrees(state.items.get(checksum) ?? 0, delta);
      const items = new Map(state.items);
      if (degrees === 0) items.delete(checksum);
      else items.set(checksum, degrees);
      try {
        const etag = await this.write({ etag: state.etag, items });
        this.state = Promise.resolve({ etag, items });
        return degrees;
      } catch (error) {
        this.state = undefined;
        if (status(error) !== 412 || attempt === 1) throw error;
      }
    }
    throw new ServiceUnavailableException('Media rotation was not saved');
  }

  private current() {
    this.state ??= this.read().catch((error: unknown) => {
      this.state = undefined;
      if (error instanceof ServiceUnavailableException) throw error;
      throw new ServiceUnavailableException('Media rotations are unavailable');
    });
    return this.state;
  }

  private async read(): Promise<RotationState> {
    try {
      const object = await this.storage.open(key);
      const chunks: Buffer[] = [];
      for await (const chunk of object.body) chunks.push(chunk);
      return {
        etag: object.etag ?? '',
        items: parseRotations(Buffer.concat(chunks).toString('utf8')),
      };
    } catch (error) {
      if (status(error) === 404) return { etag: '', items: new Map() };
      throw error;
    }
  }

  private write(state: RotationState) {
    if (state.items.size === 0) {
      if (!state.etag) return Promise.resolve('');
      return this.storage.remove(key, state.etag).then(() => '');
    }
    return this.storage.put(key, serializeRotations(state.items), {
      contentType: 'application/json',
      ifMatch: state.etag || undefined,
      ifNoneMatch: state.etag ? undefined : '*',
    });
  }
}
