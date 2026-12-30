import {
  mediaSourceLabel,
  yandexCaptureDate,
  yandexEntryId,
  yandexMediaEntry,
} from './media-yandex';

describe('Yandex media helpers', () => {
  it('prefers the local date in the filename over UTC EXIF', () => {
    expect(
      yandexCaptureDate({
        name: '2026-07-09 19-26-03.HEIC',
        exif: { date_time: '2026-07-09T17:26:03+00:00' },
      }),
    ).toBe('2026-07-09');
  });

  it('falls back to EXIF in Europe/Belgrade when the name has no date', () => {
    expect(
      yandexCaptureDate({
        name: 'IMG_1234.HEIC',
        exif: { date_time: '2026-07-09T22:30:00+00:00' },
      }),
    ).toBe('2026-07-10');
  });

  it('builds a stable id from the Disk path and marks the source', () => {
    const path = 'disk:/МоиФото2026/2026-07-09 19-26-03.HEIC';
    const entry = yandexMediaEntry({
      name: '2026-07-09 19-26-03.HEIC',
      path,
      type: 'file',
      size: 12,
      mime_type: 'image/heic',
      media_type: 'image',
      sha256: 'a'.repeat(64),
    });
    expect(entry).toMatchObject({
      id: yandexEntryId(path),
      origin: 'yandex',
      sourcePath: 'МоиФото2026/2026-07-09 19-26-03.HEIC',
      captureDate: '2026-07-09',
      key: path,
    });
    expect(mediaSourceLabel(entry!)).toBe('Яндекс');
    expect(mediaSourceLabel({ origin: 'archive' })).toBe('Hetzner');
  });
});
