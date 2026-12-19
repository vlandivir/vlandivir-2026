import { musicTitle } from './media-music.service';

describe('private music titles', () => {
  it('uses a short title and does not invent one from an empty name', () => {
    expect(musicTitle('  Летний день  ')).toBe('Летний день');
    expect(musicTitle('', 'my-song.mp3')).toBe('my song');
    expect(musicTitle('   ', '')).toBeUndefined();
  });
});
