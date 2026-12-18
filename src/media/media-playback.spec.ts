import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import {
  needsBrowserCopy,
  playbackPreviewKey,
  transcodeBrowserCopy,
} from './media-playback';

function run(command: string, args: string[]) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'ignore' });
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`${command} exited ${code}`)),
    );
  });
}

describe('browser viewing copies', () => {
  it('selects only legacy videos and derives a stable private key', () => {
    expect(
      needsBrowserCopy({
        contentType: 'video/x-msvideo',
        sourcePath: 'aaa-media-archive/04.02/2006/camera.AVI',
      }),
    ).toBe(true);
    expect(
      needsBrowserCopy({
        contentType: 'video/mp4',
        sourcePath: 'aaa-media-archive/04.02/2006/camera.mp4',
      }),
    ).toBe(false);
    const sha = 'a'.repeat(64);
    expect(playbackPreviewKey(sha)).toBe(`previews/h264/${sha}.mp4`);
  });

  it('transcodes a legacy video to H.264 without changing its duration', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'media-playback-'));
    const input = join(directory, 'source.avi');
    const output = join(directory, 'browser.mp4');
    try {
      await run('ffmpeg', [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=320x240:rate=25:duration=1',
        '-c:v',
        'mpeg4',
        input,
      ]);
      const probed = await transcodeBrowserCopy(input, output);
      expect(probed).toMatchObject({ videoCodec: 'h264' });
      expect(probed.duration).toBeCloseTo(1, 0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
