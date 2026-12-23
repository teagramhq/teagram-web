import {expect, type Page} from '@playwright/test';
import {test} from './workerContext';

// The server takes a photo as JPEG only. What the send popup hands to the app is checked here, in a
// real browser: jsdom neither decodes nor encodes images.

type Picture = {name: string, type: string};

async function openSandbox(page: Page) {
  await page.goto('/?popups=1');
  await page.waitForFunction(() => !!window.popupSandbox, null, {timeout: 30_000});
  await page.evaluate(() => window.popupSandbox.ready());
}

async function openSendPopup(page: Page, pictures: Picture[]) {
  await openSandbox(page);

  await page.evaluate(async(pictures) => {
    const popupPath = '/src/components/popups/newMedia.tsx';
    const fixturesPath = '/src/components/popupSandbox/fixtures.ts';
    const {default: showNewMediaPopup} = await import(/* @vite-ignore */ popupPath);
    const {chatStub} = await import(/* @vite-ignore */ fixturesPath);
    chatStub.input.verifyEphemeralCommand = () => true;
    chatStub.input.showSlowModeTooltipIfNeeded = () => Promise.resolve(false);

    // 800x600: the left half transparent, the right half red
    const canvas = document.createElement('canvas');
    canvas.width = 800;
    canvas.height = 600;
    const context = canvas.getContext('2d');
    context.fillStyle = '#f00';
    context.fillRect(400, 0, 400, 600);

    const files = await Promise.all(pictures.map(async({name, type}) => {
      const blob = await new Promise<Blob>((resolve) => canvas.toBlob(resolve, type));
      return new File([blob], name, {type: blob.type});
    }));
    (window as any).pickedFiles = files;
    showNewMediaPopup(chatStub, files, 'media');
  }, pictures);

  const popup = page.locator('.popup-new-media.active');
  await expect(popup.locator('.popup-item-media img')).toHaveCount(pictures.length, {timeout: 30_000});
  return popup;
}

/** The files the popup sent, as the other side would see them. */
async function sentPictures(page: Page) {
  await page.waitForFunction(() => window.popupSandbox.calls().some(({method}) => method === 'sendGrouped'));
  return page.evaluate(async() => {
    const {args} = window.popupSandbox.calls().find(({method}) => method === 'sendGrouped');
    const picked: File[] = (window as any).pickedFiles;
    return Promise.all((args[0] as any).sendFileDetails.map(async({file}: {file: Blob}, idx: number) => {
      const bitmap = await createImageBitmap(file);
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext('2d');
      context.drawImage(bitmap, 0, 0);
      return {
        type: file.type,
        width: bitmap.width,
        height: bitmap.height,
        left: Array.from(context.getImageData(100, 300, 1, 1).data.slice(0, 3)),
        unchanged: file === picked[idx]
      };
    }));
  });
}

test('PNGs and WebPs sent as photos leave as JPEG on white, a JPEG as it was', async({page}) => {
  const popup = await openSendPopup(page, [
    {name: 'screenshot.png', type: 'image/png'},
    {name: 'picture.webp', type: 'image/webp'},
    {name: 'photo.jpg', type: 'image/jpeg'}
  ]);

  await popup.locator('.btn-primary').first().click();

  const jpeg = {type: 'image/jpeg', width: 800, height: 600};
  const [png, webp, photo] = await sentPictures(page);
  expect(png).toEqual({...jpeg, left: [255, 255, 255], unchanged: false});
  expect(webp).toEqual({...jpeg, left: [255, 255, 255], unchanged: false});
  expect(photo).toMatchObject({...jpeg, unchanged: true});
});

// An edited photo, and every photo of a poll, leaves through the media editor's WebGL canvas
test('the media editor puts half-transparent colours of a PNG on white', async({page}) => {
  await openSandbox(page);

  const pixels = await page.evaluate(async() => {
    const webglPath = '/src/components/mediaEditor/webgl';
    const renderPath = '/src/components/mediaEditor/finalRender/renderToImage.ts';
    const adjustmentsPath = '/src/components/mediaEditor/adjustments.ts';
    const {initWebGL} = await import(/* @vite-ignore */ `${webglPath}/initWebGL.ts`);
    const {draw} = await import(/* @vite-ignore */ `${webglPath}/draw.ts`);
    const {default: renderToImage} = await import(/* @vite-ignore */ renderPath);
    const {adjustmentsConfig} = await import(/* @vite-ignore */ adjustmentsPath);

    const makeCanvas = () => Object.assign(document.createElement('canvas'), {width: 30, height: 10});

    // three 10px squares: transparent, half-transparent grey, opaque grey
    const source = makeCanvas();
    const sourceContext = source.getContext('2d');
    sourceContext.fillStyle = 'rgba(128, 128, 128, 0.5)';
    sourceContext.fillRect(10, 0, 10, 10);
    sourceContext.fillStyle = 'rgb(128, 128, 128)';
    sourceContext.fillRect(20, 0, 10, 10);

    const imageCanvas = makeCanvas();
    const gl = imageCanvas.getContext('webgl', {preserveDrawingBuffer: true});
    const payload = await initWebGL({gl, mediaSrc: source.toDataURL(), mediaType: 'image', videoTime: 0, premultiplyAlpha: true});
    draw(gl, payload, {
      rotation: 0,
      scale: 1,
      translation: [0, 0],
      flip: [1, 1],
      imageSize: [30, 10],
      ...Object.fromEntries(adjustmentsConfig.map(({key}: {key: string}) => [key, 0]))
    });

    const resultCanvas = makeCanvas();
    const ctx = resultCanvas.getContext('2d', {willReadFrequently: true});
    await renderToImage({
      context: {editorState: {}, isEditingForAvatar: false},
      scaledLayers: [],
      ctx,
      imageCanvas,
      brushCanvas: makeCanvas(),
      resultCanvas
    });

    return [5, 15, 25].map((x) => ctx.getImageData(x, 5, 1, 1).data[0]);
  });

  expect(pixels[0]).toBe(255);
  expect(Math.abs(pixels[1] - 191)).toBeLessThanOrEqual(2);
  expect(pixels[2]).toBe(128);
});
