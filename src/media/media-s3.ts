import { S3Client } from '@aws-sdk/client-s3';
import type { ConfigService } from '@nestjs/config';

const HETZNER_REGIONS = new Set(['fsn1', 'hel1', 'nbg1']);

export function createMediaS3(config: ConfigService) {
  const region = config.get<string>('MEDIA_S3_REGION')?.trim() || 'fsn1';
  const bucket = config.get<string>('MEDIA_S3_BUCKET')?.trim();
  const accessKeyId = config.get<string>('MEDIA_S3_ACCESS_KEY')?.trim();
  const secretAccessKey = config.get<string>('MEDIA_S3_SECRET_KEY')?.trim();
  if (
    !bucket ||
    !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket) ||
    !accessKeyId ||
    !secretAccessKey ||
    !HETZNER_REGIONS.has(region)
  ) {
    return undefined;
  }
  return {
    bucket,
    client: new S3Client({
      endpoint: `https://${region}.your-objectstorage.com`,
      region,
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      credentials: { accessKeyId, secretAccessKey },
    }),
  };
}
