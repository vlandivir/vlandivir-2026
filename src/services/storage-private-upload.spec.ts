import { ConfigService } from '@nestjs/config';
import { Readable } from 'stream';
import { StorageService } from './storage.service';

const storage = () =>
  new StorageService(
    new ConfigService({
      DO_SPACES_ACCESS_KEY: 'test-access',
      DO_SPACES_SECRET_KEY: 'test-secret',
    }),
  );
const mockSend = (service: StorageService) =>
  jest.spyOn(
    (
      service as unknown as {
        s3: { send: (...args: unknown[]) => Promise<unknown> };
      }
    ).s3,
    'send',
  );

describe('private upload storage operations', () => {
  it('binds a private PUT to its content length, type and ACL', async () => {
    const result = await storage().presignPrivateUpload(
      'gtd-uploads/ws/task/test.mp3',
      'audio/mpeg',
      104857600,
      900,
    );
    const url = new URL(result.uploadUrl);
    expect(url.protocol).toBe('https:');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('900');
    expect(url.searchParams.get('X-Amz-SignedHeaders')!.split(';')).toEqual(
      expect.arrayContaining(['content-length', 'content-type', 'x-amz-acl']),
    );
    expect(result.headers).toEqual({
      'Content-Type': 'audio/mpeg',
      'Content-Length': '104857600',
      'x-amz-acl': 'private',
    });
    expect(result).not.toHaveProperty('publicUrl');
  });
  it('copies only the frozen source into a private final object', async () => {
    const service = storage();
    const send = mockSend(service).mockResolvedValue({});
    await service.copyPrivateObject(
      'gtd-uploads/ws/task/test.mp3',
      'gtd/ws/task/test.mp3',
      '"etag"',
      'audio/mpeg',
    );
    const [command] = send.mock.calls[0] as [
      { input: Record<string, unknown> },
    ];
    expect(command.input).toMatchObject({
      ACL: 'private',
      CopySourceIfMatch: '"etag"',
      MetadataDirective: 'REPLACE',
      ContentType: 'audio/mpeg',
      Key: 'gtd/ws/task/test.mp3',
    });
  });
  it('reads bounded ranges with an ETag precondition', async () => {
    const service = storage();
    const send = mockSend(service).mockResolvedValue({
      Body: Readable.from([Buffer.from('ab'), Buffer.from('cd')]),
    });
    await expect(
      service.readPrivateRange('key', 10, 13, 'etag'),
    ).resolves.toEqual(Buffer.from('abcd'));
    expect((send.mock.calls[0][0] as { input: object }).input).toMatchObject({
      Range: 'bytes=10-13',
      IfMatch: 'etag',
    });
  });
  it('aborts rather than accumulating an ignored Range response', async () => {
    const service = storage();
    const stream = Readable.from([Buffer.alloc(65536)]);
    mockSend(service).mockResolvedValue({ Body: stream });
    await expect(service.readPrivateRange('key', 0, 9, 'etag')).rejects.toThrow(
      'ignored bounded range',
    );
    expect(stream.destroyed).toBe(true);
  });
  it('returns the original readable stream without buffering audio', async () => {
    const service = storage();
    const stream = Readable.from([Buffer.from('audio')]);
    mockSend(service).mockResolvedValue({ Body: stream, ContentLength: 5 });
    const opened = await service.openPrivateObject('key');
    expect(opened.stream).toBe(stream);
    expect(opened.size).toBe(5);
    expect(stream.readableDidRead).toBe(false);
  });
  it('cleans only the requested attempt directory and preserves the attached key', async () => {
    const service = storage();
    const send = mockSend(service)
      .mockResolvedValueOnce({
        Contents: [
          { Key: 'gtd/ws/task/ticket/keep.mp3' },
          { Key: 'gtd/ws/task/ticket/abandoned.mp3' },
        ],
        IsTruncated: false,
      })
      .mockResolvedValueOnce({});
    await service.deletePrivateObjectsWithPrefix(
      'gtd/ws/task/ticket/',
      'gtd/ws/task/ticket/keep.mp3',
    );
    expect(send).toHaveBeenCalledTimes(2);
    expect((send.mock.calls[1][0] as { input: object }).input).toMatchObject({
      Key: 'gtd/ws/task/ticket/abandoned.mp3',
    });
  });
  it('refuses an unexpectedly broad cleanup prefix or an out-of-prefix object', async () => {
    const service = storage();
    const send = mockSend(service).mockResolvedValue({
      Contents: [{ Key: 'gtd/another-task/file.mp3' }],
      IsTruncated: false,
    });
    await expect(
      service.deletePrivateObjectsWithPrefix('gtd/ws/task'),
    ).rejects.toThrow('directory prefix');
    expect(send).not.toHaveBeenCalled();
    await expect(
      service.deletePrivateObjectsWithPrefix('gtd/ws/task/ticket/'),
    ).rejects.toThrow('outside the cleanup prefix');
    expect(send).toHaveBeenCalledTimes(1);
  });
});
