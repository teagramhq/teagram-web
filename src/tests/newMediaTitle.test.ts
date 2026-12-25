import {mediaTitle} from '@components/popups/newMediaDeferred';

const file = (type: string) => new File([''], 'file', {type});

/** The key and count the title is made of. */
function title(types: string[], {type = 'media' as 'media' | 'document', gif = false, editing = false} = {}) {
  return mediaTitle({
    gif,
    type,
    files: types.map(file),
    editing,
    getMimeType: (file) => file.type,
    i18n: ((key: string, args?: number[]) => [key, ...(args || [])]) as any
  });
}

describe('send popup title', () => {
  it.each([
    [['image/png', 'image/jpeg'], ['PreviewSender.SendPhoto', 2]],
    [['image/gif', 'video/mp4'], ['PreviewSender.SendVideo', 2]],
    [['application/pdf'], ['PreviewSender.SendFile', 1]],
    [['image/png', 'video/mp4'], ['PreviewSender.SendFile', 2]]
  ])('names %j', (types, expected) => {
    expect(title(types)).toEqual(expected);
  });

  it('counts photos sent as files as files', () => {
    expect(title(['image/png', 'image/png'], {type: 'document'})).toEqual(['PreviewSender.SendFile', 2]);
  });

  it('names a saved GIF', () => {
    expect(title([], {gif: true})).toEqual(['PreviewSender.SendGif', 1]);
  });

  it('names what is replaced, without a count', () => {
    expect(title(['image/png'], {editing: true})).toEqual(['ReplacePhoto']);
  });
});
