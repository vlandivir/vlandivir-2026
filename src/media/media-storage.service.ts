import {
  GetObjectCommand,
  HeadObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import {
  Injectable,
  OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Readable } from 'node:stream';
import { createMediaS3 } from './media-s3';

@Injectable()
export class MediaStorageService implements OnModuleDestroy {
  private readonly bucket?: string;
  private readonly client?: S3Client;

  constructor(config: ConfigService) {
    // Missing or invalid settings must not break the rest of the site.
    const storage = createMediaS3(config);
    this.bucket = storage?.bucket;
    this.client = storage?.client;
  }

  async stat(key: string) {
    if (!this.client || !this.bucket) {
      throw new ServiceUnavailableException('Media storage is not configured');
    }
    try {
      const result = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return {
        bytes: result.ContentLength ?? 0,
        contentType: result.ContentType,
        metadata: result.Metadata ?? {},
      };
    } catch (error) {
      const status = (error as { $metadata?: { httpStatusCode?: number } })
        ?.$metadata?.httpStatusCode;
      if (status === 404) return undefined;
      throw error;
    }
  }

  /** Read an object key resolved by the server, not a URL supplied by a client. */
  async open(
    key: string,
    options: { range?: string; signal?: AbortSignal } = {},
  ) {
    if (!this.client || !this.bucket) {
      throw new ServiceUnavailableException('Media storage is not configured');
    }
    const result = await this.client.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Range: options.range,
      }),
      { abortSignal: options.signal },
    );
    if (!(result.Body instanceof Readable)) {
      throw new Error('Media storage did not provide a readable response');
    }
    return {
      body: result.Body,
      contentType: result.ContentType,
      contentLength: result.ContentLength,
      contentRange: result.ContentRange,
    };
  }

  onModuleDestroy() {
    this.client?.destroy();
  }
}
