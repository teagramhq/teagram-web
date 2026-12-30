import {afterAll, afterEach, beforeEach, expect, it, vi} from 'vitest';
import '@helpers/peerIdPolyfill';

// * what the popups of a gift in an old message offer of the things the server cannot do

const featureUnavailable = vi.hoisted(() => vi.fn());
const mocks = vi.hoisted(() => {
  vi.stubGlobal('Worker', class Worker {
    addEventListener() {}
    removeEventListener() {}
    postMessage() {}
    start() {}
  });
  vi.stubGlobal('fetch', () => new Promise(() => {}));
  Object.defineProperty(window, 'matchMedia', {configurable: true, value: () => ({matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}})});
  return {showSendGiftPopup: vi.fn()};
});

vi.mock('@components/popups/sendGift', () => ({default: mocks.showSendGiftPopup}));
vi.mock('@components/toast', () => ({toast: vi.fn(), toastNew: vi.fn(), hideToast: vi.fn()}));
vi.mock('@components/featureUnavailableToast', () => ({default: featureUnavailable}));
vi.mock('@components/wrappers/sticker', () => ({StickerTsx: (): null => null, default: (): null => null}));
vi.mock('@stores/appState', async(importOriginal) => ({
  ...await importOriginal<typeof import('@stores/appState')>(),
  useAppConfig: () => ({}),
  useAppState: () => [{appConfig: {}}]
}));
vi.mock('@lib/apiManagerProxy', () => ({default: {
  addEventListener: vi.fn(),
  getState: vi.fn(async() => ({})),
  getPeer: (): undefined => undefined,
  getUser: (): undefined => undefined,
  getChat: (): undefined => undefined
}}));
vi.mock('@components/stargifts/stargiftBackdrop', () => ({StarGiftBackdrop: (): null => null, default: (): null => null}));
vi.mock('@lib/appImManager', () => ({default: {}}));
vi.mock('@components/sidebarLeft', () => ({default: {}}));
vi.mock('@components/sidebarRight', () => ({default: {}}));

import showStarGiftInfoPopup from '@components/popups/starGiftInfo';
import showStarGiftValuePopup from '@components/popups/starGiftValue';
import showStarGiftWearPopup from '@components/popups/starGiftWear';
import {myStarGift, myUniqueStarGift, starGiftValueInfo} from '@components/popupSandbox/fixtures';
import rootScope from '@lib/rootScope';

/** Anything asked of it is there, and every call of it resolves to nothing */
const anything = (): any => new Proxy(function() {}, {
  get: (_, key) => key === 'then' ? undefined : key === Symbol.toPrimitive ? () => '' : anything(),
  apply: () => Promise.resolve(undefined)
});

beforeEach(() => {
  mocks.showSendGiftPopup.mockClear();
  featureUnavailable.mockClear();
  rootScope.myId = myStarGift.ownerId;
  rootScope.managers = anything();
});

afterEach(() => {
  document.body.replaceChildren();
});

// * an opened popup leaves timers behind, which want the page still there
afterAll(() => new Promise((resolve) => setTimeout(resolve, 1000)));

const popup = async(selector: string) => {
  await vi.waitFor(() => expect(document.querySelector(selector)).not.toBeNull());
  return document.querySelector<HTMLElement>(selector);
};

it('a received gift names its sender, with no button to send one back', async() => {
  showStarGiftInfoPopup({gift: myStarGift});
  const info = await popup('.popup-star-gift-info');

  expect(info.textContent).toContain('StarGiftFromShort');
  expect(info.textContent).not.toContain('StarGiftSendInline');
});

it('an attribute of a collectible gift says the server does not have the feature', async() => {
  // * the server has no gift values either, and the gift still opens
  const getGiftValue = vi.fn(async() => { throw {type: 'INPUT_METHOD_INVALID'}; });
  const appGiftsManager = new Proxy({getGiftValue} as any, {
    get: (target, name: string) => target[name] ?? anything()
  });
  rootScope.managers = new Proxy({appGiftsManager} as any, {
    get: (target, name: string) => target[name] ?? anything()
  });

  showStarGiftInfoPopup({gift: myUniqueStarGift});
  const info = await popup('.popup-star-gift-info');

  info.querySelector<HTMLElement>('.popup-star-gift-info-attribute-clickable').click();

  expect(getGiftValue).toHaveBeenCalled();
  expect(mocks.showSendGiftPopup).not.toHaveBeenCalled();
  expect(featureUnavailable).toHaveBeenCalled();
});

it('the value of a collectible gift offers no gifts on sale', async() => {
  showStarGiftValuePopup({gift: myUniqueStarGift, value: starGiftValueInfo});
  const value = await popup('[aria-label="StarGiftValue"]');

  expect(value.textContent).toContain('StarGiftValueAboutLastTelegram');
  expect(value.textContent).not.toContain('StarGiftViewResaleTelegram');
  // * nothing is listed on Fragment either: no button, and no room kept for one
  expect(value.querySelector('.popup-footer')).toBeNull();
});

it('a channel that would have to be boosted to wear a gift says the server does not have the feature', async() => {
  const invokeApiSingleProcess = vi.fn(async() => { throw {type: 'BOOSTS_REQUIRED'}; });
  rootScope.managers = new Proxy({apiManager: {invokeApiSingleProcess}} as any, {
    get: (target, name: string) => target[name] ?? anything()
  });

  showStarGiftWearPopup({gift: myUniqueStarGift, peerId: -7 as PeerId});
  await vi.waitFor(() => expect(document.querySelector('.popup-footer button')).not.toBeNull());
  document.querySelector<HTMLElement>('.popup-footer button').click();

  await vi.waitFor(() => expect(featureUnavailable).toHaveBeenCalled());
  expect(invokeApiSingleProcess).toHaveBeenCalled();
});

it('opening a collectible gift of my own asks for no gifts on sale', async() => {
  const getStarGiftOptions = vi.fn(async(): Promise<any[]> => []);
  const appGiftsManager = new Proxy({getStarGiftOptions} as any, {
    get: (target, name: string) => target[name] ?? anything()
  });
  rootScope.managers = new Proxy({appGiftsManager} as any, {
    get: (target, name: string) => target[name] ?? anything()
  });
  rootScope.myId = myUniqueStarGift.ownerId;

  showStarGiftInfoPopup({gift: myUniqueStarGift});
  await popup('.popup-star-gift-info');

  expect(getStarGiftOptions).not.toHaveBeenCalled();
});
