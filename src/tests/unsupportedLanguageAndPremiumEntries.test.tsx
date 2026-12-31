import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';
import {createStore} from 'solid-js/store';
import '@helpers/peerIdPolyfill';

// * the Settings list and the Language screen follow what the server offers

const mocks = vi.hoisted(() => {
  vi.stubGlobal('Worker', class Worker {});
  const state = {languages: [] as any[], appConfig: {} as any, refusal: ''};
  const managers: any = new Proxy({}, {
    get: (target: any, manager: string) => target[manager] ?? new Proxy({}, {
      get: (_, method: string) => (...args: any[]) => {
        if(args[0] === 'langpack.getLanguages') {
          return state.refusal ? Promise.reject({type: state.refusal}) : Promise.resolve(state.languages);
        }
        if(method === 'getAuthorizations') return Promise.resolve({authorizations: []});
        return Promise.resolve();
      }
    })
  });
  return {tab: undefined as any, collected: [] as Promise<any>[], state, managers};
});

vi.mock('@lib/rootScope', () => ({default: {myId: 1, premium: false, managers: mocks.managers, addEventListener: vi.fn(), removeEventListener: vi.fn()}}));
vi.mock('@lib/apiManagerProxy', () => ({default: {isPremiumPurchaseBlocked: async() => false, isPremiumFeaturesHidden: async() => false}}));
vi.mock('@lib/appImManager', () => ({default: {}}));
vi.mock('@components/sidebarLeft', () => ({default: {}}));
vi.mock('@components/sidebarRight', () => ({default: {}}));
vi.mock('@stores/appState', () => ({useAppConfig: () => mocks.state.appConfig, useAppState: () => [{appConfig: mocks.state.appConfig}], useIsFrozen: () => false}));
vi.mock('@stores/appSettings', () => ({useAppSettings: () => [{translations: {doNotTranslate: [] as string[], showInMenu: true, enabled: false}}, vi.fn()]}));
vi.mock('@stores/premium', () => ({default: () => () => false}));
vi.mock('@stores/stars', () => ({default: () => () => 0, hasTonTransactions: () => false}));
vi.mock('@components/chat/translation', () => ({pickLanguage: vi.fn()}));
vi.mock('@components/peerProfile', () => ({renderPeerProfile: () => document.createElement('div')}));
vi.mock('@lib/solidjs/hotReloadGuardProvider', () => ({default: (): null => null, hotReloadGuard: {tabs: new Proxy({}, {get: () => ({})})}}));
vi.mock('@lib/lottie/lottieLoader', () => ({default: {loadLottieWorkers: vi.fn()}}));
vi.mock('@components/popups/lazyMyQrCode', () => ({default: vi.fn()}));
vi.mock('@components/popups/sendGiftPicker', () => ({default: vi.fn()}));
vi.mock('@components/popups/logOut', () => ({default: vi.fn()}));
vi.mock('@components/buttonMenuToggle', () => ({default: () => document.createElement('button')}));
vi.mock('@components/sidebarLeft/settingsSearchResults', () => ({default: (): null => null}));
vi.mock('@components/scrollable2', () => ({default: (props: any) => props.children}));
vi.mock('@components/transition', () => ({default: () => vi.fn()}));
vi.mock('@components/solidJsTabs', () => ({}));
vi.mock('@components/solidJsTabs/tabs', () => ({}));
vi.mock('@components/solidJsTabs/superTabProvider', () => ({useSuperTab: () => [mocks.tab]}));
vi.mock('@components/solidJsTabs/promiseCollector', () => ({usePromiseCollector: () => ({collect: (promise: Promise<any>) => mocks.collected.push(promise)})}));

import ApiManagerMethods from '@appManagers/apiManagerMethods';
import ListenerSetter from '@helpers/listenerSetter';
import {getMiddleware} from '@helpers/middleware';
import I18n from '@lib/langPack';
import Language from '@components/sidebarLeft/tabs/language';
import Settings from '@components/sidebarLeft/tabs/settings';

let dispose: VoidFunction;

// * the pack kept from before these strings, so that they are read from the bundled one
const previousPack = {_: 'langPackDifference' as const, lang_code: 'en', from_version: 0, version: 1, strings: [] as any[]};
beforeEach(() => {
  vi.spyOn(I18n, 'getCacheLangPack').mockResolvedValue(previousPack);
  vi.spyOn(I18n, 'saveLangPack').mockResolvedValue(previousPack);
});

