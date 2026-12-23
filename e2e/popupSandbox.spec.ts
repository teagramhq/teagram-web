import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {expect, Page, type TestInfo} from '@playwright/test';
import {
  BinaryBitmap,
  ChecksumException,
  DecodeHintType,
  FormatException,
  GlobalHistogramBinarizer,
  HybridBinarizer,
  NotFoundException,
  QRCodeReader,
  RGBLuminanceSource
} from '@zxing/library';
import {zipSync} from 'fflate';
import {PNG} from 'pngjs';
import {trackBrowserErrors} from './accessibility.helpers';
import {closeStory, openStory, preparePopupSandbox, takeStoryPart} from './popupSandbox.helpers';
import {test} from './workerContext';

const SHOWN_TIMEOUT = 10_000;
const LAYOUT_SETTLE = 300;
// The sweep is split into parts that run in parallel (takeStoryPart): walked in one piece it was
// most of this suite's time.
const PARTS = Number(process.env.POPUP_STORY_PARTS) || 8;

/*
 * Opens every popup the sandbox knows about and asserts it actually renders.
 *
 * The sandbox (`src/components/popupSandbox`, entered with `?popups=1`) answers every manager call
 * from local fixtures, so this needs no session, no authorization and no Telegram traffic — a plain
 * dev server is enough. That makes it a cheap regression net over every popup in the app: one that
 * starts throwing on construction, or never reaches its visible state, fails here.
 *
 * Every story is walked twice: with full animations and with reduced ones (AGENTS.md "Animation
 * levels"). The second walk is what catches a popup that waits for a `transitionend` or an
 * `animationend` its CSS fires only with full animations - it opens, and then never leaves.
 *
 * This covers the FIXTURE source only. The panel's other source — the signed-in session's own data,
 * run against the real managers — needs an authorized preview and has no e2e yet; its write guard is
 * covered by `src/tests/popupSandboxLiveManagers.test.ts` instead.
 */

async function openSandboxStory(page: Page, id: string, hideSidebar = false) {
  await page.goto('/?popups=1');
  await page.waitForFunction(() => !!window.popupSandbox, null, {timeout: 30_000});
  await page.evaluate(() => window.popupSandbox.ready());
  if(hideSidebar) {
    await page.getByRole('button', {name: '◂ Hide'}).click();
    await expect(page.locator('[role="complementary"][aria-label="Popup sandbox"]')).toHaveAttribute('aria-hidden', 'true');
  }
  expect(await openStory(page, id)).toBeNull();
  return page.locator('.popup.active').last();
}

async function expectV1StickerShareLink(page: Page, value: string, shortName: string) {
  const url = new URL(value);
  expect(url.origin).toBe('https://web.teagram.io');
  expect(url.pathname).toBe('/');
  expect(url.search).toBe('');

  const decoded = await page.evaluate(async(fragment) => {
    const moduleUrl = new URL('/src/lib/fragmentLink.ts', location.origin).href;
    const {decodeFragmentLink} = await import(moduleUrl);
    return decodeFragmentLink(fragment);
  }, url.hash);
  expect(decoded).toEqual({type: 6, shortName});
}

async function capturePopupScreenshot(page: Page, testInfo: TestInfo, name: string) {
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({path});
  await testInfo.attach(name, {path, contentType: 'image/png'});
}

/**
 * What the popup shell promises about the layout it assembles, asserted on whatever popup is open.
 *
 * All of it is measured relatively — one box against another, never against the viewport — so a
 * popup still running its open transform, or one of its own, reads the same as a settled one.
 *
 * Every rule here stands for a bug that shipped: a body pulled out of its scroll by a margin meant
 * for the container (the whole popup stopped scrolling), a card's shadow cut off at the edge that
 * clips it, a divider that vanished when the scroll stopped drawing it, an end state left stale
 * from before the popup was visible.
 */
