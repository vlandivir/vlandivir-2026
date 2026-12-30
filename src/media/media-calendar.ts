import { extname } from 'node:path';
import type { MediaEntry } from './media-catalog.service';

export type DayStats = {
  count: number;
  bytes: number;
  photos: number;
  videos: number;
};

const photos = new Set(['.gif', '.bmp', '.tiff', '.tif', '.heif']);
const videos = new Set(['.wmv', '.flv', '.mkv', '.3gp']);

export function mediaKind(entry: MediaEntry) {
  const extension = extname(entry.sourcePath).toLowerCase();
  if (entry.contentType.startsWith('image/') || photos.has(extension))
    return 'photo';
  if (entry.contentType.startsWith('video/') || videos.has(extension))
    return 'video';
  return 'other';
}

export function archiveDay(entry: MediaEntry) {
  return entry.sourcePath.startsWith('aaa-media-archive/') ||
    entry.origin === 'yandex' ||
    entry.sourcePath.startsWith('МоиФото2026/')
    ? entry.captureDate?.slice(5)
    : undefined;
}

export function summarizeDay(entries: MediaEntry[]) {
  const totals: DayStats = {
    count: entries.length,
    bytes: 0,
    photos: 0,
    videos: 0,
  };
  for (const entry of entries) {
    totals.bytes += entry.bytes;
    const kind = mediaKind(entry);
    if (kind === 'photo') totals.photos++;
    else if (kind === 'video') totals.videos++;
  }
  return totals;
}

export function parseCalendarDay(value: unknown) {
  if (typeof value !== 'string' || !/^\d{2}-\d{2}$/.test(value)) return;
  // An archive day can include leap-day files even in a non-leap year.
  const parsed = new Date(`2000-${value}T00:00:00Z`);
  if (
    Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(5, 10) === value
  ) {
    return value;
  }
}
