import reencodePhoto from '@helpers/canvas/reencodePhoto';

/** Re-encodes a PNG shown from `blob:picked`, and reports what was let go of along the way. */
function run(render: () => Promise<void>) {
  const events: string[] = [];
  const image = {naturalWidth: 800, naturalHeight: 600, src: 'blob:picked'} as HTMLImageElement;
  const objectURLs = {
    create: () => 'blob:encoded',
    release: (url: string) => events.push('release ' + url)
  } as any;

  const result = reencodePhoto(
    image,
    'image/png',
    10,
    true,
    objectURLs,
    (async() => ({blob: new Blob(['jpeg'])})) as any,
    async(_image, url) => {
      await render();
      image.src = url as string;
      events.push('render ' + url);
    }
  );
  return {result, events};
}

describe('reencodePhoto', () => {
  it('lets the picture go once the image shows the encoded one', async() => {
    const {result, events} = run(async() => {});

    await expect(result).resolves.toMatchObject({url: 'blob:encoded'});
    expect(events).toEqual(['render blob:encoded', 'release blob:picked']);
  });

  // a caller that goes on with the picture it had must still be able to show it
  it('keeps the picture when the encoded one cannot be rendered', async() => {
    const {result, events} = run(() => Promise.reject(new Error('cannot render')));

    await expect(result).rejects.toThrow('cannot render');
    expect(events).toEqual([]);
  });
});