function collectLayoutComplaints() {
  const popup = [...document.querySelectorAll('.popup.active')].pop() as HTMLElement;
  if(!popup) return [] as string[];

  // Inlined rather than shared with the test: this function is serialized into the page, where
  // nothing from this file exists. How far past its own box a card paints (`--section-box-shadow`
  // is 1px down, 4px wide).
  const shadowReach = 3;

  const complaints: string[] = [];
  const container = popup.querySelector('.popup-container') as HTMLElement;
  const scroll = popup.querySelector('.popup-scrollable') as HTMLElement;
  const shadedFooter = popup.querySelector('.popup-footer-shaded') as HTMLElement;
  const round = (value: number) => Math.round(value * 10) / 10;

  // A footer in the flow ends where the popup does. A floating one is free to sit elsewhere —
  // `forward` keeps its footer translated out of sight until there is something to send.
  if(container && shadedFooter) {
    const gap = round(container.getBoundingClientRect().bottom - shadedFooter.getBoundingClientRect().bottom);
    if(Math.abs(gap) > 1) complaints.push(`flow footer sits ${gap}px off the popup's bottom`);
  }

  // The body inside a scroll is the scrolled content: it starts where the scroll does, and anything
  // taller than the scrollport is reachable by scrolling rather than simply cut off.
  const body = scroll?.querySelector(':scope > .popup-body') as HTMLElement;
  if(scroll && body) {
    const escaped = round(scroll.getBoundingClientRect().top - body.getBoundingClientRect().top);
    if(escaped > 1) complaints.push(`body starts ${escaped}px above its scroll`);

    const overflow = round(body.getBoundingClientRect().height - scroll.clientHeight);
    const canScroll = scroll.scrollHeight - scroll.clientHeight;
    if(overflow > 1 && canScroll <= 1) complaints.push(`body overflows its scroll by ${overflow}px with nothing to scroll`);
  }

  // The scroll lends the footer below it a few pixels of room for the shadow of the last card —
  // and hands them straight back, so the pair has to cancel out or the layout moves.
  popup.querySelectorAll('.popup-scrollable').forEach((element) => {
    const style = getComputedStyle(element);
    const margin = parseFloat(style.marginBottom) || 0;
    const padding = parseFloat(style.paddingBottom) || 0;
    const lendsToFooter = (element.nextElementSibling as HTMLElement)?.classList.contains('popup-footer-shaded');
    if(lendsToFooter) {
      if(margin >= 0) complaints.push('scroll above a flow footer takes no bleed');
      else if(Math.abs(padding + margin) > 0.5) complaints.push(`scroll's bleed does not cancel: ${padding}px padding against ${margin}px margin`);
    } else if(margin < -0.5) {
      complaints.push(`scroll pulls ${margin}px into whatever follows it, which is no flow footer`);
    }
  });

  // The line between the content and the footer is drawn from this state, so it has to be the
  // scroll's actual one — a popup is laid out while still hidden, where it can read differently.
  if(scroll && shadedFooter) {
    const atEnd = scroll.scrollHeight - scroll.clientHeight <= 1;
    if(shadedFooter.classList.contains('scrolled-end') !== atEnd) {
      complaints.push(`footer reads ${atEnd ? 'mid-scroll while the scroll cannot move' : 'settled while the scroll still has ' + (scroll.scrollHeight - scroll.clientHeight) + 'px to go'}`);
    }
  }

  // A row of buttons does not shade itself, so the scroll draws that border instead.
  if(scroll && popup.querySelector('.popup-buttons') && !scroll.classList.contains('scrollable-y-bordered-bottom')) {
    complaints.push('scroll above a row of buttons draws no border against it');
  }

  // A card that ends where its content ends needs room for the shadow it paints below itself.
  // Only at the end of the scroll: anywhere else the card's edge is a scroll position, and a list
  // still filling itself passes through every position on its way.
  popup.querySelectorAll('.sidebar-left-section').forEach((section) => {
    if(getComputedStyle(section).boxShadow === 'none') return;

    for(let clipper = section.parentElement; clipper && popup.contains(clipper); clipper = clipper.parentElement) {
      const style = getComputedStyle(clipper);
      if(style.overflowY === 'visible' && style.overflowX === 'visible') continue;

      const atEnd = clipper.scrollHeight - clipper.clientHeight - clipper.scrollTop <= 1;
      const clipEdge = clipper.getBoundingClientRect().bottom - (parseFloat(style.borderBottomWidth) || 0);
      const room = round(clipEdge - section.getBoundingClientRect().bottom);
      if(atEnd && room >= 0 && room < shadowReach) {
        complaints.push(`a card's shadow is cut off: ${room}px of room inside .${clipper.className.split(' ')[0]}`);
      }

      break;
    }
  });

  // What a floating footer takes out of the content has to be at least as tall as the footer is.
  const placeholder = popup.querySelector('.popup-footer-placeholder') as HTMLElement;
  const floatingFooter = popup.querySelector('.popup-footer-floating') as HTMLElement;
  if(placeholder && floatingFooter) {
    const short = round(floatingFooter.getBoundingClientRect().height - placeholder.getBoundingClientRect().height);
    if(short > 0.5) complaints.push(`floating footer is ${short}px taller than the room reserved for it`);
  }

  return complaints;
}

/**
 * Puts the deployed Content-Security-Policy on the loaded sandbox. A policy added as a `<meta>`
 * applies to every later request of the document; sent as a header from the start it would also
 * block the dev server's own inline scripts.
 */
async function enforceDeploymentCsp(page: Page) {
  const headers = readFileSync(resolve('deploy/teagram-web/security-headers.conf'), 'utf8');
  const policy = headers.match(/add_header Content-Security-Policy "([^"]+)" always;/)?.[1];
  expect(policy).toBeTruthy();

  const blocksDataRequests = await page.evaluate(async(content) => {
    const meta = document.createElement('meta');
    meta.httpEquiv = 'Content-Security-Policy';
    meta.content = content;
    document.head.append(meta);
    return fetch('data:,probe').then(() => false, () => true);
  }, policy);
  expect(blocksDataRequests).toBe(true);
}

