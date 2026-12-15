import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import * as sharp from 'sharp';
import type { PrismaService } from '../prisma/prisma.service';
import type { StorageService } from '../services/storage.service';
import { GtdImagesService } from './gtd-images.service';

const answer = {
  content: 'Записаться на собеседование',
  context: '## Детали\nВо вторник в 10:00',
};
const completion = (
  content: unknown = JSON.stringify(answer),
  finish = 'stop',
) =>
  new Response(
    JSON.stringify({
      choices: [{ finish_reason: finish, message: { content } }],
    }),
    { status: 200 },
  );

describe('GTD image thumbnails and task suggestions', () => {
  let png: Buffer;
  beforeAll(async () => {
    png = await sharp({
      create: {
        width: 900,
        height: 600,
        channels: 4,
        background: { r: 20, g: 140, b: 90, alpha: 0.5 },
      },
    })
      .png()
      .toBuffer();
  });
  afterEach(() => jest.restoreAllMocks());
  const setup = () => {
    const attachment = {
      id: 'image',
      mimeType: 'image/png',
      size: png.length,
      storageKey: 'private/original.png',
    };
    const findFirst = jest
      .fn()
      .mockImplementation(({ where }) =>
        Promise.resolve(
          where.id === 'image' && where.task.workspaceId === 'own'
            ? attachment
            : null,
        ),
      );
    const downloadByKey = jest
      .fn()
      .mockImplementation(() => Promise.resolve(png));
    return {
      findFirst,
      downloadByKey,
      service: new GtdImagesService(
        { gtdAttachment: { findFirst } } as unknown as PrismaService,
        { downloadByKey } as unknown as StorageService,
        { get: () => 'test-key' } as unknown as ConfigService,
      ),
    };
  };

  it('creates bounded PNG thumbnails without changing the original; verifies access on cache hits', async () => {
    const { service, findFirst, downloadByKey } = setup();
    const original = Buffer.from(png);
    const thumb = await service.thumbnail('own', 'image');
    const meta = await sharp(thumb).metadata();
    expect(meta.format).toBe('png');
    expect(meta.width).toBe(256);
    expect(meta.height).toBeLessThanOrEqual(256);
    expect(png.equals(original)).toBe(true);
    expect(await service.thumbnail('own', 'image')).toBe(thumb);
    expect(downloadByKey).toHaveBeenCalledTimes(1);
    expect(findFirst).toHaveBeenCalledTimes(2);
    await expect(service.thumbnail('foreign', 'image')).rejects.toThrow(
      NotFoundException,
    );
    await expect(service.thumbnail('own', 'missing')).rejects.toThrow(
      NotFoundException,
    );
    expect(downloadByKey).toHaveBeenCalledTimes(1);
  });

  it('returns a draft only and sends a compatible image with explicit instruction isolation', async () => {
    const fetch = jest.spyOn(global, 'fetch').mockResolvedValue(completion());
    const { service, findFirst, downloadByKey } = setup();
    const result = await service.suggest('own', {
      buffer: png,
      size: png.length,
      mimetype: 'image/png',
    });
    expect(result).toEqual(answer);
    const request = JSON.parse(fetch.mock.calls[0][1]!.body as string);
    expect(request.response_format).toEqual({ type: 'json_object' });
    expect(request.messages[0].role).toBe('system');
    expect(request.messages[0].content).toContain('недоверенные данные');
    expect(request.messages[1].content[0].image_url.url).toMatch(
      /^data:image\/png;base64,/,
    );
    expect(findFirst).not.toHaveBeenCalled();
    expect(downloadByKey).not.toHaveBeenCalled();
  });

  it.each(['image/svg+xml', 'application/pdf', 'audio/mpeg'])(
    'rejects non-supported image input %s without an LLM request',
    async (mimetype) => {
      const fetch = jest.spyOn(global, 'fetch');
      await expect(
        setup().service.suggest('own', {
          buffer: png,
          size: png.length,
          mimetype,
        }),
      ).rejects.toThrow(BadRequestException);
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it('rejects empty, oversized and corrupt files before contacting the LLM', async () => {
    const fetch = jest.spyOn(global, 'fetch');
    const { service } = setup();
    for (const file of [
      { buffer: png, size: 20 * 1024 * 1024 + 1, mimetype: 'image/png' },
      { buffer: Buffer.alloc(0), size: 0, mimetype: 'image/png' },
      { buffer: Buffer.from('not a picture'), size: 13, mimetype: 'image/png' },
    ])
      await expect(service.suggest('own', file)).rejects.toThrow(
        BadRequestException,
      );
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    'null',
    '{}',
    'invalid-json',
    JSON.stringify({ content: 5, context: '' }),
    JSON.stringify({ content: 'x'.repeat(241), context: '' }),
  ])('rejects malformed model output %s', (raw) =>
    expect(() => setup().service.parseSuggestion(raw)).toThrow(
      BadGatewayException,
    ),
  );
  it('rejects SVG bytes disguised as PNG before rendering or contacting the model', async () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20"/></svg>',
    );
    const fetch = jest.spyOn(global, 'fetch');
    const { service, downloadByKey } = setup();
    downloadByKey.mockResolvedValue(svg);
    await expect(service.thumbnail('own', 'image')).rejects.toThrow(
      BadRequestException,
    );
    await expect(
      service.suggest('own', {
        buffer: svg,
        size: svg.length,
        mimetype: 'image/png',
      }),
    ).rejects.toThrow(BadRequestException);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('does not invent a task when the image has no actionable content', () => {
    expect(() =>
      setup().service.parseSuggestion('{"content":"","context":""}'),
    ).toThrow(BadRequestException);
  });
  it('rejects truncated results and releases the workspace after upstream failure', async () => {
    const fetch = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(new Response('', { status: 500 }))
      .mockResolvedValueOnce(completion(JSON.stringify(answer), 'length'))
      .mockResolvedValueOnce(completion());
    const { service } = setup();
    const file = { buffer: png, size: png.length, mimetype: 'image/png' };
    await expect(service.suggest('own', file)).rejects.toThrow(
      BadGatewayException,
    );
    await expect(service.suggest('own', file)).rejects.toThrow(
      BadGatewayException,
    );
    expect(await service.suggest('own', file)).toEqual(answer);
    expect(fetch).toHaveBeenCalledTimes(3);
  });
  it('does not turn a model refusal into a task', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                refusal: 'refused',
                content: JSON.stringify(answer),
              },
            },
          ],
        }),
        { status: 200 },
      ),
    );
    await expect(
      setup().service.suggest('own', {
        buffer: png,
        size: png.length,
        mimetype: 'image/png',
      }),
    ).rejects.toThrow(BadGatewayException);
  });
  it('allows only one simultaneous suggestion per workspace', async () => {
    let release!: (response: Response) => void;
    jest.spyOn(global, 'fetch').mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const { service } = setup();
    const file = { buffer: png, size: png.length, mimetype: 'image/png' };
    const pending = service.suggest('own', file);
    while (!release) await new Promise((resolve) => setImmediate(resolve));
    await expect(service.suggest('own', file)).rejects.toThrow(
      ConflictException,
    );
    release(completion());
    expect(await pending).toEqual(answer);
  });
});
