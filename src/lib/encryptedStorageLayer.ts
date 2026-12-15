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
type DecryptedRecord = {data: StoredData, key: CryptoKey};
type RecordState =
  | {kind: 'unseen'}
  | {kind: 'present', key: CryptoKey}
  | {kind: 'cleared'};

export default class EncryptedStorageLayer<T extends Database<any>> implements StorageLayer
{
  private static STORAGE_KEY = 'data';
  private static STORAGE_REVISION_KEY = 'data_revision';
  // private static STORAGE_THROTTLE_TIME_MS = 250;
  /**
   * Having a delay here can break the app after logout, due to the fact that some updates might be queued in here before the
   * storages were disabled, and after the timeout it will save the data anyway (that might have been cleared for logout)
   */
  private static STORAGE_THROTTLE_TIME_MS = 0;

  private static instances = new Map<string, EncryptedStorageLayer<Database<any>>>();

  private storage: IDBStorage<T>;
  private data: StoredData;
  private dirtyEntries = new Set<string>();
  private recordState: RecordState = {kind: 'unseen'};
  private recordRevision = 0;
  private log: Logger;

  private loadingDataPromise: Promise<StoredData>;
  private saveQueue: Promise<void> = Promise.resolve();
  /**
   * Saves waiting for the write that persists them. Each one settles with that write's outcome
   */
  private pendingSaves: {resolve: () => void, reject: (error: unknown) => void}[] = [];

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
   * Without Web Locks a tab cannot safely write the shared encrypted record
   */
  private withStoreLock<Result>(callback: () => Promise<Result>): Promise<Result> {
    if(typeof navigator === 'undefined' || !navigator.locks) {
      return Promise.reject(new Error(`Web Locks are required to write encrypted store ${this.encryptedStoreName}`));
    }

    return navigator.locks.request(this.storeLockName, callback);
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
      const previous = this.data ?? {};
      this.data = data;
      await this.replaceIDB(previous).catch((error) => {
        // * the replacement was not stored, so this tab keeps the data it last saw
        this.data = previous;
        throw error;
      });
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
  private saveToIDB = (encryptionKey?: CryptoKey, leftovers?: StoredData, rekey = false) => {
    return this.settlePendingSaves(() => this.writeToIDB(encryptionKey, leftovers, rekey));
  };

  /**
   * Takes the saves queued so far, and settles them with the outcome of `operation`. A save queued after the take
   * is settled by the write that follows it
   */
  private async settlePendingSaves<Result>(operation: () => Promise<Result>): Promise<Result> {
    const pendingSaves = this.pendingSaves;
    this.pendingSaves = [];

    let result: Result;
    try {
      result = await operation();
    } catch(error) {
      pendingSaves.forEach((save) => save.reject(error));
      throw error;
    }

    pendingSaves.forEach((save) => save.resolve());
    return result;
  }

  private writeToIDB = async(encryptionKey?: CryptoKey, leftovers?: StoredData, rekey = false) => {
    await this.waitToLoad();

    const startTime = performance.now();

    const written = await this.withStoreLock(async() => {
      if(this.recordState.kind === 'cleared') return;

      const currentRevision = await this.readRecordRevision();
      const activeKey = await EncryptionKeyStore.get();
      const cachedRecordIsCurrent = currentRevision === this.recordRevision &&
        (this.recordState.kind !== 'present' || this.recordState.key === activeKey);
      const storedRecord = cachedRecordIsCurrent ?
        (this.recordState.kind === 'present' ? {data: this.data, key: this.recordState.key} : null) :
        await this.decryptRecord(await this.storage.get(EncryptedStorageLayer.STORAGE_KEY), rekey, activeKey);
      if(!storedRecord && this.recordState.kind === 'present') {
        this.recordRevision = currentRevision;
        this.refreshRecordState(null);
        return;
      }
      if(!cachedRecordIsCurrent) {
        this.recordRevision = currentRevision;
        this.refreshRecordState(storedRecord);
      }

      const stored = storedRecord?.data ?? null;
      const next = this.applyDirtyEntries({...leftovers, ...stored});
      // * a save keeps the key the record is under, so it never switches the record's key mid passcode change.
      // * only a re-encrypt (`rekey`) moves the record to the active key
      const writeKey = encryptionKey ?? (!rekey && storedRecord ? storedRecord.key : undefined) ?? activeKey;
      const encryptedData = await EncryptedStorageLayer.encrypt(next, writeKey);
      const encryptionTime = performance.now();

      await this.writeRecord(encryptedData, writeKey);
      this.data = next;

      return {encryptedData, encryptionTime};
    });

    if(!written) {
      this.log.warn(`encrypted store ${this.encryptedStoreName} was cleared by another tab; dropping write`);
      this.refreshRecordState(null);
      this.data = {};
      this.dirtyEntries.clear();
      // * the saves waiting on this write must not resolve as persisted
      throw new Error(`Encrypted store ${this.encryptedStoreName} was cleared by another tab`);
    }

    this.dirtyEntries.clear();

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
   * Replaces the record with this instance's data, for the paths that restore it (`loadDecrypted`). The record is read
   * under the store lock, together with the encryption, and what another tab wrote since this one last saw it is kept
   */
  private async replaceIDB(previous: StoredData) {
    const replacement = this.data;

    await this.withStoreLock(async() => {
      const currentRevision = await this.readRecordRevision();
      const activeKey = await EncryptionKeyStore.get();
      const cachedRecordIsCurrent = currentRevision === this.recordRevision &&
        (this.recordState.kind !== 'present' || this.recordState.key === activeKey);
      // * a record that cannot be decrypted with this tab's keys is not replaced: another tab may have stored it under
      // * a key this tab no longer holds, and writing over it would lose that tab's data
      const storedRecord = cachedRecordIsCurrent ?
        (this.recordState.kind === 'present' ? {data: previous, key: this.recordState.key} : null) :
        await this.decryptRecord(await this.storage.get(EncryptedStorageLayer.STORAGE_KEY), false, activeKey);
      // * a record this tab saw and that is gone now was cleared by another tab: the replacement must not bring it back
      if(!storedRecord && this.recordState.kind === 'present') {
        this.recordRevision = currentRevision;
        this.refreshRecordState(null);
        this.log.warn(`encrypted store ${this.encryptedStoreName} was cleared by another tab`);
        throw new Error(`Encrypted store ${this.encryptedStoreName} was cleared by another tab`);
      }
      if(!cachedRecordIsCurrent) {
        this.recordRevision = currentRevision;
        this.refreshRecordState(storedRecord);
      }

      const stored = storedRecord?.data ?? null;
      const next = {...this.foreignEntries(stored, previous, replacement), ...replacement};
      const encryptedData = await EncryptedStorageLayer.encrypt(next);
      const writeKey = encryptedData ? await EncryptionKeyStore.get() : undefined;

      await this.writeRecord(encryptedData, writeKey);
      this.data = next;
    });

    this.dirtyEntries.clear();
  }

  /**
   * The entries of the stored record that the replacement leaves out, and that this tab did not hold as they are
   * stored now: they were written by another tab. An entry this tab held as it was, which the replacement leaves
   * out, is meant to go
   */
  private foreignEntries(stored: StoredData | null, previous: StoredData, replacement: StoredData) {
    const foreign: StoredData = {};
    if(!stored) return foreign;

    Object.entries(stored).forEach(([name, value]) => {
      if(Object.prototype.hasOwnProperty.call(replacement, name)) return;

      const heldAsStored = Object.prototype.hasOwnProperty.call(previous, name) &&
        JSON.stringify(previous[name]) === JSON.stringify(value);
      if(!heldAsStored) foreign[name] = value;
    });

    return foreign;
  }

  /**
   * Puts this instance's own changes over `base`: a set wins, a delete removes the entry
   */
  private applyDirtyEntries(base: StoredData) {
    this.dirtyEntries.forEach((entryName) => {
      if(Object.prototype.hasOwnProperty.call(this.data, entryName)) base[entryName] = this.data[entryName];
      else delete base[entryName];
    });

    return base;
  }

  private async writeRecord(encryptedData: Uint8Array | null, encryptionKey?: CryptoKey) {
    const revision = this.recordRevision + 1;
    if(encryptedData) {
      if(!encryptionKey) throw new Error(`Missing encryption key for encrypted store ${this.encryptedStoreName}`);
      await this.storage.save(
        [EncryptedStorageLayer.STORAGE_REVISION_KEY, EncryptedStorageLayer.STORAGE_KEY],
        [revision, encryptedData]
      );
      this.recordState = {kind: 'present', key: encryptionKey};
    } else {
      // * advance first so an interrupted clear can only force another refresh, never reuse stale cached data
      await this.storage.save(EncryptedStorageLayer.STORAGE_REVISION_KEY, revision);
      await this.storage.delete(EncryptedStorageLayer.STORAGE_KEY);
      this.recordState = {kind: 'unseen'};
    }
    this.recordRevision = revision;
  }

  private async readRecordRevision() {
    const revision = await this.storage.get(EncryptedStorageLayer.STORAGE_REVISION_KEY);
    if(revision === undefined || revision === null) return 0;
    if(typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
      throw new Error(`Invalid record revision in encrypted store ${this.encryptedStoreName}`);
    }
    return revision;
  }

  private refreshRecordState(record: DecryptedRecord | null) {
    if(record) this.recordState = {kind: 'present', key: record.key};
    else if(this.recordState.kind === 'present') this.recordState = {kind: 'cleared'};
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
  private async readRecord(allowPreviousKey = false): Promise<DecryptedRecord | null> {
    const storageData = await this.storage.get(EncryptedStorageLayer.STORAGE_KEY);
    if(storageData === null || storageData === undefined) return null;

    const activeKey = await EncryptionKeyStore.get();
    return this.decryptRecord(storageData, allowPreviousKey, activeKey);
  }

  /**
   * Decrypts the record as read from storage. Throws the same way as `readRecord`
   */
  private async decryptRecord(storageData: unknown, allowPreviousKey = false, activeKey?: CryptoKey): Promise<DecryptedRecord | null> {
    if(storageData === null || storageData === undefined) return null;
    if(!(storageData instanceof Uint8Array)) throw new Error('Stored data in encrypted store is not a Uint8Array');

    // * the active key first: another tab may have changed the passcode since this one last read the record.
    // * only a re-encrypt write may fall back to the key this tab last saw the record under, to finish a change in flight.
    // * all other reads fail closed when the active key cannot decrypt the record
    const key = activeKey ?? await EncryptionKeyStore.get();
    const previousKey = allowPreviousKey && this.recordState.kind === 'present' && this.recordState.key !== key ?
      this.recordState.key : undefined;
    const candidates = previousKey ? [key, previousKey] : [key];

    let firstError: unknown;
    for(const [index, key] of candidates.entries()) {
      try {
        // * preserve the bytes for a previous-key retry, but transfer the IDB copy directly when there is no retry
        const encryptedData = candidates.length > 1 && index === 0 ? storageData.slice() : storageData;
        const data = await EncryptedStorageLayer.decrypt(encryptedData, key);
        return {data, key};
      } catch(error) {
        const keyRole = index === 0 ? 'active key' : 'previous record key';
        this.log.error(`could not decrypt encrypted store ${this.encryptedStoreName} with ${keyRole}`, error);
        firstError ??= error;
      }
    }

    throw firstError;
  }

  private async loadFromIDB() {
    const hasStoreLock = typeof navigator !== 'undefined' && !!navigator.locks;
    const record = hasStoreLock ? await this.withStoreLock(async() => {
      this.recordRevision = await this.readRecordRevision();
      return this.readRecord();
    }) : await this.readRecord();
    if(!hasStoreLock) this.recordRevision = -1;
    this.refreshRecordState(record);
    this.data = record?.data ?? {};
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

      // nothing is pending, so the saves still waiting were persisted: the throttled write that would have settled
      // them is cancelled above
      await this.settlePendingSaves(async(): Promise<void> => undefined);
      const stateBeforeRead = this.recordState;
      const hasStoreLock = typeof navigator !== 'undefined' && !!navigator.locks;
      const {record, revision} = hasStoreLock ? await this.withStoreLock(async() => {
        const revision = await this.readRecordRevision();
        return {record: await this.readRecord(), revision};
      }) : {record: await this.readRecord(), revision: -1};
      this.recordRevision = revision;
      this.refreshRecordState(record);
      if(!record && stateBeforeRead.kind === 'present') {
        this.log.warn(`encrypted store was cleared by another tab: ${this.encryptedStoreName}`);
      }
      this.data = record?.data ?? {};
    });
  }

  public async reEncrypt(encryptionKey?: CryptoKey) {
    (this.saveToIDBThrottled as any).clear();
    await this.queueOperation(async() => {
      const requestedKey = encryptionKey ?? await EncryptionKeyStore.get();
      if(this.recordState.kind === 'cleared' && !this.dirtyEntries.size && !this.pendingSaves.length) return;
      // * saves often persist before callers re-encrypt; do not repeat an idle write under the same key
      if(!this.dirtyEntries.size && !this.pendingSaves.length && this.recordState.kind === 'present' &&
        this.recordState.key === requestedKey) return;

      await this.saveToIDB(encryptionKey, undefined, true);
    });
  }

  public async flush() {
    (this.saveToIDBThrottled as any).clear();
    await this.queueOperation(async() => {
      if(this.recordState.kind === 'cleared' && !this.dirtyEntries.size && !this.pendingSaves.length) return;
      if(!this.dirtyEntries.size && !this.pendingSaves.length) return;

      await this.saveToIDB();
    });
  }

  /**
   * Resolves once the write that persists this save has finished, and rejects when that write fails
   */
  public async save(entryName: string | string[], value: any | any[]): Promise<void> {
    await this.waitToLoad();

    const names = toArray(entryName);
    const values = toArray(value);

    await this.queueOperation(async() => {
      names.forEach((name, idx) => {
        this.data[name] = values[idx];
        this.dirtyEntries.add(name);
      });
    });

    const persisted = new Promise<void>((resolve, reject) => {
      this.pendingSaves.push({resolve, reject});
    });
    this.saveToIDBThrottled();
    await persisted;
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
        this.dirtyEntries.add(name);
      });
    });

    const persisted = new Promise<void>((resolve, reject) => {
      this.pendingSaves.push({resolve, reject});
    });
    this.saveToIDBThrottled();
    await persisted;
  }

  public async clear(): Promise<void> {
    (this.saveToIDBThrottled as any).clear();
    await this.waitToLoad();
    await this.queueOperation(async() => {
      // the saves waiting here are dropped with the record, so they must not resolve as persisted
      const droppedSaves = this.pendingSaves;
      this.pendingSaves = [];
      try {
        await this.withStoreLock(async() => {
          this.recordRevision = await this.readRecordRevision();
          await this.writeRecord(null);
          this.data = {};
          this.dirtyEntries.clear();
        });
      } catch(error) {
        droppedSaves.forEach((save) => save.reject(error));
        throw error;
      }

      droppedSaves.forEach((save) => save.reject(new Error('Encrypted store was cleared, the save is dropped')));
    });
  }
}