/** Inked (not white) pixels in a centred square of `canvas`, `share` of its shorter side wide, `offsetY` down from the top. */
function countInkPixels(canvas: HTMLCanvasElement, {share, offsetY}: {share: number, offsetY: number}) {
  const side = Math.round(Math.min(canvas.width, canvas.height) * share);
  if(!side) return 0;
  const x = Math.round((canvas.width - side) / 2);
  const y = Math.round(canvas.height * offsetY - side / 2);
  const {data} = canvas.getContext('2d').getImageData(x, y, side, side);
  let ink = 0;
  for(let i = 0; i < data.length; i += 4) {
    // the link QR tints its logo with the theme's accent, so ink is anything well short of white
    if(data[i + 3] > 200 && data[i] + data[i + 1] + data[i + 2] < 600) ++ink;
  }
  return ink;
}

/** Whether a QR reader gets `want` out of `png`, tried at several downscales the way a camera would see it. */
function decodesTo(png: {width: number, height: number, data: Buffer}, want: string) {
  for(const scale of [1, 2, 3, 4, 5, 6, 8]) {
    const width = Math.floor(png.width / scale), height = Math.floor(png.height / scale);
    const luminances = new Uint8ClampedArray(width * height);
    for(let y = 0; y < height; y++) for(let x = 0; x < width; x++) {
      let sum = 0;
      for(let a = 0; a < scale; a++) for(let b = 0; b < scale; b++) {
        const i = ((y * scale + a) * png.width + x * scale + b) * 4;
        sum += .299 * png.data[i] + .587 * png.data[i + 1] + .114 * png.data[i + 2];
      }
      luminances[y * width + x] = sum / (scale * scale);
    }
    for(const Binarizer of [HybridBinarizer, GlobalHistogramBinarizer]) {
      try {
        const bitmap = new BinaryBitmap(new Binarizer(new RGBLuminanceSource(luminances, width, height)));
        const result = new QRCodeReader().decode(bitmap, new Map([[DecodeHintType.TRY_HARDER, true]]));
        if(result.getText() === want) return true;
      } catch(err) {
        // no code found, or found and not readable at this scale
        const unreadable = err instanceof NotFoundException || err instanceof ChecksumException || err instanceof FormatException;
        if(!unreadable) throw err;
      }
    }
  }
  return false;
}

/** Complaints that survive a second look — content that settles late is not a violation. */
async function layoutComplaints(page: Page): Promise<string[]> {
  const first = await page.evaluate(collectLayoutComplaints);
  if(!first.length) return first;

  await page.waitForTimeout(LAYOUT_SETTLE);
  return await page.evaluate(collectLayoutComplaints);
}

/** Reduced animations, as Power Saving sets them; the sandbox runs no `appImManager` to put the body's classes on. */
function reduceAnimations() {
  const [, setAppSettings] = (window as any).useAppSettings();
  setAppSettings('liteMode', 'motion', true);
  document.body.classList.remove('animation-level-2');
}

// The profile QR is one card of a bigger canvas: its code is centred 270px down a 472px-tall one.
const QR_CODE_STORIES = [
  {id: 'myQrCode', canvas: 'canvas[class*="captureCanvas"]', code: {share: 0.4, offsetY: 270 / 472}, logo: {share: 0.08, offsetY: 270 / 472}},
  {id: 'linkQrCode', canvas: 'canvas[class*="_qr_"]', code: {share: 0.9, offsetY: 0.5}, logo: {share: 0.14, offsetY: 0.5}}
];

for(const story of QR_CODE_STORIES) test(`draws the ${story.id} code and logo under the deployment CSP`, async({page}) => {
  await preparePopupSandbox(page, false);
  await enforceDeploymentCsp(page);
  await page.evaluate(() => {
    const blocked: string[] = (window as any).blockedRequests = [];
    document.addEventListener('securitypolicyviolation', (event) => {
      if(event.effectiveDirective === 'connect-src') blocked.push(event.blockedURI);
    });
  });

  expect(await openStory(page, story.id)).toBeNull();
  const canvas = page.locator('.popup.active').last().locator(story.canvas);
  await expect.poll(() => canvas.evaluate(countInkPixels, story.code), {timeout: SHOWN_TIMEOUT}).toBeGreaterThan(1000);
  expect(await canvas.evaluate(countInkPixels, story.logo)).toBeGreaterThan(50);
  expect(await page.evaluate(() => (window as any).blockedRequests)).toEqual([]);
});

// The default server's profile link among the shared v1 vectors.
const PROFILE_VECTOR = JSON.parse(readFileSync(resolve('src/tests/fixtures/fragment-link-v1-vectors.json'), 'utf8'))
.valid.find((vector: {name: string}) => vector.name === 'profile-default');
const PROFILE_VECTOR_LINK = 'https://web.teagram.io/' + PROFILE_VECTOR.code;

// Short links make the smallest codes, where the logo hides the largest part of what a reader needs.
const SHORT_PROFILE_LINKS = [PROFILE_VECTOR_LINK, ...['QQHtdwM', 'QQSjP_I', 'QQSjP_M', 'QQPS2Ca9hA', 'QRxpWyS-', 'QRz5hHrP', 'QVkIvgM']
.map((code) => 'https://web.teagram.io/#~' + code)];

