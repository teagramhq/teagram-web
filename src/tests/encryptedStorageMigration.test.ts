import {afterEach, beforeAll, beforeEach, expect, test, vi} from 'vitest';
import {IDBKeyRange, indexedDB} from 'fake-indexeddb';

import {getCommonDatabaseState} from '@config/databases/state';
import IDBStorage from '@lib/files/idb';
import DeferredIsUsingPasscode from '@lib/passcode/deferredIsUsingPasscode';
import EncryptionKeyStore from '@lib/passcode/keyStore';
import EncryptedStorageLayer from '@lib/encryptedStorageLayer';
import LocalStorageController from '@lib/localStorage';
import AppStorage from '@lib/storage';

const KEY = {id: 0x2b} as any as CryptoKey;
const NEXT_KEY = {id: 0x5d} as any as CryptoKey;

const encryptForTest = (data: Record<string, unknown>, key: CryptoKey) => {
  const keyId = (key as any).id;
  return new Uint8Array(Array.from(new TextEncoder().encode(JSON.stringify(data)), (byte) => byte ^ keyId));
};
const decryptForTest = (data: Uint8Array, key: CryptoKey) => {
  const keyId = (key as any).id;
  const bytes = new Uint8Array(Array.from(data, (byte) => byte ^ keyId));
  return JSON.parse(new TextDecoder().decode(bytes));
};

vi.mock('@lib/crypto/cryptoMessagePort', () => ({
  default: {
    invokeCryptoNew: async({method, args}: any) => {
      const {key, data, encryptedData} = args[0];
      const bytes = new Uint8Array(method === 'aes-local-encrypt' ? data : encryptedData);
      return bytes.map((byte) => byte ^ (key?.id ?? 0));
    }
  }
}));

const appStorages = (AppStorage as any).STORAGES as unknown[];
let databaseId = 0;

function makeDatabase() {
  return {
    name: `encrypted-storage-migration-${++databaseId}`,
    version: 1,
    stores: [{name: 'webapp', encryptedName: 'webapp__encrypted'}]
  } as any;
}

beforeAll(() => {
  (globalThis as any).indexedDB = indexedDB;
  (globalThis as any).IDBKeyRange = IDBKeyRange;
  (globalThis as any).Uint8Array = new TextEncoder().encode('').constructor;
});

beforeEach(() => {
  appStorages.splice(0);
  DeferredIsUsingPasscode.resetDeferred();
  DeferredIsUsingPasscode.resolveDeferred(true);
  EncryptionKeyStore.resetDeferred();
  EncryptionKeyStore.save(KEY);
});

afterEach(() => {
  appStorages.splice(0);
  vi.restoreAllMocks();
});

test('mergeDecrypted preserves unreadable encrypted data and aborts the write', async() => {
  const db = makeDatabase();
  const encryptedStore = new IDBStorage(db, 'webapp__encrypted');
  const unreadableCiphertext = new Uint8Array([0xff, 0x00, 0x7f]);
  await encryptedStore.save('data', unreadableCiphertext);

  const layer = EncryptedStorageLayer.getInstance(db, 'webapp__encrypted');
  await expect(layer.mergeDecrypted({leftover: 'plaintext'})).rejects.toThrow();

  expect(Array.from(await encryptedStore.get('data') as Uint8Array)).toEqual(Array.from(unreadableCiphertext));
});

test('re-encrypts with the requested key without switching the active key', async() => {
  const db = makeDatabase();
  const encryptedStore = new IDBStorage(db, 'webapp__encrypted');
  const original = {secret: 'kept'};
  await encryptedStore.save('data', encryptForTest(original, KEY));
  new AppStorage<Record<string, unknown>, any>(db, 'webapp');
  await AppStorage.loadEncryptedForAll();

  await AppStorage.reEncryptEncrypted(NEXT_KEY);

  expect(EncryptionKeyStore.getUndeferred()).toBe(KEY);
  expect(decryptForTest(await encryptedStore.get('data') as Uint8Array, NEXT_KEY)).toEqual(original);
});

test('mergeDecrypted preserves ciphertext when the encrypted-store read rejects', async() => {
  const db = makeDatabase();
  const encryptedStore = new IDBStorage(db, 'webapp__encrypted');
  const ciphertext = new Uint8Array([0x12, 0x34, 0x56]);
  await encryptedStore.save('data', ciphertext);

  const readFailure = new Error('IndexedDB read failed');
  const read = vi.spyOn(IDBStorage.prototype, 'get').mockRejectedValue(readFailure);
  const write = vi.spyOn(IDBStorage.prototype, 'save');
  const layer = EncryptedStorageLayer.getInstance(db, 'webapp__encrypted');

  await expect(layer.mergeDecrypted({leftover: 'plaintext'})).rejects.toBe(readFailure);
  expect(write).not.toHaveBeenCalled();

  read.mockRestore();
  expect(Array.from(await encryptedStore.get('data') as Uint8Array)).toEqual(Array.from(ciphertext));
});

