import { Readable } from 'node:stream';
import * as sharp from 'sharp';
import { MediaNoteService } from './media-note.service';
import type { MediaEntry } from './media-catalog.service';

describe('media notes', () => {
  it('creates one note and retries only the Telegram send', async () => {
    const image = await sharp({
      create: { width: 8, height: 4, channels: 3, background: '#367a99' },
    })
      .jpeg()
      .toBuffer();
    const entry: MediaEntry = {
      id: 'a'.repeat(64),
      sourcePath: 'aaa-media-archive/03.06/2015/photo.jpg',
      captureDate: '2015-03-06',
      contentType: 'image/jpeg',
      bytes: image.length,
      sha256: 'b'.repeat(64),
      key: 'originals/photo.jpg',
    };
    process.env.TELEGRAM_OWNER_CHAT_ID = '1';
    let record: Buffer | undefined;
    let telegramAttempts = 0;
    let created = 0;
    const service = new MediaNoteService(
      {
        async open(key: string) {
          if (key === entry.key) {
            return {
              body: Readable.from([image]),
              contentLength: image.length,
            };
          }
          if (!record) {
            throw Object.assign(new Error('missing'), {
              $metadata: { httpStatusCode: 404 },
            });
          }
          return {
            body: Readable.from([record]),
            etag: '"1"',
            contentLength: record.length,
          };
        },
        async put(_key: string, body: Buffer) {
          record = Buffer.from(body);
          return '"1"';
        },
      } as never,
      { snapshot: async () => new Map() } as never,
      { uploadFile: async () => 'https://example.test/photo.jpg' } as never,
      { describeImage: async () => 'описание' } as never,
      { note: { create: async () => ({ id: ++created }) } } as never,
      {
        sendApiNotePhoto: async () => {
          telegramAttempts += 1;
          if (telegramAttempts === 1) throw new Error('telegram down');
        },
      } as never,
    );
    const input = {
      text: 'привет',
      date: '2015-03-06',
      idempotencyKey: 'a'.repeat(16),
    };
    await expect(service.send(entry, input)).resolves.toEqual({
      noteId: 1,
      telegramSent: false,
    });
    await expect(service.send(entry, input)).resolves.toEqual({
      noteId: 1,
      telegramSent: true,
    });
    expect(created).toBe(1);
  });
});