test('draws profile link codes that still decode under the logo', async({page}) => {
  await preparePopupSandbox(page, false);
  await page.addScriptTag({path: resolve('node_modules/qr-code-styling/lib/qr-code-styling.js')});

  // what the popup shows for that username, from the real encoder
  expect(await page.evaluate(async(username) => {
    const moduleUrl = '/src/helpers/qrCode/paintQrCode.ts';
    const {buildTelegramUserQrUrl} = await import(/* @vite-ignore */ moduleUrl);
    return await buildTelegramUserQrUrl(username);
  }, PROFILE_VECTOR.input.username)).toBe(PROFILE_VECTOR_LINK);

  const unreadable: string[] = [];
  for(const link of SHORT_PROFILE_LINKS) {
    const url = await page.evaluate(async(data) => {
      const moduleUrl = '/src/helpers/qrCode/paintQrCode.ts';
      const {paintQrCode} = await import(/* @vite-ignore */ moduleUrl);
      const {canvas} = await paintQrCode({
        data,
        size: 660,
        pixelRatio: 1,
        host: document.createElement('div'),
        background: '#ffffff',
        foreground: '#54806b',
        logoColor: '#54806b',
        QRCodeStylingCtor: (window as any).QRCodeStyling
      });
      // the white margin a reader needs around the code
      const card = document.createElement('canvas');
      card.width = card.height = 760;
      const context = card.getContext('2d');
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, card.width, card.height);
      context.drawImage(canvas, 50, 50);
      return card.toDataURL();
    }, link);
    if(!decodesTo(PNG.sync.read(Buffer.from(url.split(',')[1], 'base64')), link)) unreadable.push(link);
  }

  expect(unreadable).toEqual([]);
});

for(const reduced of [false, true]) for(let part = 0; part < PARTS; ++part) test(`every popup story opens and becomes visible (part ${part + 1}/${PARTS}${reduced ? ', reduced animations' : ''})`, async({page}) => {
  // A part still walks a slice of the registry, more than the config's per-test default allows.
  test.setTimeout(3 * 60_000);

  const {pageErrors, renderErrors} = trackBrowserErrors(page);

  await preparePopupSandbox(page);
  if(reduced) {
    await page.evaluate(reduceAnimations);
    expect(await page.evaluate(() => (window as any).liteMode.getAnimationLevel())).toBe(1);
  }

  const stories = takeStoryPart(await page.evaluate(() => window.popupSandbox.list()), part, PARTS);
  expect(stories.length).toBeGreaterThan(0);

  const failed: string[] = [];
  for(const story of stories) {
    pageErrors.length = 0;
    renderErrors.length = 0;

    const opened = await openStory(page, story.id);

    if(opened) {
      failed.push(`${story.id}: threw while opening — ${opened}`);
    } else {
      // a story that is not a popup (the sign-in cards own the screen) names its own proof
      const shown = story.surface || '.popup.active';
      try {
        await expect.poll(
          () => page.evaluate((selector) => document.querySelectorAll(selector).length, shown),
          // a popup turns active a frame after it opens: the default 100/250/500ms steps waited
          // out most of a step on nearly every story
          {timeout: SHOWN_TIMEOUT, intervals: [20]}
        ).toBeGreaterThan(0);
      } catch{
        failed.push(`${story.id}: never became visible`);
      }

      if(pageErrors.length) {
        failed.push(`${story.id}: page error — ${pageErrors.join(' | ')}`);
      }

      for(const complaint of await layoutComplaints(page)) {
        failed.push(`${story.id}: ${complaint}`);
      }
    }

    // Teardown is deliberately outside the assertion window (errors reset at the top of the loop):
    // several popups model "cancelled" as a rejected promise, and closing one from a script rather
    // than through the caller's own flow leaves that rejection unhandled — the sandbox's doing.
    if(!(await closeStory(page, story, {timeout: SHOWN_TIMEOUT}))) {
      failed.push(`${story.id}: still in the DOM after closing`);
    }
    if(renderErrors.length) {
      failed.push(`${story.id}: render error — ${renderErrors.join(' | ')}`);
    }
  }

  expect(failed, `\n${failed.join('\n')}\n`).toEqual([]);
});

test('opens and installs a sticker set from a direct share URL', async({page}) => {
  const unrootedSubresources: string[] = [];
  page.on('request', (request) => {
    if(request.isNavigationRequest()) return;
    const url = new URL(request.url());
    if(url.pathname.startsWith('/addstickers/')) unrootedSubresources.push(url.pathname);
  });

  await page.goto('/addstickers/sandbox_stickers?popups=1#stickerShareLink');
  await expect.poll(() => page.evaluate(() => location.pathname)).toBe('/');
  await expect.poll(() => page.evaluate(() => `${location.search}${location.hash}`))
  .toBe('?popups=1#stickerShareLink');
  await page.waitForFunction(() => !!window.popupSandbox, null, {timeout: 30_000});
  await page.evaluate(() => window.popupSandbox.ready());

  const stickerPopup = page.locator('.popup-stickers');
  await expect(stickerPopup).toBeVisible();
  await expect(stickerPopup.getByText('Sandbox Stickers', {exact: true})).toBeVisible();

  await stickerPopup.getByRole('button', {name: /add/i}).click();
  await expect.poll(() => page.evaluate(() => window.popupSandbox.calls()
    .filter((call) => call.manager === 'appStickersManager' && call.method === 'toggleStickerSets')
    .map((call) => (call.args[0] as Array<{id: string}>).map((set) => set.id)))).toEqual([['8001']]);
  expect(unrootedSubresources).toEqual([]);
});

