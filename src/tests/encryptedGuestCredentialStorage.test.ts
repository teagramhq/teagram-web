import {beforeEach, describe, expect, it, vi} from 'vitest';

const encryptedStore = vi.hoisted(() => ({
  values: new Map<string, unknown>(),
  encryptionKey: {} as CryptoKey,
  writeGate: undefined as Promise<void> | undefined,
  writeStarted: 0,
  readGate: undefined as Promise<void> | undefined,
  readStarted: 0,
  logs: [] as unknown[][]
}));

vi.mock('@lib/files/idb', () => ({
  default: class {
    private keyPrefix: string;
    private dbName: string;

    constructor(db: {name: string}, storeName: string) {
      this.dbName = db.name;
      this.keyPrefix = `${db.name}:${storeName}:`;
    }

    async get(entryName: string | string[] = 'data') {
      const entries = Array.isArray(entryName) ? entryName : [entryName];
      encryptedStore.readStarted++;
      if(encryptedStore.readGate) await encryptedStore.readGate;
      const values = entries.map((entry) => {
        const value = encryptedStore.values.get(`${this.keyPrefix}${entry}`);
        return Object.prototype.toString.call(value) === '[object Uint8Array]' ? new Uint8Array(value as Uint8Array) : value;
      });
      return Array.isArray(entryName) ? values : values[0];
    }

    async save(entryName: string | string[], value: any) {
      const names = Array.isArray(entryName) ? entryName : [entryName];
      const values = Array.isArray(entryName) ? value : [value];
      encryptedStore.writeStarted++;
      if(encryptedStore.writeGate) await encryptedStore.writeGate;
      names.forEach((name, index) => {
        const entry = values[index];
        encryptedStore.values.set(
          `${this.keyPrefix}${name}`,
          Object.prototype.toString.call(entry) === '[object Uint8Array]' ? new Uint8Array(entry as Uint8Array) : entry
        );
      });
    }

    async compareAndWrite(expectedEntries: {key: string, present: boolean, value?: any}[], entriesToSave: [string, any][], entriesToDelete: string[] = [], sourceToDelete?: {storeName: string, entries: [string, any][]}) {
      encryptedStore.writeStarted++;
      if(encryptedStore.writeGate) await encryptedStore.writeGate;

      const read = (prefix: string, key: string) => encryptedStore.values.get(`${prefix}${key}`);
      const sameValue = (left: unknown, right: unknown) => {
        if(Object.prototype.toString.call(left) === '[object Uint8Array]' && Object.prototype.toString.call(right) === '[object Uint8Array]') {
          const leftBytes = left as Uint8Array;
          const rightBytes = right as Uint8Array;
          if(leftBytes.length !== rightBytes.length) return false;
          for(let index = 0; index < leftBytes.length; index++) {
            if(leftBytes[index] !== rightBytes[index]) return false;
          }
          return true;
        }
        return JSON.stringify(left) === JSON.stringify(right);
      };
      for(const {key, present, value} of expectedEntries) {
        const storageKey = `${this.keyPrefix}${key}`;
        if(encryptedStore.values.has(storageKey) !== present) return false;
        if(present && !sameValue(read(this.keyPrefix, key), value)) return false;
      }

      let sourcePrefix: string | undefined;
      if(sourceToDelete) {
        sourcePrefix = `${this.dbName}:${sourceToDelete.storeName}:`;
        const actualEntries = Array.from(encryptedStore.values.entries())
          .filter(([key]) => key.startsWith(sourcePrefix!))
          .map(([key, value]) => [key.slice(sourcePrefix!.length), value] as [string, unknown]);
        if(actualEntries.length !== sourceToDelete.entries.length || actualEntries.some(([key, value], index) => {
          const [expectedKey, expectedValue] = sourceToDelete.entries[index];
          return !sameValue(key, expectedKey) || !sameValue(value, expectedValue);
        })) return false;
      }

      entriesToDelete.forEach((key) => encryptedStore.values.delete(`${this.keyPrefix}${key}`));
      entriesToSave.forEach(([key, value]) => encryptedStore.values.set(
        `${this.keyPrefix}${key}`,
        Object.prototype.toString.call(value) === '[object Uint8Array]' ? new Uint8Array(value) : value
      ));
      sourceToDelete?.entries.forEach(([key]) => encryptedStore.values.delete(`${sourcePrefix}${key}`));
      return true;
    }

    async delete(entryName: string | string[] = 'data') {
      (Array.isArray(entryName) ? entryName : [entryName]).forEach((name) => {
        encryptedStore.values.delete(`${this.keyPrefix}${name}`);
      });
    }

    async clear() {
      for(const key of encryptedStore.values.keys()) {
        if(key.startsWith(this.keyPrefix)) encryptedStore.values.delete(key);
      }
    }
  }
}));

