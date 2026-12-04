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

test('passcode change preflight rejects an unreadable encrypted store', async() => {
  const db = makeDatabase();
  const encryptedStore = new IDBStorage(db, 'webapp__encrypted');
  const unreadableCiphertext = new Uint8Array([0xfe, 0x01, 0x80]);
  await encryptedStore.save('data', unreadableCiphertext);
  new AppStorage<Record<string, unknown>, any>(db, 'webapp');

  await expect(AppStorage.loadEncryptedForAll()).rejects.toThrow();
  expect(Array.from(await encryptedStore.get('data') as Uint8Array)).toEqual(Array.from(unreadableCiphertext));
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
  DeferredIsUsingPasscode.resolveDeferred(true);

  const readFailure = new Error('IndexedDB read failed');
  const getAllEntries = vi.spyOn(IDBStorage.prototype, 'getAllEntries').mockRejectedValue(readFailure);

  await expect(AppStorage.toggleEncryptedForAll(true)).rejects.toThrow('IndexedDB read failed');
  await expect(storage.get('secret', false)).rejects.toThrow('IndexedDB read failed');
  expect(await plainStore.get('secret')).toBe('plaintext');

  getAllEntries.mockRestore();
  await expect(storage.get('secret', false)).resolves.toBe('plaintext');
  expect(await plainStore.getAllEntries()).toEqual([]);
});
