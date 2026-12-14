import {Database} from '@config/databases';
import DEBUG from '@config/debug';
import {getServerStoragePrefix} from '@config/serverContext';
import toArray from '@helpers/array/toArray';
import convertToUint8Array from '@helpers/bytes/convertToUint8Array';
import {IS_WORKER} from '@helpers/context';
import formatBytesPure from '@helpers/formatBytesPure';
import asyncThrottle from '@helpers/schedulers/asyncThrottle';

import cryptoMessagePort from '@lib/crypto/cryptoMessagePort';
import IDBStorage from '@lib/files/idb';
import {logger, Logger} from '@lib/logger';
import MTProtoMessagePort from '@lib/mainWorker/mainMessagePort';
import EncryptionKeyStore from '@lib/passcode/keyStore';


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
  private dirtyEntries = new Map<string, number>();
  private dirtyEntryVersion = 0;
  /**
   * Whether the last read or write of this instance found the record in storage. Every tab has its own copy of
   * this layer, so it is only what this tab has seen, not what is stored now
   */
  private recordSeen = false;
  /**
   * The key the stored record is under, as far as this tab knows. The passcode change sets the new key before it
   * re-encrypts, so the record can be under the previous one for a moment
   */
  private recordKey: CryptoKey;

  private log: Logger;

  private loadingDataPromise: Promise<StoredData>;
  private saveQueue: Promise<void> = Promise.resolve();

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

  private static async encrypt(data: StoredData, encryptionKey?: CryptoKey): Promise<Uint8Array | null> {
    if(!Object.keys(data).length) return null;

    const key = encryptionKey ?? await EncryptionKeyStore.get();
    const dataAsBuffer = convertToUint8Array(JSON.stringify(data));

    const result = await cryptoMessagePort.invokeCryptoNew({
      method: 'aes-local-encrypt',
      args: [{
        key,
        data: dataAsBuffer
      }],
      transfer: [dataAsBuffer.buffer]
    });

    return result;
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
   * Shared by every tab for this store. It is the innermost lock: nothing taken while it is held may wait for an
   * account slot lock (AccountController), or the two orders would deadlock
   */
  private get storeLockName() {
    return `${getServerStoragePrefix()}encrypted-store:${this.db.name}:${this.encryptedStoreName}`;
  }

  /**
   * Without `navigator.locks` there is no other tab to wait for, the operation queue of this instance is the only guard
   */
  private withStoreLock<Result>(callback: () => Promise<Result>): Promise<Result> {
    if(typeof navigator !== 'undefined' && navigator.locks) {
      return navigator.locks.request(this.storeLockName, callback);
    }

    return callback();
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

  public async loadDecrypted(data: StoredData) {
    await this.waitToLoad();
    await this.queueOperation(async() => {
      this.log('loading decrypted');
      this.data = data;
      await this.replaceIDB();
    });
  }

  /**
   * Folds data that was left in the unencrypted store into this one. \
   * The already encrypted values win, they are the newer ones
   */
  public async mergeDecrypted(data: StoredData) {
    await this.ensureLoaded();

    await this.queueOperation(async() => {
      this.log('merging decrypted');
      await this.saveToIDB(undefined, data);
    });
  }

  private waitToLoad() {
    if(this.loadingDataPromise) return this.loadingDataPromise;
  }

  /**
   * Read-modify-write under the store lock: the record is read as it is stored now, and only the entries this tab
   * changed are put over it. Entries this tab did not touch never come from its cache, so a write from another tab
   * is kept, and a delete stays a delete
   */
  private saveToIDB = async(encryptionKey?: CryptoKey, leftovers?: StoredData, rekey = false) => {
    await this.waitToLoad();

    const dirtyEntries = new Map(this.dirtyEntries);

    const startTime = performance.now();

    const written = await this.withStoreLock(async() => {
      const stored = await this.readRecord();
      if(stored === null && this.recordSeen) return; // another tab cleared the record, it must not come back from this cache

      const next = this.applyDirtyEntries({...leftovers, ...stored}, dirtyEntries);
      // * a save keeps the key the record is under, so it never switches the record's key mid passcode change.
      // * only a re-encrypt (`rekey`) moves the record to the active key
      const keepsRecordKey = !rekey && stored !== null;
      const writeKey = encryptionKey ?? (keepsRecordKey ? this.recordKey : undefined) ?? await EncryptionKeyStore.get();
      const encryptedData = await EncryptedStorageLayer.encrypt(next, writeKey);
      const encryptionTime = performance.now();

      await this.writeRecord(encryptedData, writeKey);

      return {next, encryptedData, encryptionTime};
    });

    if(!written) {
      if(leftovers) throw new Error('Encrypted store was cleared by another tab');

      this.log.warn('encrypted store was cleared by another tab, the save is dropped');
      this.data = {};
      this.recordSeen = false;
      this.dirtyEntries.clear();
      return;
    }

    this.data = written.next;
    this.clearDirtyEntries(dirtyEntries);

    const endTime = performance.now();

    if(DEBUG && IS_WORKER) {
      /**
       * The time it takes is very random, it might be because of the busy-ness of the crypto worker and the indexed DB
       *
       * Can be a log for 5.5 KB in 8ms, and then another for 40 KB in just 3ms
       * Or a whole MegaByte in just 20ms which is not proportional at all
       */
      const encryptedDataSize = written.encryptedData?.length || 0;
      const f = (n: number) => n.toFixed(2);
      const port = MTProtoMessagePort.getInstance<false>();
      port.invokeVoid('log', `[${this.db.name}-${this.encryptedStoreName}] Encrypted and saved ` +
        `${encryptedDataSize} bytes (${formatBytesPure(encryptedDataSize, 2)}) of data in ${f(endTime - startTime)}ms ` +
        `-- (encrypted in ${f(written.encryptionTime - startTime)}ms, saved in ${f(endTime - written.encryptionTime)}ms)`)
    }
  };

  /**
   * Writes this instance's data as it is, for the paths that replace the record (`loadDecrypted`)
   */
  private async replaceIDB() {
    const dirtyEntries = new Map(this.dirtyEntries);
    const encryptedData = await EncryptedStorageLayer.encrypt({...this.data});
    const writeKey = encryptedData ? await EncryptionKeyStore.get() : undefined;

    await this.withStoreLock(() => this.writeRecord(encryptedData, writeKey));

    this.clearDirtyEntries(dirtyEntries);
  }

  /**
   * Puts this instance's own changes over `base`: a set wins, a delete removes the entry
   */
  private applyDirtyEntries(base: StoredData, dirtyEntries: Map<string, number>) {
    dirtyEntries.forEach((_version, entryName) => {
      if(Object.prototype.hasOwnProperty.call(this.data, entryName)) base[entryName] = this.data[entryName];
      else delete base[entryName];
    });

    return base;
  }

  private clearDirtyEntries(dirtyEntries: Map<string, number>) {
    dirtyEntries.forEach((version, entryName) => {
      if(this.dirtyEntries.get(entryName) === version) this.dirtyEntries.delete(entryName);
    });
  }

  private async writeRecord(encryptedData: Uint8Array | null, encryptionKey: CryptoKey) {
    if(encryptedData) await this.storage.save(EncryptedStorageLayer.STORAGE_KEY, encryptedData);
    else await this.storage.delete(EncryptedStorageLayer.STORAGE_KEY);

    this.recordSeen = !!encryptedData;
    this.recordKey = encryptedData ? encryptionKey : undefined;
  }

  private queueOperation<Result>(operation: () => Promise<Result>) {
    const result = this.saveQueue.then(operation);
    this.saveQueue = result.then((): void => undefined, (): void => undefined);
    return result;
  }

  private queueSaveToIDB = async() => {
    await this.queueOperation(() => this.saveToIDB());
  };

  /**
   * A failed save is logged rather than thrown: an error here would leave the throttle stuck and drop every later save
   */
  private saveToIDBThrottled = asyncThrottle(
    () => this.queueSaveToIDB().catch((error) => {
      this.log.error('could not save encrypted data', error);
    }),
    EncryptedStorageLayer.STORAGE_THROTTLE_TIME_MS
  );

  /**
   * `null` when there is no record in storage. Throws when the record cannot be decrypted with the key it is under
   */
  private async readRecord(): Promise<StoredData | null> {
    const storageData = await this.storage.get(EncryptedStorageLayer.STORAGE_KEY);
    if(storageData === null || storageData === undefined) return null;
    if(!(storageData instanceof Uint8Array)) throw new Error('Stored data in encrypted store is not a Uint8Array');

    // * the active key first: another tab may have changed the passcode since this one last read the record.
    // * the key this tab last saw the record under is only a fallback for the change in flight here. A locked
    // * tab (no active key) never tries it
    const activeKey = await EncryptionKeyStore.get();
    const candidates = activeKey && this.recordKey && this.recordKey !== activeKey ?
      [activeKey, this.recordKey] :
      [activeKey];

    let firstError: unknown;
    for(const key of candidates) {
      try {
        const stored = await EncryptedStorageLayer.decrypt(storageData, key);
        this.recordKey = key;
        return stored;
      } catch(error) {
        firstError ??= error;
      }
    }

    throw firstError;
  }

  private async loadFromIDB() {
    const stored = await this.readRecord();
    this.recordSeen = stored !== null;
    this.data = stored ?? {};
    return this.data;
  }

  private async refreshFromIDB() {
    (this.saveToIDBThrottled as any).clear();
    await this.queueOperation(async() => {
      // with changes of its own pending, the save reads the record and puts them over it
      if(this.dirtyEntries.size) {
        await this.saveToIDB();
        return;
      }

      const stored = await this.readRecord();
      this.recordSeen = stored !== null;
      this.data = stored ?? {};
    });
  }

  public async reEncrypt(encryptionKey?: CryptoKey) {
    await this.flush(encryptionKey);
  }

  public async flush(encryptionKey?: CryptoKey) {
    (this.saveToIDBThrottled as any).clear();
    await this.queueOperation(() => this.saveToIDB(encryptionKey, undefined, true));
  }

  public async save(entryName: string | string[], value: any | any[]): Promise<void> {
    await this.waitToLoad();

    const names = toArray(entryName);
    const values = toArray(value);

    await this.queueOperation(async() => {
      names.forEach((name, idx) => {
        this.data[name] = values[idx];
        this.dirtyEntries.set(name, ++this.dirtyEntryVersion);
      });
    });

    this.saveToIDBThrottled();
  }

  public async get<T>(entryNames: string[], useCache = true): Promise<T[]> {
    await this.waitToLoad();
    if(!useCache) await this.refreshFromIDB();

    return entryNames.map((entryName) => this.data[entryName]);
  }

  public async getAllEntries(): Promise<IDBStorage.Entries> {
    await this.waitToLoad();

    return Object.entries(this.data);
  }

  public async getAll<T>(): Promise<T[]> {
    await this.waitToLoad();

    return Object.values(this.data);
  }

  public async getAllKeys(): Promise<IDBValidKey[]> {
    await this.waitToLoad();

    return Object.keys(this.data);
  }

  public async delete(entryName: string | string[]): Promise<void> {
    await this.waitToLoad();

    const names = toArray(entryName);
    await this.queueOperation(async() => {
      names.forEach(name => {
        delete this.data[name];
        this.dirtyEntries.set(name, ++this.dirtyEntryVersion);
      });
    });

    this.saveToIDBThrottled();
  }

  public async clear(): Promise<void> {
    (this.saveToIDBThrottled as any).clear();
    await this.waitToLoad();
    await this.queueOperation(async() => {
      this.data = {};
      this.dirtyEntries.clear();
      await this.withStoreLock(async() => {
        await this.storage.clear();
        this.recordSeen = false;
        this.recordKey = undefined;
      });
    });
  }
}
