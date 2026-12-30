import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import type { MediaEntry } from './media-catalog.service';

export const YANDEX_MEDIA_ROOT = 'disk:/МоиФото2026';
export const YANDEX_MEDIA_PREFIX = 'МоиФото2026/';
const DATE_IN_NAME = /^(\d{4}-\d{2}-\d{2})(?:[ T._-]|$)/;
const PHOTO_EXT = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.gif',
  '.webp',
  '.heic',
  '.heif',
]);
const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v']);

export type YandexDiskItem = {
  name?: string;
  path?: string;
  type?: string;
  size?: number;
  mime_type?: string;
  media_type?: string;
  sha256?: string;
  md5?: string;
  created?: string;
  photoslice_time?: string;
  exif?: { date_time?: string };
  preview?: string;
};

export function isYandexEntry(entry: { origin?: string; key?: string }) {
  return entry.origin === 'yandex' || Boolean(entry.key?.startsWith('disk:'));
}

export function mediaSourceLabel(entry: { origin?: string; key?: string }) {
  return isYandexEntry(entry) ? 'Яндекс' : 'Hetzner';
}

export function yandexEntryId(diskPath: string) {
  return createHash('sha256').update(`yandex:${diskPath}`).digest('hex');
}

export function yandexSourcePath(diskPath: string) {
  return diskPath.replace(/^disk:\//, '');
}

function validIsoDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return (
    Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function dateFromTimestamp(value: string | undefined) {
  if (!value) return null;
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) return null;
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Belgrade',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(parsed);
}

export function yandexCaptureDate(item: {
  name?: string;
  exif?: { date_time?: string };
  photoslice_time?: string;
}) {
  const fromName = DATE_IN_NAME.exec(item.name ?? '')?.[1];
  if (fromName && validIsoDate(fromName)) return fromName;
  return (
    dateFromTimestamp(item.exif?.date_time) ??
    dateFromTimestamp(item.photoslice_time)
  );
}

export function yandexContentType(item: YandexDiskItem) {
  if (item.mime_type) return item.mime_type;
  const extension = extname(item.name ?? '').toLowerCase();
  if (extension === '.jpg' || extension === '.jpeg') return 'image/jpeg';
  if (extension === '.png') return 'image/png';
  if (extension === '.webp') return 'image/webp';
  if (extension === '.heic' || extension === '.heif') return 'image/heic';
  if (extension === '.mp4' || extension === '.m4v') return 'video/mp4';
  if (extension === '.mov') return 'video/quicktime';
  return 'application/octet-stream';
}

export function isYandexMediaFile(item: YandexDiskItem) {
  if (item.type && item.type !== 'file') return false;
  if (item.media_type === 'image' || item.media_type === 'video') return true;
  const extension = extname(item.name ?? '').toLowerCase();
  return PHOTO_EXT.has(extension) || VIDEO_EXT.has(extension);
}

export function yandexMediaEntry(item: YandexDiskItem): MediaEntry | undefined {
  if (!item.path || !item.name || !isYandexMediaFile(item)) return undefined;
  const sha256 = item.sha256?.toLowerCase();
  if (!sha256 || !/^[a-f0-9]{64}$/.test(sha256)) return undefined;
  if (
    item.path
      .replace(/^disk:\//, '')
      .split('/')
      .some((part) => !part || part === '.' || part === '..')
  ) {
    return undefined;
  }
  return {
    id: yandexEntryId(item.path),
    origin: 'yandex',
    sourcePath: yandexSourcePath(item.path),
    captureDate: yandexCaptureDate(item),
    contentType: yandexContentType(item),
    bytes: typeof item.size === 'number' && item.size >= 0 ? item.size : 0,
    sha256,
    key: item.path,
  };
}
