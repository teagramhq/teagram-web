import {afterEach, expect, test, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  switchAccount: vi.fn().mockResolvedValue('reload'),
  dispatchEventSingle: vi.fn(),
  notificationSwitch: vi.fn(),
  openAfterAccountSwitch: vi.fn(),
  openDialogsAfterAccountSwitch: vi.fn(),
  resetNavigation: vi.fn(),
  resetPlayback: vi.fn(),
  accountGet: vi.fn(),
  accountHolds: vi.fn(),
  accountIsSignedIn: vi.fn(),
  reload: vi.fn(),
  createAccountUrl: vi.fn(() => new URL('/?account=2', 'https://app.test')),
  setCurrentAccount: vi.fn(),
  bindManagers: vi.fn(),
  replaceAppState: vi.fn()
}));

vi.mock('@config/debug', async(importOriginal) => ({...await importOriginal<typeof import('@config/debug')>(), MOUNT_CLASS_TO: undefined}));
vi.mock('@config/modes', async(importOriginal) => {
  const actual = await importOriginal<typeof import('@config/modes')>();
  return {...actual, default: {...actual.default, a11y: false}};
});
vi.mock('@lib/accounts/createAppURLForAccount', () => ({createAppURLForAccount: mocks.createAccountUrl}));
vi.mock('@lib/accounts/getCurrentAccount', () => ({getCurrentAccount: vi.fn(() => 1), setAccountSwitchingTo: vi.fn(), setCurrentAccount: mocks.setCurrentAccount}));
vi.mock('@lib/accounts/accountController', () => ({default: {
  get: mocks.accountGet,
  holds: mocks.accountHolds,
  isSignedIn: mocks.accountIsSignedIn
}}));
vi.mock('@lib/accounts/bindManagersToAccount', () => ({bindManagersToSession: mocks.bindManagers}));
vi.mock('@stores/appState', () => ({replaceAppStateSilent: mocks.replaceAppState}));
vi.mock('@lib/apiManagerProxy', () => ({default: {switchAccount: mocks.switchAccount}}));
vi.mock('@helpers/toggleStorages', () => ({default: vi.fn()}));
vi.mock('@lib/webPushApiManager', () => ({default: {unsubscribe: vi.fn()}}));
vi.mock('@lib/appImManager', () => ({default: {closeForAccountSwitch: vi.fn(), openAfterAccountSwitch: mocks.openAfterAccountSwitch}}));
vi.mock('@lib/appDialogsManager', () => ({default: {closeForAccountSwitch: vi.fn(), openAfterAccountSwitch: mocks.openDialogsAfterAccountSwitch}}));
vi.mock('@lib/rootScope', () => ({default: {dispatchEventSingle: mocks.dispatchEventSingle, premium: false, myId: 1}}));
vi.mock('@lib/singleInstance', () => ({default: {onAccountSwitch: vi.fn()}}));
vi.mock('@lib/uiNotificationsManager', () => ({default: {onAccountSwitch: mocks.notificationSwitch}}));
vi.mock('@components/sidebarLeft', () => ({default: {
  sidebarEl: {append: vi.fn(), querySelector: () => ({classList: {remove: vi.fn(), add: vi.fn()}})},
  closeEverythingInside: vi.fn(),
  initNavigation: vi.fn()
}}));
vi.mock('@components/sidebarRight', () => ({default: {closeAllTabs: vi.fn(), hide: vi.fn()}}));
vi.mock('@components/appNavigationController', () => ({default: {
  findItemByType: vi.fn(() => undefined),
  removeItem: vi.fn(),
  resetForAccountSwitch: mocks.resetNavigation,
  reload: mocks.reload
}}));
vi.mock('@components/appMediaPlaybackController', () => ({default: {resetForAccountSwitch: mocks.resetPlayback}}));
vi.mock('@lib/calls/callAccount', () => ({hasCallInTab: vi.fn(() => false)}));
vi.mock('@components/popups/indexTsx', () => ({default: {POPUPS: []}}));
vi.mock('@components/mediaViewer/rtmp', () => ({AppMediaViewerRtmp: class {static activeInstance: unknown;}}));
vi.mock('@components/browser', () => ({closeInAppBrowser: vi.fn()}));
vi.mock('@components/toast', () => ({hideToast: vi.fn()}));
vi.mock('@components/mediaEditor/openEditors', () => ({closeAllMediaEditors: vi.fn()}));
vi.mock('@components/slider', () => ({whenTabsDestroyed: Promise.resolve()}));
vi.mock('@helpers/contextMenuController', () => ({default: {close: vi.fn()}}));
vi.mock('@helpers/tooltipController', () => ({default: {closeAll: vi.fn()}}));
vi.mock('@lib/passcode/deferredIsUsingPasscode', () => ({default: {}}));
vi.mock('@lib/passcode/keyHandoff', () => ({saveEncryptionKeyForHandoff: vi.fn()}));
vi.mock('@components/wrappers/getPeerTitle', () => ({default: vi.fn(() => Promise.resolve('Account'))}));
vi.mock('@lib/langPack', () => ({i18n: vi.fn(() => 'Switched')}));
vi.mock('@lib/logger', () => ({logger: () => ({warn: vi.fn(), error: vi.fn()})}));
vi.mock('@helpers/liteMode', () => ({default: {isAvailable: () => false}}));
vi.mock('@helpers/schedulers/pause', () => ({default: () => Promise.resolve()}));
vi.mock('@helpers/schedulers', () => ({doubleRaf: () => Promise.resolve()}));

