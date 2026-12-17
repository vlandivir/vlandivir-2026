import {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import * as path from 'node:path';
import { Readable } from 'node:stream';

const ROOTS = ['aaa-media-archive', 'selected'];
const MAX_UPLOAD_BYTES = 5_000_000_000;
const MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.heic': 'image/heic',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.avi': 'video/x-msvideo',
  '.mpg': 'video/mpeg',
  '.mpeg': 'video/mpeg',
  '.mov': 'video/quicktime',
};

interface SourceFile {
  sourcePath: string;
  absolutePath: string;
  bytes: number;
  captureDate: string | null;
  contentType: string;
}

function captureDate(sourcePath: string): string | null {
  const selected = /^selected\/.+\/photo\.(\d{4})\.(\d{2})\.(\d{2})\./i.exec(
    sourcePath,
  );
  const archived = /^aaa-media-archive\/(\d{2})\.(\d{2})\/(\d{4})\//.exec(
    sourcePath,
  );
  const iso = selected
    ? `${selected[1]}-${selected[2]}-${selected[3]}`
    : archived && `${archived[3]}-${archived[1]}-${archived[2]}`;
  if (!iso) return null;
  const parsed = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === iso
    ? iso
    : null;
}

export async function scanMediaArchive(
  root: string,
  prefixes: string[] = [],
  limit?: number,
) {
  const files: SourceFile[] = [];
  const matches = (file: string, prefix: string) =>
    file === prefix || file.startsWith(`${prefix}/`);
  const matched = new Set<string>();

  async function walk(sourcePath: string): Promise<void> {
    const absolutePath = path.join(root, sourcePath);
    for (const entry of await readdir(absolutePath, { withFileTypes: true })) {
      if (
        ['.DS_Store', '.gitkeep'].includes(entry.name) ||
        entry.name.startsWith('._')
      ) {
        continue;
      }
      const relative = `${sourcePath}/${entry.name}`;
      const selected = prefixes.filter((prefix) => matches(relative, prefix));
      if (
        prefixes.length &&
        !selected.length &&
        !(entry.isDirectory() && prefixes.some((p) => matches(p, relative)))
      ) {
        continue;
      }
      if (entry.isDirectory()) {
        await walk(relative);
        continue;
      }
      if (!entry.isFile()) throw new Error(`Not a regular file: ${relative}`);
      const filename = path.join(root, relative);
      const stat = await lstat(filename);
      if (!stat.isFile()) throw new Error(`Not a regular file: ${relative}`);
      const size = stat.size;
      if (size > MAX_UPLOAD_BYTES) {
        throw new Error(`File requires multipart upload: ${relative}`);
      }
      if (Buffer.byteLength(`originals/${'0'.repeat(64)}/${relative}`) > 1024) {
        throw new Error(`Object key too long: ${relative}`);
      }
      for (const prefix of selected) matched.add(prefix);
      files.push({
        sourcePath: relative,
        absolutePath: filename,
        bytes: size,
        captureDate: captureDate(relative),
        contentType:
          MIME[path.extname(entry.name).toLowerCase()] ||
          'application/octet-stream',
      });
    }
  }

  for (const name of ROOTS) {
    if (
      prefixes.length &&
      !prefixes.some((p) => matches(p, name) || matches(name, p))
    ) {
      continue;
    }
    if (!(await lstat(path.join(root, name))).isDirectory()) {
      throw new Error(`Expected a directory: ${name}`);
    }
    await walk(name);
  }
  for (const prefix of prefixes) {
    if (!matched.has(prefix)) throw new Error(`No files matched: ${prefix}`);
  }
  if (!files.length) throw new Error('No files selected');
  files.sort((a, b) => (a.sourcePath < b.sourcePath ? -1 : 1));
  return limit === undefined ? files : files.slice(0, limit);
}

async function digest(body: AsyncIterable<Buffer>) {
  const sha256 = createHash('sha256');
  const md5 = createHash('md5');
  let bytes = 0;
  for await (const chunk of body) {
    bytes += chunk.length;
    sha256.update(chunk);
    md5.update(chunk);
  }
  return { bytes, sha256: sha256.digest('hex'), md5: md5.digest('base64') };
}

