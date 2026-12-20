import {afterEach, beforeAll, beforeEach, expect, test, vi} from 'vitest';
import {IDBKeyRange, indexedDB} from 'fake-indexeddb';

import {getCommonDatabaseState} from '@config/databases/state';
import IDBStorage from '@lib/files/idb';
import DeferredIsUsingPasscode from '@lib/passcode/deferredIsUsingPasscode';
import EncryptionKeyStore from '@lib/passcode/keyStore';
import {toggleEncryptedStorage} from '@lib/passcode/storageMigration';
import {withPasscodeStorageMigrationLock} from '@lib/passcode/storageMigrationLock';
import EncryptedStorageLayer from '@lib/encryptedStorageLayer';
import LocalStorageController from '@lib/localStorage';
import AppStorage, {AppStorageMigrationError} from '@lib/storage';

const KEY = {id: 0x2b} as any as CryptoKey;
const NEXT_KEY = {id: 0x5d} as any as CryptoKey;
const migrationHooks = vi.hoisted(() => ({
  encryptGate: null as null | {started: () => void, wait: Promise<void>}
}));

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
      if(method === 'aes-local-encrypt' && migrationHooks.encryptGate) {
        const gate = migrationHooks.encryptGate;
        migrationHooks.encryptGate = null;
        gate.started();
        await gate.wait;
      }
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

async function seedEncryptedStorage(storage: EncryptedStorageLayer<any>, data: Record<string, unknown>) {
  await storage.clear();
  await storage.mergeDecrypted(data);
}

async function setPersistedPasscodeMode(enabled: boolean, recoveryPending = false) {
  const commonStorage = new IDBStorage(getCommonDatabaseState(), 'session');
  const [settings, passcode] = await commonStorage.get<unknown>(['settings', 'passcode']) as [any, any];
  await commonStorage.save('settings', {
    ...settings,
    passcode: {...settings?.passcode, enabled}
  });

  if(recoveryPending) {
    await commonStorage.save('passcode', {...passcode, recoveryPending: true});
  } else if(!enabled) {
    await commonStorage.delete('passcode');
  }
}

beforeAll(() => {
  (globalThis as any).indexedDB = indexedDB;
  (globalThis as any).IDBKeyRange = IDBKeyRange;
  (globalThis as any).Uint8Array = new TextEncoder().encode('').constructor;
});

beforeEach(async() => {
  appStorages.splice(0);
  migrationHooks.encryptGate = null;
  DeferredIsUsingPasscode.resetDeferred();
  DeferredIsUsingPasscode.resolveDeferred(true);
  EncryptionKeyStore.resetDeferred();
  EncryptionKeyStore.save(KEY);

  const commonStorage = new IDBStorage(getCommonDatabaseState(), 'session');
  const [settings, passcode] = await commonStorage.get<unknown>(['settings', 'passcode']) as [any, any];
  await commonStorage.save('settings', {
    ...settings,
    passcode: {...settings?.passcode, enabled: true}
  });
  await commonStorage.save('passcode', {
    verificationHash: passcode?.verificationHash ?? new Uint8Array(),
    verificationSalt: passcode?.verificationSalt ?? new Uint8Array(),
    encryptionSalt: passcode?.encryptionSalt ?? new Uint8Array(),
    recoveryPending: false
  });
});

