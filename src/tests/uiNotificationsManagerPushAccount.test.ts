import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import '@helpers/peerIdPolyfill';

const mocks = vi.hoisted(() => ({
  noServiceWorker: false,
  verifiedWorker: {server: 'profile', userId: 200},
  currentAccount: 3,
  currentUserId: undefined as number | undefined,
  addPushListener: vi.fn(),
  bindManagers: vi.fn(),
  decryptPush: vi.fn(),
  getAesKeyIv: vi.fn(async() => ({aesKey: new Uint8Array(), aesIv: new Uint8Array()})),
  getMsgKey: vi.fn(async() => new Uint8Array(16)),
  invokeCrypto: vi.fn(),
  getAccountUserId: vi.fn(async(_accountNumber: number) => undefined as number | undefined),
  switchAccount: vi.fn(async(_accountNumber: number) => true),
  closeAddAccount: vi.fn(),
  confirmationPopup: vi.fn(async(_options?: {onPopup?: (popup: unknown) => void}) => undefined),
  appNavigationFocus: vi.fn(),
  createNotificationImage: vi.fn(async() => 'avatar.png'),
  proxyInvoke: vi.fn((method: string, payload: any) => method === 'getAccountUserId' ?
    mocks.getAccountUserId(payload.accountNumber) : Promise.resolve(undefined)),
  appManagersManager: {
    areManagersCreated: false,
    getManagersByAccount: vi.fn(),
    start: vi.fn(),
    stateManagersByAccount: {} as Record<number, {userId?: number}>,
    setTabServiceWorkerOnline: vi.fn(),
    onServiceWorkerPort: vi.fn(),
    removeServiceWorkerTab: vi.fn()
  },
  accountHolds: vi.fn(),
  accountCount: vi.fn(async() => 2),
  passcodeLocked: false,
  switchingTo: undefined as number | undefined,
  getKeysIdsWithAccounts: vi.fn(async() => [['key-for-200', 2]] as [string, number][]),
  rootScopeAddEventListener: vi.fn(),
  setInnerPeer: vi.fn(),
  openStoriesForPeer: vi.fn(),
  notification: {custom: {msg_id: '1'}},
  fillPushObject: vi.fn((_method: string, data: any) => data),
  clickHandler: undefined as ((data: any) => Promise<any>) | undefined
}));

vi.mock('@config/modes', async(importOriginal) => {
  const actual = await importOriginal<typeof import('@config/modes')>();
  return {...actual, default: {...actual.default, get noServiceWorker() { return mocks.noServiceWorker; }}};
});
vi.mock('@config/debug', async(importOriginal) => ({
  ...await importOriginal<typeof import('@config/debug')>(),
  MOUNT_CLASS_TO: {}
}));
vi.mock('@appManagers/appManagersManager', () => ({default: mocks.appManagersManager}));
vi.mock('@lib/accounts/accountController', () => ({default: {
  get: vi.fn(),
  holds: mocks.accountHolds,
  getTotalAccounts: mocks.accountCount
}}));
vi.mock('@lib/crypto/cryptoMessagePort', () => ({default: {invokeCrypto: mocks.invokeCrypto}}));
vi.mock('@lib/mtproto/messageKeyUtils', () => ({
  MessageKeyUtils: {getAesKeyIv: mocks.getAesKeyIv, getMsgKey: mocks.getMsgKey}
}));
vi.mock('@lib/mtproto/tl_utils', () => ({
  TLDeserialization: class {
    fetchIntBytes(bits: number) {
      return new Uint8Array(bits / 8);
    }

    getOffset() {
      return 0;
    }

    fetchInt() {
      return 1;
    }

    fetchStringWithLength() {
      return JSON.stringify(mocks.notification);
    }
  }
}));
vi.mock('@lib/passcode/deferredIsUsingPasscode', () => ({default: {isUsingPasscode: vi.fn(), resolveDeferred: vi.fn()}}));
vi.mock('@helpers/bytes/bytesCmp', () => ({default: () => true}));
vi.mock('@helpers/bytes/bytesCmpConstTime', () => ({default: () => true}));
vi.mock('@helpers/audioAssetPlayer', () => ({default: class {}}));
vi.mock('@helpers/middleware', () => ({getMiddleware: () => ({clean: vi.fn()})}));
vi.mock('@lib/accounts/bindManagersToAccount', () => ({bindManagersToSession: mocks.bindManagers}));
vi.mock('@components/confirmationPopup', () => ({default: mocks.confirmationPopup}));
vi.mock('@components/appNavigationController', () => ({default: {focus: mocks.appNavigationFocus}}));
vi.mock('@helpers/createNotificationImage', () => ({default: mocks.createNotificationImage}));
vi.mock('@lib/accounts/getCurrentAccount', () => ({
  getAccountSession: () => ({accountNumber: mocks.currentAccount}),
  isSessionLeaving: (session: {accountNumber: number}) => session.accountNumber !== mocks.currentAccount || mocks.switchingTo !== undefined,
  getCurrentAccount: () => mocks.currentAccount,
  getAccountSwitchingTo: () => mocks.switchingTo
}));
vi.mock('@lib/appManagers/appTabsManager', () => ({default: {
  start: vi.fn(),
  addTab: vi.fn(),
  getTabs: vi.fn(() => []),
  deleteTab: vi.fn(),
  onTabStateChange: vi.fn()
}}));
vi.mock('@lib/apiManagerProxy', () => ({default: {
  getChat: () => ({title: 'Forum'}),
  isCurrentServiceWorker: (worker: unknown) => worker === mocks.verifiedWorker,
  invoke: (...args: [string, any]) => mocks.proxyInvoke(...args),
  pushSingleManager: {
    isRegistered: async() => false,
    decryptPush: mocks.decryptPush,
    getKeysIdsWithAccounts: mocks.getKeysIdsWithAccounts
  },
  serviceMessagePort: {invoke: mocks.fillPushObject}
}}));
vi.mock('@components/passcodeLock/passcodeLockScreenController', () => ({default: {
  getIsLocked: () => mocks.passcodeLocked
}}));
vi.mock('@lib/rootScope', () => ({default: {
  get myId() {
    return mocks.currentUserId;
  },
  addEventListener: mocks.rootScopeAddEventListener
}}));
vi.mock('@lib/solidjs/hotReloadGuardProvider', () => ({hotReloadGuard: {
  closeAddAccount: mocks.closeAddAccount,
  switchAccount: mocks.switchAccount,
  confirmationPopup: mocks.confirmationPopup,
  appImManager: {setInnerPeer: mocks.setInnerPeer, openStoriesForPeer: mocks.openStoriesForPeer}
}}));
vi.mock('@lib/webPushApiManager', () => ({default: {addEventListener: mocks.addPushListener, setLocalNotificationsDisabled: vi.fn()}}));
vi.mock('@stores/appSettings', () => ({useAppSettings: () => [{notifications: {push: false}}]}));
vi.mock('solid-js', async(importOriginal) => ({
  ...await importOriginal<typeof import('solid-js')>(),
  createEffect: vi.fn(),
  createRoot: (callback: (dispose: () => void) => unknown) => callback(vi.fn()),
  on: vi.fn()
}));