vi.mock('@lib/crypto/cryptoMessagePort', () => ({
  default: {invokeCryptoNew: async({args}: any) => args[0].data || args[0].encryptedData}
}));

vi.mock('@lib/passcode/keyStore', () => ({default: {
  get: async(): Promise<CryptoKey> => encryptedStore.encryptionKey,
  getUndeferred: () => encryptedStore.encryptionKey
}}));
vi.mock('@lib/passcode/deferredIsUsingPasscode', () => ({default: {
  isUsingPasscode: async() => true,
  isUsingPasscodeUndeferred: () => true
}}));
vi.mock('@lib/passcode/storageMigrationLock', async(importOriginal) => ({
  ...await importOriginal<typeof import('@lib/passcode/storageMigrationLock')>(),
  isPasscodeStorageEnabledPersisted: async() => true
}));
vi.mock('@lib/logger', () => ({
  logger: () => Object.assign((...args: unknown[]) => encryptedStore.logs.push(args), {
    warn: (): void => undefined,
    error: (): void => undefined
  })
}));

import type EncryptedStorageLayer from '@lib/encryptedStorageLayer';
import EncryptedStorageLayerClass from '@lib/encryptedStorageLayer';
import LocalStorageController from '@lib/localStorage';

type GuestStorage = {guestCredentials?: {username: string, password: string}[]};

class PasscodeStorage extends LocalStorageController<GuestStorage> {
  constructor(private encrypted: EncryptedStorageLayer<any>) {
    super(['guestCredentials']);
    this.encrypted.loadEncrypted();
  }

  public async encryptedStorageProxy(type: string, ...args: any[]) {
    return (this.encrypted as any)[type](...args);
  }
}

let databaseId = 0;

function createPasscodeStorage(name = `guest-credential-cache-test-${++databaseId}`) {
  const db = {name, stores: []} as any;
  const Layer = EncryptedStorageLayerClass as any;
  const encrypted = new Layer(db, 'encrypted') as EncryptedStorageLayer<any>;
  return {db, encrypted, storage: new PasscodeStorage(encrypted)};
}

function putEncryptedData(db: {name: string}, data: Record<string, unknown>) {
  encryptedStore.values.set(
    `${db.name}:encrypted:data`,
    new TextEncoder().encode(JSON.stringify(data))
  );
}

function dispatchGuestCredentialInvalidation() {
  const event = new Event('storage');
  Object.defineProperty(event, 'key', {value: 'guest-credential-lifecycle-clear.v1'});
  window.dispatchEvent(event);
}

beforeEach(() => {
  encryptedStore.values.clear();
  encryptedStore.writeGate = undefined;
  encryptedStore.writeStarted = 0;
  encryptedStore.readGate = undefined;
  encryptedStore.readStarted = 0;
  encryptedStore.logs.length = 0;
  delete (globalThis as any).__TEAGRAM_ACTIVE_SERVER_ID__;
});

