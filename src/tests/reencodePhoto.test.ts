import reencodePhoto from '@helpers/canvas/reencodePhoto';
import {PHOTO_UPLOAD_MAX_BYTES} from '@helpers/canvas/photoUploadLimits';
import {renderImageFromUrlPromise} from '@helpers/dom/renderImageFromUrl';

// The renderer settles whether or not the browser could decode the picture, so these run the real
// one. jsdom loads no images: `decode` and the size are stood in for here.

const PICKED = 'blob:picked';
const ENCODED = 'blob:encoded';

const JPEG_HEAD = [0xff, 0xd8, 0xff, 0xe0];
const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47];

/** Re-encodes a PNG shown from `PICKED`, and reports what was let go of. */
async function run(
  decodes: (url: string) => boolean,
  sizeAt: (quality?: number) => number = () => 4,
  {mimeType = 'image/png' as MTMimeType, head = PNG_HEAD} = {}
) {
  Object.defineProperty(HTMLImageElement.prototype, 'decode', {configurable: true, value: function(this: HTMLImageElement) {
    return decodes(this.src) ? Promise.resolve() : Promise.reject(new Error('broken image'));
  }});
  vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockImplementation(function(this: HTMLImageElement) {
    return decodes(this.src) ? 800 : 0;
  });
  vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(600);

  const image = new Image();
  image.src = PICKED;
  const released: string[] = [];
  const objectURLs = {create: () => ENCODED, release: (url: string) => released.push(url)} as any;

  const result = reencodePhoto(
    image,
    mimeType,
    new Blob([new Uint8Array(head)]),
    true,
    objectURLs,
    (async({quality}: {quality?: number}) => ({blob: {size: sizeAt(quality)}})) as any,
    renderImageFromUrlPromise
  );
  await result.catch(() => {});
  return {result, image, released};
}

describe('reencodePhoto', () => {
  beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => {}));

  afterEach(() => {
    vi.restoreAllMocks();
    delete (HTMLImageElement.prototype as Partial<HTMLImageElement>).decode;
  });

  // a name or a type says nothing of the bytes, and the server reads the bytes
  it('encodes a photo declared a JPEG that does not start as one', async() => {
    const {result} = await run(() => true, undefined, {mimeType: 'image/jpeg'});

    await expect(result).resolves.toMatchObject({url: ENCODED});
  });

  it('leaves a JPEG that starts as one as it is', async() => {
    const {result, image} = await run(() => true, undefined, {mimeType: 'image/jpeg', head: JPEG_HEAD});

    await expect(result).resolves.toBeUndefined();
    expect(image.src).toBe(PICKED);
  });

  it.each(['image/png', 'image/webp'] as const)('leaves a JPEG declared %s as it is', async(mimeType) => {
    const {result, image} = await run(() => true, undefined, {mimeType, head: JPEG_HEAD});

    await expect(result).resolves.toBeUndefined();
    expect(image.src).toBe(PICKED);
  });

  it('lets the picture go once the image shows the encoded one', async() => {
    const {result, image, released} = await run(() => true);

    await expect(result).resolves.toMatchObject({url: ENCODED});
    expect(image.src).toBe(ENCODED);
    expect(released).toEqual([PICKED]);
  });

  // a caller that goes on with the picture it had must still be able to show it
  it('fails, and keeps the picture, when the encoded one does not decode', async() => {
    const {result, image, released} = await run((url) => url !== ENCODED);

    await expect(result).rejects.toThrow('did not decode');
    expect(image.src).toBe(PICKED);
    expect(image.naturalWidth).toBe(800);
    expect(released).toEqual([ENCODED]);
  });

  it('lowers the quality again while the encoded photo is over the server limit', async() => {
    const {result} = await run(() => true, (quality) => quality === .8 ? PHOTO_UPLOAD_MAX_BYTES : PHOTO_UPLOAD_MAX_BYTES + 1);

    await expect(result).resolves.toMatchObject({blob: {size: PHOTO_UPLOAD_MAX_BYTES}});
  });

  it('fails, and keeps the picture, when no quality fits the server limit', async() => {
    const {result, image, released} = await run(() => true, () => PHOTO_UPLOAD_MAX_BYTES + 1);

    await expect(result).rejects.toThrow('over the upload limit');
    expect(image.src).toBe(PICKED);
    expect(released).toEqual([]);
  });
});
