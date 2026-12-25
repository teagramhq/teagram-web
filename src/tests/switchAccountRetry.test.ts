import {afterEach, beforeEach, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  account: 1,
  userId: 1,
  proxySwitch: vi.fn(async(_accountNumber: number) => 'reload'),
  confirmationPopup: vi.fn(),
  reload: vi.fn(),
  logWarn: vi.fn(),
  toastNew: vi.fn(),
  sidebarElement: {
    classList: {add: vi.fn(), remove: vi.fn()}
  },
  sidebar: {
    sidebarEl: {
      append: vi.fn(),
      querySelector: vi.fn(() => mocks.sidebarElement)
    },
    closeEverythingInside: vi.fn(),
    initNavigation: vi.fn()
  }
}));

vi.mock('@config/debug', async(importOriginal) => ({
  ...await importOriginal<typeof import('@config/debug')>(),
  MOUNT_CLASS_TO: {}
}));
vi.mock('@config/modes', async(importOriginal) => {
  const actual = await importOriginal<typeof import('@config/modes')>();
  return {...actual, default: {...actual.default, test: false}};
});
vi.mock('@lib/accounts/changeAccount', () => ({changeAccount: vi.fn()}));
vi.mock('@lib/accounts/createAppURLForAccount', () => ({createAppURLForAccount: vi.fn()}));
vi.mock('@lib/logger', async(importOriginal) => {
  const actual = await importOriginal<typeof import('@lib/logger')>();
  return {
    ...actual,
    logger: (...args: Parameters<typeof actual.logger>) => {
      const log = actual.logger(...args);
      log.warn = mocks.logWarn;
      return log;
    }
  };
});
vi.mock('@lib/accounts/getCurrentAccount', () => ({
  getCurrentAccount: () => mocks.account,
  getAccountSwitchingTo: (): undefined => undefined,
  setAccountSwitchingTo: vi.fn(),
  setCurrentAccount: vi.fn(),
  getAccountSession: () => ({accountNumber: 1, ended: false}),
  getManagersSession: () => ({accountNumber: 1, ended: false}),
  isSessionLeaving: () => false
}));
vi.mock('@lib/apiManagerProxy', () => ({default: {switchAccount: mocks.proxySwitch}}));
vi.mock('@lib/appImManager', () => ({default: {
  closeForAccountSwitch: vi.fn(),
  openAfterAccountSwitch: vi.fn(),
  goOffline: vi.fn()
}}));
vi.mock('@lib/appDialogsManager', () => ({default: {closeForAccountSwitch: vi.fn(), openAfterAccountSwitch: vi.fn()}}));
vi.mock('@lib/rootScope', () => ({default: {dispatchEventSingle: vi.fn(), premium: false, get myId() { return mocks.userId; }}}));
vi.mock('@lib/singleInstance', () => ({default: {onAccountSwitch: vi.fn()}}));
vi.mock('@lib/uiNotificationsManager', () => ({default: {onAccountSwitch: vi.fn()}}));
vi.mock('@components/sidebarLeft', () => ({default: mocks.sidebar}));
vi.mock('@components/sidebarRight', () => ({default: {closeAllTabs: vi.fn(), hide: vi.fn()}}));
vi.mock('@components/appNavigationController', () => ({default: {findItemByType: vi.fn(), removeItem: vi.fn(), resetForAccountSwitch: vi.fn(), reload: mocks.reload}}));
vi.mock('@components/appMediaPlaybackController', () => ({default: {resetForAccountSwitch: vi.fn()}}));
vi.mock('@lib/calls/callAccount', () => ({hasCallInTab: () => false}));
vi.mock('@components/popups/indexTsx', () => ({default: {POPUPS: []}}));
vi.mock('@components/confirmationPopup', () => ({default: mocks.confirmationPopup}));
vi.mock('@components/mediaViewer/rtmp', () => ({AppMediaViewerRtmp: class {}}));
vi.mock('@components/browser', () => ({closeInAppBrowser: vi.fn()}));
vi.mock('@components/toast', () => ({hideToast: vi.fn(), toastNew: mocks.toastNew}));
vi.mock('@components/mediaEditor/openEditors', () => ({closeAllMediaEditors: vi.fn()}));
vi.mock('@components/slider', () => ({whenTabsDestroyed: async() => {}}));
vi.mock('@helpers/contextMenuController', () => ({default: {close: vi.fn()}}));
vi.mock('@helpers/tooltipController', () => ({default: {closeAll: vi.fn()}}));
vi.mock('@lib/passcode/deferredIsUsingPasscode', () => ({default: {isUsingPasscode: async() => false}}));
vi.mock('@lib/passcode/keyHandoff', () => ({saveEncryptionKeyForHandoff: async() => {}}));
vi.mock('@components/wrappers/getPeerTitle', () => ({default: async() => ''}));
vi.mock('@lib/langPack', () => ({i18n: () => ''}));
vi.mock('@helpers/liteMode', () => ({default: {isAvailable: () => false}}));
vi.mock('@helpers/schedulers/pause', () => ({default: async() => {}}));
vi.mock('@helpers/schedulers', async(importOriginal) => ({
  ...await importOriginal<typeof import('@helpers/schedulers')>(),
  doubleRaf: async() => {}
}));

