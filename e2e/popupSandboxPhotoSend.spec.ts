import {expect, type Locator, type Page} from '@playwright/test';
import {test} from './workerContext';

// The server takes a photo as JPEG only. What the send popup hands to the app is checked here, in a
// real browser: jsdom neither decodes nor encodes images.

// * `declared` is the type the file says it is, where that is not what its bytes are
type Picture = {name: string, type: string, declared?: string, broken?: boolean};

async function openSandbox(page: Page, server = '/') {
  await page.goto(server + '?popups=1');
  await page.waitForFunction(() => !!window.popupSandbox, null, {timeout: 90_000});
  await page.evaluate(() => window.popupSandbox.ready());
}

async function openSendPopup(page: Page, pictures: Picture[], {failEncoding = false, width = 800, height = 600, type = 'media', wait = true} = {}) {
  await openSandbox(page);

  await page.evaluate(async({pictures, failEncoding, width, height, type}) => {
    const popupPath = '/src/components/popups/newMedia.tsx';
    const fixturesPath = '/src/components/popupSandbox/fixtures.ts';
    const {default: showNewMediaPopup} = await window.e2eImport(popupPath);
    const {chatStub} = await window.e2eImport(fixturesPath);
    chatStub.input.verifyEphemeralCommand = () => true;
    chatStub.input.showSlowModeTooltipIfNeeded = () => Promise.resolve(false);

    // the left half transparent, the right half red
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    context.fillStyle = '#f00';
    context.fillRect(width / 2, 0, width / 2, height);

    const files = await Promise.all(pictures.map(async({name, type, declared, broken}) => {
      const blob = broken ?
        new Blob(['not a picture'], {type}) :
        await new Promise<Blob>((resolve) => canvas.toBlob(resolve, type));
      return new File([blob], name, {type: declared || blob.type});
    }));
    if(failEncoding) {
      const {toBlob} = HTMLCanvasElement.prototype;
      HTMLCanvasElement.prototype.toBlob = (callback) => callback(null);
      (window as any).restoreEncoding = () => HTMLCanvasElement.prototype.toBlob = toBlob;
    }

    (window as any).pickedFiles = files;
    (window as any).chatStub = chatStub;
    (window as any).sendPopup = showNewMediaPopup(chatStub, files, type);
  }, {pictures, failEncoding, width, height, type});

  const popup = page.locator('.popup-new-media.active');
  if(wait) await expect(popup.locator('.popup-item-media img')).toHaveCount(pictures.length, {timeout: 30_000});
  return popup;
}

const hasSent = (page: Page) => page.evaluate(() => window.popupSandbox.calls().some(({method}) => method === 'sendGrouped'));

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
  await expect(popup.locator('.popup-title')).toHaveText('Send 3 Photos');

  await popup.locator('.btn-primary').first().click();

  const jpeg = {type: 'image/jpeg', width: 800, height: 600};
  const [png, webp, photo] = await sentPictures(page);
  expect(png).toEqual({...jpeg, left: [255, 255, 255], unchanged: false});
  expect(webp).toEqual({...jpeg, left: [255, 255, 255], unchanged: false});
  expect(photo).toMatchObject({...jpeg, unchanged: true});
});

const misnamedPng = {name: 'photo.jpg', type: 'image/png', declared: 'image/jpeg'};

test('a PNG named and typed as a JPEG leaves as a JPEG', async({page}) => {
  const popup = await openSendPopup(page, [misnamedPng]);
  await popup.locator('.btn-primary').first().click();

  await page.waitForFunction(() => window.popupSandbox.calls().some(({method}) => method === 'sendGrouped'));
  // the bytes, as the type said JPEG all along
  expect(await page.evaluate(async() => {
    const {args} = window.popupSandbox.calls().find(({method}) => method === 'sendGrouped');
    const {file} = (args[0] as any).sendFileDetails[0];
    return Array.from(new Uint8Array(await file.slice(0, 3).arrayBuffer()));
  })).toEqual([0xff, 0xd8, 0xff]);
});

test('a PNG named and typed as a JPEG that cannot be encoded is held back', async({page}) => {
  const popup = await openSendPopup(page, [misnamedPng], {failEncoding: true});
  const toast = page.locator('.toast.is-visible');
  await expect(toast).toHaveText('photo.jpg couldn\'t be prepared. Remove it or press Send to try again.');
  await popup.locator('.popup-title').click();

  await popup.locator('.btn-primary').first().click();

  await expect(toast).toHaveText('photo.jpg couldn\'t be prepared. Remove it or press Send to try again.');
  expect(await hasSent(page)).toBe(false);
});

/** Opens the popup over a JPEG, with each press of Send held at the slow mode check. */
async function openWithSendHeld(page: Page) {
  const popup = await openSendPopup(page, [{name: 'photo.jpg', type: 'image/jpeg'}]);
  await page.evaluate(() => {
    const {input} = (window as any).chatStub;
    const answers: Array<() => void> = (window as any).answers = [];
    input.showSlowModeTooltipIfNeeded = () => new Promise((resolve) => answers.push(() => resolve(false)));
    (window as any).settled = 0;
    input.resetSendingFlags = () => ++(window as any).settled;
  });
  return popup;
}

/** Lets `presses` of Send go on, and waits until all of them are done with. */
async function answerSends(page: Page, presses: number) {
  await page.evaluate(() => (window as any).answers.forEach((answer: () => void) => answer()));
  await page.waitForFunction((presses) => (window as any).settled === presses, presses);
}

test('a second press of Send waiting on the same check sends nothing more, and says nothing', async({page}) => {
  const popup = await openWithSendHeld(page);
  const send = popup.locator('.btn-primary').first();
  await send.click();
  await send.click();
  await page.waitForFunction(() => (window as any).answers.length === 2);

  await answerSends(page, 2);

  expect(await page.evaluate(() => window.popupSandbox.calls().filter(({method}) => method === 'sendGrouped').length)).toBe(1);
  // counted at once: waiting for none would outlast a toast that says something
  expect(await page.locator('.toast.is-visible').count()).toBe(0);
});

test('a popup closed while Send is checking sends nothing, and says nothing', async({page}) => {
  const popup = await openWithSendHeld(page);
  await popup.locator('.btn-primary').first().click();
  await page.waitForFunction(() => (window as any).answers.length === 1);
  await page.keyboard.press('Escape');
  await expect(popup).toHaveCount(0);

  await answerSends(page, 1);

  expect(await hasSent(page)).toBe(false);
  expect(await page.locator('.toast.is-visible').count()).toBe(0);
});

// two frames, 8 by 8 px
const ANIMATED_GIF = 'R0lGODlhCAAIAIAAAP8AAAAA/yH/C05FVFNDQVBFMi4wAwEAAAAh+QQAFAAAACwAAAAACAAIAAACMQRBEARBEARBEARBEARBEARBEARBEARBEARBEARBEARBEARBEARBEARBEARBEARBEAUAIfkEABQAAAAsAAAAAAgACAAAAjEMwzAMwzAMwzAMwzAMwzAMwzAMwzAMwzAMwzAMwzAMwzAMwzAMwzAMwzAMwzAMwzAFADs=';

// * a module can be stood in for only where it is served on its own: the bundling server of the popup
// * suites keeps another that does, and names it here
const moduleTest = test.extend<{modulesURL: string}>({modulesURL: [undefined, {option: true}]});

// * whether a video can be made of a GIF, and of one this small, differs between browsers
const standInForConverter = (page: Page, canConvert: boolean) => page.route(/helpers\/gifToVideo/, (route) => route.fulfill({
  contentType: 'text/javascript',
  body: `export const canConvertGifToVideoSync = () => ${canConvert};
export const canConvertGifToVideo = async() => ${canConvert};
export default async() => {
  const response = await fetch('/src/tests/fixtures/ephemeralBot/media/video.mp4');
  return {blob: new Blob([await response.arrayBuffer()], {type: 'video/mp4'}), width: 8, height: 8, duration: 1};
};`
}));

