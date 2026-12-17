import { ConfigService } from '@nestjs/config';
import { parseArgs } from 'node:util';
import { scanMediaArchive, uploadMediaArchive } from '../media/archive-import';
import { createMediaS3 } from '../media/media-s3';

async function main() {
  const { values } = parseArgs({
    options: {
      source: { type: 'string' },
      prefix: { type: 'string', multiple: true },
      limit: { type: 'string' },
      upload: { type: 'boolean' },
      'verify-bytes': { type: 'boolean' },
    },
  });
  if (!values.source) throw new Error('Pass --source <original project root>');
  const prefixes = values.prefix ?? [];
  const limit = values.limit === undefined ? undefined : Number(values.limit);
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) {
    throw new Error('--limit must be a positive integer');
  }
  const scope = prefixes.length || limit !== undefined ? 'partial' : 'full';
  const files = await scanMediaArchive(values.source, prefixes, limit);
  const bytes = files.reduce((total, file) => total + file.bytes, 0);
  console.log(
    `${scope}: ${files.length} files, ${bytes} bytes (${(
      bytes /
      1024 ** 3
    ).toFixed(2)} GiB)`,
  );
  if (files.length <= 20) {
    for (const file of files) {
      console.log(`${file.bytes}\t${file.sourcePath}`);
    }
  }
  if (!values.upload) {
    console.log('Dry run. No objects written.');
    return;
  }
  const storage = createMediaS3(new ConfigService());
  if (!storage) throw new Error('Configure MEDIA_S3_* in the environment');
  try {
    const result = await uploadMediaArchive(storage, files, {
      scope,
      verifyBytes: values['verify-bytes'],
      onProgress(done, total) {
        if (done % 100 === 0 || done === total) {
          console.log(`Verified ${done}/${total}`);
        }
      },
    });
    console.log(
      `Uploaded ${result.uploaded}, reused ${result.reused}. Catalog: ${result.catalogKey}`,
    );
  } finally {
    storage.client.destroy();
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
