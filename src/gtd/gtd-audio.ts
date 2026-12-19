import { BadRequestException } from '@nestjs/common';

export const GTD_MAX_AUDIO_BYTES = 100 * 1024 * 1024;
export const GTD_AUDIO_MIME = 'audio/mpeg';
export const GTD_UPLOAD_TTL_SECONDS = 15 * 60;

export function audioUploadMetadata(input: {
  name?: unknown;
  mimeType?: unknown;
  size?: unknown;
}) {
  if (
    typeof input.name !== 'string' ||
    !input.name.trim() ||
    input.name.length > 255 ||
    // Filenames cannot contain ASCII controls or path separators.
    // eslint-disable-next-line no-control-regex
    /[\x00-\x1f\x7f/\\]/.test(input.name) ||
    !/\.mp3$/i.test(input.name.trim())
  )
    throw new BadRequestException(
      'name must be an MP3 filename (up to 255 characters)',
    );
  const mime =
    typeof input.mimeType === 'string'
      ? input.mimeType.trim().toLowerCase()
      : '';
  if (!['audio/mpeg', 'audio/mp3', 'audio/x-mp3'].includes(mime)) {
    throw new BadRequestException('Only MP3 audio is supported');
  }
  if (
    typeof input.size !== 'number' ||
    !Number.isSafeInteger(input.size) ||
    input.size <= 0 ||
    input.size > GTD_MAX_AUDIO_BYTES
  ) {
    throw new BadRequestException(
      'MP3 size must be between 1 byte and 100 MiB',
    );
  }
  return {
    originalName: input.name.trim(),
    mimeType: GTD_AUDIO_MIME,
    size: input.size,
  };
}

/** Skip an optional ID3v2 tag, including the ID3v2.4 footer. */
export function mp3AudioOffset(header: Buffer, size: number): number {
  if (header.subarray(0, 3).toString('ascii') !== 'ID3') return 0;
  if (
    header.length < 10 ||
    ![2, 3, 4].includes(header[3]) ||
    header[4] === 255 ||
    [...header.subarray(6, 10)].some((b) => b > 127)
  ) {
    throw new BadRequestException('Invalid MP3 ID3 header');
  }
  const tagSize =
    (header[6] << 21) | (header[7] << 14) | (header[8] << 7) | header[9];
  const offset = 10 + tagSize + (header[3] === 4 && header[5] & 0x10 ? 10 : 0);
  if (offset >= size)
    throw new BadRequestException('MP3 contains no audio frames');
  return offset;
}

function frameAt(data: Buffer, at: number) {
  if (
    at + 4 > data.length ||
    data[at] !== 255 ||
    (data[at + 1] & 0xe0) !== 0xe0
  )
    return null;
  const version = (data[at + 1] >> 3) & 3;
  const layer = (data[at + 1] >> 1) & 3;
  const bitrateIndex = data[at + 2] >> 4;
  const sampleIndex = (data[at + 2] >> 2) & 3;
  if (
    version === 1 ||
    layer !== 1 ||
    bitrateIndex === 0 ||
    bitrateIndex === 15 ||
    sampleIndex === 3
  )
    return null;
  const rates =
    version === 3
      ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
      : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
  const sampleRate =
    [44100, 48000, 32000][sampleIndex] /
    (version === 3 ? 1 : version === 2 ? 2 : 4);
  const length =
    Math.floor(
      ((version === 3 ? 144000 : 72000) * rates[bitrateIndex]) / sampleRate,
    ) +
    ((data[at + 2] >> 1) & 1);
  return { length, version, sampleRate };
}

/** Two complete consecutive MPEG Layer III frames, not just a renamed file or ID3 tag. */
export function assertMp3Frames(data: Buffer): void {
  for (let i = 0; i + 4 <= data.length; i++) {
    const first = frameAt(data, i);
    if (!first) continue;
    const next = frameAt(data, i + first.length);
    if (
      next &&
      next.version === first.version &&
      next.sampleRate === first.sampleRate &&
      i + first.length + next.length <= data.length
    )
      return;
  }
  throw new BadRequestException('File does not contain valid MP3 audio frames');
}