test('strict reads distinguish a missing row from a storage read failure', async() => {
  const db = {
    name: `strict-storage-read-${++databaseId}`,
    version: 1,
    stores: [{name: 'session'}]
  } as any;
  const storage = new AppStorage<Record<string, unknown>, any>(db, 'session');

  await expect(storage.getStrict('settings')).resolves.toBeUndefined();

  const readFailure = new Error('IndexedDB read failed');
  const read = vi.spyOn(IDBStorage.prototype, 'get').mockRejectedValue(readFailure);
  await expect(storage.getStrict('settings')).rejects.toBe(readFailure);

  const unavailableStorage = new AppStorage<Record<string, unknown>, any>({
    name: `strict-storage-unavailable-${++databaseId}`,
    version: 1,
    stores: [{name: 'session'}]
  } as any, 'session');
  await expect(unavailableStorage.get('settings', false)).resolves.toBeUndefined();
  await expect(unavailableStorage.getStrict('settings')).rejects.toThrow('Storage is unavailable.');
  read.mockRestore();
});

test('passcode change preflight rejects an unreadable encrypted store', async() => {
  const db = makeDatabase();
  const encryptedStore = new IDBStorage(db, 'webapp__encrypted');
  const unreadableCiphertext = new Uint8Array([0xfe, 0x01, 0x80]);
  await encryptedStore.save('data', unreadableCiphertext);
  new AppStorage<Record<string, unknown>, any>(db, 'webapp');

  await expect(AppStorage.loadEncryptedForAll()).rejects.toThrow();
  expect(Array.from(await encryptedStore.get('data') as Uint8Array)).toEqual(Array.from(unreadableCiphertext));
});

test('passcode metadata writes wait for the IndexedDB transaction to finish', async() => {
  const {default: commonStateStorage} = await import('@lib/commonStateStorage');
  await commonStateStorage.get('settings', false);

  let signalWriteStarted!: () => void;
  const writeStarted = new Promise<void>((resolve) => signalWriteStarted = resolve);
  let finishWrite!: () => void;
  vi.spyOn(IDBStorage.prototype, 'save').mockImplementation(() => {
    signalWriteStarted();
    return new Promise((resolve) => finishWrite = () => resolve(undefined));
  });

  const setPasscode = commonStateStorage.set({
    passcode: {verificationHash: new Uint8Array(), verificationSalt: new Uint8Array(), encryptionSalt: new Uint8Array()}
  });
  await writeStarted;

  let settled = false;
  void setPasscode.then(() => settled = true, () => settled = true);
  await Promise.resolve();
  expect(settled).toBe(false);

  finishWrite();
  await expect(setPasscode).resolves.toBeUndefined();
});

test('passcode metadata writes reject when IndexedDB persistence fails', async() => {
  const {default: commonStateStorage} = await import('@lib/commonStateStorage');
  await commonStateStorage.get('settings', false);

  const writeFailure = new Error('passcode metadata write failed');
  vi.spyOn(IDBStorage.prototype, 'save').mockRejectedValue(writeFailure);

  await expect(commonStateStorage.set({
    passcode: {verificationHash: new Uint8Array(), verificationSalt: new Uint8Array(), encryptionSalt: new Uint8Array()}
  })).rejects.toBe(writeFailure);
});

test('durable settings writes reject when IndexedDB persistence fails', async() => {
  const {default: commonStateStorage} = await import('@lib/commonStateStorage');
  await commonStateStorage.get('settings', false);

  const writeFailure = new Error('settings write failed');
  vi.spyOn(IDBStorage.prototype, 'save').mockRejectedValue(writeFailure);

  await expect(commonStateStorage.setDurably({settings: {} as any})).rejects.toBe(writeFailure);
});

test('passcode enable preserves plaintext if the encrypted session store is unreadable', async() => {
  const db = getCommonDatabaseState();
  const encryptedStore = new IDBStorage(db, 'localStorage__encrypted');
  const unreadableCiphertext = new Uint8Array([0xfd, 0x02, 0x81]);
  await encryptedStore.save('data', unreadableCiphertext);

  const plainKey = `${(await import('@config/modes')).default.test ? 't_' : ''}secret`;
  localStorage.setItem(plainKey, JSON.stringify('plaintext'));
  const storage = new LocalStorageController<Record<string, unknown>>(['secret']);
  (storage as any).warnAboutEncrypting = () => false;

  await expect(storage.encryptEncryptable()).rejects.toThrow();
  expect(localStorage.getItem(plainKey)).toBe(JSON.stringify('plaintext'));
  expect(Array.from(await encryptedStore.get('data') as Uint8Array)).toEqual(Array.from(unreadableCiphertext));

  DeferredIsUsingPasscode.resolveDeferred(false);
  const readResult = await Promise.race([
    storage.get('secret'),
    new Promise((resolve) => setTimeout(() => resolve('read remained blocked'), 250))
  ]);
  expect(readResult).toBe('plaintext');
});

