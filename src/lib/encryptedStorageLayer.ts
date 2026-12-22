import {Database} from '@config/databases';
import {getCommonDatabaseState} from '@config/databases/state';
import DEBUG from '@config/debug';
import toArray from '@helpers/array/toArray';
import convertToUint8Array from '@helpers/bytes/convertToUint8Array';
import isSameEncryptedRecord from '@helpers/bytes/isSameEncryptedRecord';
import {IS_WORKER} from '@helpers/context';
import formatBytesPure from '@helpers/formatBytesPure';
import asyncThrottle from '@helpers/schedulers/asyncThrottle';

import cryptoMessagePort from '@lib/crypto/cryptoMessagePort';
import IDBStorage from '@lib/files/idb';
import {logger, Logger} from '@lib/logger';
import MTProtoMessagePort from '@lib/mainWorker/mainMessagePort';
import EncryptionKeyStore from '@lib/passcode/keyStore';
import {PasscodeStorageError, withPasscodeStorageLock} from '@lib/passcode/storageLock';


export interface StorageLayer {
  save: (entryName: string | string[], value: any | any[]) => Promise<unknown>;
  get: <T>(entryNames: string[]) => Promise<T[]>;
  getAllEntries: () => Promise<IDBStorage.Entries>;
  getAll: <T>() => Promise<T[]>;
  getAllKeys: () => Promise<IDBValidKey[]>;
  delete: (entryName: string | string[]) => Promise<void>;
  clear: () => Promise<void>;
};

type StoredData = Record<string, any>;
/** `null` is a delete */
type Change = {value: unknown} | null;

// * not an assignment: an entry named `__proto__` has to stay an ordinary entry
const applyChange = (data: StoredData, change: Change, name: string) => {
  if(change) Object.defineProperty(data, name, {value: change.value, writable: true, enumerable: true, configurable: true});
  else delete data[name];
};

export default class EncryptedStorageLayer<T extends Database<any>> implements StorageLayer
{
  private static STORAGE_KEY = 'data';
  // private static STORAGE_THROTTLE_TIME_MS = 250;
  /**
   * Having a delay here can break the app after logout, due to the fact that some updates might be queued in here before the
   * storages were disabled, and after the timeout it will save the data anyway (that might have been cleared for logout)
   */
  private static STORAGE_THROTTLE_TIME_MS = 0;

  private static instances = new Map<string, EncryptedStorageLayer<Database<any>>>();

  private storage: IDBStorage<T>;
  private data: StoredData;
  private pendingChanges = new Map<string, Change>();
  /**
   * Saves waiting for the write that persists their changes
   */
  private pendingSaves: {resolve: () => void, reject: (error: unknown) => void}[] = [];
  /** The key the record was last read or written with */
  private recordKey: CryptoKey;
  private seenRecord = false;
  /**
   * The record as it was last read or written here. While the disk has the same bytes, a write has nothing to decrypt
   */
  private lastRecord: {ciphertext: Uint8Array, key: CryptoKey, data: StoredData};
  /** What a passcode transition has found in the store, or has left there since */
  private transitionRecord: Uint8Array;
  private clearCount = 0;

  private log: Logger;

  private loadingDataPromise: Promise<StoredData>;

  private constructor(private db: T, private encryptedStoreName: T['stores'][number]['encryptedName']) {
    this.storage = new IDBStorage(db, encryptedStoreName);
    this.log = logger(`encrypted-storage-${encryptedStoreName}`)
  }

  public static getInstance<T extends Database<any>>(db: T, encryptedStoreName: T['stores'][number]['encryptedName']): EncryptedStorageLayer<T> {
    const key = this.getStorageKey(db.name, encryptedStoreName);
    if(this.instances.has(key)) return this.instances.get(key) as EncryptedStorageLayer<T>;

    const instance = new EncryptedStorageLayer(db, encryptedStoreName);
    this.instances.set(key, instance);
    return instance;
  }

  private static getStorageKey(dbName: string, storeName: string) {
    return `${dbName}**${storeName}`;
  }

