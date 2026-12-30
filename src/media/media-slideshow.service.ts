import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as sharp from 'sharp';
import { mediaKind } from './media-calendar';
import type { MediaEntry } from './media-catalog.service';
import { MediaMusicService, MusicTrack } from './media-music.service';
import { MediaRotationService } from './media-rotation.service';
import {
  SlideshowFormat,
  buildSilentSlideshow,
  muxSlideshowMusic,
  parseSlideshowFormat,
} from './media-slideshow';
import { MediaObjectsService } from './media-objects.service';
import { MediaStorageService } from './media-storage.service';
import { isYandexEntry } from './media-yandex';
import { MediaYandexDiskService } from './media-yandex-disk.service';

const maxPhotos = 20;

export type SlideshowJob = {
  id: string;
  status: 'running' | 'ready' | 'failed';
  format: SlideshowFormat;
  photoCount: number;
  durationSec?: number;
  key?: string;
  error?: string;
};

@Injectable()
export class MediaSlideshowService {
  private readonly jobs = new Map<string, SlideshowJob>();
  private running = false;

  constructor(
    private readonly storage: MediaStorageService,
    private readonly objects: MediaObjectsService,
    private readonly yandex: MediaYandexDiskService,
    private readonly rotations: MediaRotationService,
    private readonly music: MediaMusicService,
  ) {}

  get(id: string) {
    return this.jobs.get(id);
  }

  async start(entries: MediaEntry[], formatValue: unknown, musicId?: string) {
    const format = parseSlideshowFormat(formatValue);
    const photos = entries
      .filter((entry) => mediaKind(entry) === 'photo')
      .slice(0, maxPhotos);
    if (!photos.length) throw new Error('Select at least one photo');
    if (this.running) throw new Error('Another slideshow is already running');
    const track = musicId ? await this.music.find(musicId) : undefined;
    if (musicId && !track) throw new Error('Track not found');
    const job: SlideshowJob = {
      id: randomUUID(),
      status: 'running',
      format,
      photoCount: photos.length,
    };
    this.jobs.set(job.id, job);
    this.running = true;
    void this.run(job, photos, track);
    return job;
  }

  private async run(
    job: SlideshowJob,
    photos: MediaEntry[],
    track?: MusicTrack,
  ) {
    const directory = await mkdtemp(join(tmpdir(), 'media-show-'));
    try {
      const rotations = await this.rotations.snapshot();
      const images: string[] = [];
      for (const [index, entry] of photos.entries()) {
        const bytes = await this.readPhoto(entry);
        const degrees = rotations.get(entry.sha256) ?? 0;
        const oriented = sharp(bytes, {
          limitInputPixels: 60_000_000,
          pages: 1,
        }).autoOrient();
        const file = join(directory, `${index}.jpg`);
        await (degrees ? oriented.rotate(degrees) : oriented)
          .jpeg({ quality: 85 })
          .toFile(file);
        images.push(file);
      }
      const silent = join(directory, 'silent.mp4');
      const output = join(directory, 'slideshow.mp4');
      const result = await buildSilentSlideshow(images, job.format, silent);
      if (track) {
        const source = await this.storage.open(track.key);
        const chunks: Buffer[] = [];
        for await (const chunk of source.body) chunks.push(chunk);
        const musicFile = join(directory, 'music.mp3');
        await writeFile(musicFile, Buffer.concat(chunks));
        await muxSlideshowMusic(silent, musicFile, output);
      } else {
        await copyFile(silent, output);
      }
      const key = `slideshows/${job.id}.mp4`;
      await this.storage.put(key, await readFile(output), {
        contentType: 'video/mp4',
      });
      job.status = 'ready';
      job.durationSec = result.durationSec;
      job.key = key;
    } catch (error) {
      job.status = 'failed';
      job.error = error instanceof Error ? error.message : 'Slideshow failed';
    } finally {
      this.running = false;
      await rm(directory, { recursive: true, force: true });
    }
  }

  private async readPhoto(entry: MediaEntry) {
    if (
      isYandexEntry(entry) &&
      !['image/jpeg', 'image/png', 'image/webp'].includes(entry.contentType)
    ) {
      return this.yandex.preview(entry.key, 'XXXL');
    }
    return this.objects.read(entry);
  }
}
