import { S3Client } from '@aws-sdk/client-s3';
import { ConfigService } from '@nestjs/config';
import { Readable } from 'node:stream';
import { MediaStorageService, bareEtag } from './media-storage.service';

const settings = {
  MEDIA_S3_REGION: 'hel1',
  MEDIA_S3_BUCKET: 'test-media-archive',
  MEDIA_S3_ACCESS_KEY: 'test-access-key',
  MEDIA_S3_SECRET_KEY: 'test-secret-key',
};

describe(MediaStorageService.name, () => {
  afterEach(() => jest.restoreAllMocks());

  it('signs and streams an object from the dedicated regional bucket', async () => {
    const body = Readable.from([Buffer.from('test media')]);
    const storage = new MediaStorageService(new ConfigService(settings));
    try {
      const requestHandler = storage['client']!.config.requestHandler;
      const handle = jest.spyOn(requestHandler, 'handle').mockResolvedValue({
        response: {
          statusCode: 200,
          headers: { 'content-length': '10', 'content-type': 'image/jpeg' },
          body,
        },
      });
      const object = await storage.open('05.01/2014/фото.jpg');
      const [request] = handle.mock.calls[0];
      expect(request).toMatchObject({
        hostname: 'test-media-archive.hel1.your-objectstorage.com',
        protocol: 'https:',
        path: '/05.01/2014/%D1%84%D0%BE%D1%82%D0%BE.jpg',
        headers: {
          authorization: expect.stringMatching(
            /Credential=test-access-key\/\d{8}\/hel1\/s3\/aws4_request/,
          ),
        },
      });
      expect(object.body).toBe(body);
      expect(object.contentLength).toBe(10);
      expect(object.contentType).toBe('image/jpeg');
    } finally {
      storage.onModuleDestroy();
    }
  });

  it('passes through the byte range and abort signal for video reads', async () => {
    const storage = new MediaStorageService(new ConfigService(settings));
    const { signal } = new AbortController();
    try {
      const requestHandler = storage['client']!.config.requestHandler;
      const handle = jest.spyOn(requestHandler, 'handle').mockResolvedValue({
        response: {
          statusCode: 206,
          headers: {
            'content-range': 'bytes 10-11/100',
            'content-length': '2',
          },
          body: Readable.from([Buffer.from('ab')]),
        },
      });
      const object = await storage.open('video.mp4', {
        range: 'bytes=10-11',
        signal,
      });
      const [request, options] = handle.mock.calls[0];
      expect(request.headers.range).toBe('bytes=10-11');
      expect(options).toHaveProperty('abortSignal', signal);
      expect(object.contentRange).toBe('bytes 10-11/100');
    } finally {
      storage.onModuleDestroy();
    }
  });

  it('strips quotes from ETags before sending If-Match', () => {
    expect(bareEtag('"f9304347ea74902ade894f358376abf4"')).toBe(
      'f9304347ea74902ade894f358376abf4',
    );
    expect(bareEtag('W/"abc"')).toBe('abc');
    expect(bareEtag('abc')).toBe('abc');
    expect(bareEtag('')).toBeUndefined();
  });

  it('writes with an unquoted If-Match so Hetzner accepts the update', async () => {
    const storage = new MediaStorageService(new ConfigService(settings));
    try {
      const requestHandler = storage['client']!.config.requestHandler;
      const handle = jest.spyOn(requestHandler, 'handle').mockResolvedValue({
        response: {
          statusCode: 200,
          headers: { etag: '"saved"' },
        },
      });
      await storage.put('edits/trash.json', Buffer.from('{}\n'), {
        contentType: 'application/json',
        ifMatch: '"f9304347ea74902ade894f358376abf4"',
      });
      const [request] = handle.mock.calls[0];
      expect(request.headers['if-match']).toBe(
        'f9304347ea74902ade894f358376abf4',
      );
    } finally {
      storage.onModuleDestroy();
    }
  });

  it.each([
    { MEDIA_S3_SECRET_KEY: '' },
    { MEDIA_S3_BUCKET: '' },
    { MEDIA_S3_BUCKET: 'unexpected.example' },
    { MEDIA_S3_REGION: 'unknown' },
  ])(
    'does not contact S3 with missing or invalid settings: %j',
    async (override) => {
      const send = jest.spyOn(S3Client.prototype, 'send');
      const storage = new MediaStorageService(
        new ConfigService({ ...settings, ...override }),
      );
      await expect(storage.open('test-file')).rejects.toMatchObject({
        status: 503,
      });
      expect(send).not.toHaveBeenCalled();
    },
  );
});
