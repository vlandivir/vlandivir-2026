import * as exifr from 'exifr';
import { constants, existsSync } from 'fs';
import { copyFile, mkdir, readdir, rename, stat, unlink } from 'fs/promises';
import { extname, join, resolve } from 'path';

const PHOTO_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.heic',
  '.webp',
  '.gif',
]);
const VIDEO_EXTENSIONS = new Set([
  '.mp4',
  '.mov',
  '.avi',
  '.mpg',
  '.mpeg',
  '.m4v',
  '.3gp',
]);
const FILENAME_DATE =
  /(?:^|[^\d])((?:19|20)\d{2})[-_.]?(\d{2})[-_.]?(\d{2})(?:[^\d]|$)/;

export type DateSource = 'exif' | 'filename' | 'unsorted';

export interface SortPlan {
  name: string;
  source: DateSource;
  destination?: string;
  action: 'move' | 'skip' | 'unsorted';
}

export interface SortOptions {
  sourceDir: string;
  jpgOnly?: boolean;
  apply?: boolean;
  overwrite?: boolean;
}

function validDate(year: number, month: number, day: number): Date | null {
  if (
    year < 1990 ||
    year > new Date().getFullYear() ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  )
    return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  )
    return null;
  return date;
}

export function dateFromFilename(name: string): Date | null {
  const match = FILENAME_DATE.exec(name);
  if (!match) return null;
  return validDate(Number(match[1]), Number(match[2]), Number(match[3]));
}

export async function dateFromExif(path: string): Promise<Date | null> {
  try {
    const parsed = await exifr.parse(path, {
      pick: ['DateTimeOriginal', 'CreateDate', 'DateTimeDigitized'],
    });
    const value =
      parsed?.DateTimeOriginal ||
      parsed?.CreateDate ||
      parsed?.DateTimeDigitized;
    if (!(value instanceof Date) || Number.isNaN(value.getTime())) return null;
    return validDate(
      value.getFullYear(),
      value.getMonth() + 1,
      value.getDate(),
    );
  } catch {
    return null;
  }
}

export function folderFor(date: Date): string {
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${month}.${day}/${date.getUTCFullYear()}`;
}

function isSortable(name: string, jpgOnly: boolean): boolean {
  const extension = extname(name).toLowerCase();
  if (jpgOnly) return extension === '.jpg' || extension === '.jpeg';
  return PHOTO_EXTENSIONS.has(extension) || VIDEO_EXTENSIONS.has(extension);
}

export async function planMediaSort(options: SortOptions): Promise<SortPlan[]> {
  const sourceDir = resolve(options.sourceDir);
  const entries = await readdir(sourceDir, { withFileTypes: true });
  const plans: SortPlan[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !isSortable(entry.name, Boolean(options.jpgOnly)))
      continue;
    const path = join(sourceDir, entry.name);
    const exif = await dateFromExif(path);
    const filename = exif ? null : dateFromFilename(entry.name);
    const date = exif || filename;
    const source: DateSource = exif
      ? 'exif'
      : filename
        ? 'filename'
        : 'unsorted';
    if (!date) {
      plans.push({ name: entry.name, source, action: 'unsorted' });
      continue;
    }
    const destination = join(sourceDir, folderFor(date), entry.name);
    plans.push({
      name: entry.name,
      source,
      destination,
      action: existsSync(destination) && !options.overwrite ? 'skip' : 'move',
    });
  }
  return plans;
}

async function moveFile(
  source: string,
  destination: string,
  overwrite: boolean,
): Promise<void> {
  await mkdir(join(destination, '..'), { recursive: true });
  if (overwrite && existsSync(destination)) await unlink(destination);
  try {
    await rename(source, destination);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
    await copyFile(source, destination, constants.COPYFILE_EXCL);
    await unlink(source);
  }
}

export async function sortMedia(options: SortOptions): Promise<SortPlan[]> {
  const sourceDir = resolve(options.sourceDir);
  const info = await stat(sourceDir);
  if (!info.isDirectory()) throw new Error('Source must be a directory');
  const plans = await planMediaSort(options);
  if (!options.apply) return plans;
  for (const plan of plans) {
    if (plan.action !== 'move' || !plan.destination) continue;
    await moveFile(
      join(sourceDir, plan.name),
      plan.destination,
      Boolean(options.overwrite),
    );
  }
  return plans;
}
