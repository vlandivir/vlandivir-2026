import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import * as sharp from 'sharp';
import { dateFromFilename, folderFor, sortMedia } from './media-sort';

describe('media sort', () => {
  it('reads a date from common filenames and builds the archive folder', () => {
    expect(dateFromFilename('IMG_20190511_180150.jpg')?.toISOString()).toBe(
      '2019-05-11T00:00:00.000Z',
    );
    expect(dateFromFilename('2014.05.24-12.01.29.jpg')?.toISOString()).toBe(
      '2014-05-24T00:00:00.000Z',
    );
    expect(dateFromFilename('holiday.jpg')).toBeNull();
    expect(folderFor(new Date('2019-05-11T00:00:00.000Z'))).toBe('05.11/2019');
  });

  it('leaves files in place during a dry run and moves them only when applied', async () => {
    const root = await mkdtemp(join(tmpdir(), 'media-sort-'));
    try {
      await sharp({
        create: { width: 8, height: 8, channels: 3, background: '#336699' },
      })
        .jpeg()
        .withExif({ IFD2: { DateTimeOriginal: '2018:03:09 10:00:00' } })
        .toFile(join(root, 'camera.jpg'));
      await writeFile(join(root, 'clip.mp4'), 'video');
      await sharp({
        create: { width: 8, height: 8, channels: 3, background: '#993366' },
      })
        .jpeg()
        .toFile(join(root, 'IMG_20190511_180150.jpg'));

      const dry = await sortMedia({ sourceDir: root });
      expect(dry.find((item) => item.name === 'camera.jpg')).toMatchObject({
        source: 'exif',
        action: 'move',
        destination: join(root, '03.09/2018/camera.jpg'),
      });
      expect(dry.find((item) => item.name === 'clip.mp4')).toMatchObject({
        action: 'unsorted',
      });
      expect(await readFile(join(root, 'camera.jpg'))).toBeTruthy();

      await sortMedia({ sourceDir: root, apply: true, jpgOnly: true });
      expect(await readFile(join(root, '03.09/2018/camera.jpg'))).toBeTruthy();
      expect(
        await readFile(join(root, '05.11/2019/IMG_20190511_180150.jpg')),
      ).toBeTruthy();
      expect(await readFile(join(root, 'clip.mp4'), 'utf8')).toBe('video');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
