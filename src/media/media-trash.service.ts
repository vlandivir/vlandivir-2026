import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { MediaEntry } from './media-catalog.service';
import { MediaStorageService } from './media-storage.service';
import { isYandexEntry } from './media-yandex';

const key = 'edits/trash.json';

type TrashState = {
  etag: string;
  trashed: Set<string>;
  purged: Set<string>;
  yandex: Map<string, MediaEntry>;
};

function status(error: unknown) {
  return (error as { $metadata?: { httpStatusCode?: number } }).$metadata
    ?.httpStatusCode;
}

@Injectable()
export class MediaTrashService {
  private state?: Promise<TrashState>;

  constructor(private readonly storage: MediaStorageService) {}

  async hiddenIds() {
    const state = await this.current();
    return new Set([...state.trashed, ...state.purged]);
  }

  async trashedIds() {
    return new Set((await this.current()).trashed);
  }

  async yandexEntry(id: string) {
    return (await this.current()).yandex.get(id);
  }

  async trash(ids: string[], yandex: MediaEntry[] = []) {
    return this.update((state) => {
      const accepted = ids.filter((id) => !state.purged.has(id));
      const stored = new Map(state.yandex);
      for (const entry of yandex) {
        if (accepted.includes(entry.id)) stored.set(entry.id, entry);
      }
      return {
        result: accepted,
        next: {
          ...state,
          trashed: new Set([...state.trashed, ...accepted]),
          yandex: stored,
        },
      };
    });
  }

  async restore(ids: string[]) {
    return this.update((state) => {
      const trashed = new Set(state.trashed);
      const yandex = new Map(state.yandex);
      const restored = ids.filter((id) => trashed.delete(id));
      for (const id of restored) yandex.delete(id);
      return { result: restored, next: { ...state, trashed, yandex } };
    });
  }

  async purge(entries: MediaEntry[]) {
    const removed: string[] = [];
    const errors: Array<{ name: string; message: string }> = [];
    for (const entry of entries) {
      const name = entry.sourcePath.split('/').at(-1) ?? entry.sourcePath;
      try {
        if (!isYandexEntry(entry)) await this.storage.remove(entry.key);
        await this.update((state) => {
          const trashed = new Set(state.trashed);
          const yandex = new Map(state.yandex);
          trashed.delete(entry.id);
          yandex.delete(entry.id);
          return {
            result: undefined,
            next: {
              ...state,
              trashed,
              yandex,
              purged: new Set([...state.purged, entry.id]),
            },
          };
        });
        removed.push(entry.id);
      } catch (error) {
        errors.push({
          name,
          message: error instanceof Error ? error.message : 'не удалено',
        });
      }
    }
    return { removed, errors };
  }

  private async update<T>(
    mutate: (state: TrashState) => { result: T; next: TrashState },
  ) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const state = await this.current();
      const { result, next } = mutate(state);
      try {
        await this.write(next);
        return result;
      } catch (error) {
        this.state = undefined;
        if (status(error) !== 412 || attempt === 1) throw error;
      }
    }
    throw new ServiceUnavailableException('Trash was not saved');
  }

  private current() {
    this.state ??= this.read().catch((error: unknown) => {
      this.state = undefined;
      if (error instanceof ServiceUnavailableException) throw error;
      throw new ServiceUnavailableException('Trash is unavailable');
    });
    return this.state;
  }

  private async read(): Promise<TrashState> {
    try {
      const object = await this.storage.open(key);
      const chunks: Buffer[] = [];
      for await (const chunk of object.body) chunks.push(chunk);
      const value = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        version?: unknown;
        trashed?: unknown;
        purged?: unknown;
        yandex?: unknown;
      };
      const ids = (items: unknown) =>
        new Set(
          Array.isArray(items)
            ? items.filter(
                (item): item is string =>
                  typeof item === 'string' && /^[a-f0-9]{64}$/.test(item),
              )
            : [],
        );
      if (value.version !== 1) throw new Error('Invalid trash record');
      return {
        etag: object.etag ?? '',
        trashed: ids(value.trashed),
        purged: ids(value.purged),
        yandex: yandexEntries(value.yandex),
      };
    } catch (error) {
      if (status(error) === 404) {
        return {
          etag: '',
          trashed: new Set(),
          purged: new Set(),
          yandex: new Map(),
        };
      }
      throw error;
    }
  }

  private async write(state: TrashState) {
    const body = Buffer.from(
      `${JSON.stringify({
        version: 1,
        trashed: [...state.trashed].sort(),
        purged: [...state.purged].sort(),
        yandex: [...state.yandex.values()],
      })}\n`,
    );
    const etag = await this.storage.put(key, body, {
      contentType: 'application/json',
      ifMatch: state.etag || undefined,
      ifNoneMatch: state.etag ? undefined : '*',
    });
    this.state = Promise.resolve({ ...state, etag });
  }
}

function yandexEntries(value: unknown) {
  const entries = new Map<string, MediaEntry>();
  if (!Array.isArray(value)) return entries;
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as MediaEntry;
    if (
      typeof entry.id === 'string' &&
      /^[a-f0-9]{64}$/.test(entry.id) &&
      typeof entry.key === 'string' &&
      entry.key.startsWith('disk:/')
    ) {
      entries.set(entry.id, entry);
    }
  }
  return entries;
}
