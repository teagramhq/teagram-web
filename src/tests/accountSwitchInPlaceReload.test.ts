import {afterEach, expect, test, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  switchAccount: vi.fn().mockResolvedValue('reload'),
  getKeysIdsWithAccounts: vi.fn(),
  dispatchEventSingle: vi.fn(),
  notificationSwitch: vi.fn(),
  openAfterAccountSwitch: vi.fn(),
  closeChat: vi.fn(),
  closeDialogs: vi.fn(),
  closeScreens: vi.fn(),
  openDialogsAfterAccountSwitch: vi.fn(),
  resetNavigation: vi.fn(),
  resetPlayback: vi.fn(),
  accountGet: vi.fn(),
  accountHolds: vi.fn(),
  accountIsSignedIn: vi.fn(),
  accountIsForeign: vi.fn(),
  confirmationPopup: vi.fn(async(options: any) => { options.onPopup?.({}); }),
  logWarn: vi.fn(),
  logError: vi.fn(),
  reload: vi.fn(),
  changeAccount: vi.fn(),
  createAccountUrl: vi.fn(() => new URL('/?account=2', 'https://app.test')),
  setCurrentAccount: vi.fn(),
  bindManagers: vi.fn(),
  replaceAppState: vi.fn(),
  isUsingPasscode: vi.fn(async() => false),
  saveEncryptionKey: vi.fn()
}));