test('imports a folder pack and opens its shareable sticker set', async({page}, testInfo) => {
  await page.setViewportSize({width: 375, height: 812});

  // A webkitdirectory input only accepts a real directory path, so the folder is written to this test's output dir.
  const folder = testInfo.outputPath('pack');
  mkdirSync(folder, {recursive: true});
  writeFileSync(join(folder, 'cat.webp'), Buffer.from([1, 2, 3]));

  const importPopup = await openSandboxStory(page, 'stickerPackImport', true);
  await expect(importPopup.getByText('Import a sticker pack', {exact: true})).toBeVisible();
  const popupBounds = await importPopup.boundingBox();
  if(!popupBounds) throw new Error('Sticker import popup is not visible at mobile width');
  expect(popupBounds.x + popupBounds.width).toBeLessThanOrEqual(375);
  await importPopup.locator('input[name="sticker-pack-title"]').fill('Imported Pack');
  await importPopup.locator('input[name="sticker-pack-short-name"]').fill('sandbox_imported');
  await expect(importPopup.getByText('Link is available', {exact: true})).toBeVisible();
  await importPopup.locator('input[webkitdirectory]').setInputFiles(folder);
  const importButton = importPopup.getByRole('button', {name: 'Import pack'});
  const createStickerSetCalls = () => page.evaluate(() => window.popupSandbox.calls()
    .filter((call) => call.manager === 'appStickersManager' && call.method === 'createStickerSet'));

  const stickersRadio = importPopup.getByRole('radio', {name: 'Stickers'});
  const emojiRadio = importPopup.getByRole('radio', {name: 'Custom emoji'});
  await expect(stickersRadio).toBeChecked();
  await expect(importPopup.locator('.radio-field-main')).toHaveCount(2);
  const selectedRadioMarker = await importPopup.locator('.radio-field-main').first().evaluate((element) => ({
    width: parseFloat(getComputedStyle(element, '::before').width),
    selection: getComputedStyle(element, '::after').transform
  }));
  expect(selectedRadioMarker.width).toBeGreaterThan(0);
  expect(selectedRadioMarker.selection).not.toBe('matrix(0, 0, 0, 0, 0, 0)');
  await emojiRadio.focus();
  await emojiRadio.press('Space');
  await expect(emojiRadio).toBeChecked();
  await stickersRadio.focus();
  await stickersRadio.press('Space');
  await expect(stickersRadio).toBeChecked();
  await expect(importPopup.locator('.checkbox-box')).toBeVisible();
  await expect(importPopup.getByLabel('I have the right to share this pack.')).not.toBeChecked();
  await expect(importButton).toBeDisabled();
  expect(await createStickerSetCalls()).toEqual([]);
  await capturePopupScreenshot(page, testInfo, 'sticker-import-consent-disabled');

  await importPopup.getByLabel('I have the right to share this pack.').check();
  await expect(importPopup.getByLabel('I have the right to share this pack.')).toBeChecked();
  await expect.poll(() => importPopup.locator('.checkbox-box-check use').evaluate((element) => getComputedStyle(element).visibility)).toBe('visible');
  await expect(importButton).toBeEnabled();
  await importButton.click();
  await expect.poll(createStickerSetCalls).toHaveLength(1);

  const stickerPopup = page.locator('.popup-stickers.popup.active');
  await expect(stickerPopup.getByText('Imported Pack', {exact: true})).toBeVisible();
  await expectV1StickerShareLink(
    page,
    await stickerPopup.locator('input[aria-label="Sticker pack link"]').inputValue(),
    'sandbox_imported'
  );
  await expect(stickerPopup.getByRole('button', {name: 'Copy Link'})).toBeVisible();
  await page.evaluate(() => window.popupSandbox.closePopups());
});

