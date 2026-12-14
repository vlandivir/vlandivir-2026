import {
  assertMp3Frames,
  audioUploadMetadata,
  GTD_MAX_AUDIO_BYTES,
  mp3AudioOffset,
} from './gtd-audio';

// Two 128kbps MPEG1 Layer III frames at 44.1kHz.
const frames = () => {
  const data = Buffer.alloc(834);
  Buffer.from([0xff, 0xfb, 0x90, 0]).copy(data);
  Buffer.from([0xff, 0xfb, 0x90, 0]).copy(data, 417);
  return data;
};

describe('GTD MP3 validation', () => {
  it('accepts the exact 100 MiB boundary and canonicalizes MIME aliases', () => {
    expect(
      audioUploadMetadata({
        name: 'Собеседование.MP3',
        mimeType: 'Audio/MP3',
        size: GTD_MAX_AUDIO_BYTES,
      }),
    ).toEqual({
      originalName: 'Собеседование.MP3',
      mimeType: 'audio/mpeg',
      size: GTD_MAX_AUDIO_BYTES,
    });
  });
  it.each([0, -1, 1.5, NaN, Infinity, GTD_MAX_AUDIO_BYTES + 1, '12', null])(
    'rejects invalid size %s',
    (size) => {
      expect(() =>
        audioUploadMetadata({ name: 'a.mp3', mimeType: 'audio/mpeg', size }),
      ).toThrow();
    },
  );
  it.each([
    '../a.mp3',
    'a\\b.mp3',
    'a\n.mp3',
    'a.wav',
    '',
    'a'.repeat(252) + '.mp3',
  ])('rejects invalid filename %s', (name) => {
    expect(() =>
      audioUploadMetadata({ name, mimeType: 'audio/mpeg', size: 1 }),
    ).toThrow();
  });
  it('does not accept arbitrary octet-stream or other audio types', () => {
    for (const mimeType of [
      'audio/wav',
      'application/octet-stream',
      '',
      undefined,
    ]) {
      expect(() =>
        audioUploadMetadata({ name: 'a.mp3', mimeType, size: 1 }),
      ).toThrow();
    }
  });
  it('finds two complete audio frames after optional padding', () => {
    expect(() =>
      assertMp3Frames(Buffer.concat([Buffer.alloc(30), frames()])),
    ).not.toThrow();
  });
  it('rejects renamed documents, a lone frame and truncated frames', () => {
    for (const data of [
      Buffer.from('%PDF-1.0'),
      frames().subarray(0, 417),
      frames().subarray(0, 833),
    ]) {
      expect(() => assertMp3Frames(data)).toThrow();
    }
  });
  it('skips ID3v2 cover art without reading the entire tag', () => {
    const header = Buffer.from([73, 68, 51, 4, 0, 0, 0, 1, 0, 0]);
    expect(mp3AudioOffset(header, 100000)).toBe(16394);
    header[5] = 0x10;
    expect(mp3AudioOffset(header, 100000)).toBe(16404);
  });
  it('rejects truncated, malformed and tag-only MP3 files', () => {
    for (const data of [
      Buffer.from('ID3'),
      Buffer.from([73, 68, 51, 4, 0, 0, 255, 0, 0, 0]),
      Buffer.from([73, 68, 51, 4, 0, 0, 0, 0, 0, 0]),
    ]) {
      expect(() => mp3AudioOffset(data, data.length)).toThrow();
    }
  });
});
