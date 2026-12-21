import {setImmediate} from 'node:timers/promises';
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';

import {getServerStoragePrefix} from '@config/serverContext';

/**
 * Each tab runs its own copy of the storage layer over one IndexedDB record. `vi.resetModules` gives every tab
 * its own module instances, and the lock table below is shared by all of them, the way `navigator.locks` is shared
 * by every tab of an origin.
 */
const shared = vi.hoisted(() => {
  const idb = new Map<string, any>();
  const locks = new Map<string, Promise<unknown>>();
  const logs: {level: string, prefix: string, args: unknown[]}[] = [];
  const writeLog = (level: string, prefix: string, args: unknown[]) => {
    logs.push({level, prefix, args});
  };
  const createLogger = (prefix: string) => Object.assign(
    (...args: unknown[]) => writeLog('log', prefix, args),
    {
      warn: (...args: unknown[]) => writeLog('warn', prefix, args),
      error: (...args: unknown[]) => writeLog('error', prefix, args)
    }
  );
  const tick = () => vi.isFakeTimers() ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, 2));
  return {
    idb,
    locks,
    logs,
    passcodeEnabled: true,
    createLogger,
    tick,
    onLockRequest: null as null | ((name: string) => void),
    saveCalls: 0,
    decryptCalls: 0,
    ciphertextComparisons: [] as {left: Uint8Array, right: Uint8Array}[],
    decryptGate: null as null | {started: () => void, wait: Promise<void>},
    encryptGate: null as null | {started: () => void, wait: Promise<void>},
    recordReadCalls: 0,
    revisionReadCalls: 0,
    failNextRecordWrite: false,
    failAfterFirstRecordKey: false,
    failNextDataDelete: false,
    failNextRevisionWrite: false
  };
});

vi.mock('@lib/files/idb', () => ({
  default: class {
    async save(entryName: string | string[], value: any) {
      await shared.tick();
      const entries = Array.isArray(entryName) ? entryName : [entryName];
      const values = Array.isArray(entryName) ? value : [value];
      if(entries.includes('data')) {
        shared.saveCalls++;
        if(shared.failNextRecordWrite) {
          shared.failNextRecordWrite = false;
          throw new Error('injected IndexedDB record write failure');
        }
      }
      if(shared.failAfterFirstRecordKey && entries.includes('data') && entries.includes('data_revision')) {
        shared.failAfterFirstRecordKey = false;
        const firstKey = entries[0];
        const hadFirstKey = shared.idb.has(firstKey);
        const firstValue = shared.idb.get(firstKey);
        const storedValue = values[0];
        shared.idb.set(firstKey, storedValue instanceof Uint8Array ? storedValue.slice() : storedValue);
        if(hadFirstKey) shared.idb.set(firstKey, firstValue);
        else shared.idb.delete(firstKey);
        throw new Error('injected IndexedDB second record key write failure');
      }
      if(entries.includes('data_revision') && shared.failNextRevisionWrite) {
        shared.failNextRevisionWrite = false;
        throw new Error('injected IndexedDB record revision write failure');
      }
      entries.forEach((key, index) => {
        const storedValue = values[index];
        shared.idb.set(key, storedValue instanceof Uint8Array ? storedValue.slice() : storedValue);
      });
    }
    async compareAndWrite(expectedEntries: {key: string, present: boolean, value?: any}[], entriesToSave: [string, any][], entriesToDelete: string[] = []) {
      await shared.tick();
      const matches = expectedEntries.every(({key, present, value}) =>
        shared.idb.has(key) === present && (!present || JSON.stringify(shared.idb.get(key)) === JSON.stringify(value))
      );
      if(!matches) return false;

      const saveNames = entriesToSave.map(([key]) => key);
      if(saveNames.includes('data')) {
        shared.saveCalls++;
        if(shared.failNextRecordWrite) {
          shared.failNextRecordWrite = false;
          throw new Error('injected IndexedDB record write failure');
        }
        if(shared.failAfterFirstRecordKey && saveNames.includes('data_revision')) {
          shared.failAfterFirstRecordKey = false;
          throw new Error('injected IndexedDB second record key write failure');
        }
      }
      if(saveNames.includes('data_revision') && shared.failNextRevisionWrite) {
        shared.failNextRevisionWrite = false;
        throw new Error('injected IndexedDB record revision write failure');
      }

      entriesToDelete.forEach((key) => shared.idb.delete(key));
      entriesToSave.forEach(([key, value]) => shared.idb.set(key, value instanceof Uint8Array ? value.slice() : value));
      return true;
    }
    async get(key: string | string[]) {
      await shared.tick();
      const keys = Array.isArray(key) ? key : [key];
      if(keys.includes('data')) shared.recordReadCalls++;
      if(keys.includes('data_revision')) shared.revisionReadCalls++;
      const values = keys.map((key) => {
        const value = shared.idb.get(key);
        return value instanceof Uint8Array ? new Uint8Array(Array.from(value)) : value;
      });
      return Array.isArray(key) ? values : values[0];
    }
    async delete(key: string) {
      await shared.tick();
      if(key === 'data' && shared.failNextDataDelete) {
        shared.failNextDataDelete = false;
        throw new Error('injected IndexedDB data delete failure');
      }
      shared.idb.delete(key);
    }
    async deleteAndSave(deleteEntryName: string | string[], saveEntryName: string | string[], value: any) {
      await shared.tick();
      const deleteNames = Array.isArray(deleteEntryName) ? deleteEntryName : [deleteEntryName];
      const saveNames = Array.isArray(saveEntryName) ? saveEntryName : [saveEntryName];
      const values = Array.isArray(saveEntryName) ? value : [value];
      if(deleteNames.includes('data') && shared.failNextDataDelete) {
        shared.failNextDataDelete = false;
        throw new Error('injected IndexedDB data delete failure');
      }
      if(saveNames.includes('data_revision') && shared.failNextRevisionWrite) {
        shared.failNextRevisionWrite = false;
        throw new Error('injected IndexedDB record revision write failure');
      }
      deleteNames.forEach((key) => shared.idb.delete(key));
      saveNames.forEach((key, index) => shared.idb.set(key, values[index]));
    }
    async clear() { await shared.tick(); shared.idb.clear(); }
  }
}));

vi.mock('@helpers/bytes/compareUint8Arrays', async(importOriginal) => {
  const original = await importOriginal<typeof import('@helpers/bytes/compareUint8Arrays')>();
  return {
    default: (left: Uint8Array, right: Uint8Array) => {
      shared.ciphertextComparisons.push({left, right});
      return original.default(left, right);
    }
  };
});

// * the first byte names the key, so a record read with another key fails to decrypt, as the real cipher does
vi.mock('@lib/crypto/cryptoMessagePort', () => ({
  default: {
    invokeCryptoNew: async({method, args}: any) => {
      await shared.tick();
      const {key, data, encryptedData} = args[0];
      if(method === 'aes-local-encrypt') {
        const bytes = new Uint8Array(data);
        const encrypted = new Uint8Array(bytes.length + 1);
        encrypted[0] = key.id;
        encrypted.set(bytes.map((byte) => byte ^ key.id), 1);
        const encryptGate = shared.encryptGate;
        if(encryptGate) {
          shared.encryptGate = null;
          encryptGate.started();
          await encryptGate.wait;
        }
        return encrypted;
      }

      shared.decryptCalls++;
      const bytes = new Uint8Array(encryptedData);
      structuredClone(encryptedData.buffer, {transfer: [encryptedData.buffer]});
      const decryptGate = shared.decryptGate;
      if(decryptGate) {
        shared.decryptGate = null;
        decryptGate.started();
        await decryptGate.wait;
      }
      if(bytes[0] !== key.id) throw new Error('Record is not decryptable with this key');
      return bytes.slice(1).map((byte) => byte ^ key.id);
    }
  }
}));
vi.mock('@lib/mainWorker/mainMessagePort', () => ({default: {getInstance: () => ({invokeVoid: () => {}})}}));
vi.mock('@lib/logger', () => ({logger: shared.createLogger}));
vi.mock('@lib/passcode/storageMigrationLock', async(importOriginal) => {
  const original = await importOriginal<typeof import('@lib/passcode/storageMigrationLock')>();
  return {
    ...original,
    isPasscodeStorageEnabledPersisted: async() => shared.passcodeEnabled
  };
});

