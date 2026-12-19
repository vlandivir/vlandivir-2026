import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as sharp from 'sharp';
import { probeVideo } from './media-playback';
import { spawn } from 'node:child_process';
import {
  buildSilentSlideshow,
  holdSecondsForIndex,
  muxSlideshowMusic,
  parseSlideshowFormat,
} from './media-slideshow';

describe('silent slideshow', () => {
  it('keeps the selected order timing and makes a browser MP4 without music', async () => {
    expect(parseSlideshowFormat('horizontal')).toBe('horizontal');
    expect(holdSecondsForIndex(0)).toBeGreaterThan(2.7);
    expect(holdSecondsForIndex(0)).toBeLessThan(3.3);
    const directory = await mkdtemp(join(tmpdir(), 'slideshow-spec-'));
    const output = join(directory, 'film.mp4');
    try {
      const images = await Promise.all(
        ['#945b55', '#4a7898'].map(async (background, index) => {
          const file = join(directory, `${index}.jpg`);
          await sharp({
            create: { width: 32, height: 16, channels: 3, background },
          })
            .jpeg()
            .toFile(file);
          return file;
        }),
      );
      const result = await buildSilentSlideshow(images, 'horizontal', output);
      const probed = await probeVideo(output);
      expect(result.photoCount).toBe(2);
      expect(probed.videoCodec).toBe('h264');
      expect(probed.duration).toBeCloseTo(result.durationSec, 0);
      const music = join(directory, 'tone.mp3');
      const withMusic = join(directory, 'with-music.mp4');
      await new Promise<void>((resolve, reject) => {
        const child = spawn(
          'ffmpeg',
          [
            '-y',
            '-f',
            'lavfi',
            '-i',
            'sine=frequency=440:duration=1',
            '-c:a',
            'libmp3lame',
            music,
          ],
          { stdio: 'ignore' },
        );
        child.on('error', reject);
        child.on('close', (code) =>
          code === 0 ? resolve() : reject(new Error('tone failed')),
        );
      });
      await muxSlideshowMusic(output, music, withMusic);
      const audio = await probeVideo(withMusic);
      expect(audio.videoCodec).toBe('h264');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 60_000);
});
