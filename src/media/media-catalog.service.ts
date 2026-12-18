import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { archiveDay, summarizeDay } from './media-calendar';
import { MediaStorageService } from './media-storage.service';

const catalogKeyPattern = /^catalogs\/full\/([a-f0-9]{64})\.json$/;
const maxCatalogBytes = 24 * 1024 * 1024;
const entrySchema = z.object({
  sourcePath: z.string().regex(/^(aaa-media-archive|selected)\//),
  captureDate: z.iso.date().nullable(),
  contentType: z.string(),
  bytes: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  key: z.string(),
});
const catalogSchema = z.object({
  version: z.literal(1),
  scope: z.literal('full'),
  entries: z.array(entrySchema).min(1),
});

export type MediaEntry = z.infer<typeof entrySchema> & { id: string };
const inlineTypes = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'video/mp4',
]);
export const isInlineMedia = (entry: MediaEntry) =>
  inlineTypes.has(entry.contentType);

export type MediaFilters = { query: string; year: string; day?: string };
const pageSize = 50;

@Injectable()
export class MediaCatalogService {
  private readonly logger = new Logger(MediaCatalogService.name);
  private readonly key?: string;
  private snapshot?: ReturnType<MediaCatalogService['load']>;

  constructor(
    config: ConfigService,
    private readonly storage: MediaStorageService,
  ) {
    this.key = config.get<string>('MEDIA_S3_CATALOG_KEY')?.trim();
  }

  private async filtered(filters: MediaFilters) {
    const data = await this.getSnapshot();
    const query = filters.query.normalize('NFC').toLowerCase();
    const candidates = filters.day
      ? (data.byDay.get(filters.day) ?? [])
      : data.entries;
    const filtered = candidates.filter(({ year, search }) => {
      return (
        (!filters.year || year === filters.year) &&
        (!query || search.includes(query))
      );
    });
    return { data, candidates, filtered };
  }

  async list(
    input: MediaFilters & { page: number; hidden?: ReadonlySet<string> },
  ) {
    const hidden = input.hidden ?? new Set<string>();
    const {
      data,
      candidates: allCandidates,
      filtered: all,
    } = await this.filtered(input);
    const candidates = allCandidates.filter(
      ({ entry }) => !hidden.has(entry.id),
    );
    const filtered = all.filter(({ entry }) => !hidden.has(entry.id));
    const groups = new Map<string, MediaEntry[]>();
    if (input.day) {
      for (const { year, entry } of filtered) {
        const group = groups.get(year);
        if (group) group.push(entry);
        else groups.set(year, [entry]);
      }
    }
    // A day stays on one page so selection can cover every file, including 29 February.
    const paging = input.day ? Math.max(filtered.length, 1) : pageSize;
    const pageCount = Math.max(1, Math.ceil(filtered.length / paging));
    const page = Math.min(input.page, pageCount);
    return {
      entries: filtered
        .slice((page - 1) * paging, page * paging)
        .map(({ entry }) => entry),
      total: candidates.length,
      matches: filtered.length,
      years: input.day
        ? [...new Set(candidates.map(({ year }) => year))]
        : data.years,
      page,
      pageCount,
      yearStats: new Map(
        [...groups].map(([year, entries]) => [year, summarizeDay(entries)]),
      ),
    };
  }

  async viewer(
    id: string,
    filters: MediaFilters,
    hidden: ReadonlySet<string> = new Set(),
  ) {
    if (!/^[a-f0-9]{64}$/.test(id) || hidden.has(id)) return undefined;
    const { filtered: all } = await this.filtered(filters);
    const filtered = all.filter(({ entry }) => !hidden.has(entry.id));
    const index = filtered.findIndex(({ entry }) => entry.id === id);
    if (index < 0) return undefined;
    return {
      entry: filtered[index].entry,
      previous: filtered[index - 1]?.entry.id,
      next: filtered[index + 1]?.entry.id,
      position: index + 1,
      total: filtered.length,
      page:
        Math.floor(index / (filters.day ? filtered.length || 1 : pageSize)) + 1,
    };
  }