import AppStoriesManager from '@appManagers/appStoriesManager';
import {openPeerStories} from '@components/stories/openPeerStories';
import {UiNotificationsManager} from '@lib/uiNotificationsManager';
import pushSingleManager from '@lib/appManagers/pushSingleManager';
import I18n from '@lib/langPack';
import {NOTIFICATION_ICON_PATH} from '@config/notifications';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.noServiceWorker = false;
  mocks.currentAccount = 3;
  mocks.currentUserId = undefined;
  mocks.switchingTo = undefined;
  mocks.passcodeLocked = false;
  mocks.notification = {custom: {msg_id: '1'}};
  mocks.clickHandler = undefined;
  mocks.getAesKeyIv.mockReset().mockResolvedValue({aesKey: new Uint8Array(), aesIv: new Uint8Array()});
  mocks.getMsgKey.mockReset().mockResolvedValue(new Uint8Array(16));
  mocks.invokeCrypto.mockReset();
  mocks.getAccountUserId.mockReset().mockResolvedValue(undefined);
  mocks.switchAccount.mockReset().mockImplementation(async(accountNumber: number) => {
    mocks.currentAccount = accountNumber;
    return true;
  });
  mocks.confirmationPopup.mockReset().mockImplementation((options) => {
    options?.onPopup?.({});
    return Promise.resolve(undefined);
  });
  mocks.appNavigationFocus.mockReset();
  mocks.createNotificationImage.mockReset().mockResolvedValue('avatar.png');
  mocks.proxyInvoke.mockReset().mockImplementation((method: string, payload: any) => method === 'getAccountUserId' ?
    mocks.getAccountUserId(payload.accountNumber) : Promise.resolve(undefined));
  mocks.appManagersManager.getManagersByAccount.mockReset().mockReturnValue({});
  mocks.appManagersManager.start.mockReset();
  mocks.appManagersManager.stateManagersByAccount = {};
  mocks.accountHolds.mockReset().mockResolvedValue(false);
  mocks.accountCount.mockReset().mockResolvedValue(2);
  mocks.getKeysIdsWithAccounts.mockReset().mockResolvedValue([['key-for-200', 2]]);
  mocks.bindManagers.mockReset().mockReturnValue({
    appChatsManager: {hasChat: vi.fn(async() => true), isChannel: vi.fn(async() => false)},
    appUsersManager: {hasUser: vi.fn(async() => true)},
    appMessagesIdsManager: {generateMessageId: vi.fn(async() => 5)}
  });
  mocks.rootScopeAddEventListener.mockReset();
  mocks.setInnerPeer.mockReset();
  mocks.openStoriesForPeer.mockReset();
  mocks.fillPushObject.mockReset().mockImplementation((_method: string, data: any) => data);
  mocks.addPushListener.mockReset().mockImplementation((name: string, callback: (data: any) => Promise<any>) => {
    if(name === 'push_notification_click') {
      mocks.clickHandler = callback;
    }
  });
  (pushSingleManager as any).keys = Promise.resolve([]);
  new UiNotificationsManager().construct();
});

test('does not open a pending push after switching away while it decrypts', async() => {
  let resolveDecryption!: (data: any) => void;
  const decryption = new Promise<any>((resolve) => resolveDecryption = resolve);
  mocks.invokeCrypto.mockReturnValue(decryption);
  (pushSingleManager as any).keys = Promise.resolve([{
    key: new Uint8Array(),
    id: new Uint8Array(8),
    idBase64: 'slot-three-key',
    accountNumber: 3
  }]);
  mocks.decryptPush.mockImplementation((p: string, keyId: string) => pushSingleManager.decryptPush(p, keyId));
  const peerId: any = {isAnyChat: () => true, toChatId: () => 1};
  peerId.toPeerId = () => peerId;
  mocks.fillPushObject.mockImplementation((_method: string, data: any) => ({
    ...data,
    custom: {...data.custom, peerId}
  }));
  expect(mocks.clickHandler).toBeDefined();

  const handlingClick = mocks.clickHandler!({p: 'AA==', keyIdBase64: 'slot-three-key'});
  await vi.waitFor(() => expect(mocks.invokeCrypto).toHaveBeenCalledOnce());
  mocks.currentAccount = 1;
  resolveDecryption(new Uint8Array());
  await handlingClick;

  expect(mocks.bindManagers).not.toHaveBeenCalled();
});

test('does not open a plaintext push for another user who reused the displayed slot', async() => {
  mocks.currentAccount = 2;
  mocks.currentUserId = 200;
  const peerId: any = {isAnyChat: () => true, toChatId: () => 1};
  peerId.toPeerId = () => peerId;

  const handlingClick = mocks.clickHandler!({
    user_id: 200,
    accountNumber: 2,
    custom: {msg_id: '1', peerId}
  });
  const dialogsMultiupdate = mocks.rootScopeAddEventListener.mock.calls
  .find(([eventName]) => eventName === 'dialogs_multiupdate')?.[1];
  dialogsMultiupdate();
  await handlingClick;

  await vi.waitFor(() => {
    expect(mocks.accountHolds.mock.calls.length + mocks.setInnerPeer.mock.calls.length).toBeGreaterThan(0);
  });
  expect(mocks.accountHolds).toHaveBeenCalledWith(2, 200);
  expect(mocks.setInnerPeer).not.toHaveBeenCalled();
});

