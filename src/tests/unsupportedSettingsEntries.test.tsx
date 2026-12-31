import {afterEach, expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';
import '@helpers/peerIdPolyfill';

// * what Settings offers of the things the server cannot do

const mocks = vi.hoisted(() => {
  vi.stubGlobal('Worker', class Worker {});
  const answers: {[method: string]: any} = {
    getNotifySettings: {_: 'peerNotifySettings'},
    getReactionsNotifySettings: {_: 'reactionsNotifySettings', sound: {_: 'notificationSoundDefault'}},
    getContactSignUpNotification: true,
    getPrivacy: [],
    getBlocked: {count: 0, peerIds: []},
    getState: {pFlags: {}, settings: {}},
    getDefaultAutoDeletePeriod: 0,
    getWebAuthorizations: [],
    getAppConfig: {},
    getPasskeys: {passkeys: []},
    getAuthorizations: {authorizations: [{_: 'authorization', hash: 0, pFlags: {current: true}}]},
    getWallPapers: [],
    getQuickReaction: {_: 'availableReaction'},
    getAllStickers: {_: 'messages.allStickers', sets: []}
  };
  const calls: string[] = [];
  const managers = new Proxy({}, {
    get: (_, manager: string) => new Proxy({}, {
      get: (_, method: string) => (..._args: any[]) => {
        calls.push(method);
        return Promise.resolve(answers[method]);
      }
    })
  });
  return {tab: undefined as any, managers, calls, answers};
});

vi.mock('@lib/rootScope', () => ({default: {myId: 1, premium: false, managers: mocks.managers, addEventListener: vi.fn(), removeEventListener: vi.fn()}}));
vi.mock('@lib/apiManagerProxy', () => ({default: {isPremiumFeaturesHidden: async() => false, isPremiumPurchaseBlocked: async() => false, getState: async() => ({settings: {}}), addEventListener: vi.fn()}}));
vi.mock('@lib/appImManager', () => ({default: {}}));
vi.mock('@components/sidebarLeft', () => ({default: {}}));
vi.mock('@components/sidebarRight', () => ({default: {}}));
vi.mock('@lib/getProxiedManagers', () => ({createProxiedManagersForAccount: () => mocks.managers}));
vi.mock('@stores/appSettings', () => ({useAppSettings: () => [{notifications: {}, stickers: {suggest: 'all'}, emoji: {}}, vi.fn()], appSettings: {}}));
vi.mock('@stores/contentSettings', () => ({default: () => ({sensitiveCanChange: () => false})}));
vi.mock('@components/popups/ageVerification', () => ({default: vi.fn()}));
vi.mock('@components/popups/passkey', () => ({default: vi.fn()}));
vi.mock('@components/wrappers/mediaSpoiler', () => ({clearSensitiveSpoilers: vi.fn()}));
vi.mock('@components/sidebarLeft/tabs/changeLoginEmail', () => ({openChangeLoginEmailTab: vi.fn()}));
vi.mock('@components/emailVerification', () => ({wrapEmailPattern: (): string => ''}));
vi.mock('@components/solidJsTabs/superTabProvider', () => ({useSuperTab: () => [mocks.tab]}));
vi.mock('@components/solidJsTabs/promiseCollector', () => ({usePromiseCollector: () => ({collect: (): void => undefined})}));
vi.mock('@lib/solidjs/hotReloadGuard', () => ({
  useHotReloadGuard: () => ({
    uiNotificationsManager: {},
    appImManager: {},
    appSidebarLeft: {},
    lottieLoader: {},
    showPremiumPopup: vi.fn(),
    usePremium: () => () => false
  })
}));
vi.mock('@components/call/microphoneLevelMeter', () => ({default: (): null => null}));
vi.mock('@components/call/cameraSection', () => ({default: (): null => null}));
vi.mock('@components/call/callDeviceSettings', () => ({CallDeviceRow: (): null => null, useCallDeviceSettings: () => ({deviceId: (): string => ''})}));
vi.mock('@helpers/themeController', () => ({default: {getTheme: () => ({}), getThemeSettings: (): undefined => undefined}}));
vi.mock('@lib/chatBackgroundStore', () => ({default: {getCachedWallPapers: (): undefined => undefined, setCachedWallPapers: vi.fn()}}));
vi.mock('@components/popups/stickers', () => ({default: vi.fn()}));
vi.mock('@components/popups/stickerPackImport', () => ({default: vi.fn()}));
vi.mock('@components/reactionStickerPreview', () => ({default: (): null => null}));
vi.mock('@components/wrappers/stickerSetThumb', () => ({default: vi.fn()}));
vi.mock('@lib/solidjs/hotReloadGuardProvider', () => ({hotReloadGuard: {tabs: {}}}));

import ListenerSetter from '@helpers/listenerSetter';
import {getMiddleware} from '@helpers/middleware';
import Notifications from '@components/sidebarLeft/tabs/notifications';
import PrivacyAndSecurity from '@components/sidebarLeft/tabs/privacyAndSecurity';
import Session from '@components/sidebarLeft/tabs/session';
import SpeakersAndCamera from '@components/sidebarLeft/tabs/speakersAndCamera';
import ChatBackground from '@components/sidebarLeft/tabs/background';
import StickersAndEmoji from '@components/sidebarLeft/tabs/stickersAndEmoji';
import ChatFolders from '@components/sidebarLeft/tabs/chatFolders';
import LastSeen from '@components/sidebarLeft/tabs/privacy/lastSeen';

let dispose: VoidFunction;

afterEach(() => {
  dispose();
  document.body.replaceChildren();
  mocks.calls.length = 0;
});

const show = async(screen: () => any, payload?: any) => {
  const [container, header, scrollable] = [0, 1, 2].map(() => document.createElement('div'));
  container.append(header, scrollable);
  document.body.append(container);
  mocks.tab = {
    container, header, scrollable,
    managers: mocks.managers,
    listenerSetter: new ListenerSetter(),
    middlewareHelper: getMiddleware(),
    eventListener: {addEventListener: vi.fn()},
    payload: payload || {
      webAuthorizations: Promise.resolve([]),
      appConfig: Promise.resolve({}),
      globalPrivacy: Promise.resolve({_: 'globalPrivacySettings', pFlags: {}})
    },
    slider: {}
  };
  dispose = render(screen, container);
  await new Promise((resolve) => setTimeout(resolve, 0));
  return container;
};

const titles = (container: HTMLElement) => Array.from(container.querySelectorAll('.row-title'), (title) => title.textContent);

it('Notifications has no reactions or contact-joined switches', async() => {
  const container = await show(() => <Notifications />);

  expect(titles(container)).toContain('NotificationsForPrivateChats');
  expect(container.textContent).not.toContain('Reactions');
  expect(container.textContent).not.toContain('ContactJoined');
  expect(mocks.calls).not.toContain('getReactionsNotifySettings');
  expect(mocks.calls).not.toContain('getContactSignUpNotification');
});

it('Privacy offers Last Seen and no other privacy rule', async() => {
  const container = await show(() => <PrivacyAndSecurity />);

  const rows = titles(container.querySelector('.privacy-navigation-container'));
  expect(rows).toEqual(['LastSeenTitle']);
});

it('Last Seen offers who may see it, and no Hide Read Time', async() => {
  mocks.answers.getPrivacy = [{_: 'privacyValueAllowContacts'}];

  const container = await show(() => <LastSeen />);
  mocks.answers.getPrivacy = [];

  expect(titles(container)).toEqual(expect.arrayContaining(['PrivacySettingsController.Everbody', 'PrivacySettingsController.MyContacts', 'PrivacySettingsController.Nobody']));
  expect(container.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.closest('.row').textContent).toContain('PrivacySettingsController.MyContacts');
  expect(container.textContent).not.toContain('HideReadTime');
});

it('Privacy has no default auto-delete timer, cloud drafts or payment info', async() => {
  const container = await show(() => <PrivacyAndSecurity />);

  expect(titles(container)).toContain('BlockedUsers');
  expect(container.textContent).not.toContain('AutoDeleteMessages');
  expect(container.textContent).not.toContain('PrivacyDeleteCloudDrafts');
  expect(container.textContent).not.toContain('PrivacyPayments');
  expect(mocks.calls).not.toContain('getDefaultAutoDeletePeriod');
});

it.each([true, false])('a session (current: %s) has no switches for accepting calls or secret chats', async(current) => {
  const container = await show(() => <Session />, {
    authorization: {_: 'authorization', hash: current ? 0 : '1', pFlags: current ? {current: true} : {}, date_active: 1, date_created: 1, app_name: 'Teagram', app_version: '1'}
  });

  expect(container.textContent).toContain('AuthSessions.View.Application');
  expect(container.textContent).not.toContain('AuthSessions.View.AcceptTitle');
  expect(container.querySelector('input[type="checkbox"]')).toBeNull();
});

it('Speakers and Camera has no switch for accepting calls', async() => {
  const container = await show(() => <SpeakersAndCamera />);

  expect(container.textContent).toContain('CallSettings.InputSection');
  expect(container.textContent).not.toContain('CallSettings.AcceptCalls');
});

it('Chat Wallpaper offers colours, with no upload and no pictures', async() => {
  const container = await show(() => <ChatBackground />);

  expect(container.textContent).toContain('SetColor');
  expect(container.textContent).not.toContain('ChatBackground.UploadWallpaper');
  expect(container.textContent).not.toContain('ChatBackground.Blur');
  expect(container.querySelector('.search-super-content-media-grid')).toBeNull();
});

it('Stickers and Emoji has no quick reaction', async() => {
  const container = await show(() => <StickersAndEmoji />);

  expect(container.textContent).toContain('Stickers.SuggestStickers');
  expect(container.textContent).not.toContain('DoubleTapSetting');
  expect(mocks.calls).not.toContain('getQuickReaction');
});

it('Chat Folders has no switch for folder tags', async() => {
  const container = await show(() => <ChatFolders />, {
    filters: Promise.resolve([]),
    suggestedFilters: Promise.resolve([]),
    animationData: new Promise(() => {})
  });

  expect(container.textContent).toContain('FiltersView');
  expect(container.textContent).not.toContain('FolderShowTags');
});
