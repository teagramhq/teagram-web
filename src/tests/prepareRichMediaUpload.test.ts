const apiManagerProxyMocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  invokeVoid: vi.fn()
}));

vi.mock('@environment/webpSupport', () => ({default: false}));
vi.mock('@environment/videoSupport', () => ({IS_MOV_SUPPORTED: false}));
vi.mock('@lib/apiManagerProxy', () => ({default: apiManagerProxyMocks}));
// it reads the picture's blob back over the network, which jsdom has none of
vi.mock('@helpers/getGifDuration', () => ({default: () => Promise.resolve(1)}));

import prepareRichMediaUpload from '@components/chat/inputEditor/prepareRichMediaUpload';

let createObjectURL: ReturnType<typeof vi.spyOn>;
let revokeObjectURL: ReturnType<typeof vi.spyOn>;

function mockAudioMetadata(duration: number, eventName: 'error' | 'loadedmetadata') {
  const createElement = document.createElement.bind(document);
  return vi.spyOn(document, 'createElement').mockImplementation((
    tagName: string,
    options?: ElementCreationOptions
  ) => {
    const element = createElement(tagName, options);
    if(tagName.toLowerCase() !== 'audio') return element;
    Object.defineProperty(element, 'duration', {configurable: true, value: duration});
    vi.spyOn(element as HTMLAudioElement, 'load').mockImplementation(() => {});
    queueMicrotask(() => element.dispatchEvent(new Event(eventName)));
    return element;
  });
}

describe('rich-message media preparation', () => {
  beforeEach(() => {
    createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:rich-audio');
    revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  });

  afterEach(() => vi.restoreAllMocks());

  test('prepares a supported audio file even when only metadata is needed', async() => {
    mockAudioMetadata(42.9, 'loadedmetadata');
    const file = new File(['audio'], 'track.mp3', {type: 'audio/mpeg'});

    await expect(prepareRichMediaUpload(file)).resolves.toMatchObject({
      file,
      duration: 42
    });
    expect(createObjectURL).toHaveBeenCalledWith(file);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:rich-audio');

    const vendorFile = new File(['audio'], 'track.opus', {
      type: 'application/x-custom-audio'
    });
    const preparedVendorFile = await prepareRichMediaUpload(vendorFile);
    expect(preparedVendorFile.file).not.toBe(vendorFile);
    expect((preparedVendorFile.file as File).type).toBe('audio/ogg');
    expect((preparedVendorFile.file as File).name).toBe(vendorFile.name);
    expect(createObjectURL).toHaveBeenLastCalledWith(preparedVendorFile.file);
  });

  test('uploads an accepted audio file with zero duration when the browser cannot decode it', async() => {
    mockAudioMetadata(Number.NaN, 'error');
    const file = new File(['audio'], 'track.flac', {type: 'audio/flac'});

    await expect(prepareRichMediaUpload(file)).resolves.toMatchObject({
      file,
      duration: 0
    });
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:rich-audio');
  });

  test('rejects a generic document before creating a preview URL', async() => {
    const file = new File(['pdf'], 'notes.pdf', {type: 'application/pdf'});

    await expect(prepareRichMediaUpload(file)).rejects.toThrow(
      'RICH_MESSAGE_MEDIA_TYPE_UNSUPPORTED'
    );
    expect(createObjectURL).not.toHaveBeenCalled();
  });
});

describe('rich-message photo preparation', () => {
  let paints: string[];

  beforeEach(() => {
    paints = [];
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:photo');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    // jsdom loads no images, so it has no decode() either
    HTMLImageElement.prototype.decode = () => Promise.resolve();
    vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(800);
    vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(600);

    const context = {
      fillStyle: '',
      fillRect: (...rect: number[]) => paints.push(`fill ${context.fillStyle} ${rect.join(' ')}`),
      drawImage: () => paints.push('draw')
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as any);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback, type) => {
      callback(new Blob(['encoded'], {type}));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete (HTMLImageElement.prototype as Partial<HTMLImageElement>).decode;
  });

  test.each([
    ['photo.png', 'image/png'],
    ['photo.bmp', 'image/bmp']
  ])('sends a small %s as a JPEG flattened onto white', async(name, type) => {
    const prepared = await prepareRichMediaUpload(new File(['image'], name, {type}));

    expect((prepared.file as Blob).type).toBe('image/jpeg');
    expect(prepared).toMatchObject({width: 800, height: 600});
    expect(paints).toEqual(['fill #fff 0 0 800 600', 'draw']);
  });

  test('compresses a re-encoded photo that is still over 6 MB', async() => {
    const qualities: number[] = [];
    vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementation((callback, type, quality) => {
      qualities.push(quality);
      callback(new Blob([new Uint8Array(quality === 1 ? 7 * 1024 * 1024 : 1024)], {type}));
    });

    const prepared = await prepareRichMediaUpload(new File(['image'], 'photo.png', {type: 'image/png'}));

    expect(qualities).toEqual([1, .9]); // 1 is the encoder's default
    expect((prepared.file as Blob).size).toBe(1024);
  });

  test('sends a JPEG within the limits unchanged', async() => {
    const file = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], 'photo.jpg', {type: 'image/jpeg'});

    await expect(prepareRichMediaUpload(file)).resolves.toMatchObject({file});
    expect(paints).toEqual([]);
  });

  test('sends a JPEG named and typed as a PNG unchanged', async() => {
    const file = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], 'photo.png', {type: 'image/png'});

    await expect(prepareRichMediaUpload(file)).resolves.toMatchObject({file});
    expect(paints).toEqual([]);
  });

  test('encodes a PNG named and typed as a JPEG', async() => {
    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'photo.jpg', {type: 'image/jpeg'});

    const prepared = await prepareRichMediaUpload(file);

    expect(prepared.file).not.toBe(file);
    expect(paints).toEqual(['fill #fff 0 0 800 600', 'draw']);
  });

  test('sends a GIF named and typed as a JPEG as an animation', async() => {
    const file = new File(['GIF89a'], 'photo.jpg', {type: 'image/jpeg'});

    const prepared = await prepareRichMediaUpload(file);

    expect(prepared).toMatchObject({isAnimated: true});
    expect((prepared.file as File).type).toBe('image/gif');
    expect((prepared.file as File).name).toBe('photo.jpg');
    expect(paints).toEqual([]);
  });

  test('keeps a PNG sent as a file as it is', async() => {
    const file = new File(['image'], 'photo.png', {type: 'image/png'});

    await expect(prepareRichMediaUpload(file, 'document')).resolves.toEqual({file});
  });
});