  private static async encrypt(data: StoredData, key: CryptoKey): Promise<Uint8Array> {
    const dataAsBuffer = convertToUint8Array(JSON.stringify(data));

    return cryptoMessagePort.invokeCryptoNew({
      method: 'aes-local-encrypt',
      args: [{
        key,
        data: dataAsBuffer
      }],
      transfer: [dataAsBuffer.buffer]
    });
  }

  private static async decrypt(data: Uint8Array, key: CryptoKey): Promise<StoredData> {
    const result = await cryptoMessagePort.invokeCryptoNew({
      method: 'aes-local-decrypt',
      args: [{
        key,
        encryptedData: data
      }],
      transfer: [data.buffer]
    });

    const decoded = new TextDecoder().decode(result);
    return JSON.parse(decoded);
  }

  /**
   * The record as it is stored now. Never falls back to an empty one when it cannot be read. \
   * `reuse` takes the values parsed last time when the record on disk is the same: their objects are shared with
   * the callers of this instance, so it is only for writing them back
   */
  private async read(keys?: CryptoKey[], reuse?: boolean): Promise<{ciphertext?: Uint8Array, data: StoredData}> {
    const ciphertext = await this.storage.get(EncryptedStorageLayer.STORAGE_KEY);
    if(ciphertext === null || ciphertext === undefined) return {data: {}};
    if(!(ciphertext instanceof Uint8Array)) throw new Error('Stored data in encrypted store is not a Uint8Array');

    keys ??= [await EncryptionKeyStore.get()];
    const last = this.lastRecord;
    if(reuse && last && keys.includes(last.key) && isSameEncryptedRecord(ciphertext, last.ciphertext)) {
      return {ciphertext, data: last.data};
    }

    let lastError: unknown;
    for(const key of keys) {
      try {
        // * the buffer is transferred to the crypto worker, the original is compared with on write
        const data = await EncryptedStorageLayer.decrypt(ciphertext.slice(), key);
        this.recordKey = key;
        this.seenRecord = true;
        // * a copy: pending changes are applied to what is returned
        this.lastRecord = {ciphertext, key, data: {...data}};
        return {ciphertext, data};
      } catch(error) {
        lastError = error;
      }
    }

    this.log.error('could not decrypt the stored record', lastError);
    throw new PasscodeStorageError(lastError);
  }

  public loadEncrypted(): Promise<StoredData> {
    if(this.data !== undefined) return Promise.resolve(this.data);
    if(this.loadingDataPromise) return this.loadingDataPromise;

    const loadingDataPromise = this.loadFromIDB();
    this.loadingDataPromise = loadingDataPromise;
    loadingDataPromise.then(
      () => {
        if(this.loadingDataPromise === loadingDataPromise) this.loadingDataPromise = undefined;
      },
      () => {
        if(this.loadingDataPromise === loadingDataPromise) this.loadingDataPromise = undefined;
      }
    );

    return loadingDataPromise;
  }

  /**
   * Unlike `loadEncrypted`, will not re-read the store when the data is already in memory
   */
  public async ensureLoaded() {
    await this.loadEncrypted();
  }

  private async loadFromIDB() {
    const clearCount = this.clearCount;
    const {data} = await this.read();
    // * cleared while loading: what was read is gone
    if(clearCount === this.clearCount) this.setData(data);
    return this.data;
  }

  private setData(data: StoredData) {
    this.pendingChanges.forEach((change, name) => applyChange(data, change, name));
    this.data = data;
  }

