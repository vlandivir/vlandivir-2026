import { HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { scanMediaArchive } from '../media/archive-import';
import { createMediaS3 } from '../media/media-s3';
import {
  needsBrowserCopy,
  playbackPreviewKey,
  probeVideo,
  transcodeBrowserCopy,
} from '../media/media-playback';

async function digest(file: string) {
  const hash = createHash('sha256');
  const md5 = createHash('md5');
  let bytes = 0;
  for await (const chunk of createReadStream(file)) {
    bytes += chunk.length;
    hash.update(chunk);
    md5.update(chunk);
  }
  return { bytes, sha256: hash.digest('hex'), md5: md5.digest('base64') };
}

function httpStatus(error: unknown) {
  return (error as { $metadata?: { httpStatusCode?: number } }).$metadata
    ?.httpStatusCode;
}

async function main() {
  const { values } = parseArgs({
    options: {
      source: { type: 'string' },
      limit: { type: 'string' },
      upload: { type: 'boolean' },
    },
  });
  if (!values.source) throw new Error('Pass --source <original project root>');
  const limit = values.limit === undefined ? undefined : Number(values.limit);
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) {
    throw new Error('--limit must be a positive integer');
  }
  const files = (await scanMediaArchive(values.source))
    .filter(needsBrowserCopy)
    .sort(
      (left, right) =>
        left.bytes - right.bytes ||
        left.sourcePath.localeCompare(right.sourcePath),
    );
  const selected = limit === undefined ? files : files.slice(0, limit);
  const bytes = selected.reduce((total, file) => total + file.bytes, 0);
  console.log(
    `${selected.length} legacy videos, ${bytes} bytes (${(bytes / 1024 ** 3).toFixed(2)} GiB)`,
  );
  if (!values.upload) {
    for (const file of selected.slice(0, 20)) {
      console.log(`${file.bytes}\t${file.sourcePath}`);
    }
    console.log('Dry run. No viewing copies written.');
    return;
  }

  const storage = createMediaS3(new ConfigService());
  if (!storage) throw new Error('Configure MEDIA_S3_* in the environment');
  let created = 0;
  let reused = 0;
  const failed: string[] = [];
  try {
    for (const [index, file] of selected.entries()) {
      const source = await digest(file.absolutePath);
      if (source.bytes !== file.bytes) {
        throw new Error(`File changed during scan: ${file.sourcePath}`);
      }
      const key = playbackPreviewKey(source.sha256);
      const existing = await storage.client
        .send(new HeadObjectCommand({ Bucket: storage.bucket, Key: key }))
        .catch((error: unknown) => {
          if (httpStatus(error) === 404) return undefined;
          throw error;
        });
      if (
        existing &&
        (existing.ContentLength ?? 0) > 0 &&
        existing.ContentType === 'video/mp4' &&
        existing.Metadata?.['source-sha256'] === source.sha256
      ) {
        reused++;
        console.log(
          `Reused ${index + 1}/${selected.length}: ${file.sourcePath}`,
        );
        continue;
      }
      const directory = await mkdtemp(join(tmpdir(), 'media-preview-'));
      const output = join(directory, 'browser.mp4');
      try {
        const sourceProbe = await probeVideo(file.absolutePath);
        const outputProbe = await transcodeBrowserCopy(
          file.absolutePath,
          output,
        );
        if (
          sourceProbe.duration !== undefined &&
          Math.abs(outputProbe.duration - sourceProbe.duration) > 2
        ) {
          throw new Error('Viewing copy duration differs from the original');
        }
        const copy = await digest(output);
        const outputStat = await stat(output);
        if (copy.bytes !== outputStat.size) {
          throw new Error('Viewing copy changed before upload');
        }
        await storage.client.send(
          new PutObjectCommand({
            Bucket: storage.bucket,
            Key: key,
            Body: createReadStream(output),
            ContentType: 'video/mp4',
            ContentLength: copy.bytes,
            ContentMD5: copy.md5,
            Metadata: { 'source-sha256': source.sha256 },
            IfNoneMatch: '*',
          }),
        );
        created++;
        console.log(
          `Uploaded ${index + 1}/${selected.length}: ${file.sourcePath} (${copy.bytes} bytes)`,
        );
      } catch (error) {
        failed.push(file.sourcePath);
        console.error(
          `Failed ${file.sourcePath}: ${error instanceof Error ? error.message : String(error)}`,
        );
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    }
  } finally {
    storage.client.destroy();
  }
  console.log(
    `Uploaded ${created}, reused ${reused}, failed ${failed.length}.`,
  );
  if (failed.length) process.exitCode = 1;
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