for(const [canConvert, type, shown, how] of [
  [true, 'video/mp4', 'video', 'made a video'],
  [false, 'image/gif', 'img', 'as itself where no video can be made']
] as const) {
  moduleTest(`a GIF named and typed as a JPEG goes out as an animation, ${how}`, async({page, modulesURL}) => {
    await standInForConverter(page, canConvert);
    await openSandbox(page, modulesURL);
    await page.evaluate(async(base64) => {
      const popupPath = '/src/components/popups/newMedia.tsx';
      const fixturesPath = '/src/components/popupSandbox/fixtures.ts';
      const {default: showNewMediaPopup} = await window.e2eImport(popupPath);
      const {chatStub} = await window.e2eImport(fixturesPath);
      chatStub.input.verifyEphemeralCommand = () => true;
      chatStub.input.showSlowModeTooltipIfNeeded = () => Promise.resolve(false);
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
      showNewMediaPopup(chatStub, [new File([bytes], 'photo.jpg', {type: 'image/jpeg'})], 'media');
    }, ANIMATED_GIF);

    const popup = page.locator('.popup-new-media.active');
    await expect(popup.locator('.popup-title')).toHaveText('Send Video'); // a GIF is titled as one
    // the converted video replaces the GIF's picture once it is made
    await expect(popup.locator(`.popup-item-media ${shown}`)).toHaveCount(1);
    const send = popup.locator('.btn-primary').first();
    await expect(send).toBeEnabled();
    // nothing was held back or failed: a toast would take the click
    expect(await page.locator('.toast.is-visible').count()).toBe(0);
    await send.click();

    await page.waitForFunction(() => window.popupSandbox.calls().some(({method}) => method === 'sendGrouped'));
    expect(await page.evaluate(() => {
      const {args} = window.popupSandbox.calls().find(({method}) => method === 'sendGrouped');
      const {file, isAnimated} = (args[0] as any).sendFileDetails[0];
      return {type: file.type as string, isAnimated: isAnimated as boolean};
    })).toEqual({type, isAnimated: true});
  });
}

// a price covers photos and videos alone, and a GIF no video can be made of is neither
test('a GIF named and typed as a JPEG that no price can cover clears the price of the photo', async({page}) => {
  await page.addInitScript(() => (window as any).ImageDecoder = undefined);
  await openSandbox(page);
  await page.evaluate(async() => {
    const popupPath = '/src/components/popups/newMedia.tsx';
    const fixturesPath = '/src/components/popupSandbox/fixtures.ts';
    const statePath = '/src/components/popupSandbox/bootstrapState.ts';
    const {default: showNewMediaPopup} = await window.e2eImport(popupPath);
    const {chatStub, CHANNEL_PEER_ID} = await window.e2eImport(fixturesPath);
    const {mockManagers} = await window.e2eImport(statePath);
    // a channel that may post paid media
    mockManagers.override({appProfileManager: {getChannelFull: () => ({_: 'channelFull', pFlags: {paid_media_allowed: true}})}});
    chatStub.peerId = CHANNEL_PEER_ID;
    chatStub.input.verifyEphemeralCommand = () => true;
    chatStub.input.showSlowModeTooltipIfNeeded = () => Promise.resolve(false);
    const canvas = Object.assign(document.createElement('canvas'), {width: 800, height: 600});
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob(resolve, 'image/jpeg'));
    (window as any).sendPopup = showNewMediaPopup(chatStub, [new File([blob], 'photo.jpg', {type: blob.type})], 'media');
  });

  const popup = page.locator('.popup-new-media.active');
  await expect(popup.locator('.popup-item-media img')).toHaveCount(1);
  await popup.locator('.popup-header .btn-menu-toggle').click();
  await page.locator('.btn-menu-item', {hasText: 'Make this content paid'}).click();
  const price = page.locator('.popup-make-paid.active');
  await price.locator('input').fill('10');
  await price.locator('.popup-footer-button', {hasText: 'Make This Media Paid'}).click();
  await expect(price).toHaveCount(0);
  await expect(popup.locator('.extended-media-buy')).toHaveCount(1);
  await expect(popup.locator('.media-spoiler-container')).toHaveCount(1);

  await page.evaluate((base64) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    (window as any).sendPopup.addFiles([new File([bytes], 'animation.jpg', {type: 'image/jpeg'})]);
  }, ANIMATED_GIF);

  await expect(popup.locator('.popup-item-media')).toHaveCount(2);
  await expect(popup.locator('.extended-media-buy')).toHaveCount(0);
  await expect(popup.locator('.media-spoiler-container')).toHaveCount(0);
  const send = popup.locator('.btn-primary').first();
  await expect(send).toBeEnabled();
  await send.click();

  await page.waitForFunction(() => window.popupSandbox.calls().some(({method}) => method === 'sendGrouped'));
  // nothing is left as if it were for sale
  expect(await page.evaluate(() => window.popupSandbox.calls()
  .filter(({method}) => method === 'sendGrouped')
  .flatMap(({args}) => (args[0] as any).sendFileDetails.map(({spoiler}: {spoiler: boolean}) => ({stars: (args[0] as any).stars, spoiler}))))).toEqual([
    {stars: undefined, spoiler: false},
    {stars: undefined, spoiler: false}
  ]);
});

test('a PNG that cannot be encoded is held back, and Send tries it again', async({page}) => {
  const popup = await openSendPopup(page, [{name: 'screenshot.png', type: 'image/png'}], {failEncoding: true});
  const send = popup.locator('.btn-primary').first();
  const picture = popup.locator('.popup-item-media img');

  // the next click anywhere only puts a toast away
  const toast = page.locator('.toast.is-visible');
  const dismissToast = async() => {
    await expect(toast).toHaveText('screenshot.png couldn\'t be prepared. Remove it or press Send to try again.');
    await popup.locator('.popup-title').click();
    await expect(toast).toHaveCount(0);
  };

  await dismissToast(); // the failure is told as soon as the item is made
  await picture.evaluate((element) => element.dataset.first = 'true');
  await send.click();
  // the popup made the item anew, which is the second try
  await expect(popup.locator('img[data-first]')).toHaveCount(0);
  await expect(picture).toHaveCount(1);
  expect(await hasSent(page)).toBe(false);
  await dismissToast();

  // it can also be taken out
  await popup.locator('.popup-item-media').hover();
  await expect(page.locator('.popup-item-media-action-menu')).toBeVisible();

  await page.evaluate(() => (window as any).restoreEncoding());
  await page.mouse.move(0, 0); // puts the item's actions away
  await send.click(); // the item is still the failed one: this re-encodes it
  await dismissToast();
  await expect(send).toBeEnabled();
  await send.click();

  const [png] = await sentPictures(page);
  expect(png).toMatchObject({type: 'image/jpeg', width: 800, height: 600, left: [255, 255, 255]});
});