test('does not navigate when the displayed account holds the user but the tab shows another user', async() => {
  mocks.currentAccount = 2;
  mocks.currentUserId = 300;
  mocks.accountHolds.mockResolvedValue(true);
  const peerId: any = {isAnyChat: () => true, toChatId: () => 1};
  peerId.toPeerId = () => peerId;

  const handlingClick = mocks.clickHandler!({
    user_id: 200,
    accountNumber: 2,
    custom: {msg_id: '1', peerId}
  });
  const dialogsMultiupdate = mocks.rootScopeAddEventListener.mock.calls
  .find(([eventName]) => eventName === 'dialogs_multiupdate')?.[1];
  dialogsMultiupdate();
  await expect(handlingClick).resolves.toBe(false);

  expect(mocks.accountHolds).toHaveBeenCalledWith(2, 200);
  expect(mocks.setInnerPeer).not.toHaveBeenCalled();
});

test('rejects a push for the account being left while an in-place switch is paused', async() => {
  mocks.currentAccount = 1;
  mocks.currentUserId = 200;
  mocks.switchingTo = 2;
  mocks.accountHolds.mockResolvedValue(true);
  const peerId: any = {isAnyChat: () => true, toChatId: () => 1};
  peerId.toPeerId = () => peerId;

  const handlingClick = mocks.clickHandler!({
    user_id: 200,
    accountNumber: 1,
    custom: {msg_id: 'paused-switch', peerId}
  });
  const dialogsMultiupdate = mocks.rootScopeAddEventListener.mock.calls
  .find(([eventName]) => eventName === 'dialogs_multiupdate')?.[1];
  dialogsMultiupdate();
  await expect(handlingClick).resolves.toBe(false);

  expect(mocks.setInnerPeer).not.toHaveBeenCalled();
});

test('waits for chat navigation before acknowledging and keeps a rejected click retryable', async() => {
  mocks.currentAccount = 2;
  mocks.currentUserId = 200;
  mocks.accountHolds.mockResolvedValue(true);
  mocks.setInnerPeer.mockRejectedValueOnce(new Error('chat did not open'));
  const peerId: any = {isAnyChat: () => true, toChatId: () => 1};
  peerId.toPeerId = () => peerId;
  const data = {user_id: 200, accountNumber: 2, custom: {msg_id: 'retry-open', peerId}};

  const failedOpen = mocks.clickHandler!(data);
  const dialogsMultiupdate = mocks.rootScopeAddEventListener.mock.calls
  .find(([eventName]) => eventName === 'dialogs_multiupdate')?.[1];
  dialogsMultiupdate();
  await expect(failedOpen).resolves.toBe(false);

  mocks.setInnerPeer.mockResolvedValueOnce(undefined);
  await expect(mocks.clickHandler!(data)).resolves.toBe(true);
  expect(mocks.setInnerPeer).toHaveBeenCalledTimes(2);
});

test('waits for story navigation before acknowledging and retries a rejected story open', async() => {
  mocks.currentAccount = 2;
  mocks.currentUserId = 200;
  mocks.accountHolds.mockResolvedValue(true);
  mocks.openStoriesForPeer.mockRejectedValueOnce(new Error('story did not open'));
  mocks.bindManagers.mockReturnValue({
    appUsersManager: {getSelf: vi.fn(async() => ({id: {toPeerId: () => 200}}))}
  });
  const data = {
    user_id: 200,
    accountNumber: 2,
    loc_key: 'REACT_STORY',
    custom: {msg_id: 'story-1', story_id: 'story-1', peerId: {toPeerId: () => 200}}
  };

  const failedOpen = mocks.clickHandler!(data);
  const dialogsMultiupdate = mocks.rootScopeAddEventListener.mock.calls
  .find(([eventName]) => eventName === 'dialogs_multiupdate')?.[1];
  dialogsMultiupdate();
  await expect(failedOpen).resolves.toBe(false);
  mocks.openStoriesForPeer.mockResolvedValueOnce(true);
  await expect(mocks.clickHandler!(data)).resolves.toBe(true);
  expect(mocks.openStoriesForPeer).toHaveBeenCalledTimes(2);
});

function storyViewer() {
  mocks.currentAccount = 2;
  mocks.currentUserId = 200;
  mocks.accountHolds.mockResolvedValue(true);
  const getPeerStories = vi.fn().mockResolvedValue({stories: [{id: 9}]});
  const getStoryById = vi.fn().mockResolvedValue({id: 9});
  mocks.bindManagers.mockReturnValue({
    appUsersManager: {getSelf: async() => ({id: 200}), hasUser: async() => true}
  });
  const mount = vi.fn();
  const toast = vi.fn();
  mocks.openStoriesForPeer.mockImplementation((peerId, id, shouldOpen) =>
    openPeerStories({peerId, id, shouldOpen}, {getPeerStories, getStoryById}, {
      canOpen: () => true, createStoriesViewer: mount, createStoriesViewerWithStory: mount, toastNew: toast
    }));
  const dialogsMultiupdate = mocks.rootScopeAddEventListener.mock.calls
  .find(([eventName]) => eventName === 'dialogs_multiupdate')?.[1];
  dialogsMultiupdate();
  return {mount, toast, getPeerStories, getStoryById};
}

test.each(['fetch', 'save'])('retries the same reaction after a failed story %s without caching expiry', async(phase) => {
  const {toast, mount, getStoryById} = storyViewer();
  const invokeApi = vi.fn().mockResolvedValue({stories: [{id: 9}]});
  const saveStoriesStories = vi.fn(({stories}) => stories);
  if(phase === 'fetch') invokeApi.mockRejectedValueOnce(new Error('offline'));
  else saveStoriesStories.mockImplementationOnce(() => {throw new Error('save failed');});
  const manager = Object.assign(Object.create(AppStoriesManager.prototype), {
    cache: {},
    apiManager: {invokeApi},
    appPeersManager: {getInputPeerById: vi.fn()},
    rootScope: {dispatchEvent: vi.fn()},
    saveStoriesStories
  }) as AppStoriesManager;
  getStoryById.mockImplementation(manager.getStoryById.bind(manager));
  const data = {
    clickId: phase + '-reaction', accountNumber: 2, user_id: 200, loc_key: 'REACT_STORY',
    custom: {story_id: '9', peerId: '200'}
  };
  await expect(mocks.clickHandler!(data)).resolves.toBe(false);
  const cache = manager.getPeerStoriesCache((200).toPeerId());
  expect(cache.deleted.has(9)).toBe(false);
  expect(cache.getStoriesPromises.size).toBe(0);
  expect(invokeApi).toHaveBeenCalledOnce();
  expect(mount).not.toHaveBeenCalled();
  await expect(mocks.clickHandler!(data)).resolves.toBe(true);
  await expect(mocks.clickHandler!(data)).resolves.toBe(true);
  expect(invokeApi).toHaveBeenCalledTimes(2);
  expect(mount).toHaveBeenCalledOnce();
  expect(toast).not.toHaveBeenCalled();
});