afterEach(() => {
  dispose();
  I18n.strings.clear();
  document.body.replaceChildren();
  mocks.state.languages = [];
  mocks.state.appConfig = {};
  mocks.state.refusal = '';
  mocks.collected.length = 0;
});

const english = {_: 'langPackLanguage', lang_code: 'en', name: 'English', native_name: 'English', pFlags: {}};

const show = async(screen: () => any) => {
  vi.spyOn(I18n, 'getCacheLangPackAndApply').mockResolvedValue({lang_code: 'en'} as any);
  const [container, header, content, scrollable] = [0, 1, 2, 3].map(() => document.createElement('div'));
  container.append(header, content);
  document.body.append(container);
  mocks.tab = {
    container, header, content, scrollable,
    managers: mocks.managers,
    listenerSetter: new ListenerSetter(),
    middlewareHelper: getMiddleware(),
    slider: {}
  };
  const root = document.createElement('div');
  container.append(root);
  dispose = render(screen, root);
  await Promise.all(mocks.collected);
  await new Promise((resolve) => setTimeout(resolve, 0));
  return container;
};

// * without the values a row shows at its end
const titles = (container: HTMLElement) => Array.from(container.querySelectorAll('.row-title:not(.row-title-right)'), (title) => title.textContent).filter(Boolean);

it('Settings offers no Premium, Business or gift', async() => {
  const container = await show(() => <Settings />);

  expect(titles(container)).toContain('AccountSettings.Notifications');
  for(const title of ['Premium.Boarding.Title', 'TelegramBusiness', 'Chat.Menu.SendGift']) {
    expect(titles(container)).not.toContain(title);
  }
});

it('Settings has no Language entry when the server offers no language and no translation', async() => {
  const container = await show(() => <Settings />);

  expect(titles(container).join()).not.toContain('AccountSettings.Language');
});

it.each([
  ['a language', [english], {}],
  ['translation', [], {translations_manual_enabled: 'enabled'}],
  ['translation of whole chats alone', [], {translations_auto_enabled: 'enabled'}]
])('Settings has a Language entry when the server offers %s', async(_, languages, appConfig) => {
  mocks.state.languages = languages;
  mocks.state.appConfig = appConfig;

  const container = await show(() => <Settings />);

  expect(titles(container).join()).toContain('AccountSettings.Language');
});

it('the Language screen lists languages without translation switches while translation is off', async() => {
  mocks.state.languages = [english];

  const container = await show(() => <Language />);

  expect(titles(container)).toEqual(['English']);
});

it('the Language screen has the switches and no empty list while translation is on', async() => {
  mocks.state.appConfig = {translations_manual_enabled: 'enabled', translations_auto_enabled: 'enabled'};

  const container = await show(() => <Language />);

  expect(titles(container)).toEqual(['ShowTranslateButton', 'ShowTranslateChatButton', 'DoNotTranslate']);
  expect(container.querySelector('input[type="radio"]')).toBeNull();
  expect(container.querySelector('form')).toBeNull();
  expect(container.textContent).not.toContain('Premium');
});

// * a server with no pack for the web app refuses the question instead of answering with an empty list
it('Settings has no Language entry when the server has no language pack for the web app', async() => {
  mocks.state.refusal = 'LANG_PACK_INVALID';

  const container = await show(() => <Settings />);

  expect(titles(container).join()).not.toContain('AccountSettings.Language');
});

it('the Language screen still opens with its switches when the server has no language pack for the web app', async() => {
  mocks.state.refusal = 'LANG_PACK_INVALID';
  mocks.state.appConfig = {translations_manual_enabled: 'enabled'};

  const container = await show(() => <Language />);

  expect(titles(container)).toEqual(['ShowTranslateButton', 'DoNotTranslate']);
});

// * the exclusions hold for both kinds of translation, so they stay editable while either is on
it.each([
  ['whole chats alone', {translations_auto_enabled: 'enabled'}, ['ShowTranslateChatButton', 'DoNotTranslate']],
  ['single messages alone', {translations_manual_enabled: 'enabled'}, ['ShowTranslateButton', 'DoNotTranslate']]
])('the Language screen follows each switch on its own: %s', async(_, appConfig, expected) => {
  mocks.state.appConfig = appConfig;

  const container = await show(() => <Language />);

  expect(titles(container)).toEqual(expected);
});

