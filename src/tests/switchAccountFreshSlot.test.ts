import {afterEach, beforeEach, expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  proxySwitch: vi.fn(async() => {}),
  logWarn: vi.fn(),
  toastNew: vi.fn(),
  confirmationPopup: vi.fn(async() => {})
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
  getCurrentAccount: () => 1,
  getAccountSwitchingTo: (): undefined => undefined,
  setAccountSwitchingTo: vi.fn(),
  setCurrentAccount: vi.fn(),
  getAccountSession: () => ({accountNumber: 1, ended: false}),
  getManagersSession: () => ({accountNumber: 1, ended: false}),
  isSessionLeaving: () => false
}));
vi.mock('@lib/apiManagerProxy', () => ({default: {switchAccount: mocks.proxySwitch}}));
vi.mock('@lib/appImManager', () => ({default: {}}));
vi.mock('@lib/appDialogsManager', () => ({default: {}}));
vi.mock('@lib/rootScope', () => ({default: new EventTarget()}));
vi.mock('@lib/singleInstance', () => ({default: {}}));
vi.mock('@lib/uiNotificationsManager', () => ({default: {}}));
vi.mock('@components/sidebarLeft', () => ({default: {}}));
vi.mock('@components/sidebarRight', () => ({default: {}}));
vi.mock('@components/appNavigationController', () => ({default: {}}));
vi.mock('@components/appMediaPlaybackController', () => ({default: {}}));
vi.mock('@lib/calls/callAccount', () => ({hasCallInTab: () => false}));
vi.mock('@components/popups/indexTsx', () => ({default: {POPUPS: []}}));
vi.mock('@components/mediaViewer/rtmp', () => ({AppMediaViewerRtmp: class {}}));
vi.mock('@components/browser', () => ({closeInAppBrowser: vi.fn()}));
vi.mock('@components/toast', () => ({hideToast: vi.fn(), toastNew: mocks.toastNew}));
vi.mock('@components/confirmationPopup', () => ({default: mocks.confirmationPopup}));
vi.mock('@components/mediaEditor/openEditors', () => ({closeAllMediaEditors: vi.fn()}));
vi.mock('@components/slider', () => ({whenTabsDestroyed: async() => {}}));
vi.mock('@helpers/contextMenuController', () => ({default: {close: vi.fn()}}));
vi.mock('@helpers/tooltipController', () => ({default: {closeAll: vi.fn()}}));
vi.mock('@lib/passcode/deferredIsUsingPasscode', () => ({default: {isUsingPasscodeUndeferred: () => false, isUsingPasscode: async() => false}}));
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

beforeEach(() => {
  localStorage.clear();
  window.dispatchEvent(new StorageEvent('storage', {key: null}));
  mocks.proxySwitch.mockClear();
  mocks.toastNew.mockClear();
});

afterEach(() => vi.restoreAllMocks());

it('does not switch into a cached production slot after Web A takes it without a storage event', async() => {
  localStorage.setItem('account2', JSON.stringify({userId: '42', dcId: 2}));
  window.dispatchEvent(new StorageEvent('storage', {key: null}));
  expect((await AccountController.get(2)).userId).toBe(42);

  localStorage.setItem('account2', JSON.stringify({userId: '9', isTest: true, dcId: 2}));

  await expect(switchAccount(2)).resolves.toBe(false);

  expect(mocks.proxySwitch).not.toHaveBeenCalled();
  expect(mocks.logWarn).toHaveBeenCalledWith('account switch target was replaced by a foreign account', 2);
  expect(mocks.confirmationPopup).toHaveBeenCalledWith(expect.objectContaining({
    titleLangKey: 'MultiAccount.SwitchFailedTitle',
    descriptionLangKey: 'MultiAccount.SwitchFailed',
    button: {langKey: 'OK', isCancel: true}
  }));
  expect(mocks.toastNew).not.toHaveBeenCalled();
});