test('a PNG pasted while Send is still checking is not sent as it was', async({page}) => {
  const popup = await openSendPopup(page, [{name: 'photo.jpg', type: 'image/jpeg'}]);
  const send = popup.locator('.btn-primary').first();

  await page.evaluate(() => {
    const {input} = (window as any).chatStub;
    input.showSlowModeTooltipIfNeeded = () => new Promise((resolve) => (window as any).answerSlowMode = () => resolve(false));
    input.resetSendingFlags = () => (window as any).sendSettled = true;
  });
  await send.click();
  await page.waitForFunction(() => !!(window as any).answerSlowMode);

  await page.evaluate(async() => {
    const canvas = Object.assign(document.createElement('canvas'), {width: 800, height: 600});
    canvas.getContext('2d').fillRect(400, 0, 400, 600);
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob(resolve, 'image/png'));
    const file = new File([blob], 'pasted.png', {type: blob.type});
    (window as any).pickedFiles.push(file);
    (window as any).sendPopup.addFiles([file]);
    (window as any).answerSlowMode();
  });
  await page.waitForFunction(() => !!(window as any).sendSettled);
  expect(await hasSent(page)).toBe(false);
  await expect(page.locator('.toast.is-visible')).toHaveText('Attachments changed, so nothing was sent. Send again.');
  await popup.locator('.popup-title').click(); // puts the toast away

  await page.evaluate(() => (window as any).chatStub.input.showSlowModeTooltipIfNeeded = () => Promise.resolve(false));
  await expect(popup.locator('.popup-item-media img')).toHaveCount(2);
  await send.click();

  const sent = await sentPictures(page);
  expect(sent.map(({type}) => type)).toEqual(['image/jpeg', 'image/jpeg']);
});

// the field it came from may ask first, and for as long as the user takes to answer
test('a PNG pasted while Send is still checking with the field it came from is not sent as it was', async({page}) => {
  const popup = await openSendPopup(page, [{name: 'photo.jpg', type: 'image/jpeg'}]);

  await page.evaluate(() => {
    const {input} = (window as any).chatStub;
    input.isSendingConfirmed = () => new Promise((resolve) => (window as any).confirmSending = () => resolve(true));
    input.resetSendingFlags = () => (window as any).sendSettled = true;
  });
  await popup.locator('.btn-primary').first().click();
  await page.waitForFunction(() => !!(window as any).confirmSending);
  await pastePng(page);
  await page.evaluate(() => (window as any).confirmSending());

  await page.waitForFunction(() => !!(window as any).sendSettled);
  expect(await hasSent(page)).toBe(false);
  await expect(page.locator('.toast.is-visible')).toHaveText('Attachments changed, so nothing was sent. Send again.');
});

test('a JPEG over the size limit that cannot be resized is held back', async({page}) => {
  const popup = await openSendPopup(page, [{name: 'wide.jpg', type: 'image/jpeg'}], {failEncoding: true, width: 3000, height: 200});

  const toast = page.locator('.toast.is-visible');
  await expect(toast).toHaveText('wide.jpg couldn\'t be prepared. Remove it or press Send to try again.');
  await popup.locator('.popup-title').click();
  await popup.locator('.btn-primary').first().click();
  await expect(toast).toBeVisible();
  expect(await hasSent(page)).toBe(false);
});

// within the limit there is nothing to encode, so a failing encoder changes nothing
test('a JPEG within the size limit goes as it is with no encoder', async({page}) => {
  const popup = await openSendPopup(page, [{name: 'photo.jpg', type: 'image/jpeg'}], {failEncoding: true});
  await popup.locator('.btn-primary').first().click();
  const [photo] = await sentPictures(page);
  expect(photo).toMatchObject({type: 'image/jpeg', width: 800, unchanged: true});
});

// nor does an encoder that never arrived, as nothing needs it
test('a JPEG within the size limit goes as it is when the encoder cannot be loaded', async({page}) => {
  let refused = 0;
  await page.route(/reencodePhoto/, (route) => (++refused, route.abort()));
  const popup = await openSendPopup(page, [{name: 'photo.jpg', type: 'image/jpeg'}]);
  await popup.locator('.btn-primary').first().click();
  const [photo] = await sentPictures(page);
  expect(photo).toMatchObject({type: 'image/jpeg', width: 800, unchanged: true});
  expect(refused).toBe(0); // it was never asked for
});

test('a JPEG within the size limit goes as it is when typed as a PNG and the encoder cannot be loaded', async({page}) => {
  await page.route(/reencodePhoto/, (route) => route.abort());
  const popup = await openSendPopup(page, [{name: 'photo.png', type: 'image/jpeg', declared: 'image/png'}]);
  await popup.locator('.btn-primary').first().click();
  const [photo] = await sentPictures(page);
  // the very file that was picked, so its bytes are too
  expect(photo).toMatchObject({width: 800, height: 600, unchanged: true});
});

test('a PNG named and typed as a JPEG is held back when the encoder cannot be loaded', async({page}) => {
  await page.route(/reencodePhoto/, (route) => route.abort());
  const popup = await openSendPopup(page, [misnamedPng]);
  const toast = page.locator('.toast.is-visible');
  await expect(toast).toHaveText('photo.jpg couldn\'t be prepared. Remove it or press Send to try again.');
  await popup.locator('.popup-title').click();

  await popup.locator('.btn-primary').first().click();

  await expect(toast).toHaveText('photo.jpg couldn\'t be prepared. Remove it or press Send to try again.');
  expect(await hasSent(page)).toBe(false);
});

test('a JPEG that cannot be decoded is held back', async({page}) => {
  const popup = await openSendPopup(page, [{name: 'broken.jpg', type: 'image/jpeg', broken: true}]);

  const toast = page.locator('.toast.is-visible');
  const told = 'broken.jpg couldn\'t be opened. Close this and attach your files again without it.';
  await expect(toast).toHaveText(told);
  await popup.locator('.popup-title').click();
  await popup.locator('.btn-primary').first().click();
  await expect(toast).toHaveText(told);
  expect(await hasSent(page)).toBe(false);
});

test('a PNG sent as a file goes out with its own bytes', async({page}) => {
  const popup = await openSendPopup(page, [{name: 'screenshot.png', type: 'image/png'}]);

  await popup.locator('.popup-header .btn-menu-toggle').click();
  await page.locator('.btn-menu-item', {hasText: 'Send as file'}).click();
  await expect(popup.locator('.popup-item-document')).toHaveCount(1);
  await popup.locator('.btn-primary').first().click();

  const [png] = await sentPictures(page);
  expect(png).toMatchObject({type: 'image/png', width: 800, height: 600, unchanged: true});
});

test('a photo hidden with a spoiler is sent with its blurred preview', async({page}) => {
  const popup = await openSendPopup(page, [{name: 'photo.jpg', type: 'image/jpeg'}]);

  await popup.locator('.popup-header .btn-menu-toggle').click();
  await page.locator('.btn-menu-item', {hasText: 'Hide with spoiler'}).click();
  await expect(popup.locator('.popup-item-media .media-spoiler-container')).toHaveCount(1);
  await popup.locator('.btn-primary').first().click();

  await page.waitForFunction(() => window.popupSandbox.calls().some(({method}) => method === 'sendGrouped'));
  const sent = await page.evaluate(() => {
    const {args} = window.popupSandbox.calls().find(({method}) => method === 'sendGrouped');
    const {spoiler, strippedBytes} = (args[0] as any).sendFileDetails[0];
    return {spoiler, preview: !!strippedBytes?.length};
  });
  expect(sent).toEqual({spoiler: true, preview: true});
});