  /**
   * Puts this instance's pending changes over the record as it is stored now, so another tab's writes and deletes
   * are kept: nothing this instance did not change comes from its cache. \
   * The caller holds the passcode storage lock
   */
  private async commit({leftovers, rekeyTo, verify}: {leftovers?: StoredData, rekeyTo?: CryptoKey, verify?: boolean} = {}) {
    const changes = this.pendingChanges;
    const saves = this.pendingSaves;
    this.pendingChanges = new Map();
    this.pendingSaves = [];

    try {
      const startTime = performance.now();
      const activeKey = await EncryptionKeyStore.get();
      // * a passcode change can find the record under the old or, when rolling back, under the new key
      const stored = await this.read(rekeyTo ? [activeKey, rekeyTo, this.recordKey].filter(Boolean) : [activeKey], true);
      if(!stored.ciphertext) {
        if(verify) await this.assertMayCreateRecord();
        if(rekeyTo && !changes.size) return;
      }

      const entries = new Map([...Object.entries(leftovers ?? {}), ...Object.entries(stored.data)]);
      changes.forEach((change, name) => change ? entries.set(name, change.value) : entries.delete(name));
      const data: StoredData = Object.fromEntries(entries);

      // * an empty record is written as well: it tells that the passcode is on, and which key it is on
      const key = rekeyTo ?? activeKey;
      const encryptedData = await EncryptedStorageLayer.encrypt(data, key);
      const encryptionTime = performance.now();

      // * a tab of the previous build does not take the lock
      if(!await this.storage.compareAndSave(EncryptedStorageLayer.STORAGE_KEY, stored.ciphertext, encryptedData)) {
        throw new PasscodeStorageError();
      }

      this.recordKey = key;
      this.seenRecord = true;
      this.transitionRecord = encryptedData;
      this.lastRecord = {ciphertext: encryptedData, key, data};
      this.setData({...data});

      if(DEBUG && IS_WORKER) {
        const f = (n: number) => n.toFixed(2);
        const endTime = performance.now();
        const port = MTProtoMessagePort.getInstance<false>();
        port.invokeVoid('log', `[${this.db.name}-${this.encryptedStoreName}] Encrypted and saved ` +
          `${formatBytesPure(encryptedData.length, 2)} of data in ${f(endTime - startTime)}ms ` +
          `-- (read and encrypted in ${f(encryptionTime - startTime)}ms, saved in ${f(endTime - encryptionTime)}ms)`);
      }
    } catch(error) {
      // * a value shared with a caller may hold the refused change
      this.lastRecord = undefined;
      saves.forEach((save) => save.reject(error));
      throw error;
    } finally {
      // * a no-op for the ones rejected above
      saves.forEach((save) => save.resolve());
    }
  }

  /**
   * Throws unless this tab's key opens the record of the accounts, which lives as long as the passcode does. \
   * For the writes that have no record of their own to try the key on
   */
  public static async assertCurrentKey() {
    const accounts = EncryptedStorageLayer.getInstance(getCommonDatabaseState(), 'localStorage__encrypted');
    if(!(await accounts.read()).ciphertext) throw new PasscodeStorageError();
  }

  private async assertMayCreateRecord() {
    // * it was here, so another tab has cleared it: what waits to be saved belongs to what is gone
    if(this.seenRecord) {
      this.seenRecord = false;
      this.lastRecord = undefined;
      this.data = {};
      throw new PasscodeStorageError();
    }

    await EncryptedStorageLayer.assertCurrentKey();
  }

  private async writePending(evenIfNothingPending?: boolean) {
    if(!this.pendingSaves.length && !evenIfNothingPending) return;

    await EncryptionKeyStore.get(); // * never wait for the key while holding the lock
    let granted = false;
    try {
      await withPasscodeStorageLock(async() => {
        granted = true;
        if(this.pendingSaves.length) await this.commit({verify: true});
      });
    } catch(error) {
      // * a commit settles its own saves, but without the lock there was none
      if(!granted) this.dropPending(error);
      throw error;
    }
  }

  private dropPending(error: unknown) {
    const saves = this.pendingSaves;
    this.pendingSaves = [];
    this.pendingChanges.clear();
    saves.forEach((save) => save.reject(error));
  }

  private saveToIDBThrottled = asyncThrottle(
    () => this.writePending().catch((error) => {
      this.log.error('could not save encrypted data', error); // * the saves have been rejected with it
    }),
    EncryptedStorageLayer.STORAGE_THROTTLE_TIME_MS
  );

  private async refreshFromIDB() {
    await this.writePending();
    await EncryptionKeyStore.get();
    await withPasscodeStorageLock(async() => this.setData((await this.read()).data), 'shared');
  }

  /**
   * Waits for the writes in progress and for the pending changes to be written
   */
  public flush() {
    return this.writePending(true);
  }