describe('passcode guest credential persistence', () => {
  it('does not log saved guest credentials while importing them into passcode storage', async() => {
    const secret = 'guest-password-secret';
    const tab = createPasscodeStorage();

    await tab.encrypted.mergeDecrypted({
      guestCredentials: [{username: 'guest_saved', password: secret}]
    });

    expect(JSON.stringify(encryptedStore.logs)).not.toContain(secret);
  });

  it('bypasses an encrypted tab cache for an authoritative guest read', async() => {
    const saved = [{username: 'guest_saved', password: 'secret'}];
    const dbName = `guest-credential-cache-test-${++databaseId}`;
    putEncryptedData({name: dbName}, {guestCredentials: saved});
    const tab = createPasscodeStorage(dbName);

    expect(await tab.storage.get('guestCredentials')).toEqual(saved);
    putEncryptedData(tab.db, {});

    await expect(tab.storage.get('guestCredentials', false)).resolves.toBeUndefined();
  });

  it('persists unrelated pending writes during an authoritative guest read', async() => {
    const dbName = `guest-credential-cache-test-${++databaseId}`;
    putEncryptedData({name: dbName}, {
      guestCredentials: [{username: 'guest_saved', password: 'secret'}],
      account2: {state_id: 1}
    });
    const tab = createPasscodeStorage(dbName);
    await tab.encrypted.get(['guestCredentials']);

    vi.useFakeTimers();
    try {
      // * a save resolves once its write is done, so the authoritative read goes first, while the write is pending
      const saving = tab.encrypted.save('account2', {state_id: 2});
      await tab.encrypted.get(['guestCredentials'], false);
      await saving;

      const reopenedTab = createPasscodeStorage(dbName);
      await expect(reopenedTab.encrypted.get(['account2'])).resolves.toEqual([{state_id: 2}]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('persists a pending write to the requested key during an authoritative read', async() => {
    const dbName = `guest-credential-cache-test-${++databaseId}`;
    putEncryptedData({name: dbName}, {guestCredentials: [{username: 'guest_saved', password: 'secret'}]});
    const tab = createPasscodeStorage(dbName);
    await tab.encrypted.get(['guestCredentials']);

    vi.useFakeTimers();
    try {
      const updated = [{username: 'guest_updated', password: 'new-secret'}];
      const setting = tab.storage.set({guestCredentials: updated});
      await expect(tab.storage.get('guestCredentials', false)).resolves.toEqual(updated);
      await setting;

      const reopenedTab = createPasscodeStorage(dbName);
      await expect(reopenedTab.storage.get('guestCredentials')).resolves.toEqual(updated);
    } finally {
      vi.useRealTimers();
    }
  });

  it('serializes a same-key flush behind an authoritative read in progress', async() => {
    const oldCredentials = [{username: 'guest_saved', password: 'old-secret'}];
    const updatedCredentials = [{username: 'guest_saved', password: 'new-secret'}];
    const dbName = `guest-credential-cache-test-${++databaseId}`;
    putEncryptedData({name: dbName}, {guestCredentials: oldCredentials});
    const tab = createPasscodeStorage(dbName);
    await tab.encrypted.get(['guestCredentials']);

    let releaseRead!: () => void;
    encryptedStore.readGate = new Promise<void>((resolve) => { releaseRead = resolve; });
    const readsBeforeRefresh = encryptedStore.readStarted;
    const refreshPromise = tab.encrypted.get(['guestCredentials'], false);
    await vi.waitFor(() => expect(encryptedStore.readStarted).toBeGreaterThan(readsBeforeRefresh));

    let saveFinished = false;
    const savePromise = tab.encrypted.save('guestCredentials', updatedCredentials).then(() => { saveFinished = true; });
    await Promise.resolve();

    let flushFinished = false;
    const flushPromise = tab.encrypted.flush().then(() => { flushFinished = true; });
    await Promise.resolve();
    expect(saveFinished).toBe(false);
    expect(flushFinished).toBe(false);

    releaseRead();
    await refreshPromise;
    await Promise.all([savePromise, flushPromise]);

    const reopenedTab = createPasscodeStorage(dbName);
    await expect(reopenedTab.encrypted.get(['guestCredentials'])).resolves.toEqual(updatedCredentials);
  });

  it('refreshes independent tab caches after another tab forgets a guest', async() => {
    const saved = [{username: 'guest_saved', password: 'secret'}];
    const dbName = `guest-credential-cache-test-${++databaseId}`;
    putEncryptedData({name: dbName}, {guestCredentials: saved});
    const firstTab = createPasscodeStorage(dbName);
    const secondTab = createPasscodeStorage(dbName);

    expect(await firstTab.storage.get('guestCredentials')).toEqual(saved);
    expect(await secondTab.storage.get('guestCredentials')).toEqual(saved);

    putEncryptedData(firstTab.db, {});
    dispatchGuestCredentialInvalidation();

    await vi.waitFor(async() => {
      expect(await firstTab.storage.get('guestCredentials')).toBeUndefined();
      expect(await secondTab.storage.get('guestCredentials')).toBeUndefined();
    });
  });

  it('waits for the encrypted IndexedDB write when flushing guest credentials', async() => {
    let releaseWrite!: () => void;
    encryptedStore.writeGate = new Promise<void>((resolve) => { releaseWrite = resolve; });
    const tab = createPasscodeStorage();

    const setting = tab.storage.set({guestCredentials: [{username: 'guest_saved', password: 'secret'}]});
    await vi.waitFor(() => expect(encryptedStore.writeStarted).toBeGreaterThan(0));

    let flushed = false;
    const flushPromise = tab.storage.flush().then(() => { flushed = true; });
    await Promise.resolve();
    expect(flushed).toBe(false);

    releaseWrite();
    await flushPromise;
    await setting;
    expect(encryptedStore.values.has(`${tab.db.name}:encrypted:data`)).toBe(true);

    await tab.storage.delete('guestCredentials');
    await tab.storage.flush();
    const emptyRecord = encryptedStore.values.get(`${tab.db.name}:encrypted:data`) as Uint8Array;
    expect(new TextDecoder().decode(emptyRecord)).toBe('{}');
  });
});
