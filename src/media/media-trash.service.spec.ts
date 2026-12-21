import { Readable } from 'node:stream';
import { MediaTrashService } from './media-trash.service';
import type { MediaStorageService } from './media-storage.service';

describe('media trash', () => {
  const id = 'a'.repeat(64);

  function record(trashed: string[] = []) {
    return Buffer.from(
      `${JSON.stringify({ version: 1, trashed, purged: [] })}\n`,
    );
  }

  it('retries a conflicting trash write after re-reading the record', async () => {
    let body = record();
    let etag = '"one"';
    let conflicts = 1;
    const storage = {
      async open() {
        return {
          body: Readable.from([body]),
          etag,
          contentLength: body.length,
        };
      },
      async put(
        _key: string,
        next: Buffer,
        options: { ifMatch?: string; ifNoneMatch?: string },
      ) {
        if (conflicts) {
          conflicts--;
          etag = '"two"';
          throw Object.assign(new Error('conflict'), {
            $metadata: { httpStatusCode: 412 },
          });
        }
        if (options.ifMatch && options.ifMatch !== etag) {
          throw Object.assign(new Error('conflict'), {
            $metadata: { httpStatusCode: 412 },
          });
        }
        body = next;
        etag = '"saved"';
        return etag;
      },
    };
    const service = new MediaTrashService(
      storage as unknown as MediaStorageService,
    );
    expect(await service.trash([id])).toEqual([id]);
    expect(JSON.parse(body.toString()).trashed).toEqual([id]);
  });
});
