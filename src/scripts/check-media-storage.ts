import 'dotenv/config';
import { ConfigService } from '@nestjs/config';
import { MediaStorageService } from '../media/media-storage.service';

const key = '__smoke__/check.txt';
const expected = Buffer.from('vlandivir-media-check\n');
const range = `bytes=0-${expected.length - 1}`;

async function main() {
  const config = new ConfigService();
  const storage = new MediaStorageService(config);
  try {
    const object = await storage.open(key, {
      range,
      signal: AbortSignal.timeout(10_000),
    });
    try {
      const expectedRange = `bytes 0-${expected.length - 1}/${expected.length}`;
      if (object.contentRange !== expectedRange) {
        throw new Error('Expected a byte range of the dedicated smoke object');
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of object.body) {
        const bytes = Buffer.from(chunk);
        size += bytes.length;
        if (size > expected.length) throw new Error('Unexpected fixture size');
        chunks.push(bytes);
      }
      if (!Buffer.concat(chunks).equals(expected)) {
        throw new Error('Unexpected fixture contents');
      }
    } finally {
      object.body.destroy();
    }

    const region = config.get<string>('MEDIA_S3_REGION')?.trim() || 'fsn1';
    const bucket = config.get<string>('MEDIA_S3_BUCKET')?.trim();
    const response = await fetch(
      `https://${bucket}.${region}.your-objectstorage.com/${key}`,
      {
        headers: { Range: range },
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      },
    );
    await response.body?.cancel();
    if (response.status !== 403 && response.status !== 404) {
      throw new Error(`Unexpected anonymous HTTP status: ${response.status}`);
    }
    console.log('Media storage: signed read passed; anonymous access denied.');
  } finally {
    storage.onModuleDestroy();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Media check failed');
  process.exitCode = 1;
});
