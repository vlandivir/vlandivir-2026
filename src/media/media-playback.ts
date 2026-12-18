import { spawn } from 'node:child_process';
import { extname } from 'node:path';

const legacyTypes = new Set([
  'video/x-msvideo',
  'video/mpeg',
  'video/quicktime',
]);
const legacyExtensions = new Set(['.avi', '.mpg', '.mpeg', '.mov']);

export function needsBrowserCopy(entry: {
  contentType: string;
  sourcePath: string;
}) {
  return (
    legacyTypes.has(entry.contentType) ||
    legacyExtensions.has(extname(entry.sourcePath).toLowerCase())
  );
}

export function playbackPreviewKey(sha256: string) {
  if (!/^[a-f0-9]{64}$/.test(sha256)) {
    throw new Error('Invalid source checksum');
  }
  return `previews/h264/${sha256}.mp4`;
}

function run(command: string, args: string[]) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-4000);
    });
    child.on('error', () => reject(new Error(`${command} is not installed`)));
    child.on('close', (code) => {
      if (code === 0) resolve(stdout);
      else
        reject(
          new Error(stderr.trim() || `${command} exited with code ${code}`),
        );
    });
  });
}

export async function probeVideo(file: string) {
  const raw = await run('ffprobe', [
    '-v',
    'error',
    '-show_entries',
    'format=duration:stream=codec_name,codec_type',
    '-of',
    'json',
    file,
  ]);
  const parsed = JSON.parse(raw) as {
    streams?: Array<{ codec_name?: string; codec_type?: string }>;
    format?: { duration?: string };
  };
  const video = parsed.streams?.find((stream) => stream.codec_type === 'video');
  const duration = Number(parsed.format?.duration);
  return {
    videoCodec: video?.codec_name,
    duration: Number.isFinite(duration) ? duration : undefined,
  };
}

/** Create a private H.264 viewing copy. The input file is only read. */
export async function transcodeBrowserCopy(input: string, output: string) {
  await run('ffmpeg', [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-i',
    input,
    '-map',
    '0:v:0',
    '-map',
    '0:a:0?',
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '23',
    '-vf',
    'scale=trunc(min(1280\\,iw)/2)*2:-2',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-ac',
    '2',
    '-b:a',
    '128k',
    '-movflags',
    '+faststart',
    output,
  ]);
  const probed = await probeVideo(output);
  if (probed.videoCodec !== 'h264' || probed.duration === undefined) {
    throw new Error('Browser copy has no playable H.264 video');
  }
  return { videoCodec: probed.videoCodec, duration: probed.duration };
}