// the preview is made off the main path, and a send must not get ahead of it
test('Send waits for the spoiler preview that is being made', async({page}) => {
  const popup = await openSendPopup(page, [{name: 'photo.jpg', type: 'image/jpeg'}]);
  const send = popup.locator('.btn-primary').first();

  await page.evaluate(() => {
    const create = window.createImageBitmap.bind(window);
    const held = new Promise<void>((resolve) => (window as any).finishPreview = resolve);
    window.createImageBitmap = (async(...args: Parameters<typeof create>) => {
      await held;
      return create(...args);
    }) as typeof create;
  });
  await popup.locator('.popup-header .btn-menu-toggle').click();
  await page.locator('.btn-menu-item', {hasText: 'Hide with spoiler'}).click();

  await expect(send).toBeDisabled();
  await popup.locator('.input-message-input').first().press('Enter');
  await page.waitForTimeout(500);
  expect(await hasSent(page)).toBe(false);

  await page.evaluate(() => (window as any).finishPreview());
  await expect(popup.locator('.popup-item-media .media-spoiler-container')).toHaveCount(1);
  await send.click();
  await page.waitForFunction(() => window.popupSandbox.calls().some(({method}) => method === 'sendGrouped'));
  const sent = await page.evaluate(() => window.popupSandbox.calls()
  .filter(({method}) => method === 'sendGrouped')
  .map(({args}) => !!(args[0] as any).sendFileDetails[0].spoiler));
  expect(sent).toEqual([true]);
});

/**
 * Waits for the message a failed preview raises, then puts it away: the next click anywhere only
 * does that, so one that arrives late would swallow the click meant for Send.
 */
async function dismissToast(page: Page, popup: Locator, text?: string) {
  const toast = page.locator('.toast.is-visible');
  await expect(toast).toHaveText(text || /couldn't be prepared/);
  await popup.locator('.popup-title').click();
  await expect(toast).toHaveCount(0);
}

/** Chooses a spoiler for a photo whose preview cannot be made. */
async function failSpoilerPreview(page: Page) {
  const popup = await openSendPopup(page, [{name: 'photo.jpg', type: 'image/jpeg'}]);
  await page.evaluate(() => {
    const create = window.createImageBitmap;
    window.createImageBitmap = (() => Promise.reject(new Error('no preview'))) as typeof create;
    (window as any).restorePreview = () => window.createImageBitmap = create;
  });
  await popup.locator('.popup-header .btn-menu-toggle').click();
  await page.locator('.btn-menu-item', {hasText: 'Hide with spoiler'}).click();

  await dismissToast(page, popup, 'photo.jpg couldn\'t be prepared. Remove it or press Send to try again.');
  // a menu reopened while it is still closing keeps the entries it had
  await expect(page.locator('.btn-menu-item', {hasText: 'Hide with spoiler'})).toHaveCount(0);
  return popup;
}

const sentSpoilers = async(page: Page) => {
  await page.waitForFunction(() => window.popupSandbox.calls().some(({method}) => method === 'sendGrouped'));
  return page.evaluate(() => window.popupSandbox.calls()
  .filter(({method}) => method === 'sendGrouped')
  .flatMap(({args}) => (args[0] as any).sendFileDetails.map(({spoiler}: {spoiler: boolean}) => spoiler)));
};

test('a failed spoiler preview keeps the photo unsent until Send makes it', async({page}) => {
  const popup = await failSpoilerPreview(page);
  const send = popup.locator('.btn-primary').first();

  await send.click(); // tries again, and fails again
  await dismissToast(page, popup);
  expect(await hasSent(page)).toBe(false);

  // the choice outlives the items being made anew
  await page.evaluate(async() => {
    const canvas = Object.assign(document.createElement('canvas'), {width: 800, height: 600});
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob(resolve, 'image/jpeg'));
    (window as any).sendPopup.addFiles([new File([blob], 'second.jpg', {type: blob.type})]);
  });
  await expect(popup.locator('.popup-item-media img')).toHaveCount(2);
  await dismissToast(page, popup); // made anew, the preview failed again
  await send.click();
  await dismissToast(page, popup);
  expect(await hasSent(page)).toBe(false);

  await page.evaluate(() => (window as any).restorePreview());
  await send.click(); // makes the preview
  await expect(popup.locator('.popup-item-media .media-spoiler-container')).toHaveCount(1);
  expect(await hasSent(page)).toBe(false);
  await send.click();
  expect(await sentSpoilers(page)).toEqual([true, false]);
});

test('removing a spoiler whose preview failed sends the photo uncovered', async({page}) => {
  const popup = await failSpoilerPreview(page);

  await popup.locator('.popup-header .btn-menu-toggle').click();
  await page.locator('.btn-menu-item', {hasText: 'Remove spoiler'}).click();
  await popup.locator('.btn-primary').first().click();

  expect(await sentSpoilers(page)).toEqual([false]);
});

test('a spoiler chosen while Send is checking holds that send back', async({page}) => {
  const popup = await openSendPopup(page, [{name: 'photo.jpg', type: 'image/jpeg'}]);
  const send = popup.locator('.btn-primary').first();

  await page.evaluate(() => {
    const {input} = (window as any).chatStub;
    input.showSlowModeTooltipIfNeeded = () => new Promise((resolve) => (window as any).answerSlowMode = () => resolve(false));
    input.resetSendingFlags = () => (window as any).sendSettled = true;
    const create = window.createImageBitmap.bind(window);
    const held = new Promise<void>((resolve) => (window as any).finishPreview = resolve);
    window.createImageBitmap = (async(...args: Parameters<typeof create>) => {
      await held;
      return create(...args);
    }) as typeof create;
  });
  await send.click();
  await page.waitForFunction(() => !!(window as any).answerSlowMode);
  await popup.locator('.popup-header .btn-menu-toggle').click();
  await page.locator('.btn-menu-item', {hasText: 'Hide with spoiler'}).click();
  // the slow-mode check is done before the preview
  await page.evaluate(() => (window as any).answerSlowMode());
  await page.waitForFunction(() => !!(window as any).sendSettled);
  expect(await hasSent(page)).toBe(false);
  await dismissToast(page, popup, 'Attachments changed, so nothing was sent. Send again.');

  await page.evaluate(() => {
    (window as any).chatStub.input.showSlowModeTooltipIfNeeded = () => Promise.resolve(false);
    (window as any).finishPreview();
  });
  await expect(popup.locator('.popup-item-media .media-spoiler-container')).toHaveCount(1);
  await send.click();
  expect(await sentSpoilers(page)).toEqual([true]);
});

test('a spoiler removed while its preview is being made stays off', async({page}) => {
  const popup = await openSendPopup(page, [{name: 'photo.jpg', type: 'image/jpeg'}]);

  await page.evaluate(() => {
    const create = window.createImageBitmap.bind(window);
    const held = new Promise<void>((resolve) => (window as any).finishPreview = resolve);
    window.createImageBitmap = (async(...args: Parameters<typeof create>) => {
      await held;
      return create(...args);
    }) as typeof create;
  });
  for(const item of ['Hide with spoiler', 'Remove spoiler']) {
    await popup.locator('.popup-header .btn-menu-toggle').click();
    await page.locator('.btn-menu-item', {hasText: item}).click();
    await expect(page.locator('.btn-menu-item', {hasText: item})).toHaveCount(0);
  }
  await page.evaluate(() => (window as any).finishPreview());
  await expect(popup.locator('.btn-primary').first()).toBeEnabled();
  await expect(popup.locator('.popup-item-media .media-spoiler-container')).toHaveCount(0);

  await popup.locator('.btn-primary').first().click();
  expect(await sentSpoilers(page)).toEqual([false]);
});

test('a saved GIF whose spoiler preview fails is named in the message', async({page}) => {
  await openSandbox(page);

  await page.evaluate(async() => {
    const popupPath = '/src/components/popups/newMedia.tsx';
    const fixturesPath = '/src/components/popupSandbox/fixtures.ts';
    const {default: showNewMediaPopup} = await window.e2eImport(popupPath);
    const {chatStub, documents} = await window.e2eImport(fixturesPath);
    window.createImageBitmap = (() => Promise.reject(new Error('no preview'))) as typeof window.createImageBitmap;
    const gif = {
      ...documents.sticker,
      id: '9400',
      type: 'gif',
      sticker: undefined as number,
      mime_type: 'video/mp4',
      file_name: 'cat.mp4',
      w: 320,
      h: 240,
      duration: 1,
      attributes: [{_: 'documentAttributeAnimated'}]
    };
    showNewMediaPopup(chatStub, [], 'media', false, gif);
  });
  const popup = page.locator('.popup-new-media.active');
  await popup.locator('.popup-header .btn-menu-toggle').click();
  await page.locator('.btn-menu-item', {hasText: 'Hide with spoiler'}).click();

  await expect(page.locator('.toast.is-visible')).toHaveText('cat.mp4 couldn\'t be prepared. Remove it or press Send to try again.');
});

