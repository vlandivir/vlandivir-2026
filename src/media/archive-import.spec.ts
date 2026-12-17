import {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import { scanMediaArchive, uploadMediaArchive } from './archive-import';

describe('media archive import', () => {
  const photo = 'aaa-media-archive/02.29/2020/Фото 1.JPG';
  const video = 'aaa-media-archive/05.01/2014-Barcelona/clip.AVI';
  const selected = 'selected/vanya/photo.2007.06.03.001.jpg';
  let root: string;

  async function fixture(relativePath: string) {
    const file = path.join(root, relativePath);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, relativePath);
  }

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'media-import-'));
    for (const file of [photo, video, selected]) await fixture(file);
  });

  afterEach(async () => {
    await rm(root, { force: true, recursive: true });
  });

  it('keeps original paths, only infers well-formed dates, and skips metadata', async () => {
    const unknown = 'aaa-media-archive/02.30/2020/original.nar';
    await fixture(unknown);
    await fixture('aaa-media-archive/._original.nar');
    await fixture('selected/.DS_Store');

    const files = await scanMediaArchive(root);
    expect(
      files.map((file) => [
        file.sourcePath,
        file.captureDate,
        file.contentType,
        file.bytes,
      ]),
    ).toEqual([
      [photo, '2020-02-29', 'image/jpeg', Buffer.byteLength(photo)],
      [unknown, null, 'application/octet-stream', Buffer.byteLength(unknown)],
      [video, null, 'video/x-msvideo', Buffer.byteLength(video)],
      [selected, '2007-06-03', 'image/jpeg', Buffer.byteLength(selected)],
    ]);
    expect(await scanMediaArchive(root, [selected, video], 1)).toEqual([
      files[2],
    ]);
    await expect(
      scanMediaArchive(root, [photo, `${photo}.bak`]),
    ).rejects.toThrow('No files matched');
    await symlink(path.join(root, photo), path.join(root, 'selected/link.jpg'));
    await expect(scanMediaArchive(root)).rejects.toThrow('Not a regular file');
  });

  function fakeStorage() {
    const client = new S3Client({ region: 'fsn1' });
    const objects = new Map<string, { bytes: Buffer; sha256: string }>();
    let failFor: string | undefined;
    const notFound = { $metadata: { httpStatusCode: 404 } };
    const send = jest.spyOn(client, 'send').mockImplementation(async (cmd) => {
      if (cmd instanceof HeadObjectCommand || cmd instanceof GetObjectCommand) {
        const object = objects.get(cmd.input.Key!);
        if (!object) throw notFound;
        if (cmd instanceof GetObjectCommand) {
          return { Body: Readable.from([object.bytes]) };
        }
        return {
          ContentLength: object.bytes.length,
          ETag: `"${createHash('md5').update(object.bytes).digest('hex')}"`,
          Metadata: { sha256: object.sha256 },
        };
      }

      expect(cmd).toBeInstanceOf(PutObjectCommand);
      const { Key, Body, IfNoneMatch, ContentMD5, Metadata } = (
        cmd as PutObjectCommand
      ).input;
      if (failFor && Key?.endsWith(failFor)) throw new Error('Connection lost');
      expect(IfNoneMatch).toBe('*');
      expect(objects.has(Key!)).toBe(false);
      const chunks: Buffer[] = [];
      if (Buffer.isBuffer(Body)) chunks.push(Body);
      else for await (const chunk of Body as Readable) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      expect(createHash('md5').update(bytes).digest('base64')).toBe(ContentMD5);
      objects.set(Key!, { bytes, sha256: Metadata!.sha256 });
      return {};
    });
    return {
      storage: { client, bucket: 'family-media' },
      objects,
      send,
      failFor: (file?: string) => {
        failFor = file;
      },
    };
  }

  it('publishes the full catalog only after all originals are backed up and reuses uploads after a failure', async () => {
    const files = await scanMediaArchive(root);
    const { storage, objects, failFor } = fakeStorage();
    failFor(video);
    await expect(
      uploadMediaArchive(storage, files, { scope: 'full' }),
    ).rejects.toThrow('Connection lost');
    expect([...objects.keys()]).toHaveLength(2);
    expect([...objects.keys()].every((k) => k.startsWith('originals/'))).toBe(
      true,
    );

    failFor();
    const options = { scope: 'full' as const, verifyBytes: true };
    const first = await uploadMediaArchive(storage, files, options);
    expect(first).toMatchObject({ uploaded: 1, reused: 2 });
    expect(first.catalogKey).toMatch(/^catalogs\/full\//);
    const catalog = JSON.parse(objects.get(first.catalogKey)!.bytes.toString());
    expect(catalog).toMatchObject({
      version: 1,
      scope: 'full',
      entries: files.map(({ sourcePath, bytes, captureDate, contentType }) => ({
        sourcePath,
        bytes,
        captureDate,
        contentType,
        sha256: createHash('sha256').update(sourcePath).digest('hex'),
      })),
    });
    expect(catalog.entries).not.toContainEqual(
      expect.objectContaining({ absolutePath: expect.anything() }),
    );
    expect(await uploadMediaArchive(storage, files, options)).toEqual({
      uploaded: 0,
      reused: 3,
      catalogKey: first.catalogKey,
    });
    expect(objects.size).toBe(4);
  });

  it('fails on same-length corruption without writing a catalog or overwriting the original', async () => {
    const { storage, objects, send } = fakeStorage();
    const files = await scanMediaArchive(root, [photo]);
    const key = `originals/${createHash('sha256').update(photo).digest('hex')}/${photo}`;
    objects.set(key, {
      bytes: Buffer.alloc(files[0].bytes),
      sha256: key.split('/')[1],
    });
    await expect(
      uploadMediaArchive(storage, files, { scope: 'partial' }),
    ).rejects.toThrow('Object contents do not match');
    expect(
      send.mock.calls.some(([cmd]) => cmd instanceof PutObjectCommand),
    ).toBe(false);
    expect(objects.size).toBe(1);
  });
});