test('passcode disable restores existing plaintext if clearing the encrypted session store fails', async() => {
  const db = getCommonDatabaseState();
  const encryptedStorage = EncryptedStorageLayer.getInstance(db, 'localStorage__encrypted');
  // * a record an earlier test left under another key is not replaced by a load, so the test starts from none
  await encryptedStorage.clear();
  await encryptedStorage.loadDecrypted({secret: 'encrypted value'});

  const plainKey = `${(await import('@config/modes')).default.test ? 't_' : ''}secret`;
  localStorage.setItem(plainKey, JSON.stringify('existing plaintext'));
  const storage = new LocalStorageController<Record<string, unknown>>(['secret']);
  (storage as any).warnAboutEncrypting = () => false;
  const failure = new Error('encrypted store clear failed');
  vi.spyOn(encryptedStorage, 'clear').mockRejectedValue(failure);

  await expect(storage.decryptEncryptable()).rejects.toBe(failure);
  expect(localStorage.getItem(plainKey)).toBe(JSON.stringify('existing plaintext'));
});

test('startup rejects when plaintext leftovers cannot be migrated', async() => {
  const db = makeDatabase();
  const plainStore = new IDBStorage(db, 'webapp');
  await plainStore.save('secret', 'plaintext');
  const readFailure = new Error('IndexedDB read failed');
  vi.spyOn(IDBStorage.prototype, 'getAllEntries').mockRejectedValue(readFailure);

  const storage = new AppStorage<Record<string, unknown>, any>(db, 'webapp');
  await expect(storage.get('secret', false)).rejects.toThrow('IndexedDB read failed');

  expect(await plainStore.get('secret')).toBe('plaintext');
});

test('passcode enable aborts on plaintext read failure and retries safely', async() => {
  DeferredIsUsingPasscode.resolveDeferred(false);
  const db = makeDatabase();
  const plainStore = new IDBStorage(db, 'webapp');
  await plainStore.save('secret', 'plaintext');
  const storage = new AppStorage<Record<string, unknown>, any>(db, 'webapp');
  await expect(storage.get('secret', false)).resolves.toBe('plaintext');

  const readFailure = new Error('IndexedDB read failed');
  const getAllEntries = vi.spyOn(IDBStorage.prototype, 'getAllEntries').mockRejectedValue(readFailure);

  await expect(AppStorage.toggleEncryptedForAll(true)).rejects.toThrow('IndexedDB read failed');
  await expect(storage.get('secret', false)).resolves.toBe('plaintext');
  expect(await plainStore.get('secret')).toBe('plaintext');

  getAllEntries.mockRestore();
  await AppStorage.toggleEncryptedForAll(true);
  DeferredIsUsingPasscode.resolveDeferred(true);
  await expect(storage.get('secret', false)).resolves.toBe('plaintext');
  expect(await plainStore.getAllEntries()).toEqual([]);
});

test('passcode migration rolls back earlier stores when a later store cannot be encrypted', async() => {
  DeferredIsUsingPasscode.resolveDeferred(false);
  const db = {
    name: `encrypted-storage-migration-${++databaseId}`,
    version: 1,
    stores: [
      {name: 'first', encryptedName: 'first__encrypted'},
      {name: 'second', encryptedName: 'second__encrypted'}
    ]
  } as any;
  const firstPlain = new IDBStorage(db, 'first');
  const secondPlain = new IDBStorage(db, 'second');
  await firstPlain.save('secret', 'first plaintext');
  await secondPlain.save('secret', 'second plaintext');

  const firstStorage = new AppStorage<Record<string, unknown>, any>(db, 'first');
  const secondStorage = new AppStorage<Record<string, unknown>, any>(db, 'second');
  const clear = IDBStorage.prototype.clear;
  let failed = false;
  vi.spyOn(IDBStorage.prototype, 'clear').mockImplementation(function(this: any, storeName?: string) {
    if(this.storeName === 'second' && !failed) {
      failed = true;
      return Promise.reject(new Error('second store clear failed'));
    }

    return clear.call(this, storeName);
  });

  await expect(AppStorage.toggleEncryptedForAll(true)).rejects.toThrow('second store clear failed');

  expect(await firstPlain.get('secret')).toBe('first plaintext');
  expect(await secondPlain.get('secret')).toBe('second plaintext');
  expect(await new IDBStorage(db, 'first__encrypted').get('data')).toBeUndefined();
  expect(await new IDBStorage(db, 'second__encrypted').get('data')).toBeUndefined();
  await expect(firstStorage.get('secret', false)).resolves.toBe('first plaintext');
  await expect(secondStorage.get('secret', false)).resolves.toBe('second plaintext');
});
