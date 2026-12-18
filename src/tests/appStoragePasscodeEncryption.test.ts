import {afterEach, beforeAll, beforeEach, expect, test, vi} from 'vitest';
import {IDBKeyRange, indexedDB} from 'fake-indexeddb';

import {getCommonDatabaseState, getDatabaseState} from '@config/databases/state';
import IDBStorage from '@lib/files/idb';
import DeferredIsUsingPasscode from '@lib/passcode/deferredIsUsingPasscode';
import EncryptionKeyStore from '@lib/passcode/keyStore';
import {toggleEncryptedStorage} from '@lib/passcode/storageMigration';
import {withPasscodeStorageMigrationLock} from '@lib/passcode/storageMigrationLock';
import AppStorage from '@lib/storage';

// * fake keys that simply xor the payload, so reading with another key gives garbage, just like the real thing
const KEY_A = {id: 0x2b} as any as CryptoKey;
const KEY_B = {id: 0x5d} as any as CryptoKey;

vi.mock('@lib/crypto/cryptoMessagePort', () => ({
  default: {
    invokeCryptoNew: async({method, args}: any) => {
      const {key, data, encryptedData} = args[0];
      const id: number = key?.id ?? 0;
      const bytes = new Uint8Array(method === 'aes-local-encrypt' ? data : encryptedData);
      return bytes.map((byte) => byte ^ id);
    }
  }
}));

// * `Array.from` keeps the result in this realm, the one `instanceof Uint8Array` is checked against
const xor = (bytes: Uint8Array, key: CryptoKey) => new Uint8Array(Array.from(bytes, (byte) => byte ^ (key as any).id));
const encryptForTest = (data: Record<string, any>, key: CryptoKey) => xor(new TextEncoder().encode(JSON.stringify(data)), key);
const decryptForTest = (bytes: Uint8Array, key: CryptoKey) => JSON.parse(new TextDecoder().decode(xor(bytes, key)));

const flush = () => new Promise((resolve) => setTimeout(resolve, 50));

async function setPersistedPasscodeMode(enabled: boolean, recoveryPending = false) {
  const commonStorage = new IDBStorage(getCommonDatabaseState(), 'session');
  await commonStorage.save('settings', {passcode: {enabled}});
  if(enabled || recoveryPending) await commonStorage.save('passcode', {recoveryPending});
  else await commonStorage.delete('passcode');
}

const plainEntries = (accountNumber: 1 | 2 | 3 | 4) => new IDBStorage(getDatabaseState(accountNumber), 'webapp').getAllEntries();
const encryptedEntries = (accountNumber: 1 | 2 | 3 | 4) => new IDBStorage(getDatabaseState(accountNumber), 'webapp__encrypted')
.getAllEntries();
const encryptedData = async(accountNumber: 1 | 2 | 3 | 4) =>
  (await encryptedEntries(accountNumber)).find(([key]) => key === 'data')?.[1] as Uint8Array | undefined;
const expectEncryptedDataCleared = async(accountNumber: 1 | 2 | 3 | 4) => {
  const entries = await encryptedEntries(accountNumber);
  expect(entries).toEqual([
    ['data_clear_epoch', expect.any(Number)],
    ['data_revision', expect.any(Number)]
  ]);
  expect(entries.some(([key]) => key === 'data')).toBe(false);
};

beforeAll(() => {
  (globalThis as any).indexedDB = indexedDB;
  (globalThis as any).IDBKeyRange = IDBKeyRange;
  // * fake-indexeddb returns typed arrays from node's realm, which jsdom's own `Uint8Array` disowns
  (globalThis as any).Uint8Array = new TextEncoder().encode('').constructor;
});

beforeEach(() => setPersistedPasscodeMode(false));
afterEach(() => setPersistedPasscodeMode(false));

test('encrypts a store that was never opened before the passcode was enabled', async() => {
  DeferredIsUsingPasscode.resolveDeferred(false);
  EncryptionKeyStore.save(undefined);

  const db = getDatabaseState(1);

  // * a mini app wrote its device storage in a previous session
  await new IDBStorage(db, 'webapp').save('bot:device:token', 'secret');

  // * the storage exists, but nothing has opened it in this session
  const storage = new AppStorage(db, 'webapp');

  DeferredIsUsingPasscode.resolveDeferred(true);
  EncryptionKeyStore.save(KEY_A);
  await setPersistedPasscodeMode(false, true);
  await AppStorage.toggleEncryptedForAll(true);

  expect(await plainEntries(1)).toEqual([]);
  expect(await encryptedEntries(1)).toEqual([
    ['data', expect.any(Uint8Array)],
    ['data_clear_epoch', 0],
    ['data_revision', expect.any(Number)]
  ]);
  expect(await storage.get('bot:device:token')).toBe('secret');
});

