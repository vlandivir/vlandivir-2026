import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { mediaKind } from './media-calendar';
import type { MediaEntry } from './media-catalog.service';
import { MediaCatalogService } from './media-catalog.service';
import {
  FavoriteCopy,
  favoriteEntry,
  favoriteFolder,
  favoriteFolderName,
  nextPhotoName,
  photoExtension,
} from './media-favorites';
import { MediaObjectsService } from './media-objects.service';
import { MediaStorageService } from './media-storage.service';
import { isYandexEntry } from './media-yandex';

const key = 'edits/favorites.json';

type FavoriteState = {
  etag: string;
  folders: Set<string>;
  copies: FavoriteCopy[];
};

function status(error: unknown) {
  return (error as { $metadata?: { httpStatusCode?: number } }).$metadata
    ?.httpStatusCode;
}

@Injectable()
export class MediaFavoritesService {
  private state?: Promise<FavoriteState>;

  constructor(
    private readonly storage: MediaStorageService,
    private readonly catalog: MediaCatalogService,
    private readonly objects: MediaObjectsService,
  ) {}

  async folders() {
    const [state, entries] = await Promise.all([
      this.current(),
      this.catalog.selectedEntries(),
    ]);
    return [
      ...new Set([
        ...state.folders,
        ...entries.map((entry) => favoriteFolder(entry.sourcePath)!),
      ]),
    ].sort((left, right) => left.localeCompare(right));
  }

  async files(folder: string) {
    const name = favoriteFolderName(folder);
    if (!name) return [];
    const [state, entries] = await Promise.all([
      this.current(),
      this.catalog.selectedEntries(),
    ]);
    return [
      ...entries.filter((entry) => favoriteFolder(entry.sourcePath) === name),
      ...state.copies
        .filter((copy) => copy.folder === name)
        .map((copy) => favoriteEntry(copy)),
    ].sort((left, right) => left.sourcePath.localeCompare(right.sourcePath));
  }

  async find(id: string) {
    if (!/^[a-f0-9]{64}$/.test(id)) return undefined;
    return (await this.current()).copies
      .map((copy) => favoriteEntry(copy))
      .find((entry) => entry.id === id);
  }

  async createFolder(value: unknown) {
    const folder = favoriteFolderName(value);
    if (!folder) throw new Error('Invalid favorite folder name');
    for (let attempt = 0; attempt < 2; attempt++) {
      const state = await this.current();
      if (
        state.folders.has(folder) ||
        (await this.folders()).includes(folder)
      ) {
        return folder;
      }
      const folders = new Set(state.folders);
      folders.add(folder);
      try {
        await this.write({ ...state, folders });
        return folder;
      } catch (error) {
        this.state = undefined;
        if (status(error) !== 412 || attempt === 1) throw error;
      }
    }
    throw new ServiceUnavailableException('Favorite folder was not saved');
  }

  async copyPhotos(folderValue: unknown, entries: MediaEntry[]) {
    const folder = favoriteFolderName(folderValue);
    if (!folder || !(await this.folders()).includes(folder)) {
      throw new Error('Favorite folder does not exist');
    }
    const copied: MediaEntry[] = [];
    const errors: Array<{ name: string; message: string }> = [];
    for (const entry of entries) {
      const name = entry.sourcePath.split('/').at(-1) ?? entry.sourcePath;
      if (mediaKind(entry) !== 'photo' || !photoExtension(entry)) {
        errors.push({ name, message: 'только фото' });
        continue;
      }
      if (!entry.captureDate) {
        errors.push({ name, message: 'нет даты' });
        continue;
      }
      try {
        copied.push(await this.copyPhoto(folder, entry));
      } catch (error) {
        errors.push({
          name,
          message: error instanceof Error ? error.message : 'не скопировано',
        });
      }
    }
    return { copied, errors };
  }

  private async copyPhoto(folder: string, entry: MediaEntry) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const state = await this.current();
      const names = [
        ...(await this.files(folder)).map(
          (file) => file.sourcePath.split('/').at(-1) ?? '',
        ),
        ...state.copies
          .filter((copy) => copy.folder === folder)
          .map((copy) => copy.filename),
      ];
      const filename = nextPhotoName(
        names,
        entry.captureDate!,
        photoExtension(entry)!,
      );
      const copy: FavoriteCopy = {
        folder,
        filename,
        captureDate: entry.captureDate!,
        contentType: entry.contentType,
        bytes: entry.bytes,
        sha256: entry.sha256,
        key: `favorites/${folder}/${filename}`,
      };
      if (isYandexEntry(entry)) {
        await this.storage.put(copy.key, await this.objects.read(entry), {
          contentType: entry.contentType,
        });
      } else {
        await this.storage.copy(entry.key, copy.key, {
          contentType: entry.contentType,
          sha256: entry.sha256,
        });
      }
      try {
        const latest = await this.current();
        await this.write({ ...latest, copies: [...latest.copies, copy] });
        return favoriteEntry(copy);
      } catch (error) {
        this.state = undefined;
        if (status(error) !== 412 || attempt === 1) throw error;
      }
    }
    throw new ServiceUnavailableException('Favorite copy was not saved');
  }

  private current() {
    this.state ??= this.read().catch((error: unknown) => {
      this.state = undefined;
      if (error instanceof ServiceUnavailableException) throw error;
      throw new ServiceUnavailableException('Favorites are unavailable');
    });
    return this.state;
  }

  private async read(): Promise<FavoriteState> {
    try {
      const object = await this.storage.open(key);
      const chunks: Buffer[] = [];
      for await (const chunk of object.body) chunks.push(chunk);
      const value = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        version?: unknown;
        folders?: unknown;
        copies?: unknown;
      };
      if (
        value.version !== 1 ||
        !Array.isArray(value.folders) ||
        !Array.isArray(value.copies)
      ) {
        throw new Error('Invalid favorites record');
      }
      return {
        etag: object.etag ?? '',
        folders: new Set(
          value.folders.filter((item) => favoriteFolderName(item)),
        ),
        copies: value.copies.filter(
          (item): item is FavoriteCopy =>
            !!item &&
            typeof item === 'object' &&
            favoriteFolderName((item as FavoriteCopy).folder) !== undefined &&
            typeof (item as FavoriteCopy).key === 'string' &&
            (item as FavoriteCopy).key.startsWith('favorites/'),
        ),
      };
    } catch (error) {
      if (status(error) === 404) {
        return { etag: '', folders: new Set(), copies: [] };
      }
      throw error;
    }
  }

  private async write(state: FavoriteState) {
    const body = Buffer.from(
      `${JSON.stringify({
        version: 1,
        folders: [...state.folders].sort(),
        copies: state.copies,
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