const deferredPart = /newMediaDeferred/;

test('the popup waits for its spoiler and file previews to load before it opens', async({page}) => {
  let load: () => void;
  const held = new Promise<void>((resolve) => load = resolve);
  await page.route(deferredPart, async(route) => {
    await held;
    await route.continue();
  });
  const popup = await openSendPopup(page, [{name: 'photo.jpg', type: 'image/jpeg'}], {wait: false});

  await page.waitForTimeout(3000);
  await expect(popup).toHaveCount(0); // so there is nothing to choose or send yet
  load();
  await expect(popup.locator('.popup-item-media img')).toHaveCount(1, {timeout: 30_000});

  await popup.locator('.popup-header .btn-menu-toggle').click();
  await page.locator('.btn-menu-item', {hasText: 'Hide with spoiler'}).click();
  await expect(popup.locator('.popup-item-media .media-spoiler-container')).toHaveCount(1);
  await popup.locator('.btn-primary').first().click();
  await page.waitForFunction(() => window.popupSandbox.calls().some(({method}) => method === 'sendGrouped'));
  const sent = await page.evaluate(() => window.popupSandbox.calls()
  .filter(({method}) => method === 'sendGrouped')
  .map(({args}) => {
    const {spoiler, strippedBytes} = (args[0] as any).sendFileDetails[0];
    return {spoiler, preview: !!strippedBytes?.length};
  }));
  expect(sent).toEqual([{spoiler: true, preview: true}]);
});

/** How many dialogs hold the chat behind them back. */
const overlays = (page: Page) => page.evaluate(async() => {
  const path = '/src/helpers/overlayCounter.ts';
  const {default: overlayCounter} = await window.e2eImport(path);
  return overlayCounter.overlaysActive as number;
});

for(const type of ['media', 'document']) {
  test(`a ${type} popup whose previews fail to load does not open, and says what to do`, async({page}) => {
    await page.route(deferredPart, (route) => route.abort());
    const popup = await openSendPopup(page, [{name: 'photo.jpg', type: 'image/jpeg'}], {type, wait: false});

    await expect(page.locator('.toast.is-visible')).toHaveText('Your files couldn\'t be opened. Reload the page and attach them again.');
    await expect(popup).toHaveCount(0);
    expect(await hasSent(page)).toBe(false);

    await page.waitForTimeout(500); // past the clean-up of the popup that never showed
    expect(await overlays(page)).toBe(0);
    await page.evaluate(async() => {
      const path = '/src/components/confirmationPopup.ts';
      const {default: confirmationPopup} = await window.e2eImport(path);
      confirmationPopup({titleLangKey: 'ConfirmPayment', button: {langKey: 'OK'}}).catch(() => {});
    });
    await expect(page.locator('.popup-confirmation.active')).toHaveCount(1);
    expect(await overlays(page)).toBe(1);
  });
}

/**
 * A draft in the composer, and a record of where the popup puts it. With `editing`, the composer
 * holds a message being edited, which is not the chat's draft.
 */
const draftInComposer = (page: Page, {editing = false} = {}) => page.evaluate(async(editing) => {
  const rootScopePath = '/src/lib/rootScope.ts';
  const {default: rootScope} = await window.e2eImport(rootScopePath);
  const {managers} = rootScope;
  const drafts = (window as any).drafts = {composer: 0, saved: [] as string[]};
  const appDraftsManager = {syncDraft: ({localDraft}: {localDraft: {message: string}}) => Promise.resolve(void drafts.saved.push(localDraft.message))};
  const popupPath = '/src/components/popups/indexTsx.tsx';
  const {default: PopupElement} = await window.e2eImport(popupPath);
  // popups keep managers of their own
  PopupElement.MANAGERS = rootScope.managers = new Proxy(managers, {
    get: (target, key) => key === 'appDraftsManager' ? appDraftsManager : (target as any)[key]
  });
  const {input} = (window as any).chatStub;
  input.messageInputField = {value: 'a draft'};
  input.getCurrentInputAsDraft = () => ({_: 'draftMessage', message: input.messageInputField.value, pFlags: {}, date: 0});
  input.canSaveDraft = () => !editing;
  input.setDraft = () => ++drafts.composer;
}, editing);

const typeInComposer = (page: Page, text: string) => page.evaluate((text) => (window as any).chatStub.input.messageInputField.value = text, text);
const draftState = (page: Page) => page.evaluate(() => ({...(window as any).drafts, value: (window as any).chatStub.input.messageInputField.value}));

/** Opens the popup over `draftInComposer`, with the encode of its PNG held until `finishEncoding`. */
async function openWithEncodeHeld(page: Page, {editing = false, composer = 'a draft', publicCommands = [] as string[]} = {}) {
  await openSandbox(page);
  await page.evaluate(async() => {
    const popupPath = '/src/components/popups/newMedia.tsx';
    const fixturesPath = '/src/components/popupSandbox/fixtures.ts';
    const {default: showNewMediaPopup} = await window.e2eImport(popupPath);
    const {chatStub} = await window.e2eImport(fixturesPath);
    (window as any).chatStub = chatStub;
    const canvas = Object.assign(document.createElement('canvas'), {width: 800, height: 600});
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob(resolve, 'image/png'));
    (window as any).show = () => showNewMediaPopup(chatStub, [new File([blob], 'photo.png', {type: blob.type})], 'media');
    const create = window.createImageBitmap.bind(window);
    const encoding = new Promise<void>((resolve) => (window as any).finishEncoding = resolve);
    window.createImageBitmap = (async(...args: Parameters<typeof create>) => {
      (window as any).encodeStarted = true;
      await encoding;
      return create(...args);
    }) as typeof create;
  });
  await draftInComposer(page, {editing});
  await page.evaluate(({composer, editing, publicCommands}) => {
    const {input} = (window as any).chatStub;
    input.messageInputField.value = composer;
    // `/secret` and `/other` are commands only their bot is to see, until the bot says otherwise
    (window as any).publicCommands = publicCommands;
    const resolver = (isPublic: string[]) => (value: string) => {
      const command = value.split(' ')[0];
      return ['/secret', '/other'].includes(command) && !isPublic.includes(command) ?
        {state: 'resolved', receiverId: 5} :
        {state: 'none'};
    };
    input.getEphemeralCommandResolver = () => resolver((window as any).publicCommands);
    input.getEphemeralCommandResolution = (value: string) => resolver((window as any).publicCommands)(value);
    input.verifyEphemeralCommand = () => true;
    if(editing) {
      input.editMsgId = 10;
      input.editMessage = {_: 'message', id: 10, mid: 10, pFlags: {}, media: {_: 'messageMediaPhoto'}};
    }
    (window as any).show();
  }, {composer, editing, publicCommands});
}

/** The bot changes which of its commands the whole group sees. */
const setPublicCommands = (page: Page, ...commands: string[]) => page.evaluate((commands) => (window as any).publicCommands = commands, commands);

/** Waits until the popup's setup is done but for the encode, which comes last. */
const encodeStarted = (page: Page) => page.waitForFunction(() => !!(window as any).encodeStarted);

