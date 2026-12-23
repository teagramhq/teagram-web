import {Database} from '@config/databases';
import {getCommonDatabaseState} from '@config/databases/state';
import DEBUG from '@config/debug';
import toArray from '@helpers/array/toArray';
import compareUint8Arrays from '@helpers/bytes/compareUint8Arrays';
import convertToUint8Array from '@helpers/bytes/convertToUint8Array';
import {IS_WORKER} from '@helpers/context';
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
type StoredRecord = {
  ciphertext: Uint8Array,
  key: CryptoKey,
  /** The whole record, until the first write over it splits it into `entries` */
  serialized?: string,
  /** `"name":value` of every entry, so a write over this record serializes only what it changes */
  entries?: Map<string, string>
};

// * not an assignment: an entry named `__proto__` has to stay an ordinary entry
const applyChange = (data: StoredData, change: Change, name: string) => {
  if(change) Object.defineProperty(data, name, {value: change.value, writable: true, enumerable: true, configurable: true});
  else delete data[name];
};

/** Empty for a value JSON has no place for */
const serializeEntry = (name: string, value: unknown) => JSON.stringify({[name]: value}).slice(1, -1);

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
  /**
   * The record `data` was last read from or written to, `undefined` until there was one and once it is known to be gone. \
   * While the disk has every byte the same, a write has nothing to decrypt. Kept serialized: callers change the
   * objects they have saved or read
   */
  private lastRecord: StoredRecord;
  /** Another tab had replaced the record by the last write here, and is likely to do it again: look before encrypting */
  private isShared: boolean;
  /**
   * What a passcode transition has found in the store, or has left there since. Not `lastRecord`: a read made meanwhile
   * can see a newer record, from a tab that takes no lock, and the transition must not replace that one
   */
  private transitionRecord: Uint8Array;
  /** Changes with every replacement of `data`, so a slower read does not put an older record over it */
  private dataVersion = 0;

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

  private static async encrypt(serialized: string, key: CryptoKey): Promise<Uint8Array> {
    const dataAsBuffer = convertToUint8Array(serialized);

    return cryptoMessagePort.invokeCryptoNew({
      method: 'aes-local-encrypt',
      args: [{
        key,
        data: dataAsBuffer
      }],
      transfer: [dataAsBuffer.buffer]
    });
  }

  private static async decrypt(data: Uint8Array, key: CryptoKey): Promise<string> {
    const result = await cryptoMessagePort.invokeCryptoNew({
      method: 'aes-local-decrypt',
      args: [{
        key,
        encryptedData: data
      }],
      transfer: [data.buffer]
    });

    return new TextDecoder().decode(result);
  }

  /**
   * The record as it is stored now. Never falls back to an empty one when it cannot be read. \
   * There is no `data` when it is still `last`, which is not decrypted again
   */
  private async read(keys?: CryptoKey[], last?: StoredRecord): Promise<{record?: StoredRecord, data?: StoredData}> {
    const ciphertext = await this.storage.get(EncryptedStorageLayer.STORAGE_KEY);
    if(ciphertext === null || ciphertext === undefined) return {data: {}};
    if(!(ciphertext instanceof Uint8Array)) throw new Error('Stored data in encrypted store is not a Uint8Array');

    if(last && compareUint8Arrays(ciphertext, last.ciphertext)) return {record: last};

    keys ??= [await EncryptionKeyStore.get()];
    let lastError: unknown;
    for(const key of keys) {
      try {
        // * the buffer is transferred to the crypto worker, the original is compared with on write
        const serialized = await EncryptedStorageLayer.decrypt(ciphertext.slice(), key);
        return {record: {ciphertext, key, serialized}, data: JSON.parse(serialized)};
      } catch(error) {
        // * what AES-GCM fails with when the key is not the one of the record. Anything else is not about the passcode
        if((error as Error)?.name !== 'OperationError') throw error;
        lastError = error;
      }
    }

    this.log.error('decrypt', lastError);
    // * AES-GCM does not tell a wrong key from a damaged record
    throw new PasscodeStorageError(lastError, 'The passcode was changed or the data is damaged');
  }

  public loadEncrypted(): Promise<StoredData> {
    if(this.data !== undefined) return Promise.resolve(this.data);
    if(this.loadingDataPromise) return this.loadingDataPromise;

    const loadingDataPromise = this.loadFromIDB();
    this.loadingDataPromise = loadingDataPromise;
    const onEnd = () => {
      if(this.loadingDataPromise === loadingDataPromise) this.loadingDataPromise = undefined;
    };
    loadingDataPromise.then(onEnd, onEnd);

    return loadingDataPromise;
  }

  /**
   * Unlike `loadEncrypted`, will not re-read the store when the data is already in memory
   */
  public async ensureLoaded() {
    await this.loadEncrypted();
  }

  private async loadFromIDB(): Promise<StoredData> {
    const version = this.dataVersion;
    const stored = await this.read();
    // * cleared or written while loading: what was read is gone
    if(version !== this.dataVersion) return this.loadEncrypted();

    return this.setData(stored);
  }

  private setData({record, data}: {record?: StoredRecord, data?: StoredData}) {
    if(record) this.lastRecord = record;
    this.pendingChanges.forEach((change, name) => applyChange(data, change, name));
    this.replaceData(data);
    return data;
  }

  /** `undefined` after a failed write: the disk does not have what was changed here, so the next read loads it again */
  private replaceData(data?: StoredData) {
    this.data = data;
    this.dataVersion++;
    this.loadingDataPromise = undefined;
  }

  /**
   * Puts this instance's pending changes over the record as it is stored now, so another tab's writes and deletes
   * are kept: nothing this instance did not change comes from its cache. \
   * Goes over `lastRecord` first: the write reads the record on disk and refuses to replace any other. Only then is
   * that one decrypted and the write made over it. \
   * The caller holds the passcode storage lock
   */
  private async commit({leftovers, rekeyTo, verify}: {leftovers?: StoredData, rekeyTo?: CryptoKey, verify?: boolean} = {}) {
    const changes = this.pendingChanges;
    const saves = this.pendingSaves;
    // * the changes are in `data` already
    let {data, lastRecord: last} = this;
    this.pendingChanges = new Map();
    this.pendingSaves = [];

    try {
      const startTime = performance.now();
      const activeKey = await EncryptionKeyStore.get();
      const key = rekeyTo ?? activeKey;
      // * a passcode change can find the record under the old or, when rolling back, under the new key
      const keys = rekeyTo ? [activeKey, rekeyTo, last?.key].filter(Boolean) : [activeKey];
      if(leftovers || !last || !keys.includes(last.key)) data = undefined;

      for(let unread = data && !this.isShared; ; unread = false) {
        let serialized: string, entries: StoredRecord['entries'];
        if(!unread) {
          const {record, data: stored} = await this.read(keys, data && last);
          this.isShared = !!(data && stored);
          if(stored) {
            last = record;
            if(!last) {
              if(verify) await this.assertMayCreateRecord();
              if(rekeyTo && !changes.size) return;
            }

            data = {...leftovers, ...stored};
            changes.forEach((change, name) => applyChange(data, change, name));
            serialized = JSON.stringify(data);
          }
        }

        if(!serialized) {
          entries = new Map(last.entries ??
            Object.entries(JSON.parse(last.serialized)).map(([name, value]) => [name, serializeEntry(name, value)]));
          changes.forEach((change, name) => {
            const entry = change && serializeEntry(name, change.value);
            if(entry) entries.set(name, entry);
            else entries.delete(name);
          });
        }

        // * an empty record is written as well: it tells that the passcode is on, and which key it is on
        const ciphertext = await EncryptedStorageLayer.encrypt(serialized ?? `{${[...entries.values()]}}`, key);
        if(await this.storage.compareAndSave(EncryptedStorageLayer.STORAGE_KEY, last?.ciphertext, ciphertext)) {
          this.transitionRecord = ciphertext;
          this.setData({record: {ciphertext, key, serialized, entries}, data});
          break;
        }

        // * replaced since it was read, by a tab of the previous build: that one does not take the lock
        if(!unread) throw new PasscodeStorageError();
      }

      if(DEBUG && IS_WORKER) {
        MTProtoMessagePort.getInstance<false>().invokeVoid('log', `[${this.db.name}-${this.encryptedStoreName}] saved ` +
          `${this.transitionRecord.length} bytes in ${performance.now() - startTime | 0}ms`);
      }
    } catch(error) {
      this.replaceData();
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
    if(!(await accounts.read()).record) throw new PasscodeStorageError();
  }

  private async assertMayCreateRecord() {
    // * it was here, so another tab has cleared it: what waits to be saved belongs to what is gone
    if(this.lastRecord) {
      this.lastRecord = undefined;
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
    this.replaceData();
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
    await withPasscodeStorageLock(async() => this.setData(await this.read()), 'shared');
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
      // * dropped just now by a failed write: the next load applies what is pending
      if(this.data) applyChange(this.data, nameChange, name);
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
    if(!useCache) {
      await this.ensureLoaded();
      await this.refreshFromIDB();
    }

    const data = await this.loadEncrypted();
    return entryNames.map((entryName) => data[entryName]);
  }

  public async getAllEntries(): Promise<IDBStorage.Entries> {
    return Object.entries(await this.loadEncrypted());
  }

  public async getAll<T>(): Promise<T[]> {
    return Object.values(await this.loadEncrypted());
  }

  public async getAllKeys(): Promise<IDBValidKey[]> {
    return Object.keys(await this.loadEncrypted());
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

    const stored = await this.read();
    const data = this.setData(stored);
    const ciphertext = this.transitionRecord = stored.record?.ciphertext;

    return {
      entries: Object.entries(data) as IDBStorage.Entries,
      restore: async() => {
        if(await this.storage.compareAndSave(EncryptedStorageLayer.STORAGE_KEY, this.transitionRecord, ciphertext)) {
          if(!ciphertext) this.lastRecord = undefined;
        } else {
          this.log.warn('not restored, there is a newer record');
        }

        this.setData(await this.read());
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
      this.replaceData();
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
    this.replaceData({});
    return saves;
  }

  private forgetRecord(saves: EncryptedStorageLayer<T>['pendingSaves']) {
    this.transitionRecord = undefined;
    this.lastRecord = undefined;
    saves.forEach((save) => save.reject(new PasscodeStorageError()));
  }
}