  async calendar(hidden: ReadonlySet<string> = new Set()) {
    const data = await this.getSnapshot();
    if (!hidden.size) return data.calendar;
    const calendar = new Map<string, ReturnType<typeof summarizeDay>>();
    for (const [day, rows] of data.byDay) {
      const visible = rows
        .filter((row) => !hidden.has(row.entry.id))
        .map((row) => row.entry);
      if (visible.length) calendar.set(day, summarizeDay(visible));
    }
    return calendar;
  }

  async find(id: string) {
    if (!/^[a-f0-9]{64}$/.test(id)) return undefined;
    return (await this.getSnapshot()).byId.get(id);
  }

  async selectedEntries() {
    return (await this.getSnapshot()).entries
      .map(({ entry }) => entry)
      .filter((entry) => /^selected\/[^/]+\/[^/]+$/.test(entry.sourcePath));
  }

  private getSnapshot() {
    if (!this.snapshot) {
      this.snapshot = this.load().catch(() => {
        this.snapshot = undefined;
        this.logger.warn('Could not load or verify the full media catalog');
        throw new ServiceUnavailableException('Media catalog is unavailable');
      });
    }
    return this.snapshot;
  }

  private async load() {
    const key = this.key ?? '';
    const match = catalogKeyPattern.exec(key);
    if (!match) throw new Error('Expected a pinned full catalog key');
    const { body, contentLength } = await this.storage.open(key, {
      signal: AbortSignal.timeout(30_000),
    });
    const chunks: Buffer[] = [];
    let bytes = 0;
    try {
      if (contentLength !== undefined && contentLength > maxCatalogBytes) {
        throw new Error('Catalog too large');
      }
      for await (const chunk of body as AsyncIterable<Buffer>) {
        bytes += chunk.length;
        if (bytes > maxCatalogBytes) throw new Error('Catalog too large');
        chunks.push(chunk);
      }
    } finally {
      body.destroy();
    }
    const raw = Buffer.concat(chunks, bytes);
    if (createHash('sha256').update(raw).digest('hex') !== match[1]) {
      throw new Error('Catalog checksum mismatch');
    }
    const { entries } = catalogSchema.parse(JSON.parse(raw.toString('utf8')));
    const byId = new Map<string, MediaEntry>();
    const byPath = new Set<string>();
    const indexed = entries.map((item) => {
      if (
        item.key !== `originals/${item.sha256}/${item.sourcePath}` ||
        item.sourcePath
          .split('/')
          .some((part) => !part || part === '.' || part === '..') ||
        byPath.has(item.sourcePath)
      ) {
        throw new Error('Invalid original in catalog');
      }
      const id = createHash('sha256').update(item.key).digest('hex');
      const entry = { ...item, id };
      byId.set(id, entry);
      byPath.add(item.sourcePath);
      return {
        entry,
        year: entry.captureDate?.slice(0, 4) ?? 'undated',
        search: entry.sourcePath.normalize('NFC').toLowerCase(),
      };
    });
    indexed.sort((left, right) =>
      (right.entry.captureDate ?? '').localeCompare(
        left.entry.captureDate ?? '',
      ),
    );
    const years = [...new Set(indexed.map(({ year }) => year))];
    const byDay = new Map<string, (typeof indexed)[number][]>();
    for (const row of indexed) {
      const day = archiveDay(row.entry);
      if (!day) continue;
      const group = byDay.get(day);
      if (group) group.push(row);
      else byDay.set(day, [row]);
    }
    const calendar = new Map(
      [...byDay].map(([day, rows]) => [
        day,
        summarizeDay(rows.map(({ entry }) => entry)),
      ]),
    );
    return { entries: indexed, byId, years, byDay, calendar };
  }
}
