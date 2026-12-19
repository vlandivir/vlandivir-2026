import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const FPS = 24;
const HOLD_BASE_SEC = 3;
const HOLD_VARIATION_SEC = 0.3;
const TRANSITION_SEC = 0.6;
const TRANSITIONS = [
  'fade',
  'fadeblack',
  'dissolve',
  'smoothleft',
  'smoothright',
  'slideleft',
  'slideright',
  'circleopen',
  'wipeleft',
  'wiperight',
];

export type SlideshowFormat = 'vertical' | 'horizontal';

export function parseSlideshowFormat(value: unknown): SlideshowFormat {
  return value === 'horizontal' ? 'horizontal' : 'vertical';
}

export function slideshowSize(format: SlideshowFormat) {
  return format === 'horizontal'
    ? { width: 1920, height: 1080 }
    : { width: 1080, height: 1920 };
}

export function holdSecondsForIndex(index: number) {
  const mixed = ((index + 1) * 1103515245 + 12345) >>> 0;
  const offset = ((mixed % 1000) / 999) * 2 - 1;
  return Math.round((HOLD_BASE_SEC + offset * HOLD_VARIATION_SEC) * 100) / 100;
}

function run(args: string[]) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn('ffmpeg', ['-y', ...args], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-2000);
    });
    child.on('error', () => reject(new Error('ffmpeg is not installed')));
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr || `ffmpeg exited with code ${code}`));
    });
  });
}

async function segment(
  image: string,
  output: string,
  width: number,
  height: number,
  seconds: number,
) {
  await run([
    '-loop',
    '1',
    '-i',
    image,
    '-vf',
    `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black,fps=${FPS},format=yuv420p`,
    '-t',
    String(seconds),
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-an',
    output,
  ]);
}

export async function buildSilentSlideshow(
  images: string[],
  format: SlideshowFormat,
  output: string,
) {
  if (!images.length) throw new Error('At least one photo is required');
  const { width, height } = slideshowSize(format);
  const directory = await mkdtemp(join(tmpdir(), 'media-slideshow-'));
  try {
    const holds = images.map((_, index) => holdSecondsForIndex(index));
    const segments: string[] = [];
    for (let index = 0; index < images.length; index++) {
      const file = join(directory, `segment-${index}.mp4`);
      await segment(images[index], file, width, height, holds[index]);
      segments.push(file);
    }
    if (segments.length === 1) {
      await run([
        '-i',
        segments[0],
        '-c',
        'copy',
        '-movflags',
        '+faststart',
        output,
      ]);
      return { durationSec: holds[0], photoCount: 1 };
    }
    let current = segments[0];
    let duration = holds[0];
    for (let index = 1; index < segments.length; index++) {
      const next = join(directory, `joined-${index}.mp4`);
      const offset = Math.max(0, duration - TRANSITION_SEC);
      await run([
        '-i',
        current,
        '-i',
        segments[index],
        '-filter_complex',
        `[0:v][1:v]xfade=transition=${TRANSITIONS[(index - 1) % TRANSITIONS.length]}:duration=${TRANSITION_SEC}:offset=${offset.toFixed(3)}[v]`,
        '-map',
        '[v]',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-an',
        next,
      ]);
      duration =
        Math.round((duration + holds[index] - TRANSITION_SEC) * 100) / 100;
      current = next;
    }
    await run(['-i', current, '-c', 'copy', '-movflags', '+faststart', output]);
    return { durationSec: duration, photoCount: images.length };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function muxSlideshowMusic(
  video: string,
  music: string,
  output: string,
) {
  await run([
    '-i',
    video,
    '-stream_loop',
    '-1',
    '-i',
    music,
    '-map',
    '0:v:0',
    '-map',
    '1:a:0',
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-shortest',
    '-movflags',
    '+faststart',
    output,
  ]);
}
