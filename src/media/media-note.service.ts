import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '../generated/prisma-client';
import * as sharp from 'sharp';
import { getDiaryChatIdNumber } from '../diary.constants';
import { PrismaService } from '../prisma/prisma.service';
import { LlmService } from '../services/llm.service';
import { StorageService } from '../services/storage.service';
import { TelegramBotService } from '../telegram-bot/telegram-bot.service';
import type { MediaEntry } from './media-catalog.service';
import { MediaObjectsService } from './media-objects.service';
import { MediaRotationService } from './media-rotation.service';
import { MediaStorageService } from './media-storage.service';
import { isYandexEntry } from './media-yandex';
import { MediaYandexDiskService } from './media-yandex-disk.service';

const recordKey = 'edits/media-notes.json';
const maxSourceBytes = 32 * 1024 * 1024;

type NoteRecord = {
  noteId: number;
  telegramSent: boolean;
  description: string;
};
type NoteState = { etag: string; items: Map<string, NoteRecord> };

function status(error: unknown) {
  return (error as { $metadata?: { httpStatusCode?: number } }).$metadata
    ?.httpStatusCode;
}

@Injectable()
export class MediaNoteService {
  private state?: Promise<NoteState>;

  constructor(
    private readonly storage: MediaStorageService,
    private readonly objects: MediaObjectsService,
    private readonly yandex: MediaYandexDiskService,
    private readonly rotations: MediaRotationService,
    private readonly spaces: StorageService,
    private readonly llm: LlmService,
    private readonly prisma: PrismaService,
    private readonly telegram: TelegramBotService,
  ) {}

  async send(
    entry: MediaEntry,
    input: { text: string; date: string; idempotencyKey: string },
  ) {
    const existing = (await this.current()).items.get(input.idempotencyKey);
    if (existing?.telegramSent) {
      return { noteId: existing.noteId, telegramSent: true };
    }
    const image = await this.render(entry);
    const created = existing?.noteId
      ? { noteId: existing.noteId, description: existing.description }
      : await this.create(entry, image, input);
    if (!existing?.noteId) {
      await this.save(input.idempotencyKey, {
        ...created,
        telegramSent: false,
      });
    }
    try {
      await this.telegram.sendApiNotePhoto(
        getDiaryChatIdNumber(),
        image,
        'image/jpeg',
        entry.sourcePath.split('/').at(-1) ?? 'photo.jpg',
        input.text,
        created.description,
        new Date(`${input.date}T10:00:00.000Z`),
      );
    } catch {
      return { noteId: created.noteId, telegramSent: false };
    }
    await this.save(input.idempotencyKey, { ...created, telegramSent: true });
    return { noteId: created.noteId, telegramSent: true };
  }

  private async render(entry: MediaEntry) {
    const source = await this.readNoteSource(entry);
    const degrees = (await this.rotations.snapshot()).get(entry.sha256) ?? 0;
    const oriented = sharp(source, {
      limitInputPixels: 60_000_000,
      pages: 1,
    }).autoOrient();
    return (degrees ? oriented.rotate(degrees) : oriented)
      .jpeg({ quality: 90 })
      .toBuffer();
  }

  private async readNoteSource(entry: MediaEntry) {
    if (
      isYandexEntry(entry) &&
      !['image/jpeg', 'image/png', 'image/webp'].includes(entry.contentType)
    ) {
      return this.yandex.preview(entry.key, 'XXXL');
    }
    if (entry.bytes > maxSourceBytes) {
      throw new ServiceUnavailableException('Photo is too large for a note');
    }
    return this.objects.read(entry, maxSourceBytes);
  }

  private async create(
    entry: MediaEntry,
    image: Buffer,
    input: { text: string; date: string },
  ) {
    const imageUrl = await this.spaces.uploadFile(
      image,
      'image/jpeg',
      getDiaryChatIdNumber(),
    );
    const description = await this.llm.describeImage(image, input.text);
    const noteDate = new Date(`${input.date}T10:00:00.000Z`);
    const note = await this.prisma.note.create({
      data: {
        content: input.text,
        noteDate,
        chatId: getDiaryChatIdNumber(),
        rawMessage: {
          source: 'media-archive',
          text: input.text,
          date: input.date,
          sourcePath: entry.sourcePath,
          imageDescription: description,
        } satisfies Prisma.InputJsonValue,
        images: { create: { url: imageUrl, description } },
      },
    });
    return { noteId: note.id, description };
  }

  private async save(idempotencyKey: string, record: NoteRecord) {
    const state = await this.current();
    const items = new Map(state.items);
    items.set(idempotencyKey, record);
    const body = Buffer.from(
      `${JSON.stringify({
        version: 1,
        items: Object.fromEntries(
          [...items].sort(([left], [right]) => (left < right ? -1 : 1)),
        ),
      })}\n`,
    );
    const etag = await this.storage.put(recordKey, body, {
      contentType: 'application/json',
      ifMatch: state.etag || undefined,
      ifNoneMatch: state.etag ? undefined : '*',
    });
    this.state = Promise.resolve({ etag, items });
  }

  private current() {
    this.state ??= this.read().catch((error: unknown) => {
      this.state = undefined;
      throw error instanceof ServiceUnavailableException
        ? error
        : new ServiceUnavailableException('Media notes are unavailable');
    });
    return this.state;
  }

  private async read(): Promise<NoteState> {
    try {
      const object = await this.storage.open(recordKey);
      const chunks: Buffer[] = [];
      for await (const chunk of object.body) chunks.push(chunk);
      const value = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        version?: unknown;
        items?: unknown;
      };
      if (
        value.version !== 1 ||
        !value.items ||
        typeof value.items !== 'object'
      ) {
        throw new Error('Invalid media note record');
      }
      const items = new Map<string, NoteRecord>();
      for (const [key, item] of Object.entries(value.items)) {
        if (
          item &&
          typeof item === 'object' &&
          Number.isInteger((item as NoteRecord).noteId) &&
          typeof (item as NoteRecord).telegramSent === 'boolean'
        ) {
          items.set(key, item as NoteRecord);
        }
      }
      return { etag: object.etag ?? '', items };
    } catch (error) {
      if (status(error) === 404) return { etag: '', items: new Map() };
      throw error;
    }
  }
}