test('imports a valid ZIP through the worker and sends its bytes as a ZIP source', async({page}, testInfo) => {
  const zipPath = testInfo.outputPath('pack.zip');
  writeFileSync(zipPath, zipSync({'cat.webp': Uint8Array.from([5, 6, 7])}));

  const importPopup = await openSandboxStory(page, 'stickerPackImport');
  await importPopup.locator('input[name="sticker-pack-title"]').fill('Imported Pack');
  await importPopup.locator('input[name="sticker-pack-short-name"]').fill('sandbox_imported');
  await expect(importPopup.getByText('Link is available', {exact: true})).toBeVisible();
  await importPopup.locator('input[accept=".zip,application/zip"]').setInputFiles(zipPath);
  await expect(importPopup.getByText('1 files selected from ZIP archive', {exact: true})).toBeVisible();
  await capturePopupScreenshot(page, testInfo, 'sticker-import-zip-selected');
  await importPopup.getByLabel('I have the right to share this pack.').check();
  await importPopup.getByRole('button', {name: 'Import pack'}).click();

  const importCall = () => page.evaluate(async() => {
    const call = window.popupSandbox.calls().find((entry) => entry.manager === 'appStickersManager' && entry.method === 'createStickerSet');
    if(!call) return undefined;
    const options = call.args[0] as {files: File[], software: string};
    return {
      software: options.software,
      names: options.files.map((file) => file.name),
      bytes: await Promise.all(options.files.map(async(file) => Array.from(new Uint8Array(await file.arrayBuffer()))))
    };
  });
  await expect.poll(importCall).toEqual({software: 'zip', names: ['cat.webp'], bytes: [[5, 6, 7]]});
});

test('imports a Telegram sticker pack through the Bot API without sending its token to Teagram', async({page}) => {
  const token = `987654321:${'Z'.repeat(35)}`;
  const telegramRequests: string[] = [];
  await page.route('https://api.telegram.org/**', async(route) => {
    const url = new URL(route.request().url());
    telegramRequests.push(url.toString());
    if(url.pathname.endsWith('/getStickerSet')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          result: {
            name: 'SomePack',
            title: 'Telegram Cats',
            sticker_type: 'regular',
            stickers: [{
              file_id: 'telegram-file-id',
              file_unique_id: 'telegram-file-unique-id',
              type: 'regular',
              width: 512,
              height: 512,
              is_animated: false,
              is_video: false,
              emoji: '🐈',
              file_size: 3
            }]
          }
        })
      });
      return;
    }

    if(url.pathname.endsWith('/getFile')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ok: true, result: {file_id: 'telegram-file-id', file_unique_id: 'telegram-file-unique-id', file_size: 3, file_path: 'stickers/cat.webp'}})
      });
      return;
    }

    await route.fulfill({status: 200, contentType: 'image/webp', body: Buffer.from([5, 6, 7])});
  });

  const importPopup = await openSandboxStory(page, 'stickerPackImport');
  await importPopup.locator('input[name="telegram-pack-link"]').fill('https://t.me/addstickers/SomePack');
  await importPopup.locator('input[name="telegram-bot-token"]').fill(token);
  await importPopup.getByRole('button', {name: 'Download from Telegram'}).click();
  await expect(importPopup.getByText('Downloaded 1 of 1 files.', {exact: true})).toBeVisible();
  await expect(importPopup.locator('input[name="sticker-pack-title"]')).toHaveValue('Telegram Cats');
  await importPopup.locator('input[name="sticker-pack-short-name"]').fill('telegram_cats');
  await expect(importPopup.getByText('Link is available', {exact: true})).toBeVisible();
  await importPopup.getByLabel('I have the right to share this pack.').check();
  await importPopup.getByRole('button', {name: 'Import pack'}).click();

  const importedPack = () => page.evaluate(async() => {
    const call = window.popupSandbox.calls().find((entry) => entry.manager === 'appStickersManager' && entry.method === 'createStickerSet');
    if(!call) return undefined;
    const options = call.args[0] as {files: File[], software: string, emojis: string[]};
    return {
      software: options.software,
      emojis: options.emojis,
      names: options.files.map((file) => file.name),
      bytes: await Promise.all(options.files.map(async(file) => Array.from(new Uint8Array(await file.arrayBuffer()))))
    };
  });

  await expect.poll(importedPack).toEqual({
    software: 'https://t.me/addstickers/SomePack',
    emojis: ['🐈'],
    names: ['sticker-001.webp'],
    bytes: [[5, 6, 7]]
  });
  expect(telegramRequests.map((request) => new URL(request).origin)).toEqual([
    'https://api.telegram.org',
    'https://api.telegram.org',
    'https://api.telegram.org'
  ]);
  expect(JSON.stringify(await importedPack())).not.toContain(token);
});