test('acknowledges an empty story list once without mounting a viewer', async() => {
  const {toast, mount, getPeerStories, getStoryById} = storyViewer();
  getPeerStories.mockResolvedValue({stories: []});
  const data = {
    clickId: 'expired-stories', accountNumber: 2, user_id: 200, loc_key: 'STORY',
    custom: {story_id: '9', peerId: '7'}
  };
  await expect(mocks.clickHandler!(data)).resolves.toBe(true);
  await expect(mocks.clickHandler!(data)).resolves.toBe(true);
  expect(getPeerStories).toHaveBeenCalledOnce();
  expect(getStoryById).not.toHaveBeenCalled();
  expect(toast).toHaveBeenCalledExactlyOnceWith({langPackKey: 'Story.ExpiredToast'});
  expect(mount).not.toHaveBeenCalled();
});

test('acknowledges an expired reaction so subsequent pings do not repeat its toast', async() => {
  const {toast, mount, getStoryById} = storyViewer();
  getStoryById.mockResolvedValue(undefined);
  const data = {
    clickId: 'expired-reaction', accountNumber: 2, user_id: 200, loc_key: 'REACT_STORY',
    custom: {story_id: '9', peerId: '200'}
  };
  await expect(mocks.clickHandler!(data)).resolves.toBe(true);
  await expect(mocks.clickHandler!(data)).resolves.toBe(true);
  expect(toast).toHaveBeenCalledOnce();
  expect(toast).toHaveBeenCalledWith({langPackKey: 'Story.ExpiredToast'});
  expect(mount).not.toHaveBeenCalled();
});

test.each(['peer', 'single'])('only the retry mounts when the %s story read outlives its delivery', async(read) => {
  const {mount, toast, getPeerStories, getStoryById} = storyViewer();
  const delayed = read === 'peer' ? getPeerStories : getStoryById;
  let finish!: () => void;
  delayed.mockReturnValueOnce(new Promise((resolve) => {
    finish = () => resolve(read === 'peer' ? {stories: [{id: 9}]} : {id: 9});
  }));
  const now = vi.spyOn(Date, 'now').mockReturnValue(0);
  const data = {
    clickId: 'delayed-story-' + read, user_id: 200, accountNumber: 2,
    deliveryExpiresAt: 10_000, loc_key: 'REACT_STORY',
    custom: {story_id: '9', peerId: '200'}
  };

  const firstDelivery = mocks.clickHandler!(data);
  await vi.waitFor(() => expect(delayed).toHaveBeenCalledOnce());
  now.mockReturnValue(11_000);
  vi.resetModules();
  const {handlePushNotificationClick} = await import('@lib/uiNotificationsPushClick');
  await expect(handlePushNotificationClick({
    ...data, deliveryExpiresAt: 21_000
  } as any, Promise.resolve(), vi.fn())).resolves.toBe(true);
  expect(mount).toHaveBeenCalledOnce();
  finish();
  await expect(firstDelivery).resolves.toBe(false);
  expect(mount).toHaveBeenCalledOnce();
  expect(getStoryById).toHaveBeenCalledTimes(read === 'peer' ? 1 : 2);
  expect(toast).not.toHaveBeenCalled();
});

test('routes passcode fallback clicks by key id when user id is redacted', async() => {
  mocks.currentAccount = 2;
  mocks.accountHolds.mockResolvedValue(false);
  const peerId: any = {isAnyChat: () => true, toChatId: () => 1};
  peerId.toPeerId = () => peerId;
  const handlingClick = mocks.clickHandler!({
    user_id: 0,
    accountNumber: 2,
    keyIdBase64: 'key-for-200',
    custom: {msg_id: 'locked-fallback', peerId}
  });
  const dialogsMultiupdate = mocks.rootScopeAddEventListener.mock.calls
  .find(([eventName]) => eventName === 'dialogs_multiupdate')?.[1];
  dialogsMultiupdate();
  await expect(handlingClick).resolves.toBe(true);

  expect(mocks.accountHolds).not.toHaveBeenCalled();
  expect(mocks.getKeysIdsWithAccounts).toHaveBeenCalledTimes(2);
  expect(mocks.setInnerPeer).toHaveBeenCalledOnce();
});

test('preserves a decrypted recipient when the locked envelope has user id zero', async() => {
  mocks.currentAccount = 2;
  mocks.currentUserId = 300;
  mocks.accountHolds.mockResolvedValue(true);
  mocks.decryptPush.mockResolvedValue({
    user_id: 200,
    accountNumber: 2,
    custom: {msg_id: 'decrypted-recipient', peerId: {
      isAnyChat: () => true,
      toChatId: () => 1,
      toPeerId() { return this; }
    }}
  });

  const handlingClick = mocks.clickHandler!({p: 'AA==', user_id: 0, accountNumber: 2, keyIdBase64: 'key-for-200'});
  const dialogsMultiupdate = mocks.rootScopeAddEventListener.mock.calls
  .find(([eventName]) => eventName === 'dialogs_multiupdate')?.[1];
  dialogsMultiupdate();
  await expect(handlingClick).resolves.toBe(false);

  expect(mocks.accountHolds).toHaveBeenCalledWith(2, 200);
  expect(mocks.setInnerPeer).not.toHaveBeenCalled();
});