import AccountController from '@lib/accounts/accountController';
import switchAccount from '@lib/accounts/switchAccount';
import {hotReloadGuard} from '@lib/solidjs/hotReloadGuardProvider';
import {openNativeNotification} from '@lib/uiNotificationsPushClick';
import appNavigationController from '@components/appNavigationController';

beforeEach(() => {
  mocks.account = 1;
  mocks.userId = 1;
  localStorage.clear();
  window.dispatchEvent(new StorageEvent('storage', {key: null}));
  mocks.proxySwitch.mockReset().mockResolvedValue('reload');
  mocks.confirmationPopup.mockReset();
  mocks.reload.mockReset();
  mocks.logWarn.mockClear();
  mocks.toastNew.mockClear();
});

afterEach(() => vi.restoreAllMocks());

it.each([200, 300])('keeps the click through a failed slot read and revalidates user %i after retry', async(userId) => {
  hotReloadGuard.switchAccount = switchAccount;
  const open = vi.fn();
  vi.spyOn(AccountController, 'get')
  .mockRejectedValueOnce(new Error('fresh slot read failed'))
  .mockResolvedValue({userId} as any);
  vi.spyOn(AccountController, 'isForeign').mockReturnValue(false);
  mocks.proxySwitch.mockImplementation(async(accountNumber) => {
    mocks.account = accountNumber;
    mocks.userId = userId;
    return 'switched';
  });
  let accept!: () => void;
  mocks.confirmationPopup.mockImplementationOnce(() => new Promise<void>((resolve) => accept = resolve));
  const click = openNativeNotification({accountNumber: 2, user_id: 200} as any, open, undefined, vi.fn());
  await vi.waitFor(() => expect(mocks.confirmationPopup).toHaveBeenCalledOnce());
  expect(open).not.toHaveBeenCalled();
  accept();
  await expect(click).resolves.toBe(userId === 200);
  expect(mocks.proxySwitch).toHaveBeenCalledTimes(userId === 200 ? 1 : 0);
  if(userId === 300) expect(mocks.logWarn).toHaveBeenCalledWith(expect.stringContaining('recipient'), 2, 200, 300);
  expect(mocks.account).toBe(userId === 200 ? 2 : 1);
  expect(mocks.userId).toBe(userId === 200 ? 200 : 1);
  expect(open).toHaveBeenCalledTimes(userId === 200 ? 1 : 0);
});

it('rechecks the recipient after the switch before opening', async() => {
  hotReloadGuard.switchAccount = switchAccount;
  const open = vi.fn();
  vi.spyOn(AccountController, 'get')
  .mockResolvedValueOnce({userId: 200} as any)
  .mockResolvedValue({userId: 300} as any);
  vi.spyOn(AccountController, 'isForeign').mockReturnValue(false);
  mocks.proxySwitch.mockImplementation(async(accountNumber) => {
    mocks.account = accountNumber;
    mocks.userId = 200;
    return 'switched';
  });
  await expect(openNativeNotification({accountNumber: 2, user_id: 200} as any, open, undefined, vi.fn())).resolves.toBe(false);
  expect(mocks.proxySwitch).toHaveBeenCalledOnce();
  expect(open).not.toHaveBeenCalled();
});

