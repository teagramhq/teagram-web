import {afterEach, beforeEach, expect, test, vi} from 'vitest';

const mocks = vi.hoisted(() => ({
  currentAccount: 3,
  currentUserId: undefined as number | undefined,
  addPushListener: vi.fn(),
  bindManagers: vi.fn(),
  decryptPush: vi.fn(),
  getAesKeyIv: vi.fn(async() => ({aesKey: new Uint8Array(), aesIv: new Uint8Array()})),
  getMsgKey: vi.fn(async() => new Uint8Array(16)),
  invokeCrypto: vi.fn(),
  accountHolds: vi.fn(),
  rootScopeAddEventListener: vi.fn(),
  setInnerPeer: vi.fn(),
  notification: {custom: {msg_id: '1'}},
  fillPushObject: vi.fn((_method: string, data: any) => data),
  clickHandler: undefined as ((data: any) => Promise<any>) | undefined
}));

vi.mock('@config/debug', async(importOriginal) => ({
  ...await importOriginal<typeof import('@config/debug')>(),
  MOUNT_CLASS_TO: {}
}));
vi.mock('@appManagers/appManagersManager', () => ({default: {getManagersByAccount: vi.fn()}}));
vi.mock('@lib/accounts/accountController', () => ({default: {get: vi.fn(), holds: mocks.accountHolds}}));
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
vi.mock('@helpers/cancellablePromise', () => ({
  default: () => {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => resolve = done);
    return Object.assign(promise, {resolve, resolveDeferred: resolve});
  },
  CancellablePromise: class {}
}));
vi.mock('@helpers/middleware', () => ({getMiddleware: () => ({clean: vi.fn()})}));
vi.mock('@lib/accounts/bindManagersToAccount', () => ({bindManagersToSession: mocks.bindManagers}));
vi.mock('@lib/accounts/getCurrentAccount', () => ({
  getCurrentAccount: () => mocks.currentAccount,
  getAccountSwitchingTo: (): undefined => undefined
}));
vi.mock('@lib/apiManagerProxy', () => ({default: {
  pushSingleManager: {decryptPush: mocks.decryptPush},
  serviceMessagePort: {invoke: mocks.fillPushObject}
}}));
vi.mock('@lib/rootScope', () => ({default: {
  get myId() {
    return mocks.currentUserId;
  },
  addEventListener: mocks.rootScopeAddEventListener
}}));
vi.mock('@lib/solidjs/hotReloadGuardProvider', () => ({hotReloadGuard: {
  closeAddAccount: vi.fn(),
  appImManager: {setInnerPeer: mocks.setInnerPeer, openStoriesForPeer: vi.fn()}
}}));
vi.mock('@lib/webPushApiManager', () => ({default: {addEventListener: mocks.addPushListener}}));
vi.mock('@stores/appSettings', () => ({useAppSettings: () => [{notifications: {push: false}}]}));
vi.mock('solid-js', async(importOriginal) => ({
  ...await importOriginal<typeof import('solid-js')>(),
  createEffect: vi.fn(),
  createRoot: (callback: (dispose: () => void) => unknown) => callback(vi.fn()),
  on: vi.fn()
}));

import {UiNotificationsManager} from '@lib/uiNotificationsManager';
import pushSingleManager from '@lib/appManagers/pushSingleManager';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.currentAccount = 3;
  mocks.currentUserId = undefined;
  mocks.notification = {custom: {msg_id: '1'}};
  mocks.clickHandler = undefined;
  mocks.getAesKeyIv.mockReset().mockResolvedValue({aesKey: new Uint8Array(), aesIv: new Uint8Array()});
  mocks.getMsgKey.mockReset().mockResolvedValue(new Uint8Array(16));
  mocks.invokeCrypto.mockReset();
  mocks.accountHolds.mockReset().mockResolvedValue(false);
  mocks.bindManagers.mockReset().mockReturnValue({
    appChatsManager: {hasChat: vi.fn(async() => true), isChannel: vi.fn(async() => false)},
    appMessagesIdsManager: {generateMessageId: vi.fn(async() => 5)}
  });
  mocks.rootScopeAddEventListener.mockReset();
  mocks.setInnerPeer.mockReset();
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

afterEach(() => vi.restoreAllMocks());