test('uses the real worker bridge for fallback identity and refuses a click after slot replacement', async() => {
  const MTProtoMessagePort = (await import('@lib/mainWorker/mainMessagePort')).default;
  await import('@lib/mainWorker/index.worker');
  const workerPort = MTProtoMessagePort.getNonMasterInstance();
  const clientPort = new MTProtoMessagePort<true>();
  const channel = new MessageChannel();
  const invoke = vi.spyOn(clientPort, 'invoke');
  // SuperMessagePort suppresses postMessage in Vitest, so forward the real tasks through this channel.
  const postTask = (port: any, task: any) => {
    const ports = Array.isArray(port) ? port : port ? [port] : [];
    ports.forEach((target) => target.postMessage(task, task.transfer));
  };
  (clientPort as any).postMessage = postTask;
  (workerPort as any).postMessage = postTask;
  clientPort.attachPort(channel.port1);
  workerPort.attachPort(channel.port2);
  mocks.appManagersManager.stateManagersByAccount = {2: {userId: 200}};
  mocks.appManagersManager.getManagersByAccount.mockReturnValue({
    2: {rootScope: {myId: 0}}
  });
  mocks.proxyInvoke.mockImplementation((method: string, payload: any) =>
    clientPort.invoke(method as any, payload as any));

  const manager = new UiNotificationsManager();
  const notify = vi.spyOn(manager, 'notify').mockResolvedValue(undefined);
  const account = {managers: {
    appUsersManager: {userId: vi.fn(() => 200)}
  }};
  const payload = {
    notification: {title: 'title', message: 'message'},
    account,
    accountNumber: 2,
    isDifferentAccount: false,
    isOtherTabActive: false,
    peerId: 123 as any,
    peerString: 'peer',
    peerTitle: 'peer title',
    hideContent: true,
    custom: {msg_id: 'fallback', peerId: {
      isAnyChat: () => true,
      toChatId: () => 1,
      toPeerId() { return this; }
    }}
  };

  try {
    await (manager as any).finishNotification(payload);
    const fallbackPayload = notify.mock.calls[0][1];
    expect(fallbackPayload).toEqual(expect.objectContaining({accountNumber: 2, user_id: 200}));
    expect(invoke).toHaveBeenCalledWith('getAccountUserId', {accountNumber: 2});
    expect(mocks.appManagersManager.getManagersByAccount).toHaveBeenCalled();

    mocks.appManagersManager.stateManagersByAccount[2].userId = 300;
    await expect(clientPort.invoke('getAccountUserId', {accountNumber: 2})).resolves.toBe(300);
    mocks.currentAccount = 2;
    mocks.currentUserId = 300;
    mocks.accountHolds.mockResolvedValue(true);
    const handlingClick = mocks.clickHandler!(fallbackPayload);
    const dialogsMultiupdate = mocks.rootScopeAddEventListener.mock.calls
    .find(([eventName]) => eventName === 'dialogs_multiupdate')?.[1];
    dialogsMultiupdate();
    await expect(handlingClick).resolves.toBe(false);
    expect(mocks.accountHolds).toHaveBeenCalledWith(2, 200);
    expect(mocks.setInnerPeer).not.toHaveBeenCalled();

    notify.mockClear();
    mocks.passcodeLocked = true;
    await (manager as any).finishNotification(payload);
    expect(notify.mock.calls[0][1]).toEqual(expect.objectContaining({accountNumber: 2, keyIdBase64: 'key-for-200'}));
    expect(notify.mock.calls[0][1]).not.toHaveProperty('user_id');
  } finally {
    clientPort.detachPort(channel.port1);
    workerPort.detachPort(channel.port2);
    channel.port1.close();
    channel.port2.close();
  }
});

test('redacts a fallback recipient if passcode lock starts during the account lookup', async() => {
  const manager = new UiNotificationsManager();
  const notify = vi.spyOn(manager, 'notify').mockResolvedValue(undefined);
  let resolveUserId!: (userId: number) => void;
  mocks.getAccountUserId.mockReturnValue(new Promise<number>((resolve) => resolveUserId = resolve));
  const payload = {
    notification: {title: 'sender', message: 'private message'},
    account: {managers: {appUsersManager: {userId: vi.fn(() => 200)}}},
    accountNumber: 2,
    isDifferentAccount: false,
    isOtherTabActive: false,
    peerId: 123 as any,
    peerString: 'peer',
    peerTitle: 'peer title',
    hideContent: false,
    custom: {msg_id: 'fallback', peerId: {
      isAnyChat: () => true,
      toChatId: () => 1,
      toPeerId() { return this; }
    }}
  };

  const finishingNotification = (manager as any).finishNotification(payload);
  await vi.waitFor(() => expect(mocks.getAccountUserId).toHaveBeenCalledWith(2));
  mocks.passcodeLocked = true;
  resolveUserId(200);
  await finishingNotification;

  expect(notify.mock.calls[0][0]).toEqual(expect.objectContaining({
    title: I18n.format('PasscodeLock.NotificationTitle', true),
    message: I18n.format('PasscodeLock.NotificationDescription', true),
    image: NOTIFICATION_ICON_PATH
  }));
  expect(notify.mock.calls[0][1]).not.toHaveProperty('user_id');
  expect(notify.mock.calls[0][1]).toHaveProperty('keyIdBase64', 'key-for-200');
});

function desktopManager() {
  const manager = new UiNotificationsManager();
  manager.construct();
  (manager as any).stopped = false;
  (manager as any).appSettings = {notifications: {
    desktop: true,
    volume: 0,
    sound: false,
    novibrate: true
  }};
  (manager as any).toggleToggler = vi.fn().mockResolvedValue(undefined);
  vi.spyOn(manager as any, 'addPendingNotification').mockResolvedValue(undefined);
  return manager;
}

function fallbackNotification(active: object) {
  vi.stubGlobal('Notification', class {
    static permission = 'granted';
    constructor() { throw new Error('native notifications unavailable'); }
  });
  let resolveReady!: () => void;
  const registration = {
    active,
    showNotification: vi.fn().mockResolvedValue(undefined),
    getNotifications: async() => [{}]
  };
  const ready = new Promise((resolve) => resolveReady = () => resolve(registration));
  const getReady = vi.fn(() => ready);
  vi.stubGlobal('navigator', {serviceWorker: {get ready() { return getReady(); }}});
  const manager = desktopManager();
  const warn = vi.spyOn((manager as any).log, 'warn');
  const result = manager.notify({
    title: 'Sender', message: 'private message', image: 'avatar.png', tag: 'peer', noIncrement: true
  }, {accountNumber: 2, user_id: 200, custom: {msg_id: '9', peerId: '7'}} as any);
  return {registration, getReady, resolveReady, result, manager, warn};
}