const switchChat = (page: Page) => page.evaluate(() => (window as any).chatStub.middlewareHelper.clean());
const chatChanged = 'The chat or message changed, so nothing was sent.';

test('a chat left while the popup waits for its previews never gets it', async({page}) => {
  let load: () => void;
  const held = new Promise<void>((resolve) => load = resolve);
  await page.route(deferredPart, async(route) => {
    await held;
    await route.continue();
  });
  await openWithEncodeHeld(page);

  await switchChat(page);
  load();
  await page.evaluate(() => (window as any).finishEncoding());

  await expect(page.locator('.toast.is-visible')).toHaveText(chatChanged);
  await page.waitForTimeout(500);
  await expect(page.locator('.popup-new-media.active')).toHaveCount(0);
  expect(await hasSent(page)).toBe(false);
  expect(await overlays(page)).toBe(0);
  expect(await draftState(page)).toEqual({composer: 0, saved: [], value: 'a draft'});
});

// until the popup opens the composer is still the user's
for(const editing of [false, true]) {
  const what = editing ? 'a message being edited' : 'newer text';

  test(`a chat left while a photo is encoded keeps ${what} in the composer`, async({page}) => {
    await openWithEncodeHeld(page, {editing});
    await encodeStarted(page);
    await typeInComposer(page, 'newer text');

    await switchChat(page);
    await page.evaluate(() => (window as any).finishEncoding());

    await expect(page.locator('.toast.is-visible')).toHaveText(chatChanged);
    await page.waitForTimeout(500);
    await expect(page.locator('.popup-new-media.active')).toHaveCount(0);
    expect(await hasSent(page)).toBe(false);
    expect(await draftState(page)).toEqual({composer: 0, saved: [], value: 'newer text'});
  });

  test(`the popup takes ${what} as it opens, and ${editing ? 'saves no draft' : 'gives it back'} if the chat is left`, async({page}) => {
    await openWithEncodeHeld(page, {editing});
    await encodeStarted(page);
    await typeInComposer(page, 'newer text');
    await page.evaluate(() => (window as any).finishEncoding());

    const popup = page.locator('.popup-new-media.active');
    await expect(popup.locator('.input-message-input').first()).toHaveText('newer text');
    expect(await draftState(page)).toEqual({composer: 0, saved: [], value: ''});

    await switchChat(page);
    await popup.locator('.btn-primary').first().click();

    await expect(popup).toHaveCount(0);
    expect(await hasSent(page)).toBe(false);
    expect(await draftState(page)).toEqual({composer: 0, saved: editing ? [] : ['newer text'], value: ''});
  });
}

const sends = (page: Page) => page.evaluate(() => window.popupSandbox.calls()
.filter(({method}) => method === 'sendGrouped' || method === 'editMessageMedia')
.map(({method, args}) => ({method, ephemeralReceiverId: (args[0] as any).ephemeralReceiverId as number})));

// the files were picked to go where the composer was sending then
for(const [was, becomes, what] of [
  ['/secret', '', 'a private command sent'],
  ['hello', '/secret', 'a private command typed']
]) {
  test(`${what} while a photo is encoded keeps the popup shut`, async({page}) => {
    await openWithEncodeHeld(page, {composer: was});
    await encodeStarted(page);
    await typeInComposer(page, becomes);
    await page.evaluate(() => (window as any).finishEncoding());

    await expect(page.locator('.toast.is-visible')).toHaveText(chatChanged);
    await page.waitForTimeout(500);
    await expect(page.locator('.popup-new-media.active')).toHaveCount(0);
    expect(await sends(page)).toEqual([]);
    expect(await draftState(page)).toEqual({composer: 0, saved: [], value: becomes});
  });
}

test('a photo picked for a private command goes to its bot alone', async({page}) => {
  await openWithEncodeHeld(page, {composer: '/secret'});
  await page.evaluate(() => (window as any).finishEncoding());

  const popup = page.locator('.popup-new-media.active');
  await popup.locator('.btn-primary').first().click();

  await page.waitForFunction(() => window.popupSandbox.calls().some(({method}) => method === 'sendGrouped'));
  expect(await sends(page)).toEqual([{method: 'sendGrouped', ephemeralReceiverId: 5}]);
});

test('a private command its bot makes public while a photo is encoded keeps the popup shut', async({page}) => {
  await openWithEncodeHeld(page, {composer: '/secret'});
  await encodeStarted(page);
  await setPublicCommands(page, '/secret');
  await page.evaluate(() => (window as any).finishEncoding());

  await expect(page.locator('.toast.is-visible')).toHaveText(chatChanged);
  await page.waitForTimeout(500);
  await expect(page.locator('.popup-new-media.active')).toHaveCount(0);
  expect(await sends(page)).toEqual([]);
  expect(await draftState(page)).toEqual({composer: 0, saved: [], value: '/secret'});
});

test('a private command made public behind the open popup gets nothing from Send', async({page}) => {
  await openWithEncodeHeld(page, {composer: '/secret'});
  await page.evaluate(() => (window as any).finishEncoding());
  const popup = page.locator('.popup-new-media.active');
  await expect(popup.locator('.popup-item-media img')).toHaveCount(1);

  await setPublicCommands(page, '/secret');
  await popup.locator('.btn-primary').first().click();

  await expect(page.locator('.toast.is-visible')).toHaveText(chatChanged);
  await expect(popup).toHaveCount(0);
  expect(await sends(page)).toEqual([]);
});

// the caption, not the text the photo was picked with, is what would reach the group
test('another private command made public behind the open popup gets nothing from Send', async({page}) => {
  await openWithEncodeHeld(page, {composer: '/secret'});
  await encodeStarted(page);
  await typeInComposer(page, '/other');
  await page.evaluate(() => (window as any).finishEncoding());
  const popup = page.locator('.popup-new-media.active');
  await expect(popup.locator('.input-message-input').first()).toHaveText('/other');

  await setPublicCommands(page, '/other');
  await popup.locator('.btn-primary').first().click();

  await expect(page.locator('.toast.is-visible')).toHaveText(chatChanged);
  await expect(popup).toHaveCount(0);
  expect(await sends(page)).toEqual([]);
});

test('a command made private while a paid send waits posts nothing and reserves no Stars', async({page}) => {
  await openWithEncodeHeld(page, {composer: '/secret', publicCommands: ['/secret', '/other']});
  await page.evaluate(() => (window as any).finishEncoding());
  const popup = page.locator('.popup-new-media.active');
  await expect(popup.locator('.popup-item-media img')).toHaveCount(1);
  await priceMessages(page, {skipped: true});
  await page.evaluate(() => (window as any).chatStub.input.showSlowModeTooltipIfNeeded = () => Promise.resolve(false));
  // the caption sent is not the text the photo was picked with
  await popup.locator('.input-message-input').first().fill('/other');

  await popup.locator('.btn-primary').first().click();
  await page.waitForFunction(() => !!(window as any).answerPaidCheck);
  await setPublicCommands(page, '/secret');
  await page.evaluate(() => (window as any).answerPaidCheck());
  await page.waitForFunction(() => !!(window as any).sendSettled);

  await expect(page.locator('.toast.is-visible')).toHaveText(chatChanged);
  await expect(popup).toHaveCount(0);
  expect(await sends(page)).toEqual([]);
  expect(await page.evaluate(() => (window as any).balance())).toBe(1000);
});

