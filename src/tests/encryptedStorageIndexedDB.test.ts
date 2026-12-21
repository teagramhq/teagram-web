import {IDBFactory, IDBKeyRange} from 'fake-indexeddb';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';

vi.mock('@lib/crypto/cryptoMessagePort', () => ({
  default: {
    invokeCryptoNew: async({args: [{data, encryptedData}]}: any) =>
      new Uint8Array(data ?? encryptedData).map((byte) => byte ^ 0x2b)
  }
}));
vi.mock('@lib/chatPageSnapshot', () => ({beginChatPageSnapshotShift: vi.fn(), finishChatPageSnapshotShift: vi.fn()}));
vi.mock('@lib/appManagers/appStoragesManager', () => ({AppStoragesManager: {clearAllStoresForAccount: vi.fn()}}));
vi.mock('@lib/files/cacheStorage', () => ({default: {deleteAllStorages: vi.fn()}}));
vi.mock('@lib/guestCredentialBroadcast', () => ({
  listenForGuestCredentialInvalidation: vi.fn(),
  notifyGuestCredentialInvalidation: vi.fn()
}));
vi.mock('@lib/rootScope', () => ({default: {dispatchEvent: vi.fn()}}));

beforeEach(async() => {
  vi.resetModules();
  localStorage.clear();
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('IDBKeyRange', IDBKeyRange);
  // fake-indexeddb returns typed arrays from the Node realm.
  vi.stubGlobal('Uint8Array', new TextEncoder().encode('').constructor);
  const {getCommonDatabaseState} = await import('@config/databases/state');
  const {default: IDBStorage} = await import('@lib/files/idb');
  const session = new IDBStorage(getCommonDatabaseState(), 'session');
  await session.save('settings', {passcode: {enabled: true}});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openTab() {
  // Separate worker singletons share only the IndexedDB factory and Web Locks.
  vi.resetModules();
  const {getCommonDatabaseState} = await import('@config/databases/state');
  const {default: EncryptionKeyStore} = await import('@lib/passcode/keyStore');
  EncryptionKeyStore.save({} as CryptoKey);
  const {default: EncryptedStorageLayer} = await import('@lib/encryptedStorageLayer');
  const tab = EncryptedStorageLayer.getInstance(getCommonDatabaseState(), 'localStorage__encrypted');
  await tab.ensureLoaded();
  return tab;
}

async function openAccountTab(enabled = true) {
  const tab = await openTab();
  const {default: mode} = await import('@lib/passcode/deferredIsUsingPasscode');
  mode.resolveDeferred(enabled);
  const {default: session} = await import('@lib/sessionStorage');
  const {default: accounts} = await import('@lib/accounts/accountController');
  const {getCommonDatabaseState} = await import('@config/databases/state');
  const {default: IDBStorage} = await import('@lib/files/idb');
  const common = new IDBStorage(getCommonDatabaseState(), 'session');
  vi.spyOn(session, 'encryptedStorageProxy').mockImplementation((type, ...args) => (tab as any)[type](...args));
  return {tab, session, accounts, common};
}

const account = {userId: 33, dcId: 4, dc4_auth_key: 'original', push_key: 'existing'} as const;
const completedPasscode = {
  verificationHash: new Uint8Array([1]),
  verificationSalt: new Uint8Array([2]),
  encryptionSalt: new Uint8Array([3]),
  recoveryPending: false
};

test('completed passcode metadata protects account saves and startup after a stale settings write', async() => {
  const {session, accounts, common} = await openAccountTab();
  await common.save('passcode', completedPasscode);
  await common.save('settings', {theme: 'night', passcode: {enabled: false}});

  await accounts.update(1, account);

  for(const key of ['account1', 'dc4_auth_key', 'user_auth']) {
    expect(await session.localStorageProxy('getStrict', key)).toBeUndefined();
  }
  const fresh = await openTab();
  expect(await fresh.get(['account1'])).toEqual([account]);
  await import('@lib/commonStateStorage');
  const {default: mode} = await import('@lib/passcode/deferredIsUsingPasscode');
  await expect(mode.isUsingPasscode()).resolves.toBe(true);
});

test('a stale encrypted tab cannot overwrite a migrated plaintext account with a partial update', async() => {
  const {tab, session, common} = await openAccountTab();
  const {decrypt} = await import('@lib/passcode/localStorageMigration');
  const {logger} = await import('@lib/logger');
  await common.save('passcode', completedPasscode);
  await tab.save('account3', account);
  const stale = await openAccountTab();
  await decrypt({
    encryptableKeys: new Set(['account3']),
    getEncryptedStorage: async() => tab,
    localStorageProxy: session.localStorageProxy.bind(session),
    log: logger('test')
  });
  await common.save('settings', {passcode: {enabled: false}});
  await common.delete('passcode');

  await expect(stale.accounts.update(3, {dc4_server_salt: 'new'})).rejects.toThrow(/passcode.*reload/i);
  expect(await session.localStorageProxy('getStrict', 'account3')).toEqual(account);
  expect(await (await openTab()).getAllEntries()).toEqual([]);
});

test('logout after an encrypted account commit cannot trigger legacy credential restoration', async() => {
  const {ApiManager} = await import('@appManagers/apiManager');
  const {default: mode} = await import('@lib/passcode/deferredIsUsingPasscode');
  await mode.isUsingPasscode();
  const {tab, session, accounts} = await openAccountTab();
  const legacy = vi.spyOn(accounts, 'updateStorageForLegacy');
  const save = session.set.bind(session);
  let loggedOut = false;
  vi.spyOn(session, 'set').mockImplementation(async(...args) => {
    const result = await save(...args);
    if(args[0].account1) {
      expect(await tab.get(['account1'], false)).toEqual([account]);
      await ApiManager.forceLogOutAll();
      loggedOut = true;
    }
    return result;
  });

  await expect(accounts.update(1, account)).rejects.toThrow(/passcode.*reload/i);
  expect(loggedOut).toBe(true);
  for(const key of ['account1', 'dc4_auth_key', 'user_auth', 'dc']) {
    expect(await session.localStorageProxy('getStrict', key)).toBeUndefined();
  }
  expect(legacy).not.toHaveBeenCalled();
  expect(await (await openTab()).getAllEntries()).toEqual([]);
});

test('a plaintext account commit still updates the legacy credentials', async() => {
  const {session, accounts, common} = await openAccountTab(false);
  await common.save('settings', {passcode: {enabled: false}});
  await accounts.update(1, account);
  expect(await session.localStorageProxy('getStrict', 'dc4_auth_key')).toBe(account.dc4_auth_key);
  expect(await session.localStorageProxy('getStrict', 'user_auth')).toMatchObject({id: account.userId});
});

test('overlapping account saves survive a fresh read through real IndexedDB transactions', async() => {
  const tabA = await openTab();
  await tabA.save(['account1', 'account3'], [{dc2_server_salt: 'old'}, {dc4_auth_key: 'old'}]);
  await tabA.flush();
  const tabB = await openTab();
  expect(tabB).not.toBe(tabA);

  const account1 = {dc2_server_salt: 'a1'};
  const account3 = {dc4_auth_key: 'b3'};
  await Promise.all([tabA.save('account1', account1), tabB.save('account3', account3)]);
  await Promise.all([tabA.flush(), tabB.flush()]);

  const fresh = await openTab();
  expect(await fresh.get(['account1', 'account3'])).toEqual([account1, account3]);
});

test('a first __proto__ save survives an overlapping save to another key in IndexedDB', async() => {
  const tabA = await openTab();
  const tabB = await openTab();
  const value = {label: 'first'};

  await Promise.all([tabA.save('__proto__', value), tabB.save('other', 'second')]);

  const fresh = await openTab();
  expect(await fresh.get(['__proto__', 'other'])).toEqual([value, 'second']);
  expect(await fresh.get(['constructor', 'toString'])).toEqual([undefined, undefined]);
  await fresh.delete('__proto__');
  expect(await fresh.get(['__proto__', 'other'], false)).toEqual([undefined, 'second']);
});

test('a concurrent account save does not restore a deleted account in IndexedDB', async() => {
  const tabA = await openTab();
  await tabA.save(['account2', 'account3'], [{userId: 2}, {userId: 3}]);
  const tabB = await openTab();
  const updated = {userId: 3, dcId: 4};

  await Promise.all([tabA.delete('account2'), tabB.save('account3', updated)]);

  const fresh = await openTab();
  expect(await fresh.get(['account2', 'account3'])).toEqual([undefined, updated]);
});

test('a clear prevents a stale tab from restoring accounts and permits fresh IndexedDB writes', async() => {
  const tabA = await openTab();
  await tabA.save('account2', {userId: 2});
  const tabB = await openTab();

  await tabA.clear();
  await expect(tabB.save('account3', {userId: 3})).rejects.toThrow(/cleared/);
  await tabB.flush();
  const fresh = await openTab();
  expect(await fresh.getAllEntries()).toEqual([]);
  await fresh.save('account1', {userId: 1});
  const reopened = await openTab();
  expect(await reopened.getAllEntries()).toEqual([['account1', {userId: 1}]]);
});

test('a stale ciphertext comparison aborts both updates and deletes in one IndexedDB transaction', async() => {
  const {getCommonDatabaseState} = await import('@config/databases/state');
  const {default: IDBStorage} = await import('@lib/files/idb');
  const store = new IDBStorage(getCommonDatabaseState(), 'localStorage__encrypted');
  await store.save(['data', 'data_revision'], [new Uint8Array([1]), 4]);
  const stale = await store.get<Uint8Array>('data');
  const newer = new Uint8Array([2]);
  await store.save('data', newer);

  await expect(store.compareAndWrite([
    {key: 'data_revision', present: true, value: 4},
    {key: 'data', present: true, value: stale}
  ], [['data_revision', 5]], ['data'])).resolves.toBe(false);
  expect(await store.get(['data', 'data_revision'])).toEqual([newer, 4]);
});

test('locked recovery names the store and explains how to retry without waiting inside the lock', async() => {
  const {default: AppStorage} = await import('@lib/storage');
  const {default: passcode} = await import('@lib/passcode/deferredIsUsingPasscode');
  const {getDatabaseState} = await import('@config/databases/state');
  const {default: IDBStorage} = await import('@lib/files/idb');
  const {withPasscodeStorageMigrationLock} = await import('@lib/passcode/storageMigrationLock');
  const db = getDatabaseState(1);
  passcode.resolveDeferred(true);
  const plain = new IDBStorage(db, 'webapp');
  await plain.save('item', 'pending');
  new AppStorage(db, 'webapp');

  await expect(withPasscodeStorageMigrationLock(() => AppStorage.loadEncryptedForAll(true)))
  .rejects.toThrow(/webapp.*unlock the app, then retry/i);
  expect(await plain.get('item')).toBe('pending');
});

test.each(['unlock', 'clear', 'remove'])('a locked session waits outside the migration lock until %s', async(action) => {
  const otherTab = await openTab();
  const tab = await openTab();
  const {default: LocalStorageController} = await import('@lib/localStorage');
  const {default: EncryptionKeyStore} = await import('@lib/passcode/keyStore');
  const {default: passcode} = await import('@lib/passcode/deferredIsUsingPasscode');
  passcode.resolveDeferred(true);
  EncryptionKeyStore.resetDeferred();
  const keyRead = vi.spyOn(EncryptionKeyStore, 'get');
  const request = vi.spyOn(navigator.locks, 'request');
  const storage = new LocalStorageController<{account1: {dcId: number}}>(['account1']);
  vi.spyOn(storage, 'encryptedStorageProxy').mockImplementation((type, ...args) => (tab as any)[type](...args));
  const plainWrite = vi.spyOn(storage, 'localStorageProxy');
  const saving = storage.set({account1: {dcId: 2}});
  const outcome = saving.then(() => 'saved', (error) => error);

  await vi.waitFor(() => expect(keyRead).toHaveBeenCalled());
  expect(request).not.toHaveBeenCalled();
  if(action === 'clear') await otherTab.clear();
  if(action === 'remove') {
    const {getCommonDatabaseState} = await import('@config/databases/state');
    const {default: IDBStorage} = await import('@lib/files/idb');
    await new IDBStorage(getCommonDatabaseState(), 'session').save('settings', {passcode: {enabled: false}});
  }
  EncryptionKeyStore.save({} as CryptoKey);

  if(action === 'unlock') await expect(outcome).resolves.toBe('saved');
  else await expect(saving).rejects.toThrow(/cleared|passcode/i);
  expect(plainWrite).not.toHaveBeenCalled();
  const fresh = await openTab();
  expect(await fresh.get(['account1'])).toEqual([action === 'unlock' ? {dcId: 2} : undefined]);
});
