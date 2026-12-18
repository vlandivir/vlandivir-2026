import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import type { MediaEntry } from './media-catalog.service';

const folderPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

export function favoriteFolderName(value: unknown) {
  const name = typeof value === 'string' ? value.trim() : '';
  return folderPattern.test(name) ? name : undefined;
}

export function favoriteFolder(sourcePath: string) {
  return /^selected\/([^/]+)\/[^/]+$/.exec(sourcePath)?.[1];
}

export function nextPhotoName(
  names: readonly string[],
  date: string,
  extension: string,
) {
  const [year, month, day] = date.split('-');
  const prefix = `photo.${year}.${month}.${day}.`;
  const pattern = new RegExp(
    `^${prefix.replaceAll('.', '\\.')}(\\d{3})\\.`,
    'i',
  );
  const sequence =
    names.reduce((max, name) => {
      const match = pattern.exec(name);
      return match ? Math.max(max, Number(match[1])) : max;
    }, 0) + 1;
  return `${prefix}${String(sequence).padStart(3, '0')}${extension}`;
}

export type FavoriteCopy = {
  folder: string;
  filename: string;
  captureDate: string;
  contentType: string;
  bytes: number;
  sha256: string;
  key: string;
};

export function favoriteEntry(copy: FavoriteCopy): MediaEntry {
  const sourcePath = `selected/${copy.folder}/${copy.filename}`;
  return {
    ...copy,
    sourcePath,
    id: createHash('sha256').update(copy.key).digest('hex'),
  };
}

export function photoExtension(entry: MediaEntry) {
  const extension = extname(entry.sourcePath).toLowerCase();
  return ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.heic'].includes(extension)
    ? extension
    : undefined;
}