test.each([true, false])('does not publish to another server with the same user ID (workers disabled: %s)', async(disabled) => {
  mocks.noServiceWorker = disabled;
  const {registration, getReady, resolveReady, result, manager, warn} = fallbackNotification({server: 'original', userId: 200});
  resolveReady();
  await result;
  if(disabled) expect(getReady).not.toHaveBeenCalled();
  expect(warn).toHaveBeenCalledWith(expect.stringContaining(disabled ? 'unavailable' : 'unverified'));
  expect((manager as any).notificationsUiSupport).toBe(false);
  expect(registration.showNotification).not.toHaveBeenCalled();
});

test('redacts the fallback and routes by key if the screen locks while the worker becomes ready', async() => {
  const {registration, getReady, resolveReady, result} = fallbackNotification(mocks.verifiedWorker);
  await vi.waitFor(() => expect(getReady).toHaveBeenCalledOnce());
  mocks.passcodeLocked = true;
  resolveReady();
  await result;
  expect(registration.showNotification).toHaveBeenCalledWith(
    I18n.format('PasscodeLock.NotificationTitle', true),
    expect.objectContaining({
      body: I18n.format('PasscodeLock.NotificationDescription', true),
      icon: NOTIFICATION_ICON_PATH,
      data: expect.objectContaining({accountNumber: 2, keyIdBase64: 'key-for-200'})
    })
  );
  expect(registration.showNotification.mock.calls[0][1].data).not.toHaveProperty('user_id');
});

function nativeNotification() {
  vi.useFakeTimers();
  let shownNotification: any;
  class MockNotification {
    static permission = 'granted';
    tag: string;
    close = vi.fn();
    show = vi.fn();
    onclick?: (event: Event) => unknown;
    onclose?: (event: Event) => unknown;

    constructor(_title: string, options: NotificationOptions) {
      this.tag = options.tag || '';
      shownNotification = this;
    }
  }
  vi.stubGlobal('Notification', MockNotification);

  const manager = desktopManager();
  mocks.getAccountUserId.mockResolvedValue(200);
  mocks.accountHolds.mockResolvedValue(true);
  mocks.switchAccount.mockImplementationOnce(async(account) => {
    mocks.currentAccount = account;
    mocks.currentUserId = 200;
    manager.onAccountSwitch(2);
    return true;
  });
  const clear = vi.spyOn(manager, 'clear').mockResolvedValue(undefined);
  const logError = vi.spyOn((manager as any).log, 'error');
  mocks.currentAccount = 1;
  const peerId = (7).toPeerId();
  const message = {_: 'message', peerId, fromId: peerId, mid: 9, pFlags: {unread: true}};
  manager.accounts.set(2, {managers: {
    appPeersManager: {getPeerString: async() => 'u7'},
    appUsersManager: {
      getUser: async() => ({first_name: 'Sender'}),
      getSelf: async() => ({id: 200, first_name: 'Recipient'})
    },
    appMessagesManager: {getMessageByPeer: async() => message}
  } as any});
  const buildMessage = () => manager.buildNotification({
    accountNumber: 2,
    message: message as any,
    peerTypeNotifySettings: {_: 'peerNotifySettings', show_previews: false}
  });
  return {manager, clear, logError, peerId, buildMessage, shown: () => shownNotification};
}

test('retries a failed notification module import and opens the message once', async() => {
  const {buildMessage, shown, clear} = nativeNotification();
  await buildMessage();
  vi.doMock('@lib/uiNotificationsPushClick', () => { throw new Error('chunk unavailable'); });
  mocks.confirmationPopup.mockRejectedValue('canceled').mockImplementationOnce(async() => {
    vi.doUnmock('@lib/uiNotificationsPushClick');
  });
  try {
    await shown().onclick(new Event('click'));
    expect(mocks.confirmationPopup).toHaveBeenCalledOnce();
    expect(mocks.confirmationPopup).toHaveBeenCalledBefore(mocks.setInnerPeer);
    expect(mocks.confirmationPopup).toHaveBeenCalledBefore(clear);
    expect(mocks.setInnerPeer).toHaveBeenCalledOnce();
    expect(mocks.setInnerPeer).toHaveBeenCalledWith(expect.objectContaining({peerId: 7, lastMsgId: 9}));
    expect(clear).toHaveBeenCalledOnce();
  } finally {
    vi.doUnmock('@lib/uiNotificationsPushClick');
  }
});

test('a native forum click keeps the topic and full message ID through render', async() => {
  const {manager, shown, clear} = nativeNotification();
  const peerId = (7).toPeerId(true);
  const message = {
    _: 'message', peerId, fromId: peerId, mid: 123456789, pFlags: {unread: true},
    reply_to: {_: 'messageReplyHeader', pFlags: {forum_topic: true}, reply_to_top_id: 17}
  };
  manager.accounts.set(2, {managers: {
    appPeersManager: {getPeerString: async() => 'c7', isForum: async() => true},
    dialogsStorage: {getForumTopic: async() => ({title: 'Topic'})},
    appMessagesManager: {getMessageByPeer: async() => message},
    appUsersManager: {getSelf: async() => ({id: 200, first_name: 'Recipient'})}
  } as any});
  await manager.buildNotification({
    accountNumber: 2, message: message as any,
    peerTypeNotifySettings: {_: 'peerNotifySettings', show_previews: false}
  });
  await shown().onclick(new Event('click'));
  expect(mocks.setInnerPeer).toHaveBeenCalledExactlyOnceWith({peerId, lastMsgId: message.mid, threadId: 17, waitForRender: true});
  expect(clear).toHaveBeenCalledExactlyOnceWith(2);
});

test('a newer navigation cancels a native message click without prompting or reopening it', async() => {
  // Use the same error instance as the lazy click handler after the story tests reset modules.
  const {PEER_CHANGED_ERROR} = await import('@components/chat/peerChangedError');
  const {buildMessage, shown, clear, logError} = nativeNotification();
  await buildMessage();
  let rejectRender!: (error: Error) => void;
  mocks.setInnerPeer.mockImplementationOnce(() => new Promise((_, reject) => rejectRender = reject));
  const click = shown().onclick(new Event('click'));
  await vi.waitFor(() => expect(mocks.setInnerPeer).toHaveBeenCalledOnce());
  rejectRender(PEER_CHANGED_ERROR);
  await click;

  expect(mocks.confirmationPopup).not.toHaveBeenCalled();
  expect(mocks.setInnerPeer).toHaveBeenCalledOnce();
  expect(logError).not.toHaveBeenCalled();
  expect(shown().close).not.toHaveBeenCalled();
  expect(clear).not.toHaveBeenCalled();
});