test('an edit cancelled while its new photo is encoded posts nothing', async({page}) => {
  await openWithEncodeHeld(page, {editing: true});
  await encodeStarted(page);
  await page.evaluate(() => {
    const {input} = (window as any).chatStub;
    input.editMsgId = input.editMessage = undefined;
    input.messageInputField.value = 'the draft from before';
  });
  await page.evaluate(() => (window as any).finishEncoding());

  await expect(page.locator('.toast.is-visible')).toHaveText(chatChanged);
  await page.waitForTimeout(500);
  await expect(page.locator('.popup-new-media.active')).toHaveCount(0);
  expect(await sends(page)).toEqual([]);
  expect(await draftState(page)).toEqual({composer: 0, saved: [], value: 'the draft from before'});
});

test('an edit that ends behind the open popup gets nothing from Send', async({page}) => {
  await openWithEncodeHeld(page, {editing: true});
  await page.evaluate(() => (window as any).finishEncoding());
  const popup = page.locator('.popup-new-media.active');
  await expect(popup.locator('.popup-item-media img')).toHaveCount(1);

  await page.evaluate(() => {
    const {input} = (window as any).chatStub;
    input.editMsgId = input.editMessage = undefined;
  });
  await popup.locator('.btn-primary').first().click();

  await expect(page.locator('.toast.is-visible')).toHaveText(chatChanged);
  await expect(popup).toHaveCount(0);
  expect(await sends(page)).toEqual([]);
  // the edited text is not left behind as if it were new
  expect((await draftState(page)).composer).toBe(0);
});

test('a chat left behind an open popup gets nothing from Send', async({page}) => {
  await openSandbox(page);
  const popup = await openSendPopup(page, [{name: 'photo.jpg', type: 'image/jpeg'}]);

  await switchChat(page);
  await popup.locator('.btn-primary').first().click();

  await expect(page.locator('.toast.is-visible')).toHaveText(chatChanged);
  await expect(popup).toHaveCount(0);
  expect(await hasSent(page)).toBe(false);
});

// the encode and the preview of one item are separate waits, and neither may release the other
test('a spoiler preview that fails does not unlock Send for a photo still being encoded', async({page}) => {
  const popup = await openSendPopup(page, [{name: 'photo.jpg', type: 'image/jpeg'}]);
  const send = popup.locator('.btn-primary').first();

  await page.evaluate(() => {
    const create = window.createImageBitmap.bind(window);
    const encoding = new Promise<void>((resolve) => (window as any).finishEncoding = resolve);
    window.createImageBitmap = (async(source: ImageBitmapSource, options?: ImageBitmapOptions) => {
      if(options && !(options.resizeWidth > 40)) throw new Error('no preview'); // unsized until it is on screen
      await encoding;
      return create(source, options);
    }) as typeof create;
  });
  await pastePng(page);
  await expect(send).toBeDisabled();

  const choose = async(item: string) => {
    await popup.locator('.popup-header .btn-menu-toggle').click();
    await page.locator('.btn-menu-item', {hasText: item}).click();
    await expect(page.locator('.btn-menu-item', {hasText: item})).toHaveCount(0);
  };
  await choose('Hide all with spoilers');
  await page.waitForTimeout(500);
  await expect(page.locator('.toast.is-visible')).toHaveCount(0); // nothing is wrong: the photos are just not on screen yet
  await choose('Remove all spoilers');

  await expect(send).toBeDisabled();
  await popup.locator('.input-message-input').first().press('Enter');
  await page.waitForTimeout(500);
  expect(await hasSent(page)).toBe(false);

  await page.evaluate(() => (window as any).finishEncoding());
  await expect(popup.locator('.popup-item-media img')).toHaveCount(2);
  await send.click();
  const sent = await sentPictures(page);
  expect(sent.map(({type}) => type)).toEqual(['image/jpeg', 'image/jpeg']);
});

test('a photo a group does not allow is not sent', async({page}) => {
  const popup = await openSendPopup(page, [{name: 'photo.jpg', type: 'image/jpeg'}]);

  await page.evaluate(async() => {
    const rootScopePath = '/src/lib/rootScope.ts';
    const {default: rootScope} = await window.e2eImport(rootScopePath);
    const {managers} = rootScope;
    const appChatsManager = {hasRights: (_chatId: number, action: string) => Promise.resolve(action !== 'send_photos')};
    rootScope.managers = new Proxy(managers, {
      get: (target, key) => key === 'appChatsManager' ? appChatsManager : (target as any)[key]
    });
    const chat = (window as any).chatStub;
    chat.getMessageSendingParams = () => ({peerId: -1});
  });
  await popup.locator('.btn-primary').first().click();

  await expect(page.locator('.toast.is-visible')).toHaveText('Sending photos isn\'t allowed in this group.');
  expect(await hasSent(page)).toBe(false);
});

test('a PNG goes into a rich message as an uploaded JPEG', async({page}) => {
  await openSandbox(page);

  await page.evaluate(async() => {
    const popupPath = '/src/components/popups/newMedia.tsx';
    const fixturesPath = '/src/components/popupSandbox/fixtures.ts';
    const {default: showNewMediaPopup} = await window.e2eImport(popupPath);
    const {chatStub} = await window.e2eImport(fixturesPath);
    const canvas = Object.assign(document.createElement('canvas'), {width: 800, height: 600});
    canvas.getContext('2d').fillRect(400, 0, 400, 600);
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob(resolve, 'image/png'));
    const file = new File([blob], 'screenshot.png', {type: blob.type});
    showNewMediaPopup(chatStub, [file], 'media', true, undefined, undefined, {
      onInsert: ({media}: {media: unknown[]}) => (window as any).inserted = media.length
    });
  });
  const popup = page.locator('.popup-new-media.active');
  await expect(popup.locator('.popup-item-media img')).toHaveCount(1, {timeout: 30_000});
  await popup.locator('.btn-primary').first().click();

  await page.waitForFunction(() => (window as any).inserted === 1);
  const uploaded = await page.evaluate(() => window.popupSandbox.calls()
  .filter(({method}) => method === 'uploadRichMessageMedia')
  .map(({args}) => (args[0] as any).sendFileDetails.file.type));
  expect(uploaded).toEqual(['image/jpeg']);
  await expect(popup).toHaveCount(0);
});

/**
 * Prices a message at 100 Stars with a real interceptor behind the popup. With `skipped`, the
 * confirmation was turned off before, and the check of that waits for `answerPaidCheck`.
 */
async function priceMessages(page: Page, {skipped}: {skipped: boolean}) {
  await page.evaluate(async(skipped) => {
    const rootScopePath = '/src/lib/rootScope.ts';
    const interceptorPath = '/src/components/chat/paidMessagesInterceptor.ts';
    const starsPath = '/src/stores/stars.ts';
    const {default: rootScope} = await window.e2eImport(rootScopePath);
    const {default: PaidMessagesInterceptor} = await window.e2eImport(interceptorPath);
    const {default: useStars} = await window.e2eImport(starsPath);

    const chat = (window as any).chatStub;
    const {managers} = rootScope;
    const saved: string[] = (window as any).savedState = [];
    const appStateManager = {
      getState: () => !skipped ? Promise.resolve({}) : new Promise((resolve) => {
        (window as any).answerPaidCheck = () => resolve({dontShowPaidMessageWarningFor: [chat.peerId]});
      }),
      setByKey: (key: string) => Promise.resolve(void saved.push(key))
    };
    rootScope.managers = new Proxy(managers, {
      get: (target, key) => key === 'appStateManager' ? appStateManager : (target as any)[key]
    });

    const balance = useStars();
    await new Promise((resolve) => setTimeout(resolve, 500)); // the first read of the balance settles
    rootScope.dispatchEventSingle('stars_balance', {balance: 1000} as any);
    (window as any).balance = () => balance();

    chat.starsAmount = 100;
    chat.input.paidMessageInterceptor = new PaidMessagesInterceptor(chat, managers);
    chat.input.resetSendingFlags = () => (window as any).sendSettled = true;
  }, skipped);
}