const KEY_OLD = {id: 0x2b} as any as CryptoKey;
const KEY_NEW = {id: 0x5d} as any as CryptoKey;

const db = {name: 'tweb-common', stores: []} as any;
const ENCRYPTED_STORE = 'localStorage__encrypted' as any;

function requestLock<T>(name: string, callback: () => Promise<T>): Promise<T> {
  shared.onLockRequest?.(name);
  const previous = shared.locks.get(name) ?? Promise.resolve();
  const run = previous.then(() => callback());
  shared.locks.set(name, run.then((): void => undefined, (): void => undefined));
  return run;
}

async function openTab(key: CryptoKey, ensureLoaded = true) {
  vi.resetModules();
  const {default: EncryptionKeyStore} = await import('@lib/passcode/keyStore');
  EncryptionKeyStore.save(key);

  const {default: EncryptedStorageLayer} = await import('@lib/encryptedStorageLayer');
  const tab = EncryptedStorageLayer.getInstance(db, ENCRYPTED_STORE) as any;
  if(ensureLoaded) await tab.ensureLoaded();
  // * the tab's own key store, to hand a changed key over to it the way the worker does
  tab.keyStore = EncryptionKeyStore;
  return tab;
}

function encryptWith(data: Record<string, unknown>, key: CryptoKey) {
  const bytes = new TextEncoder().encode(JSON.stringify(data));
  const encrypted = new Uint8Array(bytes.length + 1);
  encrypted[0] = (key as any).id;
  encrypted.set(bytes.map((byte) => byte ^ (key as any).id), 1);
  return encrypted;
}

function seedRecord(data: Record<string, unknown>, key: CryptoKey) {
  shared.idb.set('data', encryptWith(data, key));
}

function replaceRecord(data: Record<string, unknown>, key: CryptoKey) {
  const revision = Number(shared.idb.get('data_revision') ?? 0) + 1;
  shared.idb.set('data_revision', revision);
  shared.idb.set('data', encryptWith(data, key));
}

function replaceRecordWithoutRevision(data: Record<string, unknown>, key: CryptoKey) {
  shared.idb.set('data', encryptWith(data, key));
}

/** What is stored now, read with `key`. Throws when the stored record is not decryptable with it */
function readRecord(key: CryptoKey) {
  const bytes = shared.idb.get('data') as Uint8Array | undefined;
  if(!bytes) return undefined;
  if(bytes[0] !== (key as any).id) throw new Error('Record is not decryptable with this key');
  return JSON.parse(new TextDecoder().decode(bytes.slice(1).map((byte) => byte ^ (key as any).id)));
}

const seeded = () => ({
  account1: {dc2_server_salt: 'a1-old'},
  account2: {dc4_auth_key: 'a2-old'},
  account3: {dc4_auth_key: 'b3-old'}
});

beforeEach(() => {
  shared.idb.clear();
  shared.locks.clear();
  shared.passcodeEnabled = true;
  shared.onLockRequest = null;
  shared.logs.length = 0;
  shared.saveCalls = 0;
  shared.decryptCalls = 0;
  shared.decryptGate = null;
  shared.encryptGate = null;
  shared.recordReadCalls = 0;
  shared.revisionReadCalls = 0;
  shared.failNextRecordWrite = false;
  shared.failAfterFirstRecordKey = false;
  shared.failNextDataDelete = false;
  shared.failNextRevisionWrite = false;
  Object.defineProperty(navigator, 'locks', {value: {request: requestLock}, configurable: true});
});

// Drain the mock IDB and lock promises while the real save throttle stays paused.
async function waitForStagedSave() {
  await setImmediate();
  expect(vi.getTimerCount()).toBeGreaterThan(0);
}

afterEach(() => {
  vi.useRealTimers();
  delete (navigator as any).locks;
});