test('clears once when a narrow screen restores the current chat without changing peer', async() => {
  const {buildMessage, shown, clear} = nativeNotification();
  mocks.setInnerPeer.mockResolvedValueOnce(false);
  await buildMessage();
  await shown().onclick(new Event('click'));
  expect(mocks.setInnerPeer).toHaveBeenCalledOnce();
  expect(shown().close).toHaveBeenCalledOnce();
  expect(clear).toHaveBeenCalledOnce();
  expect(mocks.confirmationPopup).not.toHaveBeenCalled();
});

test('does not switch for a locked notification after its key moved to another slot', async() => {
  const {buildMessage, shown, clear} = nativeNotification();
  mocks.passcodeLocked = true;
  await buildMessage();
  mocks.getKeysIdsWithAccounts.mockResolvedValue([['key-for-200', 3]]);
  await shown().onclick(new Event('click'));
  expect(mocks.switchAccount).not.toHaveBeenCalled();
  expect(mocks.closeAddAccount).not.toHaveBeenCalled();
  expect(mocks.setInnerPeer).not.toHaveBeenCalled();
  expect(clear).not.toHaveBeenCalled();
});

test('keeps Add Account open when the notification recipient was replaced', async() => {
  const {buildMessage, shown, clear} = nativeNotification();
  await buildMessage();
  mocks.currentAccount = 2;
  mocks.currentUserId = 300;
  mocks.accountHolds.mockResolvedValue(false);
  await shown().onclick(new Event('click'));
  expect(mocks.accountHolds).toHaveBeenCalledWith(2, 200);
  expect(mocks.closeAddAccount).not.toHaveBeenCalled();
  expect(mocks.setInnerPeer).not.toHaveBeenCalled();
  expect(clear).not.toHaveBeenCalled();
});

test.each([
  {kind: 'message', open: mocks.setInnerPeer, target: [{peerId: 7, lastMsgId: 9, waitForRender: true}]},
  {kind: 'story', open: mocks.openStoriesForPeer, target: [7]},
  {kind: 'story reaction', open: mocks.openStoriesForPeer, target: [200, 11]}
])('retries a failed native $kind click before clearing the notification', async({kind, open, target}) => {
  const {manager, clear, logError, peerId, buildMessage, shown} = nativeNotification();
  const failure = new Error('navigation failed');
  open.mockRejectedValueOnce(failure).mockResolvedValueOnce(undefined);

  if(kind === 'message') {
    await buildMessage();
  } else if(kind === 'story') {
    await manager.buildNotification({accountNumber: 2, story: {peerId, storyId: 11}});
  } else {
    await manager.buildNotification({
      accountNumber: 2,
      storyReaction: {peerId, storyId: 11, reaction: {_: 'reactionEmoji', emoticon: '❤️'}, showPreview: true}
    });
  }

  const shownNotification = shown();
  await shownNotification.onclick(new Event('click'));

  expect(mocks.switchAccount).toHaveBeenCalledWith(2, expect.objectContaining({deferRetryPopup: expect.any(Function)}));
  expect(mocks.appNavigationFocus).toHaveBeenCalledOnce();
  expect(open).toHaveBeenCalledTimes(2);
  expect(open.mock.calls[1]).toEqual(target);
  expect(mocks.confirmationPopup).toHaveBeenCalledWith(expect.objectContaining({
    titleLangKey: 'Error.AnError',
    button: {langKey: 'MultiAccount.TryAgain'},
    cancelButton: {langKey: 'Cancel'}
  }));
  expect(logError).toHaveBeenCalledWith('notification click failed', failure);
  expect(mocks.confirmationPopup).toHaveBeenCalledBefore(shownNotification.close);
  expect(mocks.confirmationPopup).toHaveBeenCalledBefore(clear);
  expect(shownNotification.close).toHaveBeenCalledOnce();
  expect(clear).toHaveBeenCalledOnce();
  expect(clear).toHaveBeenCalledWith(2);
});

test('retries the same click after a chat is missing from cache and opens it once it loads', async() => {
  mocks.currentAccount = 2;
  mocks.currentUserId = 200;
  mocks.accountHolds.mockResolvedValue(true);
  const hasChat = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  mocks.bindManagers.mockReturnValue({
    appChatsManager: {hasChat, isChannel: vi.fn(async() => false)},
    appUsersManager: {hasUser: vi.fn(async() => true)},
    appMessagesIdsManager: {generateMessageId: vi.fn(async() => 5)}
  });
  const peerId: any = {isAnyChat: () => true, toChatId: () => 1};
  peerId.toPeerId = () => peerId;
  const data = {
    clickId: 'chat-cache-retry',
    user_id: 200,
    accountNumber: 2,
    custom: {msg_id: 'cache-retry', peerId}
  };

  const firstDelivery = mocks.clickHandler!(data);
  const dialogsMultiupdate = mocks.rootScopeAddEventListener.mock.calls
  .find(([eventName]) => eventName === 'dialogs_multiupdate')?.[1];
  dialogsMultiupdate();
  await expect(firstDelivery).resolves.toBe(false);
  await expect(mocks.clickHandler!(data)).resolves.toBe(true);
  await expect(mocks.clickHandler!(data)).resolves.toBe(true);
  expect(hasChat).toHaveBeenCalledTimes(2);
  expect(mocks.setInnerPeer).toHaveBeenCalledOnce();
});