test('encrypts leftovers of an already enabled passcode when the store is opened', async() => {
  await setPersistedPasscodeMode(true);
  const db = getDatabaseState(2);

  const storage = new AppStorage(db, 'webapp');
  await storage.set({'bot:device:fresh': 'new-value'});
  await flush();
  expect(await plainEntries(2)).toEqual([]);

  // * left unencrypted by a version that had the migration bug
  await new IDBStorage(db, 'webapp').save('bot:device:leftover', 'leaked');

  const anotherStorage = new AppStorage(db, 'webapp');
  expect(await anotherStorage.get('bot:device:leftover')).toBe('leaked');
  expect(await anotherStorage.get('bot:device:fresh')).toBe('new-value');

  await flush();
  expect(await plainEntries(2)).toEqual([]);
  expect(decryptForTest(await encryptedData(2) as Uint8Array, KEY_A)).toEqual({
    'bot:device:fresh': 'new-value',
    'bot:device:leftover': 'leaked'
  });
});

test('re-encrypts a store that was never opened when the passcode changes', async() => {
  await setPersistedPasscodeMode(true);
  const db = getDatabaseState(3);

  // * written in a previous session, encrypted with the current key
  await new IDBStorage(db, 'webapp__encrypted').save('data', encryptForTest({'bot:device:token': 'secret'}, KEY_A));

  const storage = new AppStorage(db, 'webapp');

  await AppStorage.loadEncryptedForAll();
  EncryptionKeyStore.save(KEY_B);
  await AppStorage.reEncryptEncrypted();
  await flush();

  expect(await storage.get('bot:device:token')).toBe('secret');
  expect(decryptForTest(await encryptedData(3) as Uint8Array, KEY_B)).toEqual({'bot:device:token': 'secret'});
});

test('loads an unopened store without reacquiring the migration lock held by passcode change', async() => {
  await setPersistedPasscodeMode(true);
  const baseDb = getDatabaseState(3);
  const db = {...baseDb, name: `${baseDb.name}_heldMigrationLock`} as any;
  const key = 'bot:device:token';
  await new IDBStorage(db, 'webapp__encrypted').save('data', encryptForTest({[key]: 'secret'}, KEY_B));

  DeferredIsUsingPasscode.resolveDeferred(true);
  EncryptionKeyStore.save(KEY_B);
  const storage = new AppStorage(db, 'webapp');
  const heldLocks = new Set<string>();
  const request = vi.fn(async(name: string, callback: () => Promise<unknown>) => {
    if(heldLocks.has(name)) throw new Error('passcode migration lock was reacquired');

    heldLocks.add(name);
    try {
      return await callback();
    } finally {
      heldLocks.delete(name);
    }
  });
  const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks');
  Object.defineProperty(navigator, 'locks', {configurable: true, value: {request}});

  try {
    await withPasscodeStorageMigrationLock(async() => {
      await AppStorage.loadEncryptedForAll(true);
    });
  } finally {
    if(originalLocks) Object.defineProperty(navigator, 'locks', originalLocks);
    else delete (navigator as any).locks;
  }

  expect(request.mock.calls.filter(([name]) => name === 'passcode-storage-migration')).toHaveLength(1);
  await expect(storage.get(key)).resolves.toBe('secret');
});

test('moves the data back when the passcode is disabled, opened store or not', async() => {
  await setPersistedPasscodeMode(true);
  // * never opened in this session, encrypted with the current key by a previous one
  const db = getDatabaseState(4);
  await new IDBStorage(db, 'webapp__encrypted').save('data', encryptForTest({'bot:device:lazy': 'kept'}, KEY_B));
  const lazyStorage = new AppStorage(db, 'webapp');

  // * same order as the worker: the flag flips first, the key goes away only after the migration
  DeferredIsUsingPasscode.resolveDeferred(false);
  await AppStorage.toggleEncryptedForAll(false);
  await setPersistedPasscodeMode(false);
  EncryptionKeyStore.save(undefined);

  expect(await plainEntries(1)).toEqual([['bot:device:token', 'secret']]);
  await expectEncryptedDataCleared(1);

  expect(await plainEntries(4)).toEqual([['bot:device:lazy', 'kept']]);
  await expectEncryptedDataCleared(4);
  expect(await lazyStorage.get('bot:device:lazy')).toBe('kept');
});