test('keeps a downloaded Telegram pack ready to import when saving its token fails', async({page}, testInfo) => {
  const token = `987654321:${'Z'.repeat(35)}`;
  await page.route('https://api.telegram.org/**', async(route) => {
    const url = new URL(route.request().url());
    if(url.pathname.endsWith('/getStickerSet')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          result: {
            name: 'SomePack',
            title: 'Telegram Cats',
            sticker_type: 'regular',
            stickers: [{file_id: 'telegram-file-id', emoji: '🐈', file_size: 3}]
          }
        })
      });
      return;
    }

    if(url.pathname.endsWith('/getFile')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ok: true, result: {file_id: 'telegram-file-id', file_size: 3, file_path: 'stickers/cat.webp'}})
      });
      return;
    }

    await route.fulfill({status: 200, contentType: 'image/webp', body: Buffer.from([5, 6, 7])});
  });

  const importPopup = await openSandboxStory(page, 'stickerPackImportTokenSaveFailed');
  await importPopup.locator('input[name="telegram-pack-link"]').fill('https://t.me/addstickers/SomePack');
  await importPopup.locator('input[name="telegram-bot-token"]').fill(token);
  await importPopup.getByRole('button', {name: 'Download from Telegram'}).click();
  await expect(importPopup.getByRole('alert')).toHaveText('Pack downloaded, but the bot token couldn’t be saved. The pack is ready to import.');
  await expect(importPopup.locator('input[name="sticker-pack-title"]')).toHaveValue('Telegram Cats');
  await expect(importPopup.locator('input[name="telegram-bot-token"]')).toHaveValue(token);
  await capturePopupScreenshot(page, testInfo, 'telegram-pack-ready-after-token-save-failure');

  await importPopup.locator('input[name="sticker-pack-short-name"]').fill('telegram_cats');
  await expect(importPopup.getByText('Link is available', {exact: true})).toBeVisible();
  await importPopup.getByLabel('I have the right to share this pack.').check();
  await importPopup.getByRole('button', {name: 'Import pack'}).click();
  await expect.poll(() => page.evaluate(() => window.popupSandbox.calls()
    .filter((call) => call.manager === 'appStickersManager' && call.method === 'createStickerSet').length)).toBe(1);
});

test('shows a redacted Telegram Bot API error and does not upload a failed pack', async({page}) => {
  const token = `123456789:${'Y'.repeat(35)}`;
  const consoleMessages: string[] = [];
  page.on('console', (message) => consoleMessages.push(message.text()));
  await page.route('https://api.telegram.org/**', async(route) => {
    await route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({ok: false, description: `Unauthorized ${token}`})
    });
  });

  const importPopup = await openSandboxStory(page, 'stickerPackImport');
  await importPopup.locator('input[name="telegram-pack-link"]').fill('https://t.me/addstickers/MissingPack');
  await importPopup.locator('input[name="telegram-bot-token"]').fill(token);
  await importPopup.getByRole('button', {name: 'Download from Telegram'}).click();
  await expect(importPopup.getByRole('alert')).toContainText('Unauthorized [redacted]');

  expect(await page.evaluate(() => window.popupSandbox.calls()
    .filter((call) => call.manager === 'appStickersManager' && call.method === 'createStickerSet'))).toEqual([]);
  expect(consoleMessages.join('\n')).not.toContain(token);
});

test('does not show the import controls when sticker import is disabled', async({page}, testInfo) => {
  const importPopup = await openSandboxStory(page, 'stickerPackImportOff');

  await expect(importPopup.getByText('Sticker pack import is turned off on this server.', {exact: true})).toBeVisible();
  await expect(importPopup.getByRole('button', {name: 'Import pack'})).toBeDisabled();
  expect(await page.evaluate(() => window.popupSandbox.calls()
    .filter((call) => call.manager === 'appStickersManager' && call.method === 'createStickerSet'))).toEqual([]);
  await capturePopupScreenshot(page, testInfo, 'sticker-import-disabled-mode');
});

test('shows the import configuration failure instead of enabling the flow', async({page}, testInfo) => {
  const importPopup = await openSandboxStory(page, 'stickerPackImportConfigFailed');

  await expect(importPopup.getByText('Couldn’t check whether sticker pack import is available.', {exact: true})).toBeVisible();
  await expect(importPopup.getByRole('button', {name: 'Try again'})).toBeVisible();
  await expect(importPopup.getByRole('button', {name: 'Import pack'})).toBeDisabled();
  await capturePopupScreenshot(page, testInfo, 'sticker-import-config-error');
});

test('uses a sticker set short name error and only displays API error codes', async({page}, testInfo) => {
  const importPopup = await openSandboxStory(page, 'stickerPackImportErrors');
  const folder = testInfo.outputPath('api-error-pack');
  mkdirSync(folder, {recursive: true});
  writeFileSync(join(folder, 'cat.webp'), Buffer.from([1, 2, 3]));

  await importPopup.locator('input[name="sticker-pack-title"]').fill('Imported Pack');
  await importPopup.locator('input[name="sticker-pack-short-name"]').fill('taken_name');
  await expect(importPopup.getByText('This short name is already taken.', {exact: true})).toBeVisible();
  await importPopup.locator('input[name="sticker-pack-short-name"]').fill('sandbox_imported');
  await expect(importPopup.getByText('Link is available', {exact: true})).toBeVisible();
  await importPopup.locator('input[webkitdirectory]').setInputFiles(folder);
  await importPopup.getByLabel('I have the right to share this pack.').check();
  await importPopup.getByRole('button', {name: 'Import pack'}).click();

  await expect(importPopup.getByText('Import failed: sticker set invalid', {exact: true})).toBeVisible();
  await capturePopupScreenshot(page, testInfo, 'sticker-import-api-error');
  await importPopup.getByRole('button', {name: 'Import pack'}).click();
  await expect(importPopup.getByText('Import failed: An error occurred. Please try again later.', {exact: true})).toBeVisible();
  await expect(importPopup.getByText('internal server detail', {exact: true})).toHaveCount(0);
  await capturePopupScreenshot(page, testInfo, 'sticker-import-generic-error');
});