it('retries switching to the requested account after its fresh slot read fails', async() => {
  const getAccount = vi.spyOn(AccountController, 'get')
  .mockRejectedValueOnce(new Error('fresh slot read failed'))
  .mockResolvedValueOnce({userId: 9} as any);
  vi.spyOn(AccountController, 'isForeign').mockReturnValue(false);
  let acceptRetry!: () => void;
  mocks.confirmationPopup.mockImplementationOnce(() => new Promise<void>((resolve) => { acceptRetry = resolve; }));
  let showRetryPopup!: () => void;
  let reachedSwitchApi!: (accountNumber: number) => void;
  const reachedSwitch = new Promise<number>((resolve) => { reachedSwitchApi = resolve; });
  mocks.proxySwitch.mockImplementationOnce(async(accountNumber) => {
    reachedSwitchApi(accountNumber);
    return 'reload';
  });

  await expect(switchAccount(2, {
    underCover: true,
    deferRetryPopup: (show) => { showRetryPopup = show; }
  })).resolves.toBe(false);

  expect(mocks.confirmationPopup).not.toHaveBeenCalled();
  showRetryPopup();
  expect(mocks.confirmationPopup).toHaveBeenCalledOnce();
  acceptRetry();

  await expect(reachedSwitch).resolves.toBe(2);
  expect(getAccount).toHaveBeenNthCalledWith(2, 2, true);
  expect(mocks.proxySwitch).toHaveBeenCalledWith(2);
});

it('defers the retry popup when an Add Account caller joins an in-flight switch', async() => {
  let rejectSlotRead!: (error: Error) => void;
  let markSlotReadStarted!: () => void;
  const slotReadStarted = new Promise<void>((resolve) => { markSlotReadStarted = resolve; });
  vi.spyOn(AccountController, 'get').mockImplementationOnce(() => {
    markSlotReadStarted();
    return new Promise<Awaited<ReturnType<typeof AccountController.get>>>((_, reject) => {
      rejectSlotRead = reject;
    });
  });
  mocks.confirmationPopup.mockReturnValueOnce(new Promise<void>(() => {}));

  const firstSwitch = switchAccount(2);
  let showRetryPopup!: () => void;
  const addAccountSwitch = switchAccount(2, {
    deferRetryPopup: (show) => { showRetryPopup = show; }
  });

  expect(addAccountSwitch).toBe(firstSwitch);
  await slotReadStarted;
  rejectSlotRead(new Error('fresh slot read failed'));
  await expect(addAccountSwitch).resolves.toBe(false);

  expect(showRetryPopup).toBeTypeOf('function');
  expect(mocks.confirmationPopup).not.toHaveBeenCalled();
  showRetryPopup();
  expect(mocks.confirmationPopup).toHaveBeenCalledOnce();
});

it('offers a reload after a one-time browser storage read failure disables fresh account reads', async() => {
  const getAccount = vi.spyOn(AccountController, 'get');
  const originalGetItem = Storage.prototype.getItem;
  let failedAccountRead = false;
  const browserGetItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function(this: Storage, key: string) {
    if(!failedAccountRead && this === localStorage && key.endsWith('account2')) {
      failedAccountRead = true;
      throw new Error('one-time browser read failure');
    }
    return originalGetItem.call(this, key);
  });
  let confirmReload!: () => void;
  mocks.confirmationPopup.mockImplementationOnce(() => new Promise<void>((resolve) => { confirmReload = resolve; }));

  await expect(switchAccount(2)).resolves.toBe(false);

  expect(getAccount).toHaveBeenCalledWith(2, true);
  expect(browserGetItem.mock.calls.filter(([key]) => key.endsWith('account2'))).toHaveLength(1);
  expect(mocks.confirmationPopup).toHaveBeenCalledOnce();
  expect(mocks.confirmationPopup.mock.calls[0][0]).toMatchObject({
    button: {langKey: 'BotWebViewReloadPage'}
  });

  expect(localStorage.getItem('account2')).toBeNull();
  await expect(AccountController.get(2, true)).rejects.toMatchObject({type: 'STORAGE_OFFLINE'});
  expect(browserGetItem.mock.calls.filter(([key]) => key.endsWith('account2'))).toHaveLength(2);

  confirmReload();
  await vi.waitFor(() => expect(appNavigationController.reload).toHaveBeenCalledOnce());
});
