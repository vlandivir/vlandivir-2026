import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { MediaStorageService } from './media-storage.service';

const recordKey = 'edits/music.json';
const maxBytes = 15 * 1024 * 1024;

export type MusicTrack = {
  id: string;
  title: string;
  key: string;
  bytes: number;
};
type MusicState = { etag: string; tracks: MusicTrack[] };

function status(error: unknown) {
  return (error as { $metadata?: { httpStatusCode?: number } }).$metadata
    ?.httpStatusCode;
}

export function musicTitle(value: unknown, filename = '') {
  const supplied = typeof value === 'string' ? value.trim() : '';
  const fallback = filename
    .replace(/\.mp3$/i, '')
    .replace(/[-_]+/g, ' ')
    .trim();
  const title = (supplied || fallback)
    .slice(0, 80);
  return title || undefined;
}

@Injectable()
export class MediaMusicService {
  private state?: Promise<MusicState>;

  constructor(private readonly storage: MediaStorageService) {}

  async tracks() {
    return (await this.current()).tracks;
  }

  async find(id: string) {
    return (await this.current()).tracks.find((track) => track.id === id);
  }

  async add(file: { bytes: Buffer; filename?: string }, titleValue: unknown) {
    if (file.bytes.length === 0 || file.bytes.length > maxBytes) {
      throw new Error('MP3 must be under 15 MiB');
    }
    if (
      file.bytes.subarray(0, 3).toString() !== 'ID3' &&
      file.bytes[0] !== 0xff
    ) {
      throw new Error('Expected an MP3 file');
    }
    const title = musicTitle(titleValue, file.filename);
    if (!title) throw new Error('Expected a track title');
    const track: MusicTrack = {
      id: randomUUID(),
      title,
      key: '',
      bytes: file.bytes.length,
    };
    track.key = `music/${track.id}.mp3`;
    await this.storage.put(track.key, file.bytes, {
      contentType: 'audio/mpeg',
    });
    const state = await this.current();
    await this.write({ ...state, tracks: [...state.tracks, track] });
    return track;
  }

  private current() {
    this.state ??= this.read().catch((error: unknown) => {
      this.state = undefined;
      throw error instanceof ServiceUnavailableException
        ? error
        : new ServiceUnavailableException('Music is unavailable');
    });
    return this.state;
  }

  private async read(): Promise<MusicState> {
    try {
      const object = await this.storage.open(recordKey);
      const chunks: Buffer[] = [];
      for await (const chunk of object.body) chunks.push(chunk);
      const value = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        version?: unknown;
        tracks?: unknown;
      };
      if (value.version !== 1 || !Array.isArray(value.tracks)) {
        throw new Error('Invalid music record');
      }
      return {
        etag: object.etag ?? '',
        tracks: value.tracks.filter(
          (track): track is MusicTrack =>
            !!track &&
            typeof track === 'object' &&
            typeof (track as MusicTrack).id === 'string' &&
            typeof (track as MusicTrack).key === 'string' &&
            (track as MusicTrack).key.startsWith('music/'),
        ),
      };
    } catch (error) {
      if (status(error) === 404) return { etag: '', tracks: [] };
      throw error;
    }
  }

  private async write(state: MusicState) {
    const body = Buffer.from(
      `${JSON.stringify({ version: 1, tracks: state.tracks })}\n`,
    );
    const etag = await this.storage.put(recordKey, body, {
      contentType: 'application/json',
      ifMatch: state.etag || undefined,
      ifNoneMatch: state.etag ? undefined : '*',
    });
    this.state = Promise.resolve({ ...state, etag });
  }
}
