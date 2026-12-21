import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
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

/** Hetzner rejects If-Match when the S3 ETag is sent with quotes. */
export function bareEtag(etag?: string) {
  if (!etag) return undefined;
  return etag.replace(/^W\//, '').replaceAll('"', '') || undefined;
}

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
      etag: result.ETag,
    };
  }

  async put(
    key: string,
    body: Buffer,
    options: { contentType: string; ifMatch?: string; ifNoneMatch?: string },
  ) {
    if (!this.client || !this.bucket) {
      throw new ServiceUnavailableException('Media storage is not configured');
    }
    const result = await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: options.contentType,
        IfMatch: bareEtag(options.ifMatch),
        IfNoneMatch: options.ifNoneMatch,
      }),
    );
    return result.ETag ?? '';
  }

  async copy(
    sourceKey: string,
    destinationKey: string,
    options: { contentType: string; sha256: string },
  ) {
    if (!this.client || !this.bucket) {
      throw new ServiceUnavailableException('Media storage is not configured');
    }
    const source = sourceKey
      .split('/')
      .map((part) => encodeURIComponent(part))
      .join('/');
    await this.client.send(
      new CopyObjectCommand({
        Bucket: this.bucket,
        Key: destinationKey,
        CopySource: `${this.bucket}/${source}`,
        ContentType: options.contentType,
        Metadata: { 'source-sha256': options.sha256 },
        MetadataDirective: 'REPLACE',
      }),
    );
  }

  async remove(key: string, ifMatch?: string) {
    if (!this.client || !this.bucket) {
      throw new ServiceUnavailableException('Media storage is not configured');
    }
    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: key,
        IfMatch: bareEtag(ifMatch),
      }),
    );
  }

  onModuleDestroy() {
    this.client?.destroy();
  }
}
