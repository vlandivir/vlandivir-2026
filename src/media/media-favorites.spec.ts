import { nextPhotoName, favoriteFolderName } from './media-favorites';

describe('favorite photo names', () => {
  it('continues the numeric sequence and rejects unsafe folder names', () => {
    expect(
      nextPhotoName(
        ['photo.2015.03.06.001.jpg', 'photo.2015.03.06.009.png'],
        '2015-03-06',
        '.jpg',
      ),
    ).toBe('photo.2015.03.06.010.jpg');
    expect(favoriteFolderName('vanya')).toBe('vanya');
    expect(favoriteFolderName('../vanya')).toBeUndefined();
  });
});