it.each([
  ['with a language', [english], ['English']],
  ['with no language', [], []]
])('the Language screen keeps its list and offers a retry for the switches while the config cannot be loaded, %s', async(_, languages, listed) => {
  const [appConfig, setAppConfig] = createStore<Record<string, string>>({});
  mocks.state.appConfig = appConfig;
  mocks.state.languages = languages;
  const getAppConfig = vi.fn()
  .mockRejectedValueOnce({type: 'INTERNAL'})
  .mockImplementation(async() => setAppConfig({translations_manual_enabled: 'enabled'}));
  mocks.managers.apiManager = {getAppConfig, invokeApiCacheable: async() => mocks.state.languages};
  vi.spyOn(console, 'error').mockImplementation(() => {});

  try {
    const container = await show(() => <Language />);

    await vi.waitFor(() => expect(retryButton(container)).toBeDefined());
    expect(container.textContent).toContain('Couldn\'t load the translation settings.');
    expect(container.textContent).not.toContain('load the languages');
    expect(container.textContent).not.toContain('available on this server');
    expect(titles(container)).toEqual(listed);

    retryButton(container).click();

    await vi.waitFor(() => expect(titles(container)).toEqual(['ShowTranslateButton', 'DoNotTranslate', ...listed]));
    expect(retryButton(container)).toBeUndefined();
    expect(container.textContent).not.toContain('translation settings');
  } finally {
    delete mocks.managers.apiManager;
  }
});

const retryButton = (container: HTMLElement) => Array.from(container.querySelectorAll('button')).find((button) => button.textContent.includes('Try again'));

/** The real request cache, which keeps a refused request, over a server that answers with `invokeApi` */
const useRequestCache = (invokeApi: () => Promise<unknown>) => {
  // * a config is kept already, so the list is all that is asked for
  mocks.state.appConfig = {translations_manual_enabled: 'disabled'};
  mocks.managers.apiManager = Object.assign(Object.create(ApiManagerMethods.prototype), {apiPromisesCacheable: {}, invokeApi});
  vi.spyOn(console, 'error').mockImplementation(() => {});
};

it('a language list that failed to load offers a retry, worded though the kept pack is older, and asks the server again', async() => {
  const invokeApi = vi.fn()
  .mockRejectedValueOnce({type: 'INTERNAL'})
  .mockResolvedValue([english]);
  useRequestCache(invokeApi);

  try {
    const container = await show(() => <Language />);
    // * a failure is never silent
    expect(console.error).toHaveBeenCalledWith(expect.any(String), {type: 'INTERNAL'});

    await vi.waitFor(() => expect(retryButton(container)).toBeDefined());
    expect(container.textContent).toContain('Couldn\'t load the languages.');
    expect(container.textContent).not.toContain('Teagram.');
    expect(titles(container)).toEqual([]);

    retryButton(container).click();

    await vi.waitFor(() => expect(titles(container)).toEqual(['English']));
    expect(invokeApi).toHaveBeenCalledTimes(2);
    expect(container.textContent).not.toContain('load the languages');
  } finally {
    delete mocks.managers.apiManager;
  }
});

it('a retry that finds no language, with translation off, says so and takes the Language row out of Settings', async() => {
  // * Settings and the screen ask one after the other, and both fail
  useRequestCache(vi.fn()
  .mockRejectedValueOnce({type: 'INTERNAL'})
  .mockRejectedValueOnce({type: 'INTERNAL'})
  .mockRejectedValue({type: 'LANG_PACK_INVALID'}));

  try {
    // * Settings stays up under the screen, and is what going back shows
    const settings = await show(() => <Settings />);
    expect(titles(settings).join()).toContain('AccountSettings.Language');
    const disposeSettings = dispose;

    const language = await show(() => <Language />);
    await vi.waitFor(() => expect(retryButton(language)).toBeDefined());
    retryButton(language).click();

    await vi.waitFor(() => expect(language.textContent).toContain('This feature isn\'t available on this server.'));
    expect(titles(settings).join()).not.toContain('AccountSettings.Language');
    disposeSettings();
  } finally {
    delete mocks.managers.apiManager;
  }
});