describe('two tabs, one encrypted record (passcode on)', () => {
  test('writes of two tabs that overlap to different entries are both kept', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);

    await Promise.all([
      tabA.save('account1', {dc2_server_salt: 'a1'}).then(() => tabA.flush()),
      tabB.save('account3', {dc4_auth_key: 'b3'}).then(() => tabB.flush())
    ]);

    expect(readRecord(KEY_OLD)).toEqual({
      ...seeded(),
      account1: {dc2_server_salt: 'a1'},
      account3: {dc4_auth_key: 'b3'}
    });
  });

  test('reads stored values from a tab that has not loaded yet', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tab = await openTab(KEY_OLD, false);

    await expect(tab.get(['account1'])).resolves.toEqual([seeded().account1]);
    await expect(tab.getAllEntries()).resolves.toEqual(Object.entries(seeded()));
    await expect(tab.getAll()).resolves.toEqual(Object.values(seeded()));
    await expect(tab.getAllKeys()).resolves.toEqual(Object.keys(seeded()));
  });

  test('reads one cached value without copying the whole record', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tab = await openTab(KEY_OLD);
    const getCachedData = vi.spyOn(tab, 'getCachedData');

    await expect(tab.get(['account1'])).resolves.toEqual([seeded().account1]);

    expect(getCachedData).not.toHaveBeenCalled();
  });

  test('a delete queued after a save to a loaded empty store stays deleted', async() => {
    const tab = await openTab(KEY_OLD);

    const saving = tab.save('account2', {dc4_auth_key: 'created'});
    const deleting = tab.delete('account2');
    await Promise.all([saving, deleting]);

    expect(readRecord(KEY_OLD)).toEqual({});
  });

  test('a delete in one tab stays deleted when another tab saves', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);

    await Promise.all([
      tabA.delete('account2').then(() => tabA.flush()),
      tabB.save('account3', {dc4_auth_key: 'b3'}).then(() => tabB.flush())
    ]);

    expect(readRecord(KEY_OLD)).toEqual({
      account1: {dc2_server_salt: 'a1-old'},
      account3: {dc4_auth_key: 'b3'}
    });
  });

  test('deleting the last entry leaves an ordinary empty record that another tab can extend', async() => {
    seedRecord({account2: {dc4_auth_key: 'a2-old'}}, KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);

    await tabA.delete('account2');
    await tabB.save('account3', {dc4_auth_key: 'b3'});

    expect(readRecord(KEY_OLD)).toEqual({account3: {dc4_auth_key: 'b3'}});
  });

  test('a guest credential and an account slot written by different tabs are both kept', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);

    await Promise.all([
      tabA.save('guestCredentials', {token: 'guest-token'}),
      tabB.save('account3', {dc4_auth_key: 'b3'})
    ]);

    expect(readRecord(KEY_OLD)).toEqual({
      ...seeded(),
      guestCredentials: {token: 'guest-token'},
      account3: {dc4_auth_key: 'b3'}
    });
  });

  test('a later save from a tab with an older cache keeps the other tab\'s earlier write', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);

    await tabB.save('account3', {dc4_auth_key: 'b3'});
    await tabB.flush();
    await tabA.save('account1', {dc2_server_salt: 'a1'});
    await tabA.flush();

    expect(readRecord(KEY_OLD)).toEqual({
      ...seeded(),
      account1: {dc2_server_salt: 'a1'},
      account3: {dc4_auth_key: 'b3'}
    });
  });

  test('a failed __proto__ save stays in the cache and persists on flush', async() => {
    seedRecord({other: 'original'}, KEY_OLD);
    const tab = await openTab(KEY_OLD);
    shared.failNextRecordWrite = true;
    await expect(tab.save('__proto__', 'retry')).rejects.toThrow('injected IndexedDB record write failure');
    expect(await tab.getAllEntries()).toContainEqual(['__proto__', 'retry']);

    await tab.flush();
    const fresh = await openTab(KEY_OLD);
    expect(await fresh.get(['__proto__', 'other'])).toEqual(['retry', 'original']);
  });

  test('a failed write does not advance the cached revision before a retry', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);

    await tabA.delete('account2');
    shared.failNextRecordWrite = true;
    await expect(tabB.save('account3', {dc4_auth_key: 'b3'})).rejects.toThrow('injected IndexedDB record write failure');

    await tabB.flush();
    expect(readRecord(KEY_OLD)).toEqual({
      account1: {dc2_server_salt: 'a1-old'},
      account3: {dc4_auth_key: 'b3'}
    });
  });

  test('flush does not restore an absent entry deleted after its failed save', async() => {
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);

    shared.failNextRecordWrite = true;
    await expect(tabB.save('account2', {dc4_auth_key: 'rejected'})).rejects.toThrow(
      'injected IndexedDB record write failure'
    );

    await tabA.save('account2', {dc4_auth_key: 'created by A'});
    await tabA.delete('account2');
    await tabB.save('guestCredentials', {token: 'guest-token'});
    await tabB.flush();

    expect(readRecord(KEY_OLD)).toEqual({guestCredentials: {token: 'guest-token'}});
  });

  test('flush retries an absent failed set after this tab saves an unrelated entry', async() => {
    seedRecord({account1: {dc2_server_salt: 'a1'}}, KEY_OLD);
    const tab = await openTab(KEY_OLD);

    shared.failNextRecordWrite = true;
    await expect(tab.save('account2', {dc4_auth_key: 'retry me'})).rejects.toThrow(
      'injected IndexedDB record write failure'
    );
    await tab.save('guestCredentials', {token: 'guest-token'});
    await tab.flush();

    expect(readRecord(KEY_OLD)).toEqual({
      account1: {dc2_server_salt: 'a1'},
      account2: {dc4_auth_key: 'retry me'},
      guestCredentials: {token: 'guest-token'}
    });
  });

  test('flush retries a large failed batch with bounded ciphertext comparisons', async() => {
    const largeRecord = {payload: 'x'.repeat(1_048_576)};
    const batch = Object.fromEntries(Array.from({length: 2_000}, (_, index) => [`entry${index}`, index]));
    seedRecord(largeRecord, KEY_OLD);
    const tab = await openTab(KEY_OLD);

    shared.failNextRecordWrite = true;
    await expect(tab.save(Object.keys(batch), Object.values(batch))).rejects.toThrow(
      'injected IndexedDB record write failure'
    );

    shared.ciphertextComparisons.length = 0;
    await tab.flush();

    expect(shared.ciphertextComparisons.length).toBeLessThanOrEqual(2);
    expect(readRecord(KEY_OLD)).toEqual({...largeRecord, ...batch});
  });

  test('flush does not restore an absent failed set after a no-revision deletion', async() => {
    seedRecord({account1: {dc2_server_salt: 'a1'}}, KEY_OLD);
    const tabB = await openTab(KEY_OLD);

    shared.failNextRecordWrite = true;
    await expect(tabB.save('account2', {dc4_auth_key: 'rejected'})).rejects.toThrow(
      'injected IndexedDB record write failure'
    );

    const revision = shared.idb.get('data_revision');
    replaceRecordWithoutRevision({
      account1: {dc2_server_salt: 'a1'},
      account2: {dc4_auth_key: 'created by older tab'},
      account3: {dc4_auth_key: 'saved by older tab'}
    }, KEY_OLD);
    replaceRecordWithoutRevision({
      account1: {dc2_server_salt: 'a1'},
      account3: {dc4_auth_key: 'saved by older tab'}
    }, KEY_OLD);
    expect(shared.idb.get('data_revision')).toBe(revision);
    await tabB.flush();

    expect(readRecord(KEY_OLD)).toEqual({
      account1: {dc2_server_salt: 'a1'},
      account3: {dc4_auth_key: 'saved by older tab'}
    });
  });

  test('a failed second record key leaves ciphertext and revision unchanged', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tab = await openTab(KEY_OLD);
    const record = shared.idb.get('data')?.slice();
    const revision = shared.idb.get('data_revision');
    shared.failAfterFirstRecordKey = true;

    await expect(tab.save('account3', {dc4_auth_key: 'b3'})).rejects.toThrow('injected IndexedDB second record key write failure');

    expect(shared.idb.get('data')).toEqual(record);
    expect(shared.idb.get('data_revision')).toBe(revision);
  });

  test('a failed data delete does not bump the revision or erase remaining entries', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);

    await tabB.delete('account2');
    const revision = shared.idb.get('data_revision');
    shared.failNextDataDelete = true;
    await expect(tabA.clear()).rejects.toThrow('injected IndexedDB data delete failure');

    expect(shared.idb.get('data_revision')).toBe(revision);
    await tabA.save('account3', {dc4_auth_key: 'b3-after-failed-clear'});
    expect(readRecord(KEY_OLD)).toEqual({
      account1: {dc2_server_salt: 'a1-old'},
      account3: {dc4_auth_key: 'b3-after-failed-clear'}
    });
  });

  test('a failed clear discards the queued batch before a later save', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);
    vi.useFakeTimers();

    const cancelledSave = tabB.save('account2', {dc4_auth_key: 'cancelled'});
    await waitForStagedSave();
    expect(await tabB.get(['account2'])).toEqual([{dc4_auth_key: 'cancelled'}]);

    shared.failNextDataDelete = true;
    const clearing = tabB.clear();
    await expect(cancelledSave).rejects.toThrow('injected IndexedDB data delete failure');
    await expect(clearing).rejects.toThrow('injected IndexedDB data delete failure');

    vi.useRealTimers();
    await tabA.delete('account2');
    await tabB.save('account3', {dc4_auth_key: 'b3'});

    const freshTab = await openTab(KEY_OLD);
    await expect(freshTab.get(['account2', 'account3'])).resolves.toEqual([
      undefined,
      {dc4_auth_key: 'b3'}
    ]);
  });

  test('flush after a persisted save does not rewrite the encrypted record', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tab = await openTab(KEY_OLD);

    await tab.save('account3', {dc4_auth_key: 'b3'});
    expect(shared.saveCalls).toBe(1);

    await tab.flush();
    expect(shared.saveCalls).toBe(1);
    expect(readRecord(KEY_OLD)).toEqual({...seeded(), account3: {dc4_auth_key: 'b3'}});
  });

  test('an ordinary flush leaves a re-encrypted record under its new key until the active key switches', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tab = await openTab(KEY_OLD);

    await tab.reEncrypt(KEY_NEW);
    const encryptedUnderNewKey = shared.idb.get('data')?.slice();
    expect(readRecord(KEY_NEW)).toEqual(seeded());

    vi.useFakeTimers();
    const saving = tab.save('account1', {dc2_server_salt: 'a1-before-key-switch'});
    await waitForStagedSave();
    await Promise.all([expect(saving).rejects.toThrow(), expect(tab.flush()).rejects.toThrow()]);
    expect(shared.idb.get('data')).toEqual(encryptedUnderNewKey);

    tab.keyStore.save(KEY_NEW);
    await tab.flush();
    expect(readRecord(KEY_NEW)).toEqual({...seeded(), account1: {dc2_server_salt: 'a1-before-key-switch'}});
  });

  test('an idle flush does not rewrite a re-encrypted record before the active key switches', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tab = await openTab(KEY_OLD);

    await tab.reEncrypt(KEY_NEW);
    const encryptedUnderNewKey = shared.idb.get('data')?.slice();

    await tab.flush();
    expect(shared.idb.get('data')).toEqual(encryptedUnderNewKey);

    tab.keyStore.save(KEY_NEW);
    expect(readRecord(KEY_NEW)).toEqual(seeded());
  });

  test('preserves escaped names and nested JSON values when using the cached plaintext', async() => {
    const initial = {
      'quoted"account': {message: 'original'},
      account2: {nested: [{message: 'comma, brace } quote " slash \\'}]}
    };
    seedRecord(initial, KEY_OLD);
    const tab = await openTab(KEY_OLD);

    await tab.save('quoted"account', {message: 'updated, brace } quote " slash \\'});
    await tab.delete('account2');
    await tab.save('new"account', {nested: {values: ['comma, value', 'brace } and quote "']}});

    expect(readRecord(KEY_OLD)).toEqual({
      'quoted"account': {message: 'updated, brace } quote " slash \\'},
      'new"account': {nested: {values: ['comma, value', 'brace } and quote "']}}
    });
  });

  test('warm saves verify ciphertext without decrypting or parsing when it matches', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tab = await openTab(KEY_OLD);
    shared.decryptCalls = 0;
    shared.recordReadCalls = 0;
    shared.revisionReadCalls = 0;
    const parse = vi.spyOn(JSON, 'parse');

    try {
      await tab.save('account1', {dc2_server_salt: 'a1'});
      expect(shared.recordReadCalls).toBe(1);
      expect(shared.decryptCalls).toBe(0);
      const parsesAfterSave = parse.mock.calls.length;

      await tab.save('account2', {dc4_auth_key: 'a2'});
      await tab.flush();
      expect(shared.recordReadCalls).toBe(2);
      expect(shared.decryptCalls).toBe(0);
      expect(shared.revisionReadCalls).toBe(2);
      expect(parse).toHaveBeenCalledTimes(parsesAfterSave);
    } finally {
      parse.mockRestore();
    }

    expect(readRecord(KEY_OLD)).toEqual({
      ...seeded(),
      account1: {dc2_server_salt: 'a1'},
      account2: {dc4_auth_key: 'a2'}
    });
  });

  test('persists nested in-memory mutations on the next save from the same tab', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tab = await openTab(KEY_OLD);

    await tab.save('account1', {dc2_server_salt: 'a1'});
    const [account1] = await tab.get(['account1']);
    account1.dc2_server_salt = 'unpersisted';
    await tab.save('account3', {dc4_auth_key: 'b3'});

    expect(readRecord(KEY_OLD)).toEqual({
      ...seeded(),
      account1: {dc2_server_salt: 'unpersisted'},
      account3: {dc4_auth_key: 'b3'}
    });
  });

  test('decrypts when another tab replaces the ciphertext', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);
    shared.decryptCalls = 0;
    shared.recordReadCalls = 0;

    await tabA.save('account1', {dc2_server_salt: 'a1'});
    await tabB.save('account3', {dc4_auth_key: 'b3'});
    await tabA.save('account2', {dc4_auth_key: 'a2'});

    expect(shared.decryptCalls).toBe(2);
    expect(shared.recordReadCalls).toBe(3);
    expect(readRecord(KEY_OLD)).toEqual({
      ...seeded(),
      account1: {dc2_server_salt: 'a1'},
      account2: {dc4_auth_key: 'a2'},
      account3: {dc4_auth_key: 'b3'}
    });
  });

  test('does not reuse cached plaintext after the active key changes', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tab = await openTab(KEY_OLD);
    shared.decryptCalls = 0;

    await tab.save('account1', {dc2_server_salt: 'a1'});
    tab.keyStore.save(KEY_NEW);
    await expect(tab.save('account3', {dc4_auth_key: 'b3'})).rejects.toThrow();

    expect(shared.decryptCalls).toBe(1);
    expect(readRecord(KEY_OLD)).toEqual({...seeded(), account1: {dc2_server_salt: 'a1'}});
  });

  test('a write detects a ciphertext changed under a new key without a revision bump', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tab = await openTab(KEY_OLD);
    const revision = shared.idb.get('data_revision');
    replaceRecordWithoutRevision(seeded(), KEY_NEW);

    await expect(tab.save('account1', {dc2_server_salt: 'a1'})).rejects.toThrow();

    expect(shared.idb.get('data_revision')).toBe(revision);
    expect(readRecord(KEY_NEW)).toEqual(seeded());
  });

  test('a write aborts when an old tab changes the ciphertext during encryption', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tab = await openTab(KEY_OLD);
    const revision = shared.idb.get('data_revision');
    let startEncryption!: () => void;
    const encryptionStarted = new Promise<void>((resolve) => startEncryption = resolve);
    let releaseEncryption!: () => void;
    const encryptionWait = new Promise<void>((resolve) => releaseEncryption = resolve);
    shared.encryptGate = {started: startEncryption, wait: encryptionWait};

    const save = tab.save('account1', {dc2_server_salt: 'a1-under-old-key'});
    await encryptionStarted;
    replaceRecordWithoutRevision(seeded(), KEY_NEW);
    releaseEncryption();

    await expect(save).rejects.toThrow('changed while writing');
    expect(shared.idb.get('data_revision')).toBe(revision);
    expect(readRecord(KEY_NEW)).toEqual(seeded());
  });

  test('re-encrypting after a key change retries with a fresh ciphertext after the active key fails', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tab = await openTab(KEY_OLD);
    tab.keyStore.save(KEY_NEW);

    await expect(tab.reEncrypt(KEY_NEW)).resolves.toBeUndefined();
    expect(readRecord(KEY_NEW)).toEqual(seeded());
  });

  test('re-encryption reads a record recreated after this tab observed a clear', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);

    await tabA.clear();
    await tabB.get([], false);
    await tabA.save('account3', {dc4_auth_key: 'new-after-clear'});
    await tabB.reEncrypt(KEY_NEW);

    expect(readRecord(KEY_NEW)).toEqual({account3: {dc4_auth_key: 'new-after-clear'}});
  });

  test('re-encryption rejects when another tab cleared the record', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);

    await tabA.clear();
    await expect(tabB.reEncrypt(KEY_NEW)).rejects.toThrow(
      'Encrypted store localStorage__encrypted was cleared by another tab'
    );

    expect(shared.idb.has('data')).toBe(false);
  });

  test('a tab still holding the old key after a passcode change writes nothing and leaves the record readable with the new key', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);

    await tabA.reEncrypt(KEY_NEW);
    await expect(tabB.save('account3', {dc4_auth_key: 'b3-stale'})).rejects.toThrow('could not be decrypted');
    await expect(tabB.flush()).rejects.toThrow('could not be decrypted');

    expect(readRecord(KEY_NEW)).toEqual(seeded());
  });

  test('a tab that loaded the record before a passcode change saves after the change', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);

    await tabA.reEncrypt(KEY_NEW);
    // * the new key reaches tab B the way the worker hands it over
    tabB.keyStore.save(KEY_NEW);
    await tabB.save('account3', {dc4_auth_key: 'b3'});
    await tabB.flush();

    expect(readRecord(KEY_NEW)).toEqual({...seeded(), account3: {dc4_auth_key: 'b3'}});
  });

  test('a save fails closed when the active key cannot read a record still under the previous key', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);

    await tabA.save('account1', {dc2_server_salt: 'a1'});
    tabB.keyStore.save(KEY_NEW);
    await expect(tabB.save('account3', {dc4_auth_key: 'b3'})).rejects.toThrow('could not be decrypted');

    expect(readRecord(KEY_OLD)).toEqual({...seeded(), account1: {dc2_server_salt: 'a1'}});
  });

  test('a record another tab cleared is not brought back from this tab\'s cache, and the save says so', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);

    await tabA.clear();
    await expect(tabB.save('account3', {note: 'written-after-logout'})).rejects.toThrow(
      'Encrypted store localStorage__encrypted was cleared by another tab'
    );
    await tabB.flush();

    expect(shared.idb.get('data')).toBeUndefined();
  });

  test('a pending save from before another tab clears cannot restore old credentials', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);
    tabB.keyStore.resetDeferred();

    const staleSave = tabB.save('account2', {dc4_auth_key: 'stale'});
    await vi.waitFor(async() => expect(await tabB.get(['account2'])).toEqual([{dc4_auth_key: 'stale'}]));
    await tabA.clear();
    await tabA.save('account1', {dc2_server_salt: 'new-after-clear'});
    tabB.keyStore.save(KEY_OLD);

    await expect(staleSave).rejects.toThrow(/clear/);
    await tabB.flush();

    expect(readRecord(KEY_OLD)).toEqual({account1: {dc2_server_salt: 'new-after-clear'}});
  });

  test.each([
    {cache: 'empty', load: true, storeAccount: true},
    {cache: 'unloaded', load: false, storeAccount: true},
    {cache: 'empty throughout', load: true, storeAccount: false}
  ])('a clear invalidates a save waiting for its key with the cache $cache', async({load, storeAccount}) => {
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD, load);
    let signalKeyRead: () => void;
    const keyRead = new Promise<void>((resolve) => signalKeyRead = resolve);
    let releaseKeyRead: () => void;
    const keyGate = new Promise<void>((resolve) => releaseKeyRead = resolve);
    vi.spyOn(tabB.keyStore, 'get').mockImplementationOnce(async() => {
      signalKeyRead();
      await keyGate;
      return KEY_OLD;
    });

    const staleSave = tabB.save('account3', {dc4_auth_key: 'stale'});
    await keyRead;
    if(storeAccount) await tabA.save('account3', {dc4_auth_key: 'active'});
    await tabA.clear();
    releaseKeyRead();

    await expect(staleSave).rejects.toThrow(/cleared/);
    await tabB.flush();
    expect(shared.idb.has('data')).toBe(false);

    await tabB.save('account3', {dc4_auth_key: 'fresh'});
    expect(readRecord(KEY_OLD)).toEqual({account3: {dc4_auth_key: 'fresh'}});
  });

  test('an empty-cache tab rejects a pre-clear save waiting behind the clear lock', async() => {
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);
    const prefix = getServerStoragePrefix();
    const storeLockName = `${prefix}encrypted-store:${db.name}:${ENCRYPTED_STORE}`;
    let signalLockAcquired!: () => void;
    const lockAcquired = new Promise<void>((resolve) => signalLockAcquired = resolve);
    let releaseLock!: () => void;
    const lockGate = new Promise<void>((resolve) => releaseLock = resolve);
    const blockingLock = navigator.locks.request(storeLockName, async() => {
      signalLockAcquired();
      await lockGate;
    });
    await lockAcquired;

    let queuedLockRequests = 0;
    let signalQueuedRequests!: () => void;
    const requestsQueued = new Promise<void>((resolve) => signalQueuedRequests = resolve);
    shared.onLockRequest = (name) => {
      if(name === storeLockName && ++queuedLockRequests === 2) signalQueuedRequests();
    };

    const clearing = tabA.clear();
    const staleSave = tabB.save('account3', {dc4_auth_key: 'stale'});
    await requestsQueued;
    shared.onLockRequest = null;
    releaseLock();

    await blockingLock;
    await clearing;
    await expect(staleSave).rejects.toThrow(/cleared/);
    expect(shared.idb.has('data')).toBe(false);
  });

  test('a save queued before clear cannot recreate an empty encrypted record afterward', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tab = await openTab(KEY_OLD);

    const saving = tab.save('account1', {dc2_server_salt: 'a1-stale'});
    const clearing = tab.clear();
    await expect(saving).rejects.toThrow();
    await clearing;
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(shared.idb.get('data')).toBeUndefined();
    expect(shared.saveCalls).toBe(0);
  });

  test('a failed entry write is not retried with a later unrelated save', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);

    shared.failNextRecordWrite = true;
    await expect(tabB.save('account2', {dc4_auth_key: 'rejected'})).rejects.toThrow(
      'injected IndexedDB record write failure'
    );

    await tabA.delete('account2');
    await tabB.flush();
    expect(shared.logs.some(({level, args}) => level === 'warn' &&
      String(args[0]).includes('discarding failed entries for encrypted store localStorage__encrypted during flush') &&
      String(args[0]).includes('account2'))).toBe(true);
    await tabB.save('account3', {dc4_auth_key: 'b3'});

    expect(readRecord(KEY_OLD)).toEqual({
      account1: {dc2_server_salt: 'a1-old'},
      account3: {dc4_auth_key: 'b3'}
    });
  });

  test('a normal save warns when a remote clear drops a previously failed entry', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);
    shared.failNextRecordWrite = true;

    await expect(tabB.save('account2', {dc4_auth_key: 'failed'})).rejects.toThrow(
      'injected IndexedDB record write failure'
    );
    await tabA.clear();
    await expect(tabB.save('account3', {dc4_auth_key: 'new write'})).rejects.toThrow(
      'Encrypted store localStorage__encrypted was cleared by another tab'
    );

    expect(shared.logs.some(({level, args}) => level === 'warn' &&
      String(args[0]).includes('discarding failed entries for encrypted store localStorage__encrypted during write') &&
      String(args[0]).includes('account2'))).toBe(true);
    expect(shared.idb.has('data')).toBe(false);
  });

  test('flush retries a failed save that had no record snapshot', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tab = await openTab(KEY_OLD);
    const failedValue = {dc4_auth_key: 'rejected'};
    const locks = (navigator as any).locks;
    delete (navigator as any).locks;

    await expect(tab.save('account3', failedValue)).rejects.toThrow('Web Locks are required');
    expect(await tab.get(['account3'])).toEqual([failedValue]);
    Object.defineProperty(navigator, 'locks', {value: locks, configurable: true});

    await tab.flush();

    expect(shared.logs.some(({level, args}) => level === 'warn' &&
      String(args[0]).includes('discarding failed entries') && String(args[0]).includes('account3'))).toBe(false);
    expect(await tab.get(['account3'])).toEqual([failedValue]);
    expect(readRecord(KEY_OLD)).toEqual({...seeded(), account3: failedValue});
  });

  test('flush rejects a fresh save when it drops that save after a remote clear', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);
    vi.useFakeTimers();
    const saving = tabB.save('account3', {dc4_auth_key: 'stale'});
    await waitForStagedSave();
    await tabA.clear();

    await expect(tabB.flush()).rejects.toThrow(
      'Encrypted store localStorage__encrypted was cleared by another tab; dropped entries: account3'
    );
    await expect(saving).rejects.toThrow(
      'Encrypted store localStorage__encrypted was cleared by another tab; dropped entries: account3'
    );
    expect(shared.idb.has('data')).toBe(false);
  });

  test('flush retries a failed entry after another tab changes a different entry', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);
    shared.failNextRecordWrite = true;

    await expect(tabB.save('account2', {dc4_auth_key: 'a2-new'})).rejects.toThrow(
      'injected IndexedDB record write failure'
    );
    await tabA.save('account3', {dc4_auth_key: 'b3-new'});

    await tabB.flush();

    expect(readRecord(KEY_OLD)).toEqual({
      ...seeded(),
      account2: {dc4_auth_key: 'a2-new'},
      account3: {dc4_auth_key: 'b3-new'}
    });
  });

  test('a fresh read drops a failed write after another tab deletes that entry', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);

    shared.failNextRecordWrite = true;
    await expect(tabB.save('account2', {dc4_auth_key: 'rejected'})).rejects.toThrow(
      'injected IndexedDB record write failure'
    );
    await tabA.delete('account2');
    await tabB.get(['account2'], false);

    expect(shared.logs.some(({level, args}) => level === 'warn' &&
      String(args[0]).includes('failed entries') && String(args[0]).includes('localStorage__encrypted') &&
      String(args[0]).includes('account2'))).toBe(true);

    expect(readRecord(KEY_OLD)).toEqual({
      account1: {dc2_server_salt: 'a1-old'},
      account3: {dc4_auth_key: 'b3-old'}
    });
  });

  test('a fresh read does not overlay a failed entry after saving another entry', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);

    shared.failNextRecordWrite = true;
    await expect(tabB.save('account2', {dc4_auth_key: 'rejected'})).rejects.toThrow(
      'injected IndexedDB record write failure'
    );
    await tabA.delete('account2');

    vi.useFakeTimers();
    const pendingSave = tabB.save('account3', {dc4_auth_key: 'saved'});
    await waitForStagedSave();

    await expect(tabB.get(['account2'], false)).resolves.toEqual([undefined]);
    await expect(pendingSave).resolves.toBeUndefined();
    expect(readRecord(KEY_OLD)).toEqual({
      account1: {dc2_server_salt: 'a1-old'},
      account3: {dc4_auth_key: 'saved'}
    });
  });

  test('flush does not retry a failed first save after another tab saves and clears the record', async() => {
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);

    shared.failNextRecordWrite = true;
    await expect(tabB.save('account2', {dc4_auth_key: 'rejected'})).rejects.toThrow(
      'injected IndexedDB record write failure'
    );
    await tabA.save('account1', {dc2_server_salt: 'written'});
    await tabA.clear();

    await expect(tabB.flush()).resolves.toBeUndefined();

    expect(shared.idb.has('data')).toBe(false);
    await expect(tabB.get(['account2'])).resolves.toEqual([undefined]);
  });

  test('flush does not retry a failed entry after another tab clears and recreates the record', async() => {
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);

    shared.failNextRecordWrite = true;
    await expect(tabB.save('account2', {dc4_auth_key: 'rejected'})).rejects.toThrow(
      'injected IndexedDB record write failure'
    );
    await tabA.save('account1', {dc2_server_salt: 'before clear'});
    await tabA.clear();
    await tabA.save('account1', {dc2_server_salt: 'after clear'});

    await expect(tabB.flush()).resolves.toBeUndefined();

    expect(readRecord(KEY_OLD)).toEqual({account1: {dc2_server_salt: 'after clear'}});
    expect(shared.logs.some(({level, args}) => level === 'warn' &&
      String(args[0]).includes('discarding failed entries for encrypted store localStorage__encrypted during flush') &&
      String(args[0]).includes('older clear epoch') && String(args[0]).includes('account2'))).toBe(true);
    await expect(tabB.get(['account2'])).resolves.toEqual([undefined]);
  });

  test('a tab can merge a fresh record after dropping a save to a cleared record', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);

    await tabA.clear();
    await expect(tabB.save('account3', {dc4_auth_key: 'b3-stale'})).rejects.toThrow();
    await tabA.save('account1', {dc2_server_salt: 'a1-new'});
    await tabB.save('account3', {dc4_auth_key: 'b3-new'});

    expect(readRecord(KEY_OLD)).toEqual({
      account1: {dc2_server_salt: 'a1-new'},
      account3: {dc4_auth_key: 'b3-new'}
    });
  });

  test('a fresh unloaded tab can merge into a record cleared in an earlier session', async() => {
    const tabA = await openTab(KEY_OLD);
    await tabA.clear();

    const freshTab = await openTab(KEY_OLD, false);
    await expect(freshTab.mergeDecrypted({leftover: 'plaintext'})).resolves.toBeDefined();

    expect(readRecord(KEY_OLD)).toEqual({leftover: 'plaintext'});
  });

  test('an empty tab accepts its first save after another tab clears a record', async() => {
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);

    await tabA.save('account1', {dc2_server_salt: 'a1'});
    await tabA.clear();
    await tabB.save('account3', {dc4_auth_key: 'b3-new'});

    expect(readRecord(KEY_OLD)).toEqual({account3: {dc4_auth_key: 'b3-new'}});
  });

  test('an empty tab accepts its first save after another tab clears an empty record', async() => {
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);

    await tabA.clear();
    await tabB.save('account3', {dc4_auth_key: 'b3-new'});

    expect(readRecord(KEY_OLD)).toEqual({account3: {dc4_auth_key: 'b3-new'}});
  });

  test('an empty tab cannot recreate the encrypted record after passcode removal', async() => {
    const staleTab = await openTab(KEY_OLD);
    const removalTab = await openTab(KEY_OLD);

    await removalTab.clear();
    shared.passcodeEnabled = false;

    await expect(staleTab.save('account1', {dc2_server_salt: 'stale'})).rejects.toThrow(
      'Encrypted store localStorage__encrypted was cleared by another tab'
    );

    expect(shared.idb.has('data')).toBe(false);
    expect(shared.saveCalls).toBe(0);
  });

  test.each(['local', 'remote'])('a second %s clear invalidates a save waiting for the migration lock', async(origin) => {
    const tab = await openTab(KEY_OLD);
    const otherTab = await openTab(KEY_OLD);
    await otherTab.clear();

    const migrationLock = 'passcode-storage-migration';
    let saving!: Promise<void>;
    await navigator.locks.request(migrationLock, async() => {
      const waiting = new Promise<void>((resolve) => {
        shared.onLockRequest = (name) => {
          if(name === migrationLock) resolve();
        };
      });
      saving = tab.save('account1', {dc2_server_salt: 'stale'});
      await waiting;
      if(origin === 'local') {
        await tab.clear();
      } else {
        await otherTab.clear();
        await tab.get(['account1'], false);
      }
    });

    await expect(saving).rejects.toThrow(/cleared/);
    await tab.flush();
    expect(shared.idb.has('data')).toBe(false);
    expect(shared.saveCalls).toBe(0);
  });

  test('losing the key before the first write releases the migration lock without waiting for unlock', async() => {
    const tab = await openTab(KEY_OLD);
    vi.useFakeTimers();
    const saving = tab.save('account1', {dc2_server_salt: 'stale'});
    await waitForStagedSave();

    tab.keyStore.resetDeferred();
    const migrated = vi.fn();
    const migration = navigator.locks.request('passcode-storage-migration', migrated);
    const outcomes = Promise.allSettled([saving, tab.flush()]);
    try {
      await vi.waitFor(() => expect(migrated).toHaveBeenCalled());
    } finally {
      tab.keyStore.save(KEY_OLD);
    }

    await migration;
    for(const outcome of await outcomes) {
      expect(outcome).toMatchObject({
        status: 'rejected',
        reason: {message: expect.stringMatching(/localStorage__encrypted.*unlock the passcode, then save again/i)}
      });
    }
    const dropped = shared.logs.find(({level, args}) => level === 'error' && String(args[0]).includes('account1'));
    expect(dropped).toBeDefined();
    expect(JSON.stringify(dropped)).not.toContain('stale');
    await tab.flush();
    expect(shared.idb.has('data')).toBe(false);
  });

  test('a remote clear rejects saves waiting on the throttle before accepting a new save', async() => {
    const clearingTab = await openTab(KEY_OLD);
    const tab = await openTab(KEY_OLD);
    vi.useFakeTimers();

    const beforeClear = tab.save('account1', {dc2_server_salt: 'before-clear'});
    const beforeClearOutcome = beforeClear.then(
      () => ({settled: 'resolved' as const}),
      (error: unknown) => ({settled: 'rejected' as const, error})
    );
    await waitForStagedSave();

    await clearingTab.clear();
    const afterClear = tab.save('account2', {dc4_auth_key: 'after-clear'});
    await waitForStagedSave();
    expect(await tab.get(['account2'])).toEqual([{dc4_auth_key: 'after-clear'}]);

    const flushing = tab.flush();
    const beforeClearResult = await beforeClearOutcome;
    expect(beforeClearResult.settled).toBe('rejected');
    if(beforeClearResult.settled === 'rejected') expect(String(beforeClearResult.error)).toMatch(/cleared/);
    await flushing;
    await expect(afterClear).resolves.toBeUndefined();
    expect(readRecord(KEY_OLD)).toEqual({account2: {dc4_auth_key: 'after-clear'}});
  });

  test('re-encryption rejects when the store is cleared locally while waiting for the key', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tab = await openTab(KEY_OLD);
    let signalKeyRead!: () => void;
    const keyRead = new Promise<void>((resolve) => signalKeyRead = resolve);
    let releaseKeyRead!: (key: CryptoKey) => void;
    const keyGate = new Promise<CryptoKey>((resolve) => releaseKeyRead = resolve);
    vi.spyOn(tab.keyStore, 'get').mockImplementation(async() => {
      signalKeyRead();
      return keyGate;
    });

    const reEncrypting = tab.reEncrypt();
    await keyRead;
    await tab.clear();
    releaseKeyRead(KEY_NEW);

    await expect(reEncrypting).rejects.toThrow('Encrypted store localStorage__encrypted was cleared');
    expect(shared.idb.has('data')).toBe(false);
  });

  test('cached record results do not expose the cached ciphertext buffer', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tab = await openTab(KEY_OLD);
    const snapshot = await tab.readRecordSnapshot();

    expect(tab.getCachedRecord(snapshot)).not.toHaveProperty('ciphertext');
  });

  test('refreshing an empty tab after another tab clears does not block a later save', async() => {
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);

    await tabA.save('account1', {dc2_server_salt: 'a1'});
    await tabA.clear();
    await tabB.get(['account1'], false);
    await tabB.save('account3', {dc4_auth_key: 'b3'});

    expect(readRecord(KEY_OLD)).toEqual({account3: {dc4_auth_key: 'b3'}});
  });

  test('a refresh finishing after clear does not block a fresh save', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tab = await openTab(KEY_OLD);
    let startDecrypt!: () => void;
    let releaseDecrypt!: () => void;
    const decryptStarted = new Promise<void>((resolve) => startDecrypt = resolve);
    const decryptBlocked = new Promise<void>((resolve) => releaseDecrypt = resolve);
    shared.decryptGate = {started: startDecrypt, wait: decryptBlocked};

    const refreshing = tab.get(['account1'], false);
    await decryptStarted;
    await tab.clear();
    releaseDecrypt();
    await expect(refreshing).resolves.toEqual([undefined]);

    await tab.save('account3', {dc4_auth_key: 'b3-after-clear'});

    expect(readRecord(KEY_OLD)).toEqual({account3: {dc4_auth_key: 'b3-after-clear'}});
  });

  test('clear completes while a real encrypted load is waiting for the key', async() => {
    seedRecord(seeded(), KEY_OLD);
    vi.resetModules();
    const {default: EncryptionKeyStore} = await import('@lib/passcode/keyStore');
    EncryptionKeyStore.resetDeferred();
    const {default: EncryptedStorageLayer} = await import('@lib/encryptedStorageLayer');
    const tab = EncryptedStorageLayer.getInstance(db, ENCRYPTED_STORE) as any;
    const loading = tab.loadEncrypted();

    await vi.waitFor(() => expect(shared.recordReadCalls).toBeGreaterThan(0));
    const queuedSave = tab.save('account1', {dc2_server_salt: 'stale'}).catch((error: unknown) => error);
    await Promise.resolve();
    const clearing = tab.clear();
    try {
      const clearedWithoutKey = await Promise.race([
        clearing.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 250))
      ]);
      expect(clearedWithoutKey).toBe(true);
      expect(EncryptionKeyStore.getUndeferred()).toBeNull();
      expect(shared.idb.get('data')).toBeUndefined();
    } finally {
      EncryptionKeyStore.save(KEY_OLD);
      await Promise.allSettled([loading, clearing, queuedSave]);
    }

    await expect(loading).resolves.toBeUndefined();
    expect(await queuedSave).toBeInstanceOf(Error);
    expect(await tab.getAllEntries()).toEqual([]);
  });

  test('clear advances the shared revision so another tab cannot reuse its stale cache', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);

    await tabA.save('account1', {dc2_server_salt: 'a1-revision-1'});
    await tabB.save('account3', {dc4_auth_key: 'b3-revision-2'});
    expect(shared.idb.get('data_revision')).toBe(2);

    await tabA.clear();
    await expect(tabB.save('account2', {dc4_auth_key: 'a2-after-clear'})).rejects.toThrow(
      'Encrypted store localStorage__encrypted was cleared by another tab'
    );

    expect(shared.idb.get('data')).toBeUndefined();
  });

  test('a failed clear revision transaction preserves the record and allows a later save', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);
    const originalRecord = shared.idb.get('data')?.slice();
    const originalRevision = shared.idb.get('data_revision');
    shared.failNextRevisionWrite = true;

    await expect(tabA.clear()).rejects.toThrow('injected IndexedDB record revision write failure');
    expect(shared.idb.get('data')).toEqual(originalRecord);
    expect(shared.idb.get('data_revision')).toBe(originalRevision);
    await tabB.save('account3', {dc4_auth_key: 'kept'});
    expect(readRecord(KEY_OLD)).toEqual({...seeded(), account3: {dc4_auth_key: 'kept'}});
  });

  test('an explicit clear resets the stale-record guard for a later login', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);

    await tabA.clear();
    await expect(tabB.save('account3', {dc4_auth_key: 'b3-stale'})).rejects.toThrow();

    await tabB.clear();
    await tabB.save('account1', {dc2_server_salt: 'a1-new'});

    expect(readRecord(KEY_OLD)).toEqual({account1: {dc2_server_salt: 'a1-new'}});
  });

  test('a tab drops queued pre-clear saves but accepts a save issued after the drop', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);

    let signalKeyRead!: () => void;
    const keyRead = new Promise<void>((resolve) => signalKeyRead = resolve);
    let releaseKeyRead!: () => void;
    const keyGate = new Promise<void>((resolve) => releaseKeyRead = resolve);
    let held = false;
    vi.spyOn(tabB.keyStore, 'get').mockImplementation(async() => {
      if(!held) {
        held = true;
        signalKeyRead();
        await keyGate;
      }
      return KEY_OLD;
    });

    const staleSave = tabB.save('account3', {dc4_auth_key: 'b3-stale'});
    await keyRead;
    const queuedSave = tabB.save('account1', {dc2_server_salt: 'a1-queued-before-drop'});

    await tabA.clear();
    releaseKeyRead();
    await expect(staleSave).rejects.toThrow('Encrypted store localStorage__encrypted was cleared by another tab');
    await expect(queuedSave).rejects.toThrow('Encrypted store localStorage__encrypted was cleared by another tab');

    expect(shared.idb.get('data')).toBeUndefined();
    await tabB.save('account1', {dc2_server_salt: 'a1-new'});

    expect(readRecord(KEY_OLD)).toEqual({account1: {dc2_server_salt: 'a1-new'}});
  });

  test('a save pending when its tab clears the record rejects instead of resolving as persisted', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tab = await openTab(KEY_OLD);

    const saving = tab.save('account3', {dc4_auth_key: 'b3'});
    const clearing = tab.clear();

    await expect(saving).rejects.toThrow();
    await clearing;
    expect(shared.idb.get('data')).toBeUndefined();
  });

  test('a save made while its caller holds an account slot lock finishes while another tab saves', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);
    const {AccountController} = await import('@lib/accounts/accountController');

    const prefix = getServerStoragePrefix();
    const storeLockName = `${prefix}encrypted-store:${db.name}:${ENCRYPTED_STORE}`;
    let storeLockReached: () => void;
    const reached = new Promise<void>((resolve) => storeLockReached = resolve);
    let releaseStoreLock: () => void;
    const released = new Promise<void>((resolve) => releaseStoreLock = resolve);
    let storeLockRequests = 0;
    let secondStoreLockRequest: () => void;
    const secondRequestReached = new Promise<void>((resolve) => secondStoreLockRequest = resolve);
    Object.defineProperty(navigator, 'locks', {
      value: {
        request: (name: string, callback: () => Promise<unknown>) => {
          if(name === storeLockName && ++storeLockRequests === 2) secondStoreLockRequest();
          return requestLock(name, async() => {
            if(name === storeLockName && storeLockRequests === 1) {
              storeLockReached();
              await released;
            }
            return callback();
          });
        }
      },
      configurable: true
    });

    const savingB = AccountController.withAccountWriteLock(3, () => tabB.save('account3', {dc4_auth_key: 'b3'}));
    await reached;
    let tabASaved = false;
    const savingA = AccountController.withAccountWriteLock(1, async() => {
      await tabA.save('account1', {dc2_server_salt: 'a1'});
      tabASaved = true;
    });
    await secondRequestReached;
    await shared.tick();
    expect(tabASaved).toBe(false);

    releaseStoreLock();
    await Promise.all([savingA, savingB]);
    expect(tabASaved).toBe(true);

    expect(readRecord(KEY_OLD)).toEqual({
      ...seeded(),
      account1: {dc2_server_salt: 'a1'},
      account3: {dc4_auth_key: 'b3'}
    });
  });

  test('a save inside the account write lock waits for its encryption key and persists before releasing the lock', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tab = await openTab(KEY_OLD);
    const {AccountController} = await import('@lib/accounts/accountController');
    tab.keyStore.resetDeferred();

    let signalKeyRead!: () => void;
    const keyRead = new Promise<void>((resolve) => signalKeyRead = resolve);
    const originalGet = tab.keyStore.get.bind(tab.keyStore);
    vi.spyOn(tab.keyStore, 'get').mockImplementation(async() => {
      signalKeyRead();
      return originalGet();
    });

    let lockCallbackFinished = false;
    const saving = AccountController.withAccountWriteLock(1, async() => {
      await tab.save('account1', {dc2_server_salt: 'a1'});
      lockCallbackFinished = true;
    });
    await keyRead;

    expect(lockCallbackFinished).toBe(false);
    tab.keyStore.save(KEY_OLD);
    await saving;

    expect(lockCallbackFinished).toBe(true);
    expect(readRecord(KEY_OLD)).toEqual({...seeded(), account1: {dc2_server_salt: 'a1'}});
  });

  test('a locked refresh waits for its key outside the shared lock', async() => {
    seedRecord(seeded(), KEY_OLD);
    const unlockedTab = await openTab(KEY_OLD);
    const lockedTab = await openTab(KEY_OLD);
    lockedTab.keyStore.resetDeferred();
    const refreshing = lockedTab.get(['account1'], false);

    let saveFinished = false;
    const saving = unlockedTab.save('account3', {dc4_auth_key: 'b3'}).then(() => {
      saveFinished = true;
    });
    const finishedBeforeUnlock = await Promise.race([
      saving.then(() => true, () => false),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 100))
    ]);

    lockedTab.keyStore.save(KEY_OLD);
    await Promise.all([refreshing, saving]);

    expect(finishedBeforeUnlock).toBe(true);
    expect(saveFinished).toBe(true);
    expect(readRecord(KEY_OLD)).toEqual({...seeded(), account3: {dc4_auth_key: 'b3'}});
  });

  test('a merge keeps a write another tab makes while it is being encrypted', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);

    const storeLockName = `${getServerStoragePrefix()}encrypted-store:${db.name}:${ENCRYPTED_STORE}`;
    const locks = navigator.locks as any;
    const originalRequest = locks.request;
    let storeLockRequests = 0;
    let signalWaitingSave!: () => void;
    const waitingSave = new Promise<void>((resolve) => signalWaitingSave = resolve);
    Object.defineProperty(navigator, 'locks', {value: {
      request: (name: string, callback: () => Promise<unknown>) => {
        if(name === storeLockName && ++storeLockRequests === 2) signalWaitingSave();
        return originalRequest(name, callback);
      }
    }, configurable: true});

    // * holds tab A inside the merge encryption, while the other tab reaches the same store lock
    const originalEncrypt = tabA.constructor.encrypt.bind(tabA.constructor);
    let encryptionReached: () => void;
    const reached = new Promise<void>((resolve) => encryptionReached = resolve);
    let releaseEncryption: () => void;
    const released = new Promise<void>((resolve) => releaseEncryption = resolve);
    let held = false;
    vi.spyOn(tabA.constructor, 'encrypt').mockImplementation(async(data: any, key?: any) => {
      if(!held) {
        held = true;
        encryptionReached();
        await released;
      }
      return originalEncrypt(data, key);
    });

    const merging = tabA.mergeDecrypted({migrationEntry: {value: 'merged'}});
    await reached;
    const saving = tabB.save('account3', {dc4_auth_key: 'b3'}).then(() => tabB.flush());
    await waitingSave;
    releaseEncryption();
    await Promise.all([merging, saving]);

    expect(readRecord(KEY_OLD)).toEqual({
      ...seeded(),
      migrationEntry: {value: 'merged'},
      account3: {dc4_auth_key: 'b3'}
    });
  });

  test('a save whose stored record cannot be read rejects, and the record is left as it was', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tab = await openTab(KEY_OLD);
    // * stored under a key this tab no longer holds
    replaceRecord(seeded(), KEY_NEW);

    await expect(tab.save('account1', {dc2_server_salt: 'a1'})).rejects.toThrow();
    expect(readRecord(KEY_NEW)).toEqual(seeded());
  });

  test('a save after a rejected one persists once the record can be read again', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tab = await openTab(KEY_OLD);
    replaceRecord(seeded(), KEY_NEW);
    await expect(tab.save('account1', {dc2_server_salt: 'a1'})).rejects.toThrow();

    replaceRecord(seeded(), KEY_OLD);
    await tab.save('account3', {dc4_auth_key: 'b3'});

    expect(readRecord(KEY_OLD)).toMatchObject({account3: {dc4_auth_key: 'b3'}});
  });

  test('a delete rejects when the stored record cannot be read', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tab = await openTab(KEY_OLD);
    replaceRecord(seeded(), KEY_NEW);

    await expect(tab.delete('account3')).rejects.toThrow();
    expect(readRecord(KEY_NEW)).toEqual(seeded());
  });

  test('writes fail closed when navigator locks are unavailable', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tab = await openTab(KEY_OLD);
    delete (navigator as any).locks;

    await expect(tab.save('account1', {dc2_server_salt: 'a1'})).rejects.toThrow(
      'This browser does not support Web Locks. Update your browser; encrypted saves remain disabled until Web Locks are available.'
    );

    expect(shared.saveCalls).toBe(0);
    expect(readRecord(KEY_OLD)).toEqual(seeded());
  });

  test('clear without navigator locks preserves the local and persisted record', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tab = await openTab(KEY_OLD);
    delete (navigator as any).locks;

    await expect(tab.clear()).rejects.toThrow(
      'This browser does not support Web Locks. Update your browser; encrypted saves remain disabled until Web Locks are available.'
    );

    expect(await tab.get(['account1'])).toEqual([{dc2_server_salt: 'a1-old'}]);
    expect(readRecord(KEY_OLD)).toEqual(seeded());
  });

  test('each failed key candidate is logged with its store and key role', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tab = await openTab(KEY_OLD);
    tab.keyStore.save(KEY_NEW);
    replaceRecord(seeded(), {id: 0x79} as any);

    let rejection: unknown;
    try {
      await tab.reEncrypt(KEY_NEW);
    } catch(error) {
      rejection = error;
    }
    expect(rejection).toBeInstanceOf(Error);
    expect((rejection as Error).message).toContain('Encrypted store localStorage__encrypted could not be decrypted');
    expect((rejection as Error & {cause?: unknown}).cause).toBeInstanceOf(Error);

    const warnings = shared.logs.filter(({level, args}) => level === 'warn' &&
      String(args[0]).includes('could not decrypt encrypted store'));
    const failures = shared.logs.filter(({level, args}) => level === 'error' &&
      String(args[0]).includes('could not decrypt encrypted store'));
    expect(warnings).toHaveLength(1);
    expect(String(warnings[0].args[0])).toContain('active key');
    expect(failures).toHaveLength(1);
    expect(String(failures[0].args[0])).toContain('previous record key');
    expect(failures.every(({args}) => String(args[0]).includes('localStorage__encrypted'))).toBe(true);
  });

  test('logs an active-key miss as a warning when the previous key decrypts', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tab = await openTab(KEY_OLD);
    tab.keyStore.save(KEY_NEW);

    await expect(tab.reEncrypt(KEY_NEW)).resolves.toBeUndefined();

    expect(shared.logs.some(({level, args}) => level === 'warn' &&
      String(args[0]).includes('localStorage__encrypted') && String(args[0]).includes('active key'))).toBe(true);
    expect(shared.logs.some(({level, args}) => level === 'error' &&
      String(args[0]).includes('could not decrypt encrypted store'))).toBe(false);
  });

  test('warns when a flush drops failed entries superseded by another tab clearing the record', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);
    shared.failNextRecordWrite = true;
    await expect(tabB.save('account3', {dc4_auth_key: 'unpersisted'})).rejects.toThrow(
      'injected IndexedDB record write failure'
    );

    await tabA.clear();
    await expect(tabB.flush()).resolves.toBeUndefined();

    expect(shared.logs.some(({level, args}) => level === 'warn' &&
      String(args[0]).includes('encrypted store localStorage__encrypted was cleared by another tab'))).toBe(false);
    expect(shared.logs.some(({level, args}) => level === 'warn' &&
      String(args[0]).includes('discarding failed entries for encrypted store localStorage__encrypted during flush') &&
      String(args[0]).includes('account3'))).toBe(true);
  });

  test('refreshing after another tab cleared the record logs the clear', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);
    await tabA.clear();

    await tabB.get(['account1'], false);

    expect(shared.logs.some(({level, args}) => level === 'warn' &&
      String(args[0]).includes('encrypted store localStorage__encrypted was cleared by another tab'))).toBe(true);
  });

  test('mergeDecrypted rejects and does not recreate a record another tab cleared', async() => {
    seedRecord(seeded(), KEY_OLD);
    const tabA = await openTab(KEY_OLD);
    const tabB = await openTab(KEY_OLD);
    await tabA.clear();

    await expect(tabB.mergeDecrypted({leftover: 'plaintext'})).rejects.toThrow(
      'Encrypted store localStorage__encrypted was cleared by another tab'
    );

    expect(shared.idb.has('data')).toBe(false);
    expect(shared.logs.some(({level, args}) => level === 'warn' &&
      String(args[0]).includes('encrypted store localStorage__encrypted was cleared by another tab'))).toBe(true);
  });
});