vi.mock('@config/debug', async(importOriginal) => ({...await importOriginal<typeof import('@config/debug')>(), MOUNT_CLASS_TO: undefined}));
vi.mock('@config/modes', async(importOriginal) => {
  const actual = await importOriginal<typeof import('@config/modes')>();
  return {...actual, default: {...actual.default, a11y: false}};
});
vi.mock('@lib/accounts/createAppURLForAccount', () => ({createAppURLForAccount: mocks.createAccountUrl}));
vi.mock('@lib/accounts/changeAccount', () => ({changeAccount: mocks.changeAccount}));
vi.mock('@components/confirmationPopup', () => ({default: mocks.confirmationPopup}));
vi.mock('@lib/accounts/getCurrentAccount', () => ({getCurrentAccount: vi.fn(() => 1), getAccountSwitchingTo: vi.fn(), setAccountSwitchingTo: vi.fn(), setCurrentAccount: mocks.setCurrentAccount}));
vi.mock('@lib/accounts/accountController', () => ({default: {
  get: mocks.accountGet,
  holds: mocks.accountHolds,
  isSignedIn: mocks.accountIsSignedIn,
  isForeign: mocks.accountIsForeign
}}));
vi.mock('@lib/accounts/bindManagersToAccount', () => ({bindManagersToSession: mocks.bindManagers}));
vi.mock('@stores/appState', () => ({replaceAppStateSilent: mocks.replaceAppState}));
vi.mock('@lib/apiManagerProxy', () => ({default: {
  switchAccount: mocks.switchAccount,
  getOpenTabsCount: () => 1,
  pushSingleManager: {getKeysIdsWithAccounts: mocks.getKeysIdsWithAccounts}
}}));
vi.mock('@helpers/toggleStorages', () => ({default: vi.fn()}));
vi.mock('@lib/webPushApiManager', () => ({default: {unsubscribe: vi.fn()}}));
vi.mock('@lib/appImManager', () => ({default: {closeForAccountSwitch: mocks.closeChat, openAfterAccountSwitch: mocks.openAfterAccountSwitch}}));
vi.mock('@lib/appDialogsManager', () => ({default: {closeForAccountSwitch: mocks.closeDialogs, openAfterAccountSwitch: mocks.openDialogsAfterAccountSwitch}}));
vi.mock('@lib/rootScope', () => ({default: {dispatchEventSingle: mocks.dispatchEventSingle, premium: false, myId: 1}}));
vi.mock('@lib/singleInstance', () => ({default: {onAccountSwitch: vi.fn()}}));
vi.mock('@lib/uiNotificationsManager', () => ({default: {onAccountSwitch: mocks.notificationSwitch}}));
vi.mock('@components/sidebarLeft', () => ({default: {
  sidebarEl: {append: vi.fn(), querySelector: () => ({classList: {remove: vi.fn(), add: vi.fn()}})},
  closeEverythingInside: mocks.closeScreens,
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
vi.mock('@lib/passcode/deferredIsUsingPasscode', () => ({default: {isUsingPasscode: mocks.isUsingPasscode}}));
vi.mock('@lib/passcode/keyHandoff', () => ({saveEncryptionKeyForHandoff: mocks.saveEncryptionKey}));
vi.mock('@components/wrappers/getPeerTitle', () => ({default: vi.fn(() => Promise.resolve('Account'))}));
vi.mock('@lib/langPack', () => ({i18n: vi.fn(() => 'Switched')}));
vi.mock('@lib/logger', () => ({logger: () => ({warn: mocks.logWarn, error: mocks.logError})}));
vi.mock('@helpers/liteMode', () => ({default: {isAvailable: () => false}}));
vi.mock('@helpers/schedulers/pause', () => ({default: () => Promise.resolve()}));
vi.mock('@helpers/schedulers', () => ({doubleRaf: () => Promise.resolve()}));
vi.mock('@lib/solidjs/hotReloadGuardProvider', () => ({hotReloadGuard: {
  switchAccount: mocks.switchAccount,
  confirmationPopup: mocks.confirmationPopup
}}));

import switchAccount, {switchInPlace} from '@lib/accounts/switchAccount';
import {switchAccount as switchWorkerAccount} from '@lib/apiManagerProxyAccountEvents';
import {openNativeNotification} from '@lib/uiNotificationsPushClick';
import {hotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';

afterEach(() => {
  mocks.confirmationPopup.mockReset();
  vi.restoreAllMocks();
});

test.each(['teardown', 'worker lookup', 'recovery'])('keeps account 1 visible when the locked notification key moves during %s', async(phase) => {
  vi.clearAllMocks();
  hotReloadGuard.switchAccount = switchAccount;
  const open = vi.fn();
  let owner = 2;
  mocks.getKeysIdsWithAccounts.mockImplementation(async() => [['locked', owner]]);
  mocks.accountGet.mockResolvedValue({userId: 200});
  mocks.accountIsForeign.mockReturnValue(false);
  mocks.accountIsSignedIn.mockReturnValue(true);
  mocks.accountHolds.mockResolvedValue(true);
  mocks.closeScreens.mockImplementationOnce(() => {
    if(phase === 'teardown') owner = 3;
  });
  const proxy = {
    invoke: vi.fn(async() => {
      owner = 3;
      if(phase === 'recovery') throw new Error('worker unavailable');
      return phase === 'worker lookup' ? 300 : 200;
    }),
    invokeVoid: vi.fn(),
    closeMTProtoWorker: vi.fn(),
    updateTabState: vi.fn(),
    dispatchUserAuth: vi.fn(),
    mirrors: {} as any,
    appConfig: undefined as unknown
  };
  mocks.switchAccount.mockImplementationOnce(switchWorkerAccount.bind(null, proxy));
  await expect(openNativeNotification({accountNumber: 2, keyIdBase64: 'locked'} as any, open, undefined, mocks.logError)).resolves.toBe(false);
  expect(owner).toBe(3);
  expect(mocks.closeChat).not.toHaveBeenCalled();
  expect(mocks.closeDialogs).not.toHaveBeenCalled();
  expect(mocks.setCurrentAccount).not.toHaveBeenCalled();
  expect(mocks.reload).not.toHaveBeenCalled();
  expect(mocks.changeAccount).not.toHaveBeenCalledWith(2);
  if(phase === 'recovery') {
    expect(mocks.logWarn).toHaveBeenCalledWith(expect.stringContaining('key'), 2);
    expect(mocks.confirmationPopup).toHaveBeenCalledWith(expect.objectContaining({
      titleLangKey: 'MultiAccount.SwitchFailedTitle',
      descriptionLangKey: 'MultiAccount.SwitchFailed'
    }));
    expect(mocks.confirmationPopup).toHaveBeenCalledBefore(mocks.changeAccount);
    expect(mocks.changeAccount).toHaveBeenCalledExactlyOnceWith(1);
  } else {
    expect(mocks.confirmationPopup).toHaveBeenCalledWith(expect.objectContaining({
      titleLangKey: 'MultiAccount.SwitchFailedTitle',
      descriptionLangKey: 'MultiAccount.SwitchFailed',
      button: {langKey: 'OK', isCancel: true}
    }));
    expect(mocks.changeAccount).not.toHaveBeenCalled();
  }
  expect(proxy.invokeVoid).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
  expect(mocks.getKeysIdsWithAccounts).toHaveBeenLastCalledWith(2);
});

test.each(['teardown', 'worker lookup'])('keeps the current chat when the notification slot changes during %s', async(phase) => {
  vi.clearAllMocks();
  let userId = 200;
  mocks.accountGet.mockImplementation(async() => ({userId}));
  mocks.accountIsForeign.mockReturnValue(false);
  mocks.accountIsSignedIn.mockReturnValue(true);
  mocks.accountHolds.mockImplementation(async(_slot, expected, onMismatch) => {
    if(expected !== userId) onMismatch?.(userId);
    return expected === userId;
  });
  mocks.closeScreens.mockImplementationOnce(() => {
    if(phase === 'teardown') userId = 300;
  });
  const proxy = {
    invoke: vi.fn(async() => {
      userId = 300;
      return 200;
    }),
    invokeVoid: vi.fn(),
    closeMTProtoWorker: vi.fn(),
    updateTabState: vi.fn(),
    dispatchUserAuth: vi.fn(),
    mirrors: {} as any,
    appConfig: undefined as unknown
  };
  mocks.switchAccount.mockImplementationOnce((to, expectedUserId, beforeSwitch) =>
    switchWorkerAccount(proxy, to, expectedUserId, beforeSwitch));
  await expect(switchAccount(2, {expectedUserId: 200})).resolves.toBe(false);
  expect(userId).toBe(300);
  expect(mocks.logWarn).toHaveBeenCalledWith(expect.stringContaining('recipient'), 2, 200, 300);
  expect(mocks.closeChat).not.toHaveBeenCalled();
  expect(mocks.closeDialogs).not.toHaveBeenCalled();
  expect(mocks.setCurrentAccount).not.toHaveBeenCalled();
  expect(mocks.changeAccount).not.toHaveBeenCalled();
  expect(mocks.reload).not.toHaveBeenCalled();
  expect(proxy.updateTabState).not.toHaveBeenCalled();
  expect(proxy.invokeVoid).not.toHaveBeenCalled();
  expect(mocks.resetNavigation).not.toHaveBeenCalled();
  expect(mocks.confirmationPopup).toHaveBeenCalledWith(expect.objectContaining({
    titleLangKey: 'MultiAccount.SwitchFailedTitle',
    descriptionLangKey: 'MultiAccount.SwitchFailed',
    button: {langKey: 'OK', isCancel: true}
  }));
});

test('explains when a locked notification key no longer belongs to the target account', async() => {
  vi.clearAllMocks();
  hotReloadGuard.switchAccount = switchAccount;
  mocks.getKeysIdsWithAccounts.mockResolvedValue([['locked', 3]]);

  await expect(openNativeNotification({accountNumber: 2, keyIdBase64: 'locked'} as any, vi.fn(), undefined, mocks.logError)).resolves.toBe(false);

  expect(mocks.confirmationPopup).toHaveBeenCalledWith(expect.objectContaining({
    titleLangKey: 'MultiAccount.SwitchFailedTitle',
    descriptionLangKey: 'MultiAccount.SwitchFailed',
    button: {langKey: 'OK', isCancel: true}
  }));
  expect(mocks.switchAccount).not.toHaveBeenCalled();
});

test('a failed key check explains the fallback before reloading the source account', async() => {
  vi.clearAllMocks();
  mocks.accountGet.mockResolvedValue({userId: 200});
  mocks.accountIsForeign.mockReturnValue(false);
  mocks.switchAccount.mockRejectedValueOnce(new Error('mirror failed'));
  const error = new Error('key lookup failed');
  const verifyKey = vi.fn().mockRejectedValueOnce(error);
  let dismiss!: () => void;
  mocks.confirmationPopup.mockImplementationOnce(() => new Promise<void>((_, reject) => dismiss = reject));
  mocks.isUsingPasscode.mockResolvedValueOnce(true);
  const switching = switchAccount(2, {verifyKey});
  await vi.waitFor(() => expect(mocks.logError).toHaveBeenCalledWith('could not verify reload recipient', 2, error));
  expect(mocks.confirmationPopup).toHaveBeenCalledWith(expect.objectContaining({
    titleLangKey: 'MultiAccount.SwitchFailedTitle',
    descriptionLangKey: 'MultiAccount.SwitchFailed'
  }));
  expect(mocks.changeAccount).not.toHaveBeenCalled();
  // a lock reloads the tab, which would take a key stored while the popup is up
  expect(mocks.saveEncryptionKey).not.toHaveBeenCalled();
  dismiss();
  await expect(switching).resolves.toBe(false);
  expect(mocks.changeAccount).toHaveBeenCalledExactlyOnceWith(1);
  expect(mocks.saveEncryptionKey).toHaveBeenCalledOnce();
  expect(mocks.saveEncryptionKey).toHaveBeenCalledBefore(mocks.changeAccount);
});

test.each(['replaced', 'unreadable'])('reload recovery returns to the original account when the recipient is %s', async(reason) => {
  vi.clearAllMocks();
  mocks.accountGet.mockResolvedValue({userId: 200});
  mocks.accountIsForeign.mockReturnValue(false);
  mocks.switchAccount.mockRejectedValueOnce(new Error('mirror failed'));
  const error = new Error('slot read failed');
  if(reason === 'unreadable') mocks.accountHolds.mockRejectedValueOnce(error);
  else mocks.accountHolds.mockResolvedValue(false);
  await expect(switchAccount(2, {expectedUserId: 200})).resolves.toBe(false);
  expect(mocks.accountHolds).toHaveBeenCalledWith(2, 200);
  if(reason === 'unreadable') expect(mocks.logError).toHaveBeenCalledWith(expect.stringContaining('verify'), 2, error);
  expect(mocks.confirmationPopup).toHaveBeenCalledBefore(mocks.changeAccount);
  expect(mocks.changeAccount).toHaveBeenCalledExactlyOnceWith(1);
  expect(mocks.changeAccount).not.toHaveBeenCalledWith(2);
  expect(mocks.setCurrentAccount).not.toHaveBeenCalled();
  vi.clearAllMocks();
});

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
  const mirrors = {
    avatars: {peer: {small: 'blob:old-avatar'}},
    messages: {old: []},
    groupedMessages: {old: []},
    peers: {old: {}},
    availableReactions: []
  } as any;
  const appConfig = {cached: true};
  const clearHistoryStorage = vi.fn();
  const proxy = {
    invoke,
    invokeVoid,
    closeMTProtoWorker,
    dispatchUserAuth,
    updateTabState,
    clearHistoryStorage,
    appConfig,
    mirrors
  };

  const result = await switchWorkerAccount(proxy, 2);

  expect(result).toBe('reload');
  expect(invoke).toHaveBeenCalledWith('getAccountUserId', {accountNumber: 2});
  expect(invokeVoid).toHaveBeenCalledWith('terminate', undefined);
  expect(closeMTProtoWorker).toHaveBeenCalledOnce();
  expect(mocks.reload).toHaveBeenCalledOnce();
  expect(mocks.setCurrentAccount).not.toHaveBeenCalled();
  expect(dispatchUserAuth).not.toHaveBeenCalled();
  expect(updateTabState).not.toHaveBeenCalled();
  expect(mirrors.avatars).toEqual({peer: {small: 'blob:old-avatar'}});
  expect(mirrors.messages).toEqual({old: []});
  expect(proxy.appConfig).toBe(appConfig);
  expect(clearHistoryStorage).not.toHaveBeenCalled();
});

test.each([undefined, 1])('a failed self lookup rejects before success handlers with expected user %s', async(expectedUserId) => {
  vi.clearAllMocks();
  const error = new Error('self lookup failed');
  const state = {};
  const selfLookup = vi.fn().mockRejectedValue(error);
  const managers = {
    appStateManager: {getState: vi.fn().mockResolvedValue(state)},
    appUsersManager: {getApiUsers: selfLookup},
    rootScope: {getPremium: vi.fn().mockResolvedValue(false)}
  };
  mocks.accountGet.mockResolvedValue({userId: 1});
  mocks.accountHolds.mockResolvedValue(true);
  mocks.accountIsSignedIn.mockReturnValue(true);
  mocks.bindManagers.mockReturnValue(managers);
  mocks.dispatchEventSingle.mockClear();
  mocks.notificationSwitch.mockClear();
  mocks.openAfterAccountSwitch.mockClear();
  mocks.openDialogsAfterAccountSwitch.mockClear();
  mocks.resetNavigation.mockClear();

  const proxy = {
    invoke: vi.fn(async(method: string) => method === 'getAccountUserId' ? 1 : undefined),
    invokeVoid: vi.fn(),
    closeMTProtoWorker: vi.fn(),
    dispatchUserAuth: vi.fn().mockResolvedValue(undefined),
    updateTabState: vi.fn(),
    clearHistoryStorage: vi.fn(),
    appConfig: undefined as unknown,
    mirrors: {} as any
  };
  mocks.switchAccount.mockImplementationOnce((to, expected, beforeSwitch) =>
    switchWorkerAccount(proxy, to, expected, beforeSwitch));

  await expect(switchInPlace(1, 2, {expectedUserId})).rejects.toBe(error);

  expect(mocks.closeChat).toHaveBeenCalledExactlyOnceWith(2);
  expect(mocks.closeDialogs).toHaveBeenCalledOnce();
  expect(mocks.closeDialogs).toHaveBeenCalledBefore(mocks.setCurrentAccount);
  if(expectedUserId) expect(mocks.accountHolds).toHaveBeenCalledBefore(mocks.closeChat);
  expect(selfLookup).toHaveBeenCalledWith([{_: 'inputUserSelf'}]);
  expect(mocks.dispatchEventSingle).not.toHaveBeenCalled();
  expect(mocks.notificationSwitch).not.toHaveBeenCalled();
  expect(mocks.openAfterAccountSwitch).not.toHaveBeenCalled();
  expect(mocks.openDialogsAfterAccountSwitch).not.toHaveBeenCalled();
  expect(mocks.resetNavigation).not.toHaveBeenCalled();
});

test('a failed in-place switch returns false after scheduling reload recovery', async() => {
  const error = new Error('mirrorAll failed');
  mocks.accountGet.mockResolvedValue({userId: 2});
  mocks.accountIsForeign.mockReturnValue(false);
  mocks.switchAccount.mockRejectedValueOnce(error);
  vi.spyOn(console, 'error').mockImplementation(() => {});

  await expect(switchAccount(2)).resolves.toBe(false);

  expect(mocks.switchAccount).toHaveBeenCalledWith(2);
  expect(mocks.changeAccount).toHaveBeenCalledWith(2);
  expect(mocks.dispatchEventSingle).not.toHaveBeenCalled();
  expect(mocks.notificationSwitch).not.toHaveBeenCalled();
});

test('a failed fresh slot read leaves navigation in place and offers a retry', async() => {
  const error = new Error('account storage unavailable');
  const retryResolvers: Array<() => void> = [];
  mocks.accountGet.mockRejectedValue(error);
  mocks.accountGet.mockClear();
  mocks.logError.mockClear();
  mocks.confirmationPopup.mockImplementation(() => new Promise<void>((resolve) => {
    retryResolvers.push(resolve);
  }));
  mocks.confirmationPopup.mockClear();
  mocks.changeAccount.mockClear();
  mocks.resetNavigation.mockClear();
  mocks.reload.mockClear();

  await expect(switchAccount(2)).resolves.toBe(false);

  expect(mocks.accountGet).toHaveBeenCalledOnce();
  expect(mocks.accountGet).toHaveBeenCalledWith(2, true);
  expect(mocks.logError).toHaveBeenCalledWith('could not read account before switching', 2, error);
  expect(mocks.changeAccount).not.toHaveBeenCalled();
  expect(mocks.resetNavigation).not.toHaveBeenCalled();
  expect(mocks.reload).not.toHaveBeenCalled();
  expect(mocks.confirmationPopup).toHaveBeenCalledWith(expect.objectContaining({
    titleLangKey: 'MultiAccount.SwitchFailedTitle',
    descriptionLangKey: 'MultiAccount.SwitchFailed',
    button: expect.objectContaining({langKey: 'MultiAccount.TryAgain'})
  }));

  retryResolvers[0]();
  await vi.waitFor(() => expect(mocks.accountGet).toHaveBeenCalledTimes(2));
  expect(mocks.changeAccount).not.toHaveBeenCalled();
  expect(mocks.resetNavigation).not.toHaveBeenCalled();
  expect(mocks.reload).not.toHaveBeenCalled();
});
