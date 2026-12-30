import {afterEach, expect, it, vi} from 'vitest';
import {render} from 'solid-js/web';
import '@helpers/peerIdPolyfill';

// * what Settings offers of the things the server cannot do: notifications and privacy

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
    getPasskeys: {passkeys: []}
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
  return {tab: undefined as any, managers, calls};
});

vi.mock('@lib/rootScope', () => ({default: {myId: 1, premium: false, managers: mocks.managers, addEventListener: vi.fn(), removeEventListener: vi.fn()}}));
vi.mock('@lib/apiManagerProxy', () => ({default: {isPremiumFeaturesHidden: async() => false}}));
vi.mock('@lib/appImManager', () => ({default: {}}));
vi.mock('@components/sidebarLeft', () => ({default: {}}));
vi.mock('@components/sidebarRight', () => ({default: {}}));
vi.mock('@lib/getProxiedManagers', () => ({createProxiedManagersForAccount: () => mocks.managers}));
vi.mock('@stores/appSettings', () => ({useAppSettings: () => [{notifications: {}}, vi.fn()], appSettings: {}}));
vi.mock('@stores/contentSettings', () => ({default: () => ({sensitiveCanChange: () => false})}));
vi.mock('@components/popups/ageVerification', () => ({default: vi.fn()}));
vi.mock('@components/popups/passkey', () => ({default: vi.fn()}));
vi.mock('@components/wrappers/mediaSpoiler', () => ({clearSensitiveSpoilers: vi.fn()}));
vi.mock('@components/sidebarLeft/tabs/changeLoginEmail', () => ({openChangeLoginEmailTab: vi.fn()}));
vi.mock('@components/emailVerification', () => ({wrapEmailPattern: (): string => ''}));
vi.mock('@components/solidJsTabs/superTabProvider', () => ({useSuperTab: () => [mocks.tab]}));
vi.mock('@components/solidJsTabs/promiseCollector', () => ({usePromiseCollector: () => ({collect: (): void => undefined})}));
vi.mock('@lib/solidjs/hotReloadGuard', () => ({useHotReloadGuard: () => ({uiNotificationsManager: {}})}));
vi.mock('@lib/solidjs/hotReloadGuardProvider', () => ({hotReloadGuard: {tabs: {}}}));

import ListenerSetter from '@helpers/listenerSetter';
import {getMiddleware} from '@helpers/middleware';
import Notifications from '@components/sidebarLeft/tabs/notifications';
import PrivacyAndSecurity from '@components/sidebarLeft/tabs/privacyAndSecurity';

let dispose: VoidFunction;

afterEach(() => {
  dispose();
  document.body.replaceChildren();
  mocks.calls.length = 0;
});

const show = async(screen: () => any) => {
  const container = document.createElement('div');
  document.body.append(container);
  mocks.tab = {
    container,
    managers: mocks.managers,
    listenerSetter: new ListenerSetter(),
    middlewareHelper: getMiddleware(),
    eventListener: {addEventListener: vi.fn()},
    payload: {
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

it('Privacy has no default auto-delete timer, cloud drafts or payment info', async() => {
  const container = await show(() => <PrivacyAndSecurity />);

  expect(titles(container)).toContain('BlockedUsers');
  expect(container.textContent).not.toContain('AutoDeleteMessages');
  expect(container.textContent).not.toContain('PrivacyDeleteCloudDrafts');
  expect(container.textContent).not.toContain('PrivacyPayments');
  expect(mocks.calls).not.toContain('getDefaultAutoDeletePeriod');
});