import {switchInPlace} from '@lib/accounts/switchAccount';
import {switchAccount as switchWorkerAccount} from '@lib/apiManagerProxyAccountEvents';

afterEach(() => vi.restoreAllMocks());

test('a switch that reloads skips all in-place success handlers', async() => {
  const switched = await switchInPlace(1, 2, {});

  expect(switched).toBe(false);
  expect(mocks.switchAccount).toHaveBeenCalledWith(2);
  expect(mocks.dispatchEventSingle).not.toHaveBeenCalled();
  expect(mocks.notificationSwitch).not.toHaveBeenCalled();
  expect(mocks.openAfterAccountSwitch).not.toHaveBeenCalled();
  expect(mocks.openDialogsAfterAccountSwitch).not.toHaveBeenCalled();
  expect(mocks.resetNavigation).not.toHaveBeenCalled();
});

test('a worker identity mismatch returns reload before publishing the new account', async() => {
  mocks.accountGet.mockResolvedValue({userId: 9});
  mocks.accountHolds.mockResolvedValue(true);
  mocks.accountIsSignedIn.mockReturnValue(true);
  const invoke = vi.fn().mockResolvedValue(8);
  const invokeVoid = vi.fn();
  const closeMTProtoWorker = vi.fn();
  const dispatchUserAuth = vi.fn();
  const updateTabState = vi.fn();
  const resetAccountMirrors = vi.fn();

  const result = await switchWorkerAccount({
    invoke,
    invokeVoid,
    closeMTProtoWorker,
    dispatchUserAuth,
    updateTabState,
    resetAccountMirrors,
    mirrors: {state: {} as any, peers: {}}
  }, 2);

  expect(result).toBe('reload');
  expect(invoke).toHaveBeenCalledWith('getAccountUserId', {accountNumber: 2});
  expect(invokeVoid).toHaveBeenCalledWith('terminate', undefined);
  expect(closeMTProtoWorker).toHaveBeenCalledOnce();
  expect(mocks.reload).toHaveBeenCalledOnce();
  expect(mocks.setCurrentAccount).not.toHaveBeenCalled();
  expect(dispatchUserAuth).not.toHaveBeenCalled();
  expect(updateTabState).not.toHaveBeenCalled();
  expect(resetAccountMirrors).not.toHaveBeenCalled();
});
