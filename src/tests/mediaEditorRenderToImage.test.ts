import renderToImage from '@components/mediaEditor/finalRender/renderToImage';
import {loadTexture} from '@components/mediaEditor/webgl/loadTexture';

// the video loader brings the whole app with it, which starts its workers on import and fetches their scripts
vi.mock('@components/mediaEditor/canvas/createVideoForDrawing', () => ({default: vi.fn()}));

async function render(isEditingForAvatar: boolean) {
  const paints: string[] = [];
  const ctx = {
    fillStyle: '',
    fillRect: (...rect: number[]) => paints.push(`fill ${ctx.fillStyle} ${rect.join(' ')}`),
    drawImage: () => paints.push('draw')
  };

  await renderToImage({
    context: {editorState: {}, isEditingForAvatar} as any,
    scaledLayers: [],
    ctx: ctx as any,
    imageCanvas: {} as HTMLCanvasElement,
    brushCanvas: {} as HTMLCanvasElement,
    resultCanvas: {width: 800, height: 600, toBlob: (callback: BlobCallback) => callback(new Blob())} as any
  });

  return paints;
}

describe('media editor still image', () => {
  test('flattens transparent areas of a photo onto white', async() => {
    await expect(render(false)).resolves.toEqual(['fill #fff 0 0 800 600', 'draw', 'draw']);
  });

  test('leaves profile and group photos as they are', async() => {
    await expect(render(true)).resolves.toEqual(['draw', 'draw']);
  });
});

describe('media editor image texture', () => {
  afterEach(() => {
    delete (HTMLImageElement.prototype as Partial<HTMLImageElement>).decode;
  });

  test.each([
    [true, ['UNPACK_PREMULTIPLY_ALPHA_WEBGL true', 'upload']],
    [false, ['upload']]
  ])('premultiplies the alpha before the upload only when asked: %s', async(premultiplyAlpha, expected) => {
    // jsdom loads no images, so it has no decode() either
    HTMLImageElement.prototype.decode = () => Promise.resolve();
    const calls: string[] = [];
    const gl = {
      UNPACK_PREMULTIPLY_ALPHA_WEBGL: 'UNPACK_PREMULTIPLY_ALPHA_WEBGL',
      isContextLost: () => false,
      createTexture: () => ({}),
      bindTexture: () => {},
      pixelStorei: (name: string, value: boolean) => calls.push(`${name} ${value}`),
      texImage2D: () => calls.push('upload'),
      texParameteri: () => {}
    };

    await loadTexture({gl: gl as any, mediaSrc: 'blob:test', mediaType: 'image', videoTime: 0, premultiplyAlpha});

    expect(calls).toEqual(expected);
  });
});