test('copies an existing sticker set link using the canonical v1 format', async({page, context}) => {
  const stickerPopup = await openSandboxStory(page, 'stickers');
  const shareLink = await stickerPopup.locator('input[aria-label="Sticker pack link"]').inputValue();
  await expectV1StickerShareLink(
    page,
    shareLink,
    'sandbox_stickers'
  );
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], {origin: new URL(page.url()).origin});
  await stickerPopup.getByRole('button', {name: 'Copy Link'}).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(shareLink);
});

test('reports a share link lookup failure and hides its copy action', async({page}, testInfo) => {
  const stickerPopup = await openSandboxStory(page, 'stickersWithoutShareLinks');

  await expect(page.getByText('Couldn’t load the sticker set link. Check your connection and try again.')).toBeVisible();
  await expect(stickerPopup.locator('.sticker-set-share-links')).toHaveCount(0);
  await expect(stickerPopup.getByRole('button', {name: 'Copy Link'})).toHaveCount(0);
  await capturePopupScreenshot(page, testInfo, 'sticker-share-link-error');
});

test('rejects a compressed oversized zip entry while reading it in the worker', async({page}, testInfo) => {
  const archive = zipSync({'bomb.webp': new Uint8Array(4 * 1024 * 1024).fill(65)}, {level: 9});
  const forgedArchive = archive.slice();
  new DataView(forgedArchive.buffer, forgedArchive.byteOffset, forgedArchive.byteLength).setUint32(22, 0, true);
  const zipPath = testInfo.outputPath('compressed-bomb.zip');
  writeFileSync(zipPath, forgedArchive);

  await page.goto('/?popups=1');
  await page.waitForFunction(() => !!window.popupSandbox, null, {timeout: 30_000});
  await page.evaluate(() => window.popupSandbox.ready());
  expect(await openStory(page, 'stickerPackImport')).toBeNull();

  const importPopup = page.locator('.popup.active').last();
  await importPopup.locator('input[accept=".zip,application/zip"]').setInputFiles(zipPath);
  await expect(importPopup.getByText('A file inside this ZIP is larger than 512 KB.', {exact: true})).toBeVisible();
  await expect(importPopup.getByRole('button', {name: 'Import pack'})).toBeDisabled();
  await capturePopupScreenshot(page, testInfo, 'sticker-import-oversized-zip');
  expect(await page.evaluate(() => window.popupSandbox.calls()
    .filter((call) => call.manager === 'appStickersManager' && call.method === 'createStickerSet'))).toEqual([]);
});

/*
 * The promo slide of the premium/business popup is a `.tabs-tab` whose `active` class is set
 * imperatively by TransitionSlider, while its own `not-bottom` / header classes are reactive.
 * Binding both through `class=` made Solid rewrite className wholesale on the first scroll and
 * drop `active`, collapsing the popup to an empty grey sheet. Scrolling to the bottom is the only
 * way to see it, so it is asserted here rather than in the walk above.
 *
 * Only the business story is used: both popups share this slide, and it is the one whose feature
 * list overflows under the sandbox fixtures (`premium/boarding` gets a four-feature promo order
 * from the mock app config and fits without scrolling).
 */
test('premium/business keeps its content after scrolling to the bottom', async({page}) => {
  await page.goto('/?popups=1');
  await page.waitForFunction(() => !!window.popupSandbox, null, {timeout: 30_000});
  await page.evaluate(() => window.popupSandbox.ready());
  await page.evaluate(() => window.popupSandbox.open('premium/business'));

  const tab = page.locator('.popup-premium .premium-promo-tab');
  await expect(tab).toBeVisible({timeout: SHOWN_TIMEOUT});
  await expect(tab).toHaveClass(/\bactive\b/);

  const scrolled = await tab.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
    return el.scrollTop;
  });
  expect(scrolled, 'the promo slide should overflow enough to scroll').toBeGreaterThan(0);

  await expect(tab).toHaveClass(/\bactive\b/);
  await expect(tab.locator('.popup-body')).toBeVisible();
  await expect(tab.locator('.popup-premium-features-container .row').first()).toBeVisible();
  // The header only fades in once scrolled past 100px — proof the handler ran at all.
  await expect(tab.locator('.popup-header')).toHaveClass(/\bis-visible\b/);
});

/**
 * A message read in a group but not reacted to has one list, its readers'. The popup picks its first
 * list before the close button joins the strip of lists, and counted from the strip that button took
 * the only list for itself: the readers' tab was never chosen and the popup showed an empty sheet.
 */
test('reactedList/read shows who read the message', async({page}) => {
  await page.goto('/?popups=1');
  await page.waitForFunction(() => !!window.popupSandbox, null, {timeout: 30_000});
  await page.evaluate(() => window.popupSandbox.ready());
  await page.evaluate(() => window.popupSandbox.open('reactedList/read'));

  const rows = page.locator('.popup-reacted-list .tabs-tab.active .chatlist-chat');
  await expect(rows).toHaveCount(2, {timeout: SHOWN_TIMEOUT});
  await expect(rows.first()).toBeVisible();
});
