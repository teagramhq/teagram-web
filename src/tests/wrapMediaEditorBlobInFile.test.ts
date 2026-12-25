import {wrapMediaEditorBlobInFile} from '@components/popups/newMediaDeferred';

const original = (name: string) => new File([''], name, {type: 'image/png'});
const edited = (type: string) => new Blob(['edited'], {type});

describe('the media editor result as a file', () => {
  it.each([
    ['shot.png', 'image/jpeg', 'shot.jpg'],
    ['shot', 'image/jpeg', 'shot.jpg'],
    ['shot..', 'image/webp', 'shot.webp'],
    ['shot.png', 'application/unknown', 'shot.png']
  ])('names %s edited into %s as %s', (name, type, expected) => {
    const file = wrapMediaEditorBlobInFile(original(name), edited(type), false);

    expect(file.name).toBe(expected);
    expect(file.type).toBe(type);
  });

  it('names a video as MP4', () => {
    expect(wrapMediaEditorBlobInFile(original('clip.mov'), edited('video/mp4'), true).name).toBe('clip.mp4');
  });

  it('gives one file for one edit', () => {
    const blob = edited('image/jpeg');

    expect(wrapMediaEditorBlobInFile(original('a.png'), blob, false))
    .toBe(wrapMediaEditorBlobInFile(original('a.png'), blob, false));
  });
});
