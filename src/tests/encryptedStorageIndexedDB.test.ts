import {IDBFactory, IDBKeyRange} from 'fake-indexeddb';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';

vi.mock('@lib/crypto/cryptoMessagePort', () => ({
  default: {
    invokeCryptoNew: async({args: [{data, encryptedData}]}: any) =>
      new Uint8Array(data ?? encryptedData).map((byte) => byte ^ 0x2b)
  }
}));

beforeEach(async() => {
  vi.resetModules();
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