  private async queueChanges(names: string[], change: (index: number) => Change) {
    await this.ensureLoaded();

    names.forEach((name, idx) => {
      const nameChange = change(idx);
      this.pendingChanges.set(name, nameChange);
      applyChange(this.data, nameChange, name);
    });

    const persisted = new Promise<void>((resolve, reject) => this.pendingSaves.push({resolve, reject}));
    this.saveToIDBThrottled();
    return persisted;
  }

  /**
   * Resolves once the change is on disk, rejects when it could not be written
   */
  public save(entryName: string | string[], value: any | any[]): Promise<void> {
    const values = toArray(value);
    return this.queueChanges(toArray(entryName), (idx) => ({value: values[idx]}));
  }

  public delete(entryName: string | string[]): Promise<void> {
    return this.queueChanges(toArray(entryName), (): Change => null);
  }

  public async get<T>(entryNames: string[], useCache = true): Promise<T[]> {
    await this.ensureLoaded();
    if(!useCache) await this.refreshFromIDB();

    return entryNames.map((entryName) => this.data[entryName]);
  }

  public async getAllEntries(): Promise<IDBStorage.Entries> {
    await this.ensureLoaded();

    return Object.entries(this.data);
  }

  public async getAll<T>(): Promise<T[]> {
    await this.ensureLoaded();

    return Object.values(this.data);
  }

  public async getAllKeys(): Promise<IDBValidKey[]> {
    await this.ensureLoaded();

    return Object.keys(this.data);
  }

  public clear(): Promise<void> {
    return withPasscodeStorageLock(() => this.clearLocked());
  }

  // * The methods below are for passcode transitions and migrations. The caller holds the passcode storage lock

  public async readEntries(): Promise<IDBStorage.Entries> {
    return (await this.readForTransition()).entries;
  }

  /**
   * `restore` puts the record back the way it was found, after a failed migration. Only over what this instance
   * has left there: what another tab has written since is newer, and stays
   */
  public async readForTransition() {
    if(this.pendingSaves.length) await this.commit({verify: true});

    const {ciphertext, data} = await this.read();
    this.setData(data);
    this.transitionRecord = ciphertext;

    return {
      entries: Object.entries(data) as IDBStorage.Entries,
      restore: async() => {
        if(await this.storage.compareAndSave(EncryptedStorageLayer.STORAGE_KEY, this.transitionRecord, ciphertext)) {
          this.seenRecord = !!ciphertext;
        }

        this.setData((await this.read()).data);
      }
    };
  }

  /**
   * Folds data that was left in the unencrypted store into this one. \
   * The already encrypted values win, they are the newer ones
   */
  public mergeDecrypted(data: StoredData) {
    return this.commit({leftovers: data});
  }

  public async reEncrypt(encryptionKey?: CryptoKey) {
    await this.commit({rekeyTo: encryptionKey ?? await EncryptionKeyStore.get()});
  }

  public async clearLocked() {
    const saves = this.forget();

    try {
      await this.storage.clear();
    } catch(error) {
      saves.forEach((save) => save.reject(error));
      throw error;
    }

    this.forgetRecord(saves);
  }

  /**
   * Removes the record a migration has moved out of this store, only if it is still the one `readForTransition` has
   * read. A newer one, from a tab that takes no lock, stays and fails the migration
   */
  public async clearMigrated() {
    if(!await this.storage.compareAndSave(EncryptedStorageLayer.STORAGE_KEY, this.transitionRecord, undefined)) {
      throw new PasscodeStorageError();
    }

    this.forgetRecord(this.forget());
  }

  /** Drops what is in memory, and hands over the saves that now have nothing to wait for */
  private forget() {
    const saves = this.pendingSaves;
    this.pendingSaves = [];
    this.pendingChanges.clear();
    this.clearCount++;
    this.loadingDataPromise = undefined;
    this.data = {};
    return saves;
  }

  private forgetRecord(saves: EncryptedStorageLayer<T>['pendingSaves']) {
    this.recordKey = undefined;
    this.seenRecord = false;
    this.transitionRecord = undefined;
    this.lastRecord = undefined;
    saves.forEach((save) => save.reject(new PasscodeStorageError()));
  }
}
