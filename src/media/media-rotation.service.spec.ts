import { Readable } from 'node:stream';
import { parseRotations, turnDegrees } from './media-rotation';
import { MediaRotationService } from './media-rotation.service';
import type { MediaStorageService } from './media-storage.service';

describe('saved photo rotation', () => {
  it('turns by quarter degrees without passing through zero incorrectly', () => {
    expect(turnDegrees(0, -90)).toBe(270);
    expect(turnDegrees(270, 90)).toBe(0);
    expect(turnDegrees(90, 90)).toBe(180);
  });

  it('stores only nonzero angles and retries a conflicting save', async () => {
    let body: Buffer | undefined;
    let etag = '';
    let conflicts = 1;
    const storage = {
      async open() {
        if (!body) {
          throw Object.assign(new Error('missing'), {
            $metadata: { httpStatusCode: 404 },
          });
        }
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
        if (conflicts && options.ifNoneMatch === '*') {
          conflicts--;
          body = Buffer.from('{"version":1,"items":{}}\n');
          etag = '"existing"';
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
      async remove() {
        body = undefined;
        etag = '';
      },
    };
    const service = new MediaRotationService(
      storage as unknown as MediaStorageService,
    );
    const checksum = 'a'.repeat(64);
    expect(await service.turn(checksum, 90)).toBe(90);
    expect(parseRotations(body!.toString()).get(checksum)).toBe(90);
    expect(await service.turn(checksum, -90)).toBe(0);
    expect(body).toBeUndefined();
  });
});