afterEach(() => {
  appStorages.splice(0);
  migrationHooks.encryptGate = null;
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

test('independent encrypted storage instances serialize overlapping AC1 writes through real IndexedDB compare-and-write', async() => {
  const db = makeDatabase();
  const Layer = EncryptedStorageLayer as any;
  const firstTab = new Layer(db, 'webapp__encrypted') as EncryptedStorageLayer<any>;
  const secondTab = new Layer(db, 'webapp__encrypted') as EncryptedStorageLayer<any>;
  await Promise.all([firstTab.ensureLoaded(), secondTab.ensureLoaded()]);

  let signalEncryption!: () => void;
  const encryptionStarted = new Promise<void>((resolve) => signalEncryption = resolve);
  let releaseEncryption!: () => void;
  const encryptionWait = new Promise<void>((resolve) => releaseEncryption = resolve);
  migrationHooks.encryptGate = {started: signalEncryption, wait: encryptionWait};

  const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')!;
  const originalRequest = navigator.locks.request.bind(navigator.locks);
  let storeLockRequests = 0;
  let signalSecondRequest!: () => void;
  const secondRequest = new Promise<void>((resolve) => signalSecondRequest = resolve);
  Object.defineProperty(navigator, 'locks', {configurable: true, value: {
    request: (name: string, callback: () => Promise<unknown>) => {
      if(name.includes('encrypted-store:') && ++storeLockRequests === 2) signalSecondRequest();
      return originalRequest(name, callback);
    }
  }});
  const compareAndWrite = vi.spyOn(IDBStorage.prototype, 'compareAndWrite');

  try {
    const firstWrite = firstTab.mergeDecrypted({account1: {dc2_server_salt: 'a1'}});
    await encryptionStarted;
    const secondWrite = secondTab.mergeDecrypted({account3: {dc4_auth_key: 'b3'}});
    await secondRequest;
    releaseEncryption();
    await Promise.all([firstWrite, secondWrite]);
  } finally {
    releaseEncryption();
    Object.defineProperty(navigator, 'locks', originalLocks);
  }

  expect(compareAndWrite).toHaveBeenCalledTimes(2);
  const verifier = new Layer(db, 'webapp__encrypted') as EncryptedStorageLayer<any>;
  await expect(verifier.get(['account1', 'account3'])).resolves.toEqual([
    {dc2_server_salt: 'a1'},
    {dc4_auth_key: 'b3'}
  ]);
});

test('mergeDecrypted detects and retries a real IndexedDB source-store conflict', async() => {
  const db = makeDatabase();
  const plainStore = new IDBStorage(db, 'webapp');
  await plainStore.save('account1', {dc2_server_salt: 'a1'});
  const sourceSnapshot = {storeName: 'webapp', entries: await plainStore.getAllEntries()};
  const layer = new (EncryptedStorageLayer as any)(db, 'webapp__encrypted') as EncryptedStorageLayer<any>;

  let signalEncryption!: () => void;
  const encryptionStarted = new Promise<void>((resolve) => signalEncryption = resolve);
  let releaseEncryption!: () => void;
  const encryptionWait = new Promise<void>((resolve) => releaseEncryption = resolve);
  migrationHooks.encryptGate = {started: signalEncryption, wait: encryptionWait};
  const compareAndWrite = vi.spyOn(IDBStorage.prototype, 'compareAndWrite');
  const warn = vi.spyOn((layer as any).log, 'warn');

  try {
    const merging = layer.mergeDecrypted({}, sourceSnapshot);
    await encryptionStarted;
    await plainStore.save('account3', {dc4_auth_key: 'b3'});
    releaseEncryption();
    await merging;
  } finally {
    releaseEncryption();
  }

  expect(compareAndWrite).toHaveBeenCalledTimes(2);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('webapp__encrypted'), expect.anything());
  await expect(plainStore.getAllEntries()).resolves.toEqual([]);
  const persisted = await layer.readDecryptedSnapshot();
  expect(persisted.data).toEqual({
    account1: {dc2_server_salt: 'a1'},
    account3: {dc4_auth_key: 'b3'}
  });
});

test('mergeDecrypted reports the attempt count after repeated source-store conflicts', async() => {
  const db = makeDatabase();
  const plainStore = new IDBStorage(db, 'webapp');
  await plainStore.save('account1', {dc2_server_salt: 'a1'});
  const sourceSnapshot = {storeName: 'webapp', entries: await plainStore.getAllEntries()};
  const layer = new (EncryptedStorageLayer as any)(db, 'webapp__encrypted') as EncryptedStorageLayer<any>;
  const compareAndWrite = vi.spyOn(IDBStorage.prototype, 'compareAndWrite').mockResolvedValue(false);
  const warn = vi.spyOn((layer as any).log, 'warn');

  await expect(layer.mergeDecrypted({}, sourceSnapshot)).rejects.toThrow('changed while writing after 3 attempts');

  expect(compareAndWrite).toHaveBeenCalledTimes(3);
  expect(warn).toHaveBeenCalledTimes(3);
  expect(warn.mock.calls.map(([message]) => message)).toEqual([
    expect.stringContaining('attempt 1 of 3'),
    expect.stringContaining('attempt 2 of 3'),
    expect.stringContaining('attempt 3 of 3')
  ]);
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

test('save aborts if an old tab replaces ciphertext under a new key during encryption', async() => {
  const db = makeDatabase();
  const encryptedStore = new IDBStorage(db, 'webapp__encrypted');
  const original = {account1: 'old value'};
  await encryptedStore.save('data', encryptForTest(original, KEY));
  const layer = EncryptedStorageLayer.getInstance(db, 'webapp__encrypted');
  await layer.ensureLoaded();

  let signalEncryption!: () => void;
  const encryptionStarted = new Promise<void>((resolve) => signalEncryption = resolve);
  let releaseEncryption!: () => void;
  const encryptionWait = new Promise<void>((resolve) => releaseEncryption = resolve);
  migrationHooks.encryptGate = {started: signalEncryption, wait: encryptionWait};

  const saving = layer.save('account1', 'new value');
  await encryptionStarted;
  const revision = await encryptedStore.get('data_revision');
  const replacement = {account1: 'value under new passcode'};
  const replacementCiphertext = encryptForTest(replacement, NEXT_KEY);
  await encryptedStore.save('data', replacementCiphertext);
  releaseEncryption();

  await expect(saving).rejects.toThrow('changed while writing');
  expect(await encryptedStore.get('data_revision')).toBe(revision);
  expect(decryptForTest(await encryptedStore.get('data') as Uint8Array, NEXT_KEY)).toEqual(replacement);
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

test('encrypted layer load failure rejects ordinary saves and deletes without logging values', async() => {
  const db = makeDatabase();
  const storage = new AppStorage<Record<string, unknown>, any>(db, 'webapp');
  const importFailure = new Error('encrypted layer import failed');
  vi.spyOn(storage as any, 'getEncryptedStorage').mockRejectedValue(importFailure);
  const logError = vi.spyOn((storage as any).log, 'error');

  const saveFailure = await storage.set({ordinary: 'secret value'}).then((): undefined => undefined, (error: unknown) => error);
  expect(saveFailure).toBeInstanceOf(AppStorageMigrationError);
  expect((saveFailure as any).cause).toBe(importFailure);
  expect(logError.mock.calls.flat()).not.toContain('secret value');

  const deleteFailure = await storage.delete('ordinary').then((): undefined => undefined, (error: unknown) => error);
  expect(deleteFailure).toBeInstanceOf(AppStorageMigrationError);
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

test('simultaneous local storage recovery keeps the copied value after plaintext cleanup', async() => {
  const db = getCommonDatabaseState();
  const encryptedStorage = EncryptedStorageLayer.getInstance(db, 'localStorage__encrypted');
  await encryptedStorage.clear();
  localStorage.clear();

  const key = `recoveryRace${++databaseId}`;
  const tabA = new LocalStorageController<Record<string, unknown>>([key]);
  const tabB = new LocalStorageController<Record<string, unknown>>([key]);
  (tabA as any).warnAboutEncrypting = () => false;
  (tabB as any).warnAboutEncrypting = () => false;
  await tabA.localStorageProxy('set', {[key]: 'recovered value'});

  let signalCopy!: () => void;
  const copied = new Promise<void>((resolve) => signalCopy = resolve);
  let releaseCopy!: () => void;
  const copyGate = new Promise<void>((resolve) => releaseCopy = resolve);
  const mergeDecrypted = encryptedStorage.mergeDecrypted.bind(encryptedStorage);
  let mergeCalls = 0;
  vi.spyOn(encryptedStorage, 'mergeDecrypted').mockImplementation(async(data, snapshot) => {
    const receipt = await mergeDecrypted(data, snapshot);
    if(++mergeCalls === 1) {
      signalCopy();
      await copyGate;
    }
    return receipt;
  });

  const recoveryA = tabA.encryptEncryptable();
  await copied;
  const recoveryB = tabB.encryptEncryptable();
  await new Promise((resolve) => setTimeout(resolve, 20));
  releaseCopy();
  await Promise.all([recoveryA, recoveryB]);

  const freshLayer = new (EncryptedStorageLayer as any)(db, 'localStorage__encrypted');
  await expect(freshLayer.get([key])).resolves.toEqual(['recovered value']);
});

test('simultaneous app storage recovery keeps the copied value after plaintext cleanup', async() => {
  const db = makeDatabase();
  const plainStorage = new IDBStorage(db, 'webapp');
  await plainStorage.save('recoveryRace', 'recovered value');
  const encryptedStorage = EncryptedStorageLayer.getInstance(db, 'webapp__encrypted');
  new AppStorage<Record<string, unknown>, any>(db, 'webapp');

  let signalCopy!: () => void;
  const copied = new Promise<void>((resolve) => signalCopy = resolve);
  let releaseCopy!: () => void;
  const copyGate = new Promise<void>((resolve) => releaseCopy = resolve);
  const mergeDecrypted = encryptedStorage.mergeDecrypted.bind(encryptedStorage);
  let mergeCalls = 0;
  vi.spyOn(encryptedStorage, 'mergeDecrypted').mockImplementation(async(data, snapshot) => {
    const receipt = await mergeDecrypted(data, snapshot);
    if(++mergeCalls === 1) {
      signalCopy();
      await copyGate;
    }
    return receipt;
  });

  const recoveryA = AppStorage.toggleEncryptedForAll(true);
  await copied;
  const recoveryB = AppStorage.toggleEncryptedForAll(true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  releaseCopy();
  await Promise.all([recoveryA, recoveryB]);

  const freshLayer = new (EncryptedStorageLayer as any)(db, 'webapp__encrypted');
  await expect(freshLayer.get(['recoveryRace'])).resolves.toEqual(['recovered value']);
  await expect(plainStorage.get('recoveryRace')).resolves.toBeUndefined();
});

test('lazy migration after passcode removal leaves the value in plaintext storage', async() => {
  const commonStorage = new IDBStorage(getCommonDatabaseState(), 'session');
  const [previousSettings, previousPasscode] = await commonStorage.get<unknown>(['settings', 'passcode']) as [
    {passcode?: {enabled?: boolean}} | undefined,
    {recoveryPending?: boolean} | undefined
  ];
  const db = makeDatabase();
  const plainStorage = new IDBStorage(db, 'webapp');
  const key = 'afterPasscodeRemoval';
  try {
    await plainStorage.save(key, 'copied to plaintext');
    await commonStorage.save('settings', {
      ...previousSettings,
      passcode: {...previousSettings?.passcode, enabled: false}
    });
    await commonStorage.delete('passcode');

    EncryptionKeyStore.save(KEY);
    DeferredIsUsingPasscode.resolveDeferred(true);
    const staleTab = new AppStorage<Record<string, unknown>, any>(db, 'webapp');
    await expect(staleTab.getStrict(key)).resolves.toBe('copied to plaintext');

    DeferredIsUsingPasscode.resolveDeferred(false);
    const freshTab = new AppStorage<Record<string, unknown>, any>(db, 'webapp');
    await expect(freshTab.getStrict(key)).resolves.toBe('copied to plaintext');
  } finally {
    if(previousSettings === undefined) await commonStorage.delete('settings');
    else await commonStorage.save('settings', previousSettings);
    if(previousPasscode === undefined) await commonStorage.delete('passcode');
    else await commonStorage.save('passcode', previousPasscode);
  }
});

test('passcode enable treats an undefined plaintext row as a deletion of the encrypted value', async() => {
  DeferredIsUsingPasscode.resolveDeferred(false);
  const db = makeDatabase();
  const key = 'deletedEntry';
  const plainStore = new IDBStorage(db, 'webapp');
  const encryptedStorage = EncryptedStorageLayer.getInstance(db, 'webapp__encrypted');
  await seedEncryptedStorage(encryptedStorage, {[key]: 'stale encrypted value'});
  await plainStore.save(key, undefined);
  new AppStorage<Record<string, unknown>, any>(db, 'webapp');

  await AppStorage.toggleEncryptedForAll(true);

  await expect(plainStore.get(key)).resolves.toBeUndefined();
  await expect(encryptedStorage.getAllEntries()).resolves.toEqual([]);
});

test('passcode enable removes an initial merge copy when plaintext becomes undefined before cleanup', async() => {
  DeferredIsUsingPasscode.resolveDeferred(false);
  const db = makeDatabase();
  const key = 'telegramBotToken';
  const plainStore = new IDBStorage(db, 'webapp');
  const encryptedStorage = EncryptedStorageLayer.getInstance(db, 'webapp__encrypted');
  await plainStore.save(key, 'plaintext token');
  new AppStorage<Record<string, unknown>, any>(db, 'webapp');

  const mergeDecrypted = encryptedStorage.mergeDecrypted.bind(encryptedStorage);
  vi.spyOn(encryptedStorage, 'mergeDecrypted').mockImplementation(async(data) => {
    const receipt = await mergeDecrypted(data);
    await plainStore.save(key, undefined);
    return receipt;
  });

  await AppStorage.toggleEncryptedForAll(true);

  await expect(plainStore.getAllEntries()).resolves.toEqual([]);
  await expect(encryptedStorage.getAllEntries()).resolves.toEqual([]);
});

test('passcode enable removes a retry copy when plaintext becomes undefined during cleanup', async() => {
  DeferredIsUsingPasscode.resolveDeferred(false);
  const db = makeDatabase();
  const key = 'telegramBotToken';
  const plainStore = new IDBStorage(db, 'webapp');
  const encryptedStorage = EncryptedStorageLayer.getInstance(db, 'webapp__encrypted');
  await plainStore.save(key, 'initial token');
  new AppStorage<Record<string, unknown>, any>(db, 'webapp');

  const mergeDecrypted = encryptedStorage.mergeDecrypted.bind(encryptedStorage);
  vi.spyOn(encryptedStorage, 'mergeDecrypted').mockImplementation(async(data) => {
    const receipt = await mergeDecrypted(data);
    await plainStore.save(key, 'retry token');
    return receipt;
  });

  const deleteIfValuesMatch = IDBStorage.prototype.deleteIfValuesMatch;
  let removedByOtherTab = false;
  vi.spyOn(IDBStorage.prototype, 'deleteIfValuesMatch').mockImplementation(async function(this: any, ...args: any[]) {
    if(this.storeName === 'webapp' && !removedByOtherTab && args[0].some(([name]: [string]) => name === key)) {
      removedByOtherTab = true;
      await plainStore.save(key, undefined);
    }
    return deleteIfValuesMatch.apply(this, args as any);
  });

  await AppStorage.toggleEncryptedForAll(true);

  expect(removedByOtherTab).toBe(true);
  await expect(plainStore.getAllEntries()).resolves.toEqual([]);
  await expect(encryptedStorage.getAllEntries()).resolves.toEqual([]);
});

test('passcode enable preserves an encrypted replacement while removing an initial merge copy', async() => {
  DeferredIsUsingPasscode.resolveDeferred(false);
  const db = makeDatabase();
  const key = 'telegramBotToken';
  const plainStore = new IDBStorage(db, 'webapp');
  const encryptedStore = new IDBStorage(db, 'webapp__encrypted');
  const encryptedStorage = EncryptedStorageLayer.getInstance(db, 'webapp__encrypted');
  await plainStore.save(key, 'plaintext token');
  new AppStorage<Record<string, unknown>, any>(db, 'webapp');

  const mergeDecrypted = encryptedStorage.mergeDecrypted.bind(encryptedStorage);
  vi.spyOn(encryptedStorage, 'mergeDecrypted').mockImplementation(async(data) => {
    const receipt = await mergeDecrypted(data);
    await encryptedStore.save('data', encryptForTest({[key]: 'replacement token'}, KEY));
    await plainStore.save(key, undefined);
    return receipt;
  });

  await AppStorage.toggleEncryptedForAll(true);

  await expect(plainStore.getAllEntries()).resolves.toEqual([]);
  await expect(encryptedStorage.get([key])).resolves.toEqual(['replacement token']);
});

test('passcode enable keeps ciphertext another tab wrote after the empty migration snapshot', async() => {
  DeferredIsUsingPasscode.resolveDeferred(false);
  const db = makeDatabase();
  const plainStore = new IDBStorage(db, 'webapp');
  const encryptedStore = new IDBStorage(db, 'webapp__encrypted');
  const foreignCiphertext = encryptForTest({foreign: 'kept'}, NEXT_KEY);
  await plainStore.save('secret', 'plaintext');

  new AppStorage<Record<string, unknown>, any>(db, 'webapp');
  const encryptedStorage = EncryptedStorageLayer.getInstance(db, 'webapp__encrypted');
  const mergeDecrypted = encryptedStorage.mergeDecrypted.bind(encryptedStorage);
  vi.spyOn(encryptedStorage, 'mergeDecrypted').mockImplementation(async(data) => {
    await encryptedStore.save('data', foreignCiphertext);
    return mergeDecrypted(data);
  });

  await expect(AppStorage.toggleEncryptedForAll(true)).rejects.toThrow();
  expect(await encryptedStore.get('data')).toEqual(foreignCiphertext);
});

test('passcode enable retries when a plain save races its conditional delete', async() => {
  DeferredIsUsingPasscode.resolveDeferred(false);
  const db = makeDatabase();
  const plainStore = new IDBStorage(db, 'webapp');
  await plainStore.save('secret', 'snapshot value');
  new AppStorage<Record<string, unknown>, any>(db, 'webapp');

  const encryptedStorage = EncryptedStorageLayer.getInstance(db, 'webapp__encrypted');
  const get = IDBStorage.prototype.get;
  let concurrentSaveMade = false;
  vi.spyOn(IDBStorage.prototype, 'get').mockImplementation(async function(this: any, ...args: any[]) {
    const value = await get.apply(this, args as any);
    const names = Array.isArray(args[0]) ? args[0] : [args[0]];
    if(this.storeName === 'webapp' && names.includes('secret') && !concurrentSaveMade) {
      concurrentSaveMade = true;
      await plainStore.save('secret', 'concurrent value');
    }
    return value;
  });

  await AppStorage.toggleEncryptedForAll(true);

  expect(await plainStore.get('secret')).toBeUndefined();
  expect(await encryptedStorage.get(['secret'])).toEqual(['concurrent value']);
});

test('lazy migration finishes before a concurrent delete removes the migrated value', async() => {
  const db = makeDatabase();
  const key = 'telegramBotToken';
  const plainStore = new IDBStorage(db, 'webapp');
  await plainStore.save(key, 'plaintext token');

  let signalSnapshot!: () => void;
  const snapshotTaken = new Promise<void>((resolve) => signalSnapshot = resolve);
  let releaseSnapshot!: () => void;
  const snapshotWait = new Promise<void>((resolve) => releaseSnapshot = resolve);
  const getAllEntries = IDBStorage.prototype.getAllEntries;
  let paused = false;
  vi.spyOn(IDBStorage.prototype, 'getAllEntries').mockImplementation(async function(this: any, ...args: any[]) {
    const entries = await getAllEntries.apply(this, args as any);
    if(this.storeName === 'webapp' && !paused) {
      paused = true;
      signalSnapshot();
      await snapshotWait;
    }
    return entries;
  });

  const tabB = new AppStorage<Record<string, unknown>, any>(db, 'webapp');
  const tabBOpen = tabB.get(key);
  await snapshotTaken;

  const tabA = new AppStorage<Record<string, unknown>, any>(db, 'webapp');
  const tabAOpen = tabA.get(key);

  releaseSnapshot();
  await expect(tabBOpen).resolves.toBe('plaintext token');
  await expect(tabAOpen).resolves.toBe('plaintext token');
  await tabA.delete(key);
  await expect(plainStore.get(key)).resolves.toBeUndefined();

  (EncryptedStorageLayer as any).instances.clear();
  const reloaded = EncryptedStorageLayer.getInstance(db, 'webapp__encrypted');
  await expect(reloaded.get([key])).resolves.toEqual([undefined]);
});

for(const deleteTiming of ['after-scan', 'after-read'] as const) {
  test(`passcode enable keeps a newer encrypted value when plaintext disappears ${deleteTiming}`, async() => {
    DeferredIsUsingPasscode.resolveDeferred(false);
    const db = makeDatabase();
    const key = 'concurrentlyUpdated';
    const plainStore = new IDBStorage(db, 'webapp');
    const encryptedStorage = EncryptedStorageLayer.getInstance(db, 'webapp__encrypted');
    await plainStore.save(key, 'snapshot value');
    new AppStorage<Record<string, unknown>, any>(db, 'webapp');

    let updated = false;
    if(deleteTiming === 'after-scan') {
      const get = IDBStorage.prototype.get;
      vi.spyOn(IDBStorage.prototype, 'get').mockImplementation(async function(this: any, ...args: any[]) {
        const names = Array.isArray(args[0]) ? args[0] : [args[0]];
        if(this.storeName === 'webapp' && !updated && names.includes(key)) {
          updated = true;
          await plainStore.delete(key);
          await encryptedStorage.save(key, 'newer encrypted value');
        }
        return get.apply(this, args as any);
      });
    } else {
      const deleteIfValuesMatch = IDBStorage.prototype.deleteIfValuesMatch;
      vi.spyOn(IDBStorage.prototype, 'deleteIfValuesMatch').mockImplementation(async function(this: any, ...args: any[]) {
        if(this.storeName === 'webapp' && !updated && args[0].some(([name]: [string]) => name === key)) {
          updated = true;
          await plainStore.delete(key);
          await encryptedStorage.save(key, 'newer encrypted value');
        }
        return deleteIfValuesMatch.apply(this, args as any);
      });
    }

    await AppStorage.toggleEncryptedForAll(true);

    expect(updated).toBe(true);
    await expect(plainStore.get(key)).resolves.toBeUndefined();
    await expect(encryptedStorage.get([key])).resolves.toEqual(['newer encrypted value']);
  });
}

test('passcode enable preserves an array value written during plaintext cleanup', async() => {
  DeferredIsUsingPasscode.resolveDeferred(false);
  const db = makeDatabase();
  const key = 'recentSearch';
  const plainStore = new IDBStorage(db, 'webapp');
  const encryptedStorage = EncryptedStorageLayer.getInstance(db, 'webapp__encrypted');
  await plainStore.save(key, [0]);
  new AppStorage<Record<string, unknown>, any>(db, 'webapp');

  const get = IDBStorage.prototype.get;
  let concurrentSaveMade = false;
  vi.spyOn(IDBStorage.prototype, 'get').mockImplementation(async function(this: any, ...args: any[]) {
    const value = await get.apply(this, args as any);
    const names = Array.isArray(args[0]) ? args[0] : [args[0]];
    if(this.storeName === 'webapp' && names.includes(key) && !concurrentSaveMade) {
      concurrentSaveMade = true;
      await plainStore.save(key, [1, 2]);
    }
    return value;
  });

  await AppStorage.toggleEncryptedForAll(true);

  expect(concurrentSaveMade).toBe(true);
  await expect(plainStore.get(key)).resolves.toBeUndefined();
  await expect(encryptedStorage.get([key])).resolves.toEqual([[1, 2]]);
});

test('passcode enable batches plaintext transactions across large stores', async() => {
  DeferredIsUsingPasscode.resolveDeferred(false);
  const db = makeDatabase();
  const plainStore = new IDBStorage(db, 'webapp');
  const entries = Array.from({length: 2000}, (_, index) => [`entry${index}`, `value${index}`] as const);
  await plainStore.save(entries.map(([key]) => key), entries.map(([, value]) => value));
  new AppStorage<Record<string, unknown>, any>(db, 'webapp');

  const transactions: string[] = [];
  const getObjectStore = (IDBStorage.prototype as any).getObjectStore;
  vi.spyOn(IDBStorage.prototype as any, 'getObjectStore').mockImplementation(function(this: any, ...args: any[]) {
    const storeName = args[3] ?? this.storeName;
    if(storeName === 'webapp') transactions.push(args[0]);
    return getObjectStore.apply(this, args);
  });

  await AppStorage.toggleEncryptedForAll(true);

  expect(transactions.length).toBeLessThanOrEqual(25);
  await expect(plainStore.getAllEntries()).resolves.toEqual([]);
});

test('passcode enable routes an in-flight save to encrypted storage before the final plaintext scan', async() => {
  DeferredIsUsingPasscode.resolveDeferred(false);
  await setPersistedPasscodeMode(false);
  const db = makeDatabase();
  const plainStore = new IDBStorage(db, 'webapp');
  const encryptedStorage = EncryptedStorageLayer.getInstance(db, 'webapp__encrypted');
  await plainStore.save('seed', 'snapshot value');
  const storage = new AppStorage<Record<string, unknown>, any>(db, 'webapp');
  await storage.get('seed', false);

  let signalStorageRequested!: () => void;
  let releaseStorage!: () => void;
  const storageRequested = new Promise<void>((resolve) => signalStorageRequested = resolve);
  const storageGate = new Promise<void>((resolve) => releaseStorage = resolve);
  const getStorage = (storage as any).getStorage.bind(storage);
  vi.spyOn(storage as any, 'getStorage').mockImplementation(async() => {
    signalStorageRequested();
    await storageGate;
    return getStorage();
  });

  const getAllEntries = IDBStorage.prototype.getAllEntries;
  let plainScans = 0;
  let signalScanStarted!: () => void;
  let releaseScan!: () => void;
  const finalScanStarted = new Promise<void>((resolve) => signalScanStarted = resolve);
  const scanGate = new Promise<void>((resolve) => releaseScan = resolve);
  vi.spyOn(IDBStorage.prototype, 'getAllEntries').mockImplementation(async function(this: any, ...args: any[]) {
    const entries = await getAllEntries.apply(this, args as any);
    if(this.storeName === 'webapp' && ++plainScans === 3) {
      signalScanStarted();
      await scanGate;
    }
    return entries;
  });

  const save = IDBStorage.prototype.save;
  let savedStoreName: string | undefined;
  let signalSaveStarted!: () => void;
  const saveStarted = new Promise<void>((resolve) => signalSaveStarted = resolve);
  const saveEncrypted = encryptedStorage.save.bind(encryptedStorage);
  vi.spyOn(encryptedStorage, 'save').mockImplementation(async(...args: any[]) => {
    const names = Array.isArray(args[0]) ? args[0] : [args[0]];
    if(names.includes('racingSave')) {
      savedStoreName = 'webapp__encrypted';
      signalSaveStarted();
    }
    return saveEncrypted(args[0], args[1]);
  });
  vi.spyOn(IDBStorage.prototype, 'save').mockImplementation(async function(this: any, ...args: any[]) {
    const names = Array.isArray(args[0]) ? args[0] : [args[0]];
    if(names.includes('racingSave')) {
      savedStoreName = this.storeName;
      signalSaveStarted();
    }
    return save.apply(this, args as any);
  });

  await setPersistedPasscodeMode(false, true);
  const racingSave = storage.set({racingSave: 'saved value'});
  await storageRequested;
  const migration = AppStorage.toggleEncryptedForAll(true);
  await finalScanStarted;
  releaseStorage();
  await saveStarted;
  releaseScan();
  await Promise.all([migration, racingSave]);

  expect(savedStoreName).toBe('webapp__encrypted');
  await expect(plainStore.get('racingSave')).resolves.toBeUndefined();
  await expect(encryptedStorage.get(['racingSave'])).resolves.toEqual(['saved value']);
});

test('passcode enable recopies a plaintext value that returns to its snapshot after an intervening copy', async() => {
  DeferredIsUsingPasscode.resolveDeferred(false);
  const db = makeDatabase();
  const key = 'secret';
  const plainStore = new IDBStorage(db, 'webapp');
  await plainStore.save(key, 'snapshot value');
  new AppStorage<Record<string, unknown>, any>(db, 'webapp');

  const getAllEntries = IDBStorage.prototype.getAllEntries;
  let changedAfterSnapshot = false;
  vi.spyOn(IDBStorage.prototype, 'getAllEntries').mockImplementation(async function(this: any, ...args: any[]) {
    const entries = await getAllEntries.apply(this, args as any);
    if(this.storeName === 'webapp' && !changedAfterSnapshot) {
      changedAfterSnapshot = true;
      await plainStore.save(key, 'concurrent value');
    }
    return entries;
  });

  const deleteIfValuesMatch = IDBStorage.prototype.deleteIfValuesMatch;
  let revertedBeforeDelete = false;
  vi.spyOn(IDBStorage.prototype, 'deleteIfValuesMatch').mockImplementation(async function(this: any, ...args: any[]) {
    if(this.storeName === 'webapp' && !revertedBeforeDelete && args[0].some(([name]: [string]) => name === key)) {
      revertedBeforeDelete = true;
      await plainStore.save(key, 'snapshot value');
    }
    return deleteIfValuesMatch.apply(this, args as any);
  });

  await AppStorage.toggleEncryptedForAll(true);

  const ciphertext = await new IDBStorage(db, 'webapp__encrypted').get('data') as Uint8Array;
  expect(decryptForTest(ciphertext, KEY)).toEqual({[key]: 'snapshot value'});
  expect(await plainStore.get(key)).toBeUndefined();
});

test('passcode enable rollback removes a changed-key copy and retry keeps the newest value', async() => {
  DeferredIsUsingPasscode.resolveDeferred(false);
  const db = makeDatabase();
  const key = 'authKey';
  const plainStore = new IDBStorage(db, 'webapp');
  const encryptedStore = new IDBStorage(db, 'webapp__encrypted');
  await plainStore.save(key, 'snapshot value');
  new AppStorage<Record<string, unknown>, any>(db, 'webapp');

  const get = IDBStorage.prototype.get;
  let changedDuringCopy = false;
  const read = vi.spyOn(IDBStorage.prototype, 'get').mockImplementation(async function(this: any, ...args: any[]) {
    const names = Array.isArray(args[0]) ? args[0] : [args[0]];
    if(this.storeName === 'webapp' && names.includes(key) && !changedDuringCopy) {
      changedDuringCopy = true;
      await plainStore.save(key, 'copied value');
    }

    return get.apply(this, args as any);
  });
  const deleteIfValuesMatch = IDBStorage.prototype.deleteIfValuesMatch;
  let failedCleanup = false;
  const remove = vi.spyOn(IDBStorage.prototype, 'deleteIfValuesMatch').mockImplementation(async function(this: any, ...args: any[]) {
    if(this.storeName === 'webapp' && args[0].some(([name]: [string]) => name === key) && !failedCleanup) {
      failedCleanup = true;
      throw new Error('injected plaintext cleanup failure');
    }

    return deleteIfValuesMatch.apply(this, args as any);
  });

  await expect(AppStorage.toggleEncryptedForAll(true)).rejects.toThrow('injected plaintext cleanup failure');
  const afterRollback = await encryptedStore.get('data') as Uint8Array | undefined;
  const decryptedAfterRollback = afterRollback ? decryptForTest(afterRollback, KEY) : undefined;

  read.mockRestore();
  remove.mockRestore();
  await plainStore.save(key, 'newest value');
  await AppStorage.toggleEncryptedForAll(true);

  const afterRetry = await encryptedStore.get('data') as Uint8Array | undefined;
  const decryptedAfterRetry = afterRetry ? decryptForTest(afterRetry, KEY) : undefined;
  expect({decryptedAfterRollback, decryptedAfterRetry}).toEqual({
    decryptedAfterRollback: undefined,
    decryptedAfterRetry: {[key]: 'newest value'}
  });
});

test('passcode enable retries plaintext changed before rollback without restoring the stale copy', async() => {
  DeferredIsUsingPasscode.resolveDeferred(false);
  const db = makeDatabase();
  const keyA = 'a_secretA';
  const keyB = 'z_secretB';
  const fillerKeys = Array.from({length: 249}, (_, index) => `m_filler${String(index).padStart(3, '0')}`);
  const plainStore = new IDBStorage(db, 'webapp');
  const plainKeys = [keyA, ...fillerKeys, keyB];
  await plainStore.save(plainKeys, plainKeys.map((key) => key === keyA ? 'value A' : key === keyB ? 'value B' : key));
  const appStorage = new AppStorage<Record<string, unknown>, any>(db, 'webapp');
  const logWarn = vi.spyOn((appStorage as any).log, 'warn');
  const encryptedStorage = EncryptedStorageLayer.getInstance(db, 'webapp__encrypted');
  const deleteIfValuesMatch = IDBStorage.prototype.deleteIfValuesMatch;
  let raced = false;
  let failedCleanup = false;
  const remove = vi.spyOn(IDBStorage.prototype, 'deleteIfValuesMatch').mockImplementation(async function(this: any, ...args: any[]) {
    const entries = args[0] as [string, unknown][];
    if(this.storeName === 'webapp' && !failedCleanup && entries.some(([name]) => name === keyB)) {
      failedCleanup = true;
      throw new Error('injected plaintext cleanup failure');
    }

    const result = await deleteIfValuesMatch.apply(this, args as any);
    if(this.storeName === 'webapp' && !raced && entries.some(([name]) => name === keyA)) {
      raced = true;
      await plainStore.save(keyA, 'concurrent value');
    }
    return result;
  });

  await expect(AppStorage.toggleEncryptedForAll(true)).rejects.toThrow('injected plaintext cleanup failure');
  await expect(encryptedStorage.get([keyA])).resolves.toEqual([undefined]);
  await expect(plainStore.get(keyA)).resolves.toBe('concurrent value');
  expect(logWarn).toHaveBeenCalledWith(expect.stringContaining(keyA));

  remove.mockRestore();
  await AppStorage.toggleEncryptedForAll(true);

  const retriedSnapshot = await encryptedStorage.readDecryptedSnapshot();
  expect(retriedSnapshot.data[keyA]).toBe('concurrent value');
  expect(retriedSnapshot.data[keyB]).toBe('value B');
  await expect(plainStore.get(keyA)).resolves.toBeUndefined();
});

test('passcode enable preserves encrypted data when plaintext rollback also fails', async() => {
  DeferredIsUsingPasscode.resolveDeferred(false);
  const db = makeDatabase();
  const keyA = 'a_secretA';
  const keyB = 'z_secretB';
  const fillerKeys = Array.from({length: 249}, (_, index) => `m_filler${String(index).padStart(3, '0')}`);
  const plainStore = new IDBStorage(db, 'webapp');
  const plainKeys = [keyA, ...fillerKeys, keyB];
  await plainStore.save(plainKeys, plainKeys.map((key) => key === keyA ? 'value A' : key === keyB ? 'value B' : key));
  const appStorage = new AppStorage<Record<string, unknown>, any>(db, 'webapp');
  const logError = vi.spyOn((appStorage as any).log, 'error');
  const encryptedStorage = EncryptedStorageLayer.getInstance(db, 'webapp__encrypted');

  const restoreIfValueMatches = IDBStorage.prototype.restoreIfValueMatches;
  let failRestore = true;
  const restore = vi.spyOn(IDBStorage.prototype, 'restoreIfValueMatches').mockImplementation(async function(this: any, ...args: any[]) {
    if(this.storeName === 'webapp' && failRestore && args[0] === keyA) {
      failRestore = false;
      throw new Error('injected plaintext restore failure');
    }
    return restoreIfValueMatches.apply(this, args as any);
  });

  const deleteIfValuesMatch = IDBStorage.prototype.deleteIfValuesMatch;
  let failDelete = true;
  const remove = vi.spyOn(IDBStorage.prototype, 'deleteIfValuesMatch').mockImplementation(async function(this: any, ...args: any[]) {
    if(this.storeName === 'webapp' && args[0].some(([name]: [string]) => name === keyB) && failDelete) {
      failDelete = false;
      throw new Error('injected plaintext cleanup failure');
    }
    return deleteIfValuesMatch.apply(this, args as any);
  });

  let failure: unknown;
  try {
    await AppStorage.toggleEncryptedForAll(true);
  } catch(error) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(Error);
  expect((failure as Error).message).toContain(keyA);
  expect(logError).toHaveBeenCalledWith(expect.stringContaining(keyA), expect.any(Error));
  await expect(encryptedStorage.get([keyA, keyB])).resolves.toEqual(['value A', undefined]);
  await expect(plainStore.get(keyA)).resolves.toBeUndefined();
  await expect(plainStore.get(keyB)).resolves.toBe('value B');

  restore.mockRestore();
  remove.mockRestore();
  await AppStorage.toggleEncryptedForAll(true);

  await expect(encryptedStorage.get([keyA, keyB])).resolves.toEqual(['value A', 'value B']);
});

test('passcode enable removes a snapshot copy when another tab deletes plaintext before the second scan', async() => {
  DeferredIsUsingPasscode.resolveDeferred(false);
  const db = makeDatabase();
  const key = 'deletedDuringMigration';
  const plainStore = new IDBStorage(db, 'webapp');
  await plainStore.save(key, 'deleted value');
  new AppStorage<Record<string, unknown>, any>(db, 'webapp');
  const encryptedStorage = EncryptedStorageLayer.getInstance(db, 'webapp__encrypted');

  const getAllEntries = IDBStorage.prototype.getAllEntries;
  let plainScans = 0;
  const read = vi.spyOn(IDBStorage.prototype, 'getAllEntries').mockImplementation(async function(this: any, ...args: any[]) {
    if(this.storeName === 'webapp' && ++plainScans === 2) await plainStore.delete(key);
    return getAllEntries.apply(this, args as any);
  });

  await AppStorage.toggleEncryptedForAll(true);

  read.mockRestore();
  await expect(plainStore.get(key)).resolves.toBeUndefined();
  await expect(encryptedStorage.get([key])).resolves.toEqual([undefined]);
});

test('passcode disable rollback preserves a plaintext write racing its restore', async() => {
  DeferredIsUsingPasscode.resolveDeferred(true);
  const db = makeDatabase();
  const key = 'rollbackRace';
  const plainStore = new IDBStorage(db, 'webapp');
  const encryptedStorage = EncryptedStorageLayer.getInstance(db, 'webapp__encrypted');
  await plainStore.save(key, 'previous plaintext');
  await seedEncryptedStorage(encryptedStorage, {[key]: 'encrypted value'});
  new AppStorage<Record<string, unknown>, any>(db, 'webapp');

  let rollbackStarted = false;
  let competingWriteMade = false;
  const failure = new Error('injected encrypted store clear failure');
  vi.spyOn(encryptedStorage, 'clearIfUnchanged').mockImplementation(async() => {
    rollbackStarted = true;
    throw failure;
  });

  const get = IDBStorage.prototype.get;
  vi.spyOn(IDBStorage.prototype, 'get').mockImplementation(async function(this: any, ...args: any[]) {
    const result = await get.apply(this, args as any);
    const names = Array.isArray(args[0]) ? args[0] : [args[0]];
    if(rollbackStarted && this.storeName === 'webapp' && names.includes(key) && !competingWriteMade) {
      competingWriteMade = true;
      await plainStore.save(key, 'competing plaintext');
    }
    return result;
  });

  const restore = (IDBStorage.prototype as any).restoreIfValueMatches;
  if(restore) {
    vi.spyOn(IDBStorage.prototype as any, 'restoreIfValueMatches').mockImplementation(async function(this: any, ...args: any[]) {
      if(rollbackStarted && this.storeName === 'webapp' && args[0] === key && !competingWriteMade) {
        competingWriteMade = true;
        await plainStore.save(key, 'competing plaintext');
      }
      return restore.apply(this, args);
    });
  }

  await expect(AppStorage.toggleEncryptedForAll(false)).rejects.toBe(failure);

  expect(competingWriteMade).toBe(true);
  await expect(plainStore.get(key)).resolves.toBe('competing plaintext');
});

test('passcode disable aborts and preserves an encrypted deletion made during the plaintext copy', async() => {
  DeferredIsUsingPasscode.resolveDeferred(true);
  const db = makeDatabase();
  const encryptedStorage = EncryptedStorageLayer.getInstance(db, 'webapp__encrypted');
  await seedEncryptedStorage(encryptedStorage, {secret: 'encrypted value'});
  const storage = new AppStorage<Record<string, unknown>, any>(db, 'webapp');
  await storage.get('secret', false);

  const save = IDBStorage.prototype.save;
  let deletedDuringCopy = false;
  vi.spyOn(IDBStorage.prototype, 'save').mockImplementation(async function(this: any, ...args: any[]) {
    const result = await save.apply(this, args as any);
    if(this.storeName === 'webapp' && !deletedDuringCopy) {
      deletedDuringCopy = true;
      await encryptedStorage.delete('secret');
    }
    return result;
  });

  await expect(AppStorage.toggleEncryptedForAll(false)).rejects.toThrow();

  expect(Object.fromEntries(await encryptedStorage.getAllEntries())).toEqual({});
  expect(await new IDBStorage(db, 'webapp').getAllEntries()).toEqual([]);
});

test('passcode disable restores existing plaintext if clearing the encrypted session store fails', async() => {
  const db = getCommonDatabaseState();
  const encryptedStorage = EncryptedStorageLayer.getInstance(db, 'localStorage__encrypted');
  await seedEncryptedStorage(encryptedStorage, {secret: 'encrypted value'});

  const plainKey = `${(await import('@config/modes')).default.test ? 't_' : ''}secret`;
  localStorage.setItem(plainKey, JSON.stringify('existing plaintext'));
  const storage = new LocalStorageController<Record<string, unknown>>(['secret']);
  (storage as any).warnAboutEncrypting = () => false;
  const failure = new Error('encrypted store clear failed');
  vi.spyOn(encryptedStorage, 'clearIfUnchanged').mockRejectedValue(failure);

  await expect(storage.decryptEncryptable()).rejects.toBe(failure);
  expect(localStorage.getItem(plainKey)).toBe(JSON.stringify('existing plaintext'));
});

test.each(['save', 'delete'])('passcode removal while an empty AppStorage %s waits for its key prevents the first ciphertext write', async(operation) => {
  const db = makeDatabase();
  const storage = new AppStorage<Record<string, unknown>, any>(db, 'webapp');
  await storage.getStrict('pending');
  const otherTab = new AppStorage<Record<string, unknown>, any>(db, 'webapp');
  const removal = otherTab.getStorageMigrationContext();
  const otherLayer = new (EncryptedStorageLayer as any)(db, 'webapp__encrypted');
  removal.getEncryptedStorage = async() => otherLayer;

  let releaseKey!: (key: CryptoKey) => void;
  const keyGate = new Promise<CryptoKey>((resolve) => releaseKey = resolve);
  const getKey = vi.spyOn(EncryptionKeyStore, 'get').mockReturnValueOnce(keyGate);
  const saving = operation === 'save' ? storage.set({pending: 'stale'}) : storage.delete('pending');
  try {
    await vi.waitFor(() => expect(getKey).toHaveBeenCalled());
    await withPasscodeStorageMigrationLock(async() => {
      await toggleEncryptedStorage(removal, false);
      await setPersistedPasscodeMode(false);
    });
  } finally {
    releaseKey(KEY);
  }

  await expect(saving).rejects.toThrow(/cleared|passcode/i);
  await storage.flush();
  await expect(new IDBStorage(db, 'webapp__encrypted').get('data')).resolves.toBeUndefined();
  await expect(new IDBStorage(db, 'webapp').get('pending')).resolves.toBeUndefined();
});

test.each(['save', 'delete'])('passcode removal finishes while an AppStorage %s waits to recover from a remote clear', async(operation) => {
  const db = makeDatabase();
  const storage = new AppStorage<Record<string, unknown>, any>(db, 'webapp');
  await storage.getStrict('pending');
  const otherTab = new (EncryptedStorageLayer as any)(db, 'webapp__encrypted');
  await otherTab.clear();

  const migrationLock = 'passcode-storage-migration';
  let saving!: Promise<void>;
  await navigator.locks.request(migrationLock, async() => {
    const requests = vi.spyOn(navigator.locks, 'request');
    saving = operation === 'save' ? storage.set({pending: 'stale'}) : storage.delete('pending');
    await vi.waitFor(() => expect(requests).toHaveBeenCalledWith(migrationLock, expect.any(Function)));

    await AppStorage.toggleEncryptedForAll(false, true);
    await setPersistedPasscodeMode(false);
  });

  await expect(saving).rejects.toThrow(/cleared/);
  await expect(new IDBStorage(db, 'webapp__encrypted').get('data')).resolves.toBeUndefined();
  await expect(new IDBStorage(db, 'webapp').get('pending')).resolves.toBeUndefined();
});

test('passcode removal preserves ciphertext when the conditional record write fails', async() => {
  const db = makeDatabase();
  const encryptedStorage = EncryptedStorageLayer.getInstance(db, 'webapp__encrypted');
  await seedEncryptedStorage(encryptedStorage, {secret: 'encrypted value'});
  const encryptedStore = new IDBStorage(db, 'webapp__encrypted');
  const originalCiphertext = (await encryptedStore.get('data') as Uint8Array).slice();
  const originalRevision = await encryptedStore.get('data_revision');
  new AppStorage<Record<string, unknown>, any>(db, 'webapp');

  const compareAndWrite = IDBStorage.prototype.compareAndWrite;
  vi.spyOn(IDBStorage.prototype, 'compareAndWrite').mockImplementation(async function(this: any, ...args: any[]) {
    const entriesToSave = args[1] as [string, unknown][];
    if(this.storeName === 'webapp__encrypted' && entriesToSave.some(([key]) => key === 'data_clear_epoch')) {
      throw new Error('injected IndexedDB record revision write failure');
    }
    return compareAndWrite.apply(this, args as any);
  });

  await expect(AppStorage.toggleEncryptedForAll(false)).rejects.toThrow();

  expect(await encryptedStore.get('data')).toEqual(originalCiphertext);
  expect(await encryptedStore.get('data_revision')).toBe(originalRevision);
  expect(await new IDBStorage(db, 'webapp').get('secret')).toBeUndefined();
});

test('passcode removal rolls back earlier plaintext copies after a quota failure', async() => {
  const db = getCommonDatabaseState();
  const names = ['quota_first', 'quota_second'];
  const encryptedStorage = EncryptedStorageLayer.getInstance(db, 'localStorage__encrypted');
  await seedEncryptedStorage(encryptedStorage, {
    [names[0]]: 'encrypted first',
    [names[1]]: 'encrypted second'
  });
  expect(Object.fromEntries(await encryptedStorage.getAllEntries())).toEqual({
    [names[0]]: 'encrypted first',
    [names[1]]: 'encrypted second'
  });
  const storage = new LocalStorageController<Record<string, unknown>>(names);
  (storage as any).warnAboutEncrypting = () => false;
  const plainValues = new Map<string, unknown>([
    [names[0], 'previous first'],
    [names[1], 'previous second']
  ]);
  const localStorageProxy = storage.localStorageProxy.bind(storage);
  const quotaFailure = new Error('injected quota failure on the second key');
  let writeFailed = false;
  vi.spyOn(storage, 'localStorageProxy').mockImplementation(async(type, ...args) => {
    if(type === 'get') {
      if(writeFailed && args[1] === false) throw new Error('STORAGE_OFFLINE');
      return plainValues.get(args[0]);
    }

    if(type === 'set') {
      for(const [key, value] of Object.entries(args[0])) {
        if(key === names[1]) {
          writeFailed = true;
          throw quotaFailure;
        }
        plainValues.set(key, value);
      }
      return undefined;
    }

    if(type === 'restoreIfValueMatches') {
      const [key, expected, previous] = args as [
        string,
        {present: boolean, value: unknown},
        {present: boolean, value: unknown}
      ];
      const matches = plainValues.has(key) === expected.present &&
        (!expected.present || plainValues.get(key) === expected.value);
      if(matches) {
        if(previous.present) plainValues.set(key, previous.value);
        else plainValues.delete(key);
      }
      return matches;
    }

    if(type === 'delete') {
      plainValues.delete(args[0]);
      return undefined;
    }

    return localStorageProxy(type as any, ...args);
  });

  try {
    await expect(storage.decryptEncryptable()).rejects.toBe(quotaFailure);
    expect(Object.fromEntries(plainValues)).toEqual({
      [names[0]]: 'previous first',
      [names[1]]: 'previous second'
    });
    expect(Object.fromEntries(await encryptedStorage.getAllEntries())).toEqual({
      [names[0]]: 'encrypted first',
      [names[1]]: 'encrypted second'
    });
  } finally {
    await encryptedStorage.clear();
  }
});

test('passcode removal does not restore an encrypted entry deleted during plaintext copy', async() => {
  const db = getCommonDatabaseState();
  const encryptedStorage = EncryptedStorageLayer.getInstance(db, 'localStorage__encrypted');
  await seedEncryptedStorage(encryptedStorage, {secret: 'encrypted value'});

  const storage = new LocalStorageController<Record<string, unknown>>(['secret']);
  (storage as any).warnAboutEncrypting = () => false;
  const proxy = storage.localStorageProxy.bind(storage);
  await proxy('delete', 'secret');
  let deletedDuringCopy = false;
  vi.spyOn(storage, 'localStorageProxy').mockImplementation(async(type, ...args) => {
    const result = await proxy(type, ...args);
    if(type === 'set' && !deletedDuringCopy) {
      deletedDuringCopy = true;
      await encryptedStorage.delete('secret');
    }
    return result;
  });

  await expect(storage.decryptEncryptable()).rejects.toThrow();

  expect(await encryptedStorage.getAllEntries()).toEqual([]);
  expect(await proxy('get', 'secret', false)).toBeUndefined();
});

test('passcode removal logs when rollback keeps a plaintext value changed by another tab', async() => {
  const db = getCommonDatabaseState();
  const names = ['rollback_first', 'rollback_second'];
  const encryptedStorage = EncryptedStorageLayer.getInstance(db, 'localStorage__encrypted');
  await seedEncryptedStorage(encryptedStorage, {
    [names[0]]: 'encrypted first',
    [names[1]]: 'encrypted second'
  });

  const storage = new LocalStorageController<Record<string, unknown>>(names);
  const otherTab = new LocalStorageController<Record<string, unknown>>();
  (storage as any).warnAboutEncrypting = () => false;
  const proxy = storage.localStorageProxy.bind(storage);
  const failure = new Error('injected failure while copying the second plaintext value');
  let changedByOtherTab = false;
  const warn = vi.spyOn((storage as any).log, 'warn');
  vi.spyOn(storage, 'localStorageProxy').mockImplementation(async(type, ...args) => {
    if(type === 'set') {
      const values = args[0] as Record<string, unknown>;
      if(values[names[1]] === 'encrypted second') throw failure;

      const result = await proxy(type, ...args);
      if(values[names[0]] === 'encrypted first' && !changedByOtherTab) {
        changedByOtherTab = true;
        await otherTab.set({[names[0]]: 'other tab value'});
      }
      return result;
    }

    return proxy(type, ...args);
  });

  try {
    await expect(storage.decryptEncryptable()).rejects.toBe(failure);
    await expect(otherTab.get(names[0], false)).resolves.toBe('other tab value');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(names[0]));
  } finally {
    await proxy('delete', names[0]);
    await proxy('delete', names[1]);
    await encryptedStorage.clear();
  }
});

test('passcode removal logs when rollback skips a plaintext value changed by another tab', async() => {
  const db = makeDatabase();
  const encryptedStorage = EncryptedStorageLayer.getInstance(db, 'webapp__encrypted');
  await seedEncryptedStorage(encryptedStorage, {secret: 'encrypted value'});
  const storage = new AppStorage<Record<string, unknown>, any>(db, 'webapp');
  await expect(storage.get('secret')).resolves.toBe('encrypted value');
  const warn = vi.spyOn((storage as any).log, 'warn');
  const failure = new Error('injected failure while clearing the encrypted store');
  vi.spyOn(encryptedStorage, 'clearIfUnchanged').mockImplementation(async() => {
    await new IDBStorage(db, 'webapp').save('secret', 'other tab value');
    throw failure;
  });
  DeferredIsUsingPasscode.resolveDeferred(false);

  try {
    await expect(AppStorage.toggleEncryptedForAll(false)).rejects.toBe(failure);
    await expect(new IDBStorage(db, 'webapp').get('secret')).resolves.toBe('other tab value');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('secret'));
  } finally {
    await encryptedStorage.clear();
  }
});

test('passcode enable does not restore a snapshot after a concurrent clear rejects the merge', async() => {
  const db = getCommonDatabaseState();
  const encryptedStorage = EncryptedStorageLayer.getInstance(db, 'localStorage__encrypted');
  await seedEncryptedStorage(encryptedStorage, {secret: 'encrypted value'});

  const storage = new LocalStorageController<Record<string, unknown>>(['secret']);
  (storage as any).warnAboutEncrypting = () => false;
  const rawEncryptedStore = new IDBStorage(db, 'localStorage__encrypted');
  const mergeDecrypted = encryptedStorage.mergeDecrypted.bind(encryptedStorage);
  vi.spyOn(encryptedStorage, 'mergeDecrypted').mockImplementation(async(data) => {
    await rawEncryptedStore.clear();
    return mergeDecrypted(data);
  });

  await expect(storage.encryptEncryptable()).rejects.toThrow();

  expect(await rawEncryptedStore.get('data')).toBeUndefined();
});

test('passcode enable copies plaintext values into the window cache before deleting them', async() => {
  const key = 'migrationWindowCacheValue';
  const value = 'plaintext value';
  const storage = new LocalStorageController<Record<string, unknown>>([key]);
  (storage as any).warnAboutEncrypting = () => false;
  const encryptedStorage = EncryptedStorageLayer.getInstance(getCommonDatabaseState(), 'localStorage__encrypted');
  await encryptedStorage.clear();
  await storage.localStorageProxy('set', {[key]: value});
  delete (storage as any).storage.cache[key];

  let cachedValueBeforeDelete: unknown;
  const localStorageProxy = storage.localStorageProxy.bind(storage);
  vi.spyOn(storage as any, 'localStorageProxy').mockImplementation(async(...args: any[]) => {
    const [type] = args;
    if(type === 'deleteIfValueMatches') cachedValueBeforeDelete = (storage as any).storage.cache[key];
    return localStorageProxy(type as any, ...args.slice(1));
  });

  try {
    await storage.encryptEncryptable();

    expect(cachedValueBeforeDelete).toBe(value);
    await expect(encryptedStorage.get([key])).resolves.toEqual([value]);
  } finally {
    const storageKey = Array.from({length: localStorage.length}, (_, index) => localStorage.key(index))
    .find((name) => name?.endsWith(key));
    if(storageKey) localStorage.removeItem(storageKey);
    await encryptedStorage.clear();
  }
});

test('passcode enable does not restore plaintext removed by another tab when later cleanup fails', async() => {
  const removedByOtherTab = 'migrationRemovedByOtherTab';
  const removedByMigration = 'migrationRemovedByMigration';
  const cleanupFailureKey = 'migrationCleanupFailure';
  const values = {
    [removedByOtherTab]: 'removed elsewhere',
    [removedByMigration]: 'removed here',
    [cleanupFailureKey]: 'cleanup fails'
  };
  const storage = new LocalStorageController<Record<string, unknown>>([
    removedByOtherTab,
    removedByMigration,
    cleanupFailureKey
  ]);
  (storage as any).warnAboutEncrypting = () => false;
  const encryptedStorage = EncryptedStorageLayer.getInstance(getCommonDatabaseState(), 'localStorage__encrypted');
  await encryptedStorage.clear();
  await storage.localStorageProxy('set', values);

  const failure = new Error('injected plaintext cleanup failure');
  const localStorageProxy = storage.localStorageProxy.bind(storage);
  vi.spyOn(storage as any, 'localStorageProxy').mockImplementation(async(...args: any[]) => {
    const [type, key] = args;
    if((type === 'deleteStrict' || type === 'deleteIfValueMatches') && key === removedByOtherTab) {
      await localStorageProxy('delete', key);
    }
    if((type === 'deleteStrict' || type === 'deleteIfValueMatches') && key === cleanupFailureKey) throw failure;
    return localStorageProxy(type as any, ...args.slice(1));
  });

  try {
    await expect(storage.encryptEncryptable()).rejects.toBe(failure);

    await expect(localStorageProxy('get', removedByOtherTab)).resolves.toBeUndefined();
    await expect(localStorageProxy('get', removedByMigration)).resolves.toBe(values[removedByMigration]);
    await expect(localStorageProxy('get', cleanupFailureKey)).resolves.toBe(values[cleanupFailureKey]);
    await expect(encryptedStorage.get([removedByOtherTab, removedByMigration, cleanupFailureKey]))
    .resolves.toEqual([undefined, undefined, undefined]);
  } finally {
    for(const key of Object.keys(values)) await localStorageProxy('delete', key);
    await encryptedStorage.clear();
  }
});

test('passcode enable rejects a truncated plaintext account record without logging its value', async() => {
  const key = 'account1';
  const malformed = '{"dc2_server_salt":"truncated"';
  const storage = new LocalStorageController<Record<string, unknown>>([key]);
  (storage as any).warnAboutEncrypting = () => false;
  const encryptedStorage = EncryptedStorageLayer.getInstance(getCommonDatabaseState(), 'localStorage__encrypted');
  await encryptedStorage.clear();
  await storage.localStorageProxy('set', {[key]: 'valid placeholder'});
  const storageKey = Array.from({length: localStorage.length}, (_, index) => localStorage.key(index))
  .find((name) => name?.endsWith(key));
  expect(storageKey).toBeDefined();
  localStorage.setItem(storageKey!, malformed);
  const warn = vi.spyOn((storage as any).log, 'warn');

  try {
    await expect(storage.encryptEncryptable()).rejects.toMatchObject({
      message: `Could not parse local storage value for ${key}`,
      cause: expect.any(SyntaxError)
    });

    expect(localStorage.getItem(storageKey!)).toBe(malformed);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(malformed);
    await expect(encryptedStorage.get([key])).resolves.toEqual([undefined]);
  } finally {
    localStorage.removeItem(storageKey!);
    await encryptedStorage.clear();
  }
});

test('passcode enable rollback does not restore plaintext deleted after its snapshot', async() => {
  const key = 'migrationDeletedAfterSnapshot';
  const value = 'plaintext value';
  const storage = new LocalStorageController<Record<string, unknown>>([key]);
  (storage as any).warnAboutEncrypting = () => false;
  const encryptedStorage = EncryptedStorageLayer.getInstance(getCommonDatabaseState(), 'localStorage__encrypted');
  await encryptedStorage.clear();
  await storage.localStorageProxy('set', {[key]: value});

  const storageKey = Array.from({length: localStorage.length}, (_, index) => localStorage.key(index))
  .find((name) => name?.endsWith(key));
  expect(storageKey).toBeDefined();
  const failure = new Error('injected encrypted merge failure');
  vi.spyOn(encryptedStorage, 'mergeDecrypted').mockImplementation(async() => {
    localStorage.removeItem(storageKey!);
    throw failure;
  });

  try {
    await expect(storage.encryptEncryptable()).rejects.toBe(failure);
    expect(localStorage.getItem(storageKey!)).toBeNull();
  } finally {
    localStorage.removeItem(storageKey!);
    await encryptedStorage.clear();
  }
});

test('local storage passcode retry migrates plaintext changed before rollback', async() => {
  const keyA = 'migrationChangedBeforeRollbackA';
  const keyB = 'migrationChangedBeforeRollbackB';
  const storage = new LocalStorageController<Record<string, unknown>>([keyA, keyB]);
  (storage as any).warnAboutEncrypting = () => false;
  const encryptedStorage = EncryptedStorageLayer.getInstance(getCommonDatabaseState(), 'localStorage__encrypted');
  await encryptedStorage.clear();
  await storage.localStorageProxy('set', {[keyA]: 'original value A', [keyB]: 'original value B'});

  const storageKeyA = Array.from({length: localStorage.length}, (_, index) => localStorage.key(index))
  .find((name) => name?.endsWith(keyA));
  const storageKeyB = Array.from({length: localStorage.length}, (_, index) => localStorage.key(index))
  .find((name) => name?.endsWith(keyB));
  expect(storageKeyA).toBeDefined();
  expect(storageKeyB).toBeDefined();
  const cleanupFailure = new Error('injected second plaintext cleanup failure');
  const logWarn = vi.spyOn((storage as any).log, 'warn');
  const localStorageProxy = storage.localStorageProxy.bind(storage);
  let changedAfterDelete = false;
  const proxy = vi.spyOn(storage, 'localStorageProxy').mockImplementation(async(type, ...args) => {
    if(type === 'deleteIfValueMatches' && args[0] === keyB) throw cleanupFailure;

    const result = await localStorageProxy(type as any, ...args);
    if(type === 'deleteIfValueMatches' && args[0] === keyA && !changedAfterDelete) {
      changedAfterDelete = true;
      localStorage.setItem(storageKeyA!, JSON.stringify('concurrent value'));
    }
    return result;
  });

  try {
    await expect(storage.encryptEncryptable()).rejects.toBe(cleanupFailure);
    expect(localStorage.getItem(storageKeyA!)).toBe(JSON.stringify('concurrent value'));
    expect(logWarn).toHaveBeenCalledWith(expect.stringContaining(keyA));

    proxy.mockRestore();
    await storage.encryptEncryptable();

    const retriedSnapshot = await encryptedStorage.readDecryptedSnapshot();
    expect(retriedSnapshot.data[keyA]).toBe('concurrent value');
    expect(retriedSnapshot.data[keyB]).toBe('original value B');
    expect(localStorage.getItem(storageKeyA!)).toBeNull();
  } finally {
    localStorage.removeItem(storageKeyA!);
    localStorage.removeItem(storageKeyB!);
    await encryptedStorage.clear();
  }
});

test('passcode enable fails closed when another tab adds an encryptable value during merge', async() => {
  const keyA = 'migrationInitialAccount';
  const keyB = 'migrationLateAccount';
  const storage = new LocalStorageController<Record<string, unknown>>([keyA, keyB]);
  (storage as any).warnAboutEncrypting = () => false;
  const encryptedStorage = EncryptedStorageLayer.getInstance(getCommonDatabaseState(), 'localStorage__encrypted');
  await encryptedStorage.clear();
  await storage.localStorageProxy('set', {[keyA]: {authKey: 'initial'}});

  const mergeDecrypted = encryptedStorage.mergeDecrypted.bind(encryptedStorage);
  let inserted = false;
  vi.spyOn(encryptedStorage, 'mergeDecrypted').mockImplementation(async(data) => {
    const receipt = await mergeDecrypted(data);
    if(!inserted) {
      inserted = true;
      await storage.localStorageProxy('set', {[keyB]: {authKey: 'late'}});
    }
    return receipt;
  });

  try {
    await expect(storage.encryptEncryptable()).rejects.toThrow('remain in plaintext after encryption migration');

    await expect(storage.localStorageProxy('getStrict', keyA)).resolves.toEqual({authKey: 'initial'});
    await expect(storage.localStorageProxy('getStrict', keyB)).resolves.toEqual({authKey: 'late'});
    await expect(encryptedStorage.readDecryptedSnapshot()).resolves.toMatchObject({data: {}});
  } finally {
    await storage.localStorageProxy('delete', keyA);
    await storage.localStorageProxy('delete', keyB);
    await encryptedStorage.clear();
  }
});

test('passcode enable preserves encrypted data when plaintext restoration fails', async() => {
  const keyA = 'migrationRestoreFailureA';
  const keyB = 'migrationRestoreFailureB';
  const storage = new LocalStorageController<Record<string, unknown>>([keyA, keyB]);
  (storage as any).warnAboutEncrypting = () => false;
  const encryptedStorage = EncryptedStorageLayer.getInstance(getCommonDatabaseState(), 'localStorage__encrypted');
  await encryptedStorage.clear();
  await storage.localStorageProxy('set', {[keyA]: 'value A', [keyB]: 'value B'});

  const originalLocalStorage = localStorage;
  const browserValues = new Map<string, string>();
  for(let index = 0; index < originalLocalStorage.length; ++index) {
    const name = originalLocalStorage.key(index);
    const value = name && originalLocalStorage.getItem(name);
    if(name && value !== null) browserValues.set(name, value);
  }
  const storageKeyA = Array.from(browserValues.keys()).find((name) => name.endsWith(keyA));
  const storageKeyB = Array.from(browserValues.keys()).find((name) => name.endsWith(keyB));
  expect(storageKeyA).toBeDefined();
  expect(storageKeyB).toBeDefined();
  const deleteFailure = new Error('injected second plaintext delete failure');
  const restoreFailure = new Error('injected first plaintext restore failure');
  vi.stubGlobal('localStorage', {
    get length() { return browserValues.size; },
    key: vi.fn((index: number) => Array.from(browserValues.keys())[index] ?? null),
    getItem: vi.fn((name: string) => browserValues.get(name) ?? null),
    setItem: vi.fn((name: string, value: string) => {
      if(name === storageKeyA) throw restoreFailure;
      browserValues.set(name, String(value));
    }),
    removeItem: vi.fn((name: string) => {
      if(name === storageKeyB) throw deleteFailure;
      browserValues.delete(name);
    }),
    clear: vi.fn(() => browserValues.clear())
  });

  try {
    await expect(storage.encryptEncryptable()).rejects.toThrow('Could not roll back local storage encryption');
    await expect(encryptedStorage.get([keyA, keyB])).resolves.toEqual(['value A', undefined]);
    expect(browserValues.has(storageKeyA!)).toBe(false);
    expect(browserValues.get(storageKeyB!)).toBe(JSON.stringify('value B'));
  } finally {
    vi.unstubAllGlobals();
    originalLocalStorage.removeItem(storageKeyA!);
    originalLocalStorage.removeItem(storageKeyB!);
    await encryptedStorage.clear();
  }
});

test('passcode enable aborts when browser storage refuses to remove a plaintext value', async() => {
  const key = 'migrationStrictDelete';
  const storage = new LocalStorageController<Record<string, unknown>>([key]);
  (storage as any).warnAboutEncrypting = () => false;
  const encryptedStorage = EncryptedStorageLayer.getInstance(getCommonDatabaseState(), 'localStorage__encrypted');
  await encryptedStorage.clear();
  await storage.localStorageProxy('set', {[key]: 'plaintext secret'});

  const originalLocalStorage = localStorage;
  const browserValues = new Map<string, string>();
  for(let index = 0; index < originalLocalStorage.length; ++index) {
    const name = originalLocalStorage.key(index);
    const value = name && originalLocalStorage.getItem(name);
    if(name && value !== null) browserValues.set(name, value);
  }
  const storageKey = Array.from(browserValues.keys()).find((name) => name.endsWith(key));
  expect(storageKey).toBeDefined();

  const removeFailure = new Error('injected browser localStorage remove failure');
  const browserStorage = {
    get length() { return browserValues.size; },
    key: vi.fn((index: number) => Array.from(browserValues.keys())[index] ?? null),
    getItem: vi.fn((name: string) => browserValues.get(name) ?? null),
    setItem: vi.fn((name: string, value: string) => browserValues.set(name, String(value))),
    removeItem: vi.fn((name: string) => {
      if(name === storageKey) throw removeFailure;
      browserValues.delete(name);
    }),
    clear: vi.fn(() => browserValues.clear())
  };
  vi.stubGlobal('localStorage', browserStorage);

  try {
    await expect(storage.encryptEncryptable()).rejects.toBe(removeFailure);
    expect(browserValues.get(storageKey!)).toBe(JSON.stringify('plaintext secret'));
    await expect(encryptedStorage.get([key])).resolves.toEqual([undefined]);
  } finally {
    vi.unstubAllGlobals();
    originalLocalStorage.removeItem(storageKey!);
    await encryptedStorage.clear();
  }
});

for(const deleteTiming of ['before', 'after'] as const) {
  test(`passcode enable rollback preserves an encrypted deletion made ${deleteTiming} the merge`, async() => {
    const db = getCommonDatabaseState();
    const encryptedStorage = EncryptedStorageLayer.getInstance(db, 'localStorage__encrypted');
    await seedEncryptedStorage(encryptedStorage, {account2: {authKey: 'deleted'}, account3: {authKey: 'kept'}});

    const storage = new LocalStorageController<Record<string, unknown>>(['secret']);
    (storage as any).warnAboutEncrypting = () => false;
    await storage.localStorageProxy('set', {secret: 'plaintext value'});
    const mergeDecrypted = encryptedStorage.mergeDecrypted.bind(encryptedStorage);
    vi.spyOn(encryptedStorage, 'mergeDecrypted').mockImplementation(async(data) => {
      if(deleteTiming === 'before') await encryptedStorage.delete('account2');
      const receipt = await mergeDecrypted(data);
      if(deleteTiming === 'after') await encryptedStorage.delete('account2');
      return receipt;
    });
    const failure = new Error('injected plaintext cleanup failure');
    const localStorageProxy = storage.localStorageProxy.bind(storage);
    vi.spyOn(storage, 'localStorageProxy').mockImplementation(async(type, ...args) => {
      if(type === 'deleteIfValueMatches') throw failure;
      return localStorageProxy(type, ...args);
    });

    await expect(storage.encryptEncryptable()).rejects.toBe(failure);

    expect(Object.fromEntries(await encryptedStorage.getAllEntries())).toEqual({account3: {authKey: 'kept'}});
  });
}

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
  await setPersistedPasscodeMode(false);
  const db = makeDatabase();
  const plainStore = new IDBStorage(db, 'webapp');
  await plainStore.save('secret', 'plaintext');
  const storage = new AppStorage<Record<string, unknown>, any>(db, 'webapp');
  await expect(storage.get('secret', false)).resolves.toBe('plaintext');

  const readFailure = new Error('IndexedDB read failed');
  const getAllEntries = vi.spyOn(IDBStorage.prototype, 'getAllEntries').mockRejectedValue(readFailure);

  await setPersistedPasscodeMode(false, true);
  await expect(AppStorage.toggleEncryptedForAll(true)).rejects.toThrow('IndexedDB read failed');
  await expect(storage.get('secret', false)).resolves.toBe('plaintext');
  expect(await plainStore.get('secret')).toBe('plaintext');

  getAllEntries.mockRestore();
  await AppStorage.toggleEncryptedForAll(true);
  DeferredIsUsingPasscode.resolveDeferred(true);
  await expect(storage.get('secret', false)).resolves.toBe('plaintext');
  expect(await plainStore.getAllEntries()).toEqual([]);
});

test('a late store open waits for passcode migration before saving a token', async() => {
  DeferredIsUsingPasscode.resolveDeferred(false);
  const db = makeDatabase();
  db.stores.push({name: 'botTokens', encryptedName: 'botTokens__encrypted'});
  const plainStore = new IDBStorage(db, 'webapp');
  await plainStore.save('existing', 'plaintext');
  new AppStorage<Record<string, unknown>, any>(db, 'webapp');

  let signalEncryption!: () => void;
  const encryptionStarted = new Promise<void>((resolve) => signalEncryption = resolve);
  let releaseEncryption!: () => void;
  const encryptionWait = new Promise<void>((resolve) => releaseEncryption = resolve);
  migrationHooks.encryptGate = {started: signalEncryption, wait: encryptionWait};

  const migration = AppStorage.toggleEncryptedForAll(true);
  try {
    await encryptionStarted;
    const botTokenStorage = new AppStorage<Record<string, unknown>, any>(db, 'botTokens');
    const saveToken = botTokenStorage.set({botToken: 'secret token'});

    releaseEncryption();
    await Promise.all([migration, saveToken]);
    await botTokenStorage.flush();

    const encryptedStore = EncryptedStorageLayer.getInstance(db, 'botTokens__encrypted');
    await expect(new IDBStorage(db, 'botTokens').get('botToken')).resolves.toBeUndefined();
    await expect(encryptedStore.get(['botToken'])).resolves.toEqual(['secret token']);
  } finally {
    releaseEncryption();
    await migration.catch((_error: unknown): void => {});
  }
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
  const remove = IDBStorage.prototype.deleteIfValuesMatch;
  let failed = false;
  vi.spyOn(IDBStorage.prototype, 'deleteIfValuesMatch').mockImplementation(async function(this: any, ...args: any[]) {
    if(this.storeName === 'second' && !failed) {
      failed = true;
      throw new Error('second store delete failed');
    }

    return remove.apply(this, args as any);
  });

  await expect(AppStorage.toggleEncryptedForAll(true)).rejects.toThrow('second store delete failed');

  expect(await firstPlain.get('secret')).toBe('first plaintext');
  expect(await secondPlain.get('secret')).toBe('second plaintext');
  expect(await new IDBStorage(db, 'first__encrypted').get('data')).toBeUndefined();
  expect(await new IDBStorage(db, 'second__encrypted').get('data')).toBeUndefined();
  await expect(firstStorage.get('secret', false)).resolves.toBe('first plaintext');
  await expect(secondStorage.get('secret', false)).resolves.toBe('second plaintext');
});