const pastePng = (page: Page) => page.evaluate(async() => {
  const canvas = Object.assign(document.createElement('canvas'), {width: 800, height: 600});
  canvas.getContext('2d').fillRect(400, 0, 400, 600);
  const blob = await new Promise<Blob>((resolve) => canvas.toBlob(resolve, 'image/png'));
  (window as any).sendPopup.addFiles([new File([blob], 'pasted.png', {type: blob.type})]);
});

test('"Don\'t ask again" on a dropped paid send is not kept', async({page}) => {
  const popup = await openSendPopup(page, [{name: 'photo.jpg', type: 'image/jpeg'}]);
  const send = popup.locator('.btn-primary').first();
  await priceMessages(page, {skipped: false});

  const confirmation = page.locator('.popup-confirmation.active');
  // forced: the popup's entrance can keep it from ever counting as still
  const tickDontAsk = async() => {
    await confirmation.locator('.popup-peer-checkbox-row').click({force: true});
    await expect(confirmation.locator('.checkbox-field-input')).toBeChecked();
  };
  await send.click();
  await tickDontAsk();
  await pastePng(page);
  await confirmation.locator('.popup-button', {hasText: 'Pay'}).click({force: true});
  await page.waitForFunction(() => !!(window as any).sendSettled);
  expect(await hasSent(page)).toBe(false);
  expect(await page.evaluate(() => (window as any).savedState)).toEqual([]);

  // so the retry asks again, and only now is the choice kept
  await expect(confirmation).toHaveCount(0);
  await expect(popup.locator('.popup-item-media img')).toHaveCount(2);
  await popup.locator('.popup-title').click(); // puts the toast away
  await send.click();
  await tickDontAsk();
  await confirmation.locator('.popup-button', {hasText: 'Pay'}).click({force: true});
  await page.waitForFunction(() => window.popupSandbox.calls().some(({method}) => method === 'sendGrouped'));
  expect(await page.evaluate(() => (window as any).savedState)).toEqual(['dontShowPaidMessageWarningFor']);
});

test('a paid send dropped for changed attachments reserves no Stars', async({page}) => {
  const popup = await openSendPopup(page, [{name: 'photo.jpg', type: 'image/jpeg'}]);
  const send = popup.locator('.btn-primary').first();

  // 100 Stars a message with the confirmation skipped: the send that can be undone
  await priceMessages(page, {skipped: true});
  const balance = () => page.evaluate(() => (window as any).balance());
  expect(await balance()).toBe(1000);

  await send.click();
  await page.waitForFunction(() => !!(window as any).answerPaidCheck);
  await pastePng(page);
  await page.evaluate(() => {
    (window as any).answerPaidCheck();
    (window as any).answerPaidCheck = undefined;
  });
  await page.waitForFunction(() => !!(window as any).sendSettled);
  expect(await hasSent(page)).toBe(false);
  await page.waitForTimeout(6000); // past the time a send can be undone in
  expect(await balance()).toBe(1000);

  await expect(popup.locator('.popup-item-media img')).toHaveCount(2);
  await popup.locator('.popup-title').click(); // puts the toast away
  await send.click();
  await page.waitForFunction(() => !!(window as any).answerPaidCheck);
  await page.evaluate(() => (window as any).answerPaidCheck());
  await page.waitForFunction(() => window.popupSandbox.calls().some(({method}) => method === 'sendGrouped'));
  expect(await balance()).toBe(800); // two photos, reserved once
});

/**
 * Adds a 2560 px JPEG over the 10 MiB upload limit to the open popup: noise at full quality is what
 * gets a photo of that size there. With `failEncoding`, nothing can be encoded once it is made.
 */
const addHeavyJpeg = (page: Page, {failEncoding = false} = {}) => page.evaluate(async(failEncoding) => {
  const canvas = Object.assign(document.createElement('canvas'), {width: 2560, height: 2560});
  const context = canvas.getContext('2d');
  const image = context.createImageData(2560, 2560);
  for(let i = 0; i < image.data.length; i += 65536) crypto.getRandomValues(image.data.subarray(i, i + 65536));
  for(let i = 3; i < image.data.length; i += 4) image.data[i] = 255;
  context.putImageData(image, 0, 0);
  const blob = await new Promise<Blob>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 1));
  if(failEncoding) HTMLCanvasElement.prototype.toBlob = (callback) => callback(null);
  (window as any).sendPopup.addFiles([new File([blob], 'noise.jpg', {type: blob.type})]);
  return blob.size;
}, failEncoding);

test('a JPEG over the upload limit is compressed below it, at its own size', async({page}) => {
  const popup = await openSendPopup(page, [{name: 'photo.jpg', type: 'image/jpeg'}]);

  const picked = await addHeavyJpeg(page);
  expect(picked).toBeGreaterThan(10 * 1024 * 1024);
  await expect(popup.locator('.popup-item-media img')).toHaveCount(2, {timeout: 30_000});
  await popup.locator('.btn-primary').first().click();

  await page.waitForFunction(() => window.popupSandbox.calls().some(({method}) => method === 'sendGrouped'));
  const sent = await page.evaluate(async() => {
    const {args} = window.popupSandbox.calls().find(({method}) => method === 'sendGrouped');
    const {file} = (args[0] as any).sendFileDetails[1];
    const {width, height} = await createImageBitmap(file);
    return {type: file.type as string, size: file.size as number, width, height};
  });
  expect(sent).toMatchObject({type: 'image/jpeg', width: 2560, height: 2560});
  expect(sent.size).toBeLessThanOrEqual(10 * 1024 * 1024);
});

test('a JPEG over the upload limit that cannot be compressed is held back', async({page}) => {
  const popup = await openSendPopup(page, [{name: 'photo.jpg', type: 'image/jpeg'}]);

  await addHeavyJpeg(page, {failEncoding: true});
  await dismissToast(page, popup, 'noise.jpg couldn\'t be prepared. Remove it or press Send to try again.');
  await popup.locator('.btn-primary').first().click();
  await dismissToast(page, popup);
  expect(await hasSent(page)).toBe(false);
});

test('a PNG whose encode gives back nothing readable is held back', async({page}) => {
  const popup = await openSendPopup(page, [{name: 'photo.jpg', type: 'image/jpeg'}]);

  await page.evaluate(async() => {
    const canvas = Object.assign(document.createElement('canvas'), {width: 800, height: 600});
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob(resolve, 'image/png'));
    HTMLCanvasElement.prototype.toBlob = (callback) => callback(new Blob(['not a picture'], {type: 'image/jpeg'}));
    (window as any).sendPopup.addFiles([new File([blob], 'screenshot.png', {type: blob.type})]);
  });
  await dismissToast(page, popup, 'screenshot.png couldn\'t be prepared. Remove it or press Send to try again.');
  await popup.locator('.btn-primary').first().click();
  await dismissToast(page, popup);
  expect(await hasSent(page)).toBe(false);
});

// An edited photo, and every photo of a poll, leaves through the media editor's WebGL canvas
test('the media editor puts half-transparent colours of a PNG on white', async({page}) => {
  await openSandbox(page);

  const pixels = await page.evaluate(async() => {
    const renderPath = '/src/components/mediaEditor/finalRender/renderToImage.ts';
    const adjustmentsPath = '/src/components/mediaEditor/adjustments.ts';
    const {initWebGL} = await window.e2eImport('/src/components/mediaEditor/webgl/initWebGL.ts');
    const {draw} = await window.e2eImport('/src/components/mediaEditor/webgl/draw.ts');
    const {default: renderToImage} = await window.e2eImport(renderPath);
    const {adjustmentsConfig} = await window.e2eImport(adjustmentsPath);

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