function status(error: unknown) {
  return (error as { $metadata?: { httpStatusCode?: number } } | undefined)
    ?.$metadata?.httpStatusCode;
}

export async function uploadMediaArchive(
  storage: { client: S3Client; bucket: string },
  files: SourceFile[],
  options: {
    scope: 'partial' | 'full';
    verifyBytes?: boolean;
    onProgress?: (done: number, total: number) => void;
  },
) {
  const { client, bucket: Bucket } = storage;
  let uploaded = 0;
  let reused = 0;

  async function put(
    Key: string,
    sum: Awaited<ReturnType<typeof digest>>,
    ContentType: string,
    makeBody: () => Readable | Buffer,
  ) {
    const head = () => client.send(new HeadObjectCommand({ Bucket, Key }));
    let remote = await head().catch((error: unknown) => {
      if (status(error) === 404) return undefined;
      throw error;
    });
    let written = false;
    if (!remote) {
      const Body = makeBody();
      try {
        await client.send(
          new PutObjectCommand({
            Bucket,
            Key,
            Body,
            ContentType,
            ContentLength: sum.bytes,
            ContentMD5: sum.md5,
            Metadata: { sha256: sum.sha256 },
            IfNoneMatch: '*',
          }),
        );
        written = true;
      } catch (error) {
        if (status(error) !== 412) throw error;
      } finally {
        if (Body instanceof Readable) Body.destroy();
      }
      remote = await head();
    }
    if (
      remote.ContentLength !== sum.bytes ||
      remote.Metadata?.sha256 !== sum.sha256
    ) {
      throw new Error(`Object metadata does not match the source: ${Key}`);
    }
    const md5Hex = Buffer.from(sum.md5, 'base64').toString('hex');
    if (options.verifyBytes || remote.ETag?.replaceAll('"', '') !== md5Hex) {
      const result = await client.send(new GetObjectCommand({ Bucket, Key }));
      if (!(result.Body instanceof Readable)) {
        throw new Error(`Cannot verify object bytes: ${Key}`);
      }
      const actual = await digest(result.Body);
      if (actual.bytes !== sum.bytes || actual.sha256 !== sum.sha256) {
        throw new Error(`Object contents do not match the source: ${Key}`);
      }
    }
    return written;
  }

  const entries = new Array<{
    sourcePath: string;
    captureDate: string | null;
    contentType: string;
    bytes: number;
    sha256: string;
    key: string;
  }>(files.length);
  let next = 0;
  let failed = false;
  async function worker() {
    try {
      while (!failed) {
        const index = next++;
        if (index >= files.length) return;
        const { absolutePath, ...file } = files[index];
        const sum = await digest(createReadStream(absolutePath));
        if (sum.bytes !== file.bytes) {
          throw new Error(`File changed during scan: ${file.sourcePath}`);
        }
        const key = `originals/${sum.sha256}/${file.sourcePath}`;
        const written = await put(key, sum, file.contentType, () =>
          createReadStream(absolutePath),
        );
        if (written) uploaded++;
        else reused++;
        entries[index] = { ...file, sha256: sum.sha256, key };
        options.onProgress?.(uploaded + reused, files.length);
      }
    } catch (error) {
      failed = true;
      throw error;
    }
  }
  const workers = Array.from({ length: Math.min(4, files.length) }, worker);
  const results = await Promise.allSettled(workers);
  for (const result of results) {
    if (result.status === 'rejected') throw result.reason;
  }

  const catalog = Buffer.from(
    JSON.stringify({ version: 1, scope: options.scope, entries }) + '\n',
  );
  const sum = await digest(Readable.from([catalog]));
  const catalogKey = `catalogs/${options.scope}/${sum.sha256}.json`;
  await put(catalogKey, sum, 'application/json', () => catalog);
  return { uploaded, reused, catalogKey };
}