test('keeps an encrypted save made after a plaintext undefined row is removed', async() => {
  const baseDb = getDatabaseState(1);
  const db = {...baseDb, name: `${baseDb.name}_concurrentDelete`} as any;
  const key = 'bot:device:token';
  await new IDBStorage(db, 'webapp').save(key, undefined);
  await new IDBStorage(db, 'webapp__encrypted').save('data', encryptForTest({[key]: 'old'}, KEY_A));

  const storage = new AppStorage<Record<string, unknown>, any>(db, 'webapp');
  vi.resetModules();
  const {default: keyStoreA} = await import('@lib/passcode/keyStore');
  keyStoreA.save(KEY_A);

  const originalDeleteIfValuesMatch = IDBStorage.prototype.deleteIfValuesMatch;
  let interleavedSave = false;
  const deleteIfValuesMatch = vi.spyOn(IDBStorage.prototype, 'deleteIfValuesMatch')
  .mockImplementation(async function(this: any, entries, storeName) {
    const result = await originalDeleteIfValuesMatch.call(this, entries, storeName);
    if(!interleavedSave && entries.some(([entryName, value]) => entryName === key && value === undefined)) {
      interleavedSave = true;
      vi.resetModules();
      const {default: keyStoreB} = await import('@lib/passcode/keyStore');
      keyStoreB.save(KEY_A);
      const {default: EncryptedStorageLayer} = await import('@lib/encryptedStorageLayer');
      const tabB = EncryptedStorageLayer.getInstance(db, 'webapp__encrypted' as any);
      await tabB.ensureLoaded();
      await tabB.save(key, 'concurrent');
    }
    return result;
  });

  try {
    await toggleEncryptedStorage(storage.getStorageMigrationContext(), true);
  } finally {
    deleteIfValuesMatch.mockRestore();
  }

  expect(interleavedSave).toBe(true);
  const record = await new IDBStorage(db, 'webapp__encrypted').get('data') as Uint8Array;
  expect(decryptForTest(record, KEY_A)).toEqual({[key]: 'concurrent'});
});

test('clears both stores without waiting for the passcode key', async() => {
  await setPersistedPasscodeMode(true);
  const db = getDatabaseState(3);
  await new IDBStorage(db, 'webapp').save('bot:device:plain', 'left');
  await new IDBStorage(db, 'webapp__encrypted').save('data', encryptForTest({'bot:device:token': 'secret'}, KEY_B));

  // * locked: the passcode is on and nobody has entered it yet
  DeferredIsUsingPasscode.resolveDeferred(true);
  EncryptionKeyStore.resetDeferred();

  await new AppStorage(db, 'webapp').clear();

  expect(await plainEntries(3)).toEqual([]);
  await expectEncryptedDataCleared(3);
});

test('force logout clears a malformed encrypted payload and advances its counters', async() => {
  const baseDb = getDatabaseState(4);
  const db = {...baseDb, name: `${baseDb.name}_malformedLogout`} as any;
  const plainStore = new IDBStorage(db, 'webapp');
  const encryptedStore = new IDBStorage(db, 'webapp__encrypted');
  await plainStore.save('logout-secret', 'plaintext');
  await encryptedStore.save(['data', 'data_revision', 'data_clear_epoch'], ['malformed payload', 7, 3]);

  await new AppStorage(db, 'webapp').clear();

  await expect(plainStore.get('logout-secret')).resolves.toBeUndefined();
  await expect(encryptedStore.get('data')).resolves.toBeUndefined();
  await expect(encryptedStore.get(['data_revision', 'data_clear_epoch'])).resolves.toEqual([8, 4]);
});

test('encrypted storage write errors reject the AppStorage save promise', async() => {
  await setPersistedPasscodeMode(true);
  const db = {...getDatabaseState(1), name: `${getDatabaseState(1).name}_lockFailure`} as any;
  DeferredIsUsingPasscode.resolveDeferred(true);
  EncryptionKeyStore.save(KEY_A);
  const storage = new AppStorage<Record<string, unknown>, any>(db, 'webapp');
  const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks');
  delete (navigator as any).locks;

  try {
    await expect(storage.set({'bot:device:token': 'secret'})).rejects.toThrow(
      'Web Locks are required to update passcode storage'
    );
    await expect(storage.delete('bot:device:token')).rejects.toThrow(
      'Web Locks are required to update passcode storage'
    );
    await expect(storage.set({'bot:device:token': 'secret'})).rejects.toThrow(
      'Update your browser before changing passcode settings'
    );
  } finally {
    if(originalLocks) Object.defineProperty(navigator, 'locks', originalLocks);
    else delete (navigator as any).locks;
  }

  expect(await new IDBStorage(db, 'webapp__encrypted').getAllEntries()).toEqual([]);
});

test('passcode migration fails closed when Web Locks are unavailable', async() => {
  const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks');
  delete (navigator as any).locks;

  try {
    await expect(withPasscodeStorageMigrationLock(async(): Promise<void> => undefined)).rejects.toThrow(
      'Web Locks are required to update passcode storage'
    );
  } finally {
    if(originalLocks) Object.defineProperty(navigator, 'locks', originalLocks);
  }
});