test('retries the same click after a user is missing from cache and opens it once it loads', async() => {
  mocks.currentAccount = 2;
  mocks.currentUserId = 200;
  mocks.accountHolds.mockResolvedValue(true);
  const hasUser = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  mocks.bindManagers.mockReturnValue({
    appChatsManager: {hasChat: vi.fn(async() => true), isChannel: vi.fn(async() => false)},
    appUsersManager: {hasUser},
    appMessagesIdsManager: {generateMessageId: vi.fn(async() => 5)}
  });
  const peerId: any = {isAnyChat: () => false, toUserId: () => 77};
  peerId.toPeerId = () => peerId;
  const data = {
    clickId: 'user-cache-retry',
    user_id: 200,
    accountNumber: 2,
    custom: {msg_id: 'cache-retry', peerId}
  };

  const firstDelivery = mocks.clickHandler!(data);
  const dialogsMultiupdate = mocks.rootScopeAddEventListener.mock.calls
  .find(([eventName]) => eventName === 'dialogs_multiupdate')?.[1];
  dialogsMultiupdate();
  await expect(firstDelivery).resolves.toBe(false);
  await expect(mocks.clickHandler!(data)).resolves.toBe(true);
  await expect(mocks.clickHandler!(data)).resolves.toBe(true);
  expect(hasUser).toHaveBeenCalledTimes(2);
  expect(mocks.setInnerPeer).toHaveBeenCalledOnce();
});

test('rejects an expired click delivery before it can navigate late', async() => {
  mocks.currentAccount = 2;
  mocks.currentUserId = 200;
  mocks.accountHolds.mockResolvedValue(true);
  const peerId: any = {isAnyChat: () => true, toChatId: () => 1};
  peerId.toPeerId = () => peerId;

  const handlingClick = mocks.clickHandler!({
    user_id: 200,
    accountNumber: 2,
    deliveryExpiresAt: Date.now() - 1,
    custom: {msg_id: 'late-delivery', peerId}
  });
  const dialogsMultiupdate = mocks.rootScopeAddEventListener.mock.calls
  .find(([eventName]) => eventName === 'dialogs_multiupdate')?.[1];
  dialogsMultiupdate();
  await expect(handlingClick).resolves.toBe(false);
  expect(mocks.setInnerPeer).not.toHaveBeenCalled();
});

test('rechecks the delivery deadline after the recipient lookup', async() => {
  mocks.currentAccount = 2;
  mocks.currentUserId = 200;
  let resolveHolds!: (holds: boolean) => void;
  mocks.accountHolds.mockReturnValue(new Promise<boolean>((resolve) => resolveHolds = resolve));
  const peerId: any = {isAnyChat: () => true, toChatId: () => 1};
  peerId.toPeerId = () => peerId;
  const now = vi.spyOn(Date, 'now').mockReturnValue(100);

  const handlingClick = mocks.clickHandler!({
    user_id: 200,
    accountNumber: 2,
    deliveryExpiresAt: 150,
    custom: {msg_id: 'slow-recipient-check', peerId}
  });
  const dialogsMultiupdate = mocks.rootScopeAddEventListener.mock.calls
  .find(([eventName]) => eventName === 'dialogs_multiupdate')?.[1];
  dialogsMultiupdate();
  await vi.waitFor(() => expect(mocks.accountHolds).toHaveBeenCalledOnce());
  now.mockReturnValue(200);
  resolveHolds(true);

  await expect(handlingClick).resolves.toBe(false);
  expect(mocks.setInnerPeer).not.toHaveBeenCalled();
});

test('does not navigate a click id again after its first navigation completes', async() => {
  mocks.currentAccount = 2;
  mocks.currentUserId = 200;
  mocks.accountHolds.mockResolvedValue(true);
  const peerId: any = {isAnyChat: () => true, toChatId: () => 1};
  peerId.toPeerId = () => peerId;
  const data = {
    clickId: 'duplicate-navigation',
    user_id: 200,
    accountNumber: 2,
    custom: {msg_id: 'duplicate-navigation', peerId}
  };

  const firstDelivery = mocks.clickHandler!(data);
  const dialogsMultiupdate = mocks.rootScopeAddEventListener.mock.calls
  .find(([eventName]) => eventName === 'dialogs_multiupdate')?.[1];
  dialogsMultiupdate();
  await expect(firstDelivery).resolves.toBe(true);
  await expect(mocks.clickHandler!(data)).resolves.toBe(true);
  expect(mocks.setInnerPeer).toHaveBeenCalledOnce();
});

test('acknowledges a switch failure after its popup opens and before dismissal', async() => {
  const {handlePushNotificationClick} = await import('@lib/uiNotificationsPushClick');
  let openPopup!: () => void;
  let rejectDismissal!: (error: Error) => void;
  mocks.confirmationPopup.mockImplementationOnce((options) => {
    openPopup = () => options?.onPopup?.({});
    return new Promise<void>((_resolve, reject) => rejectDismissal = reject);
  });
  const logError = vi.fn();

  const acknowledgement = handlePushNotificationClick({switchFailed: true} as any, Promise.resolve(), logError);
  await expect(Promise.race([acknowledgement, Promise.resolve('popup not open yet')])).resolves.toBe('popup not open yet');

  expect(mocks.confirmationPopup).toHaveBeenCalledWith(expect.objectContaining({
    titleLangKey: 'MultiAccount.SwitchFailedTitle',
    descriptionLangKey: 'MultiAccount.SwitchFailed',
    button: {langKey: 'OK', isCancel: true}
  }));

  expect(openPopup).toBeDefined();
  openPopup();
  await expect(acknowledgement).resolves.toBe(true);

  rejectDismissal(new Error('popup dismissed'));
  await Promise.resolve();
  expect(logError).not.toHaveBeenCalled();
});

test('does not show an expired switch failure popup', async() => {
  const {handlePushNotificationClick} = await import('@lib/uiNotificationsPushClick');

  await expect(Promise.resolve(handlePushNotificationClick({
    switchFailed: true,
    deliveryExpiresAt: Date.now() - 1
  } as any, Promise.resolve(), vi.fn()))).resolves.toBe(false);

  expect(mocks.confirmationPopup).not.toHaveBeenCalled();
});

test('returns a failed acknowledgment and logs when switch failure popup creation rejects', async() => {
  const {handlePushNotificationClick} = await import('@lib/uiNotificationsPushClick');
  const creationError = new Error('popup creation failed');
  const logError = vi.fn();
  mocks.confirmationPopup.mockRejectedValueOnce(creationError);

  await expect(Promise.resolve(handlePushNotificationClick({switchFailed: true} as any, Promise.resolve(), logError)))
  .resolves.toBe(false);

  expect(logError).toHaveBeenCalledExactlyOnceWith('notification click switch failure popup creation failed', creationError);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
