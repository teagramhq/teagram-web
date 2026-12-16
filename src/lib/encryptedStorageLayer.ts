import {Database} from '@config/databases';
import DEBUG from '@config/debug';
import {getServerStoragePrefix} from '@config/serverContext';
import toArray from '@helpers/array/toArray';
import compareUint8Arrays from '@helpers/bytes/compareUint8Arrays';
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
type DecryptedRecord = {data: StoredData, key: CryptoKey, ciphertext: Uint8Array};
type RecordSnapshot = {revision: number, ciphertext: Uint8Array | null};
type EntrySnapshot = {present: boolean, value: string | undefined};
type FailedEntry =
  | {kind: 'pending', entry: EntrySnapshot}
  | {kind: 'retryable', entry: EntrySnapshot, base: EntrySnapshot, snapshot: RecordSnapshot};
export type EncryptedStorageSnapshot = RecordSnapshot & {data: StoredData};
const mergeReceiptBrand: unique symbol = Symbol('encrypted storage merge receipt');
export type EncryptedStorageMergeReceipt = {readonly [mergeReceiptBrand]: true};
type EncryptedStorageMergeReceiptData = {
  entries: {name: string, value: string | undefined}[];
  clearIfEmpty: boolean;
};
type RecordState =
  | {kind: 'unseen' | 'empty' | 'cleared', revision: number}
  | {kind: 'present', data: StoredData, revision: number, key: CryptoKey, ciphertext: Uint8Array};

const getEntrySnapshot = (data: StoredData | null, name: string): EntrySnapshot => {
  const present = !!data && Object.prototype.hasOwnProperty.call(data, name);
  return {present, value: present ? JSON.stringify(data[name]) : undefined};
};

const sameEntrySnapshot = (left: EntrySnapshot, right: EntrySnapshot) =>
  left.present === right.present && (!left.present || left.value === right.value);

const sameRecordSnapshot = (left: RecordSnapshot, right: RecordSnapshot) =>
  left.revision === right.revision &&
  ((left.ciphertext === null && right.ciphertext === null) ||
    (left.ciphertext !== null && right.ciphertext !== null && compareUint8Arrays(left.ciphertext, right.ciphertext)));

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
  private record: RecordState = {kind: 'unseen', revision: -1};
  private dirtyData: StoredData = {};
  private dirtyEntries = new Set<string>();
  private failedEntries = new Map<string, FailedEntry>();
  private mergeReceipts = new WeakMap<EncryptedStorageMergeReceipt, EncryptedStorageMergeReceiptData>();
  private log: Logger;

  private loadingDataPromise: Promise<StoredData>;
  private cancelLoadingData: (data: StoredData) => void;
  private clearingPromise: Promise<void>;
  private loadGeneration = 0;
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

  private static async encrypt(data: StoredData, encryptionKey?: CryptoKey): Promise<Uint8Array> {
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

  private assertCurrentGeneration(generation: number, action: string) {
    if(generation !== this.loadGeneration) {
      throw new Error(`Encrypted store ${this.encryptedStoreName} was cleared ${action}`);
    }
  }

  private getCachedData() {
    const data = this.record.kind === 'present' ? {...this.record.data} : {};
    const changedEntries = new Set([...this.dirtyEntries, ...this.failedEntries.keys()]);
    changedEntries.forEach((name) => {
      if(Object.prototype.hasOwnProperty.call(this.dirtyData, name)) data[name] = this.dirtyData[name];
      else delete data[name];
    });
    return data;
  }

  private getCachedRecord(snapshot: RecordSnapshot, key?: CryptoKey, data?: StoredData): DecryptedRecord | undefined {
    if(this.record.kind !== 'present' || !sameRecordSnapshot(snapshot, this.record) ||
      (key && this.record.key !== key)) return;

    return {
      data: {...(data ?? this.record.data)},
      key: this.record.key,
      ciphertext: this.record.ciphertext
    };
  }

  public loadEncrypted(): Promise<StoredData> {
    if(this.clearingPromise) return this.clearingPromise.then(() => this.getCachedData());
    if(this.record.kind !== 'unseen') return Promise.resolve(this.getCachedData());
    if(this.loadingDataPromise) return this.loadingDataPromise;

    const generation = this.loadGeneration;
    let cancelLoadingData: (data: StoredData) => void;
    const invalidated = new Promise<StoredData>((resolve) => cancelLoadingData = resolve);
    const loadingDataPromise = Promise.race([this.loadFromIDB(generation), invalidated]);
    this.loadingDataPromise = loadingDataPromise;
    this.cancelLoadingData = cancelLoadingData;
    loadingDataPromise.then(
      () => {
        if(this.loadingDataPromise === loadingDataPromise) {
          this.loadingDataPromise = undefined;
          this.cancelLoadingData = undefined;
        }
      },
      () => {
        if(this.loadingDataPromise === loadingDataPromise) {
          this.loadingDataPromise = undefined;
          this.cancelLoadingData = undefined;
        }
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
    const generation = this.loadGeneration;
    await this.waitToLoad();
    this.assertCurrentGeneration(generation, 'before the replacement');

    await this.queueOperation(async() => {
      this.assertCurrentGeneration(generation, 'before the replacement');

      this.log('loading decrypted');
      const previousData = this.getCachedData();
      const previousWasPresent = this.record.kind === 'present';
      const previousDirtyData = this.dirtyData;
      const previousDirtyEntries = this.dirtyEntries;
      const previousFailedEntries = this.failedEntries;
      this.dirtyData = {...data};
      this.dirtyEntries = new Set([...Object.keys(previousData), ...Object.keys(data)]);
      this.failedEntries = new Map();
      await this.replaceIDB(previousData, generation).catch((error) => {
        // * a replacement that observed a remote clear must not restore its stale cache
        const clearedWhileReplacing = generation !== this.loadGeneration ||
          (previousWasPresent && this.record.kind === 'cleared');
        if(clearedWhileReplacing) {
          this.dirtyData = {};
          this.dirtyEntries.clear();
          this.failedEntries.clear();
        } else {
          this.dirtyData = previousDirtyData;
          this.dirtyEntries = previousDirtyEntries;
          this.failedEntries = previousFailedEntries;
        }
        throw error;
      });
    });
  }

  /**
   * Folds data that was left in the unencrypted store into this one. \
   * The already encrypted values win, they are the newer ones
   */
  public async mergeDecrypted(data: StoredData) {
    const generation = this.loadGeneration;
    await this.ensureLoaded();
    this.assertCurrentGeneration(generation, 'during passcode migration');

    return this.queueOperation(async() => {
      this.assertCurrentGeneration(generation, 'during passcode migration');

      this.log('merging decrypted');
      const result = await this.saveToIDB(undefined, data);
      const receipt = Object.freeze({[mergeReceiptBrand]: true}) as EncryptedStorageMergeReceipt;
      this.mergeReceipts.set(receipt, {
        entries: result?.mergeEntries ?? [],
        clearIfEmpty: result?.clearIfEmpty ?? false
      });
      return receipt;
    });
  }

  public async rollbackMergeDecrypted(receipt: EncryptedStorageMergeReceipt | undefined, copiedEntries: {name: string, value: string | undefined}[] = []) {
    const receiptData = receipt ? this.mergeReceipts.get(receipt) : undefined;
    if(receipt && !receiptData) throw new Error(`Invalid encrypted storage merge receipt for ${this.encryptedStoreName}`);
    const entriesToRestore = [...(receiptData?.entries ?? []), ...copiedEntries];
    if(!entriesToRestore.length && !receiptData?.clearIfEmpty) return;

    await this.queueOperation(async() => {
      const activeKey = await EncryptionKeyStore.get();
      await this.withStoreLock(async() => {
        const snapshot = await this.readRecordSnapshot();
        if(!snapshot.ciphertext) {
          this.refreshRecordState(null, snapshot.revision);
          return;
        }

        const storedRecord = this.getCachedRecord(snapshot, activeKey) ??
          await this.decryptRecord(snapshot.ciphertext, false, activeKey);

        const next = {...storedRecord.data};
        const entriesToRemove = entriesToRestore.filter(({name, value}) =>
          Object.prototype.hasOwnProperty.call(next, name) && JSON.stringify(next[name]) === value
        );
        if(!entriesToRemove.length) {
          if(receiptData?.clearIfEmpty && !Object.keys(next).length) {
            await this.writeRecord(null, undefined, snapshot.revision);
            this.record = {kind: 'empty', revision: this.record.revision};
            return;
          }

          this.refreshRecordState(storedRecord, snapshot.revision);
          return;
        }

        entriesToRemove.forEach(({name}) => delete next[name]);
        if(receiptData?.clearIfEmpty && !Object.keys(next).length) {
          await this.writeRecord(null, undefined, snapshot.revision);
          this.record = {kind: 'empty', revision: this.record.revision};
          return;
        }
        const encryptedData = await EncryptedStorageLayer.encrypt(next, storedRecord.key);
        await this.writeRecord(encryptedData, storedRecord.key, snapshot.revision, next);
      });
    });
    if(receipt) this.mergeReceipts.delete(receipt);
  }

  public async readDecryptedSnapshot(): Promise<EncryptedStorageSnapshot> {
    await this.queueOperation(async() => {
      if(!this.dirtyEntries.size && !this.pendingSaves.length) return;
      await this.saveToIDB();
    });
    const {snapshot, record} = await this.readCurrentRecord();
    return {
      ...snapshot,
      ciphertext: snapshot.ciphertext?.slice() ?? null,
      data: record?.data ?? {}
    };
  }

  public async clearIfUnchanged(expected: Pick<EncryptedStorageSnapshot, 'revision' | 'ciphertext'>) {
    await this.queueOperation(async() => {
      if(this.dirtyEntries.size) await this.saveToIDB();
      else await this.settlePendingSaves(async(): Promise<void> => undefined);

      let droppedSaves: typeof this.pendingSaves = [];
      try {
        await this.withStoreLock(async() => {
          const current = await this.readRecordSnapshot();
          const unchanged = sameRecordSnapshot(current, expected);
          if(!unchanged) {
            throw new Error(`Encrypted store ${this.encryptedStoreName} changed during passcode removal`);
          }

          droppedSaves = this.pendingSaves;
          this.pendingSaves = [];
          await this.writeRecord(null, undefined, current.revision);
          this.record = {kind: 'empty', revision: this.record.revision};
          this.dirtyData = {};
          this.dirtyEntries.clear();
          this.failedEntries.clear();
        });
      } catch(error) {
        droppedSaves.forEach((save) => save.reject(error));
        throw error;
      }

      droppedSaves.forEach((save) => save.reject(new Error('Encrypted store was cleared, the save is dropped')));
    });
  }

  private waitToLoad() {
    if(this.clearingPromise) return this.clearingPromise;
    if(this.loadingDataPromise) return this.loadingDataPromise;
  }

  /**
   * Read-modify-write under the store lock: the record is read as it is stored now, and only the entries this tab
   * changed are put over it. Entries this tab did not touch never come from its cache, so a write from another tab
   * is kept, and a delete stays a delete
   */
  private saveToIDB = (encryptionKey?: CryptoKey, leftovers?: StoredData, rekey = false, retryFailed = false) => {
    return this.settlePendingSaves(() => this.writeToIDB(encryptionKey, leftovers, rekey, retryFailed)).catch((error) => {
      const cachedData = this.getCachedData();
      this.dirtyEntries.forEach((name) => {
        if(!this.failedEntries.has(name)) {
          this.failedEntries.set(name, {kind: 'pending', entry: getEntrySnapshot(cachedData, name)});
        }
      });
      this.dirtyEntries.clear();
      throw error;
    });
  };

  private rememberFailedEntries(snapshot: RecordSnapshot, base: StoredData | null) {
    const cachedData = this.getCachedData();
    this.dirtyEntries.forEach((name) => {
      this.failedEntries.set(name, {
        kind: 'retryable',
        entry: getEntrySnapshot(cachedData, name),
        base: getEntrySnapshot(base, name),
        snapshot: {revision: snapshot.revision, ciphertext: snapshot.ciphertext?.slice() ?? null}
      });
    });
  }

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

  private writeToIDB = async(encryptionKey?: CryptoKey, leftovers?: StoredData, rekey = false, retryFailed = false) => {
    const generation = this.loadGeneration;
    await this.waitToLoad();
    this.assertCurrentGeneration(generation, 'before the write');

    const startTime = performance.now();
    const activeKey = await EncryptionKeyStore.get();
    this.assertCurrentGeneration(generation, 'before the write');
    let failedSnapshot: RecordSnapshot | null = null;
    let failedBase: StoredData | null = null;
    let failedBaseKnown = false;

    let written: {
      encryptedData: Uint8Array;
      encryptionTime: number;
      mergeEntries: {name: string, value: string | undefined}[];
      clearIfEmpty: boolean;
      persistedEntries: string[];
    } | undefined;
    try {
      written = await this.withStoreLock(async() => {
        this.assertCurrentGeneration(generation, 'before the write');

        const snapshot = await this.readRecordSnapshot();
        const snapshotForRetry = {revision: snapshot.revision, ciphertext: snapshot.ciphertext?.slice() ?? null};
        failedSnapshot = snapshotForRetry;
        let storedRecord: DecryptedRecord | null = null;
        if(snapshot.ciphertext) {
          const cachedRecord = this.getCachedRecord(snapshot);
          if(cachedRecord) {
            failedBase = cachedRecord.data;
            failedBaseKnown = true;
          }
          storedRecord = cachedRecord?.key === activeKey ? cachedRecord :
            await this.decryptRecord(snapshot.ciphertext, rekey, activeKey);
        }
        const recordWasCleared = this.record.kind === 'present' || this.record.kind === 'cleared';
        if(!snapshot.ciphertext && recordWasCleared) {
          this.failedEntries.clear();
          this.refreshRecordState(null, snapshot.revision);
          return;
        }

        const stored = storedRecord?.data ?? null;
        failedBase = stored ?? {};
        failedBaseKnown = true;
        const base = {...leftovers, ...stored};
        const retriedEntries: string[] = [];
        if(retryFailed) {
          for(const [name, failed] of this.failedEntries) {
            if(this.dirtyEntries.has(name) || failed.kind !== 'retryable' ||
              !sameRecordSnapshot(failed.snapshot, snapshotForRetry) ||
              !sameEntrySnapshot(getEntrySnapshot(stored, name), failed.base)) {
              this.failedEntries.delete(name);
              continue;
            }

            if(failed.entry.present) {
              base[name] = failed.entry.value === undefined ? undefined : JSON.parse(failed.entry.value);
            } else {
              delete base[name];
            }
            retriedEntries.push(name);
          }
        }

        const mergeEntries = leftovers ? Object.keys(leftovers)
          .filter((name) => !Object.prototype.hasOwnProperty.call(stored ?? {}, name) && !this.dirtyEntries.has(name))
          .map((name) => ({name, value: JSON.stringify(leftovers[name])})) : [];
        if(retryFailed && !this.dirtyEntries.size && !mergeEntries.length && !retriedEntries.length) {
          this.refreshRecordState(storedRecord, snapshot.revision);
          return;
        }

        const next = this.applyDirtyEntries(base);
        // * a save keeps the key the record is under, so it never switches the record's key mid passcode change.
        // * only a re-encrypt (`rekey`) moves the record to the active key
        const writeKey = encryptionKey ?? (!rekey && storedRecord ? storedRecord.key : undefined) ?? activeKey;
        const encryptedData = await EncryptedStorageLayer.encrypt(next, writeKey);
        const encryptionTime = performance.now();
        const persistedEntries = [...this.dirtyEntries, ...retriedEntries];

        await this.writeRecord(encryptedData, writeKey, snapshot.revision, next);
        retriedEntries.forEach((name) => this.failedEntries.delete(name));

        return {encryptedData, encryptionTime, mergeEntries, clearIfEmpty: !snapshot.ciphertext && !this.dirtyEntries.size, persistedEntries};
      });
    } catch(error) {
      if(failedSnapshot && failedBaseKnown) this.rememberFailedEntries(failedSnapshot, failedBase);
      throw error;
    }

    this.assertCurrentGeneration(generation, 'before the write');

    if(!written) {
      this.log.warn(`encrypted store ${this.encryptedStoreName} was cleared by another tab; dropping write`);
      if(retryFailed && !rekey && !this.dirtyEntries.size) {
        this.failedEntries.clear();
        return;
      }
      this.dirtyEntries.clear();
      // * the saves waiting on this write must not resolve as persisted
      throw new Error(`Encrypted store ${this.encryptedStoreName} was cleared by another tab`);
    }

    written.persistedEntries.forEach((name) => delete this.dirtyData[name]);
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

    return written;
  };

  /**
   * Replaces the record with this instance's data, for the paths that restore it (`loadDecrypted`). The record is read
   * under the store lock, together with the encryption, and what another tab wrote since this one last saw it is kept
   */
  private async replaceIDB(previous: StoredData, generation: number) {
    const replacement = this.getCachedData();
    const activeKey = await EncryptionKeyStore.get();
    this.assertCurrentGeneration(generation, 'before the replacement');

    await this.withStoreLock(async() => {
      this.assertCurrentGeneration(generation, 'before the replacement');

      const snapshot = await this.readRecordSnapshot();
      // * a record that cannot be decrypted with this tab's keys is not replaced: another tab may have stored it under
      // * a key this tab no longer holds, and writing over it would lose that tab's data
      let storedRecord: DecryptedRecord | null = null;
      if(snapshot.ciphertext) {
        storedRecord = this.getCachedRecord(snapshot, activeKey, previous) ??
          await this.decryptRecord(snapshot.ciphertext, false, activeKey);
      }
      // * a record this tab saw and that is gone now was cleared by another tab: the replacement must not bring it back
      const recordWasCleared = this.record.kind === 'present';
      if(!snapshot.ciphertext && recordWasCleared) {
        this.refreshRecordState(null, snapshot.revision);
        this.log.warn(`encrypted store ${this.encryptedStoreName} was cleared by another tab`);
        throw new Error(`Encrypted store ${this.encryptedStoreName} was cleared by another tab`);
      }

      const stored = storedRecord?.data ?? null;
      const next = this.applyReplacement(stored, previous, replacement);
      const encryptedData = await EncryptedStorageLayer.encrypt(next, activeKey);
      this.assertCurrentGeneration(generation, 'before the replacement');

      await this.writeRecord(encryptedData, activeKey, snapshot.revision, next);
    });

    this.dirtyEntries.clear();
    this.failedEntries.clear();
    this.dirtyData = {};
  }

  /**
   * The entries of the stored record that the replacement leaves out, and that this tab did not hold as they are
   * stored now: they were written by another tab. An entry this tab held as it was, which the replacement leaves
   * out, is meant to go
   */
  private applyReplacement(stored: StoredData | null, previous: StoredData, replacement: StoredData) {
    const next = {...stored};
    const names = new Set([...Object.keys(previous), ...Object.keys(replacement)]);
    names.forEach((name) => {
      const wasPresent = Object.prototype.hasOwnProperty.call(previous, name);
      const isPresent = Object.prototype.hasOwnProperty.call(replacement, name);
      const unchanged = wasPresent === isPresent &&
        (!wasPresent || JSON.stringify(previous[name]) === JSON.stringify(replacement[name]));
      if(unchanged) return;

      const isStored = Object.prototype.hasOwnProperty.call(next, name);
      const stillPrevious = isStored === wasPresent &&
        (!wasPresent || JSON.stringify(next[name]) === JSON.stringify(previous[name]));
      if(!stillPrevious) return;

      if(isPresent) next[name] = replacement[name];
      else delete next[name];
    });

    return next;
  }

  /**
   * Puts this instance's own changes over `base`: a set wins, a delete removes the entry
   */
  private applyDirtyEntries(base: StoredData) {
    this.dirtyEntries.forEach((entryName) => {
      if(Object.prototype.hasOwnProperty.call(this.dirtyData, entryName)) base[entryName] = this.dirtyData[entryName];
      else delete base[entryName];
    });

    return base;
  }

  private async writeRecord(
    encryptedData: Uint8Array | null,
    encryptionKey: CryptoKey | undefined,
    currentRevision: number,
    data: StoredData = {}
  ) {
    const revision = currentRevision + 1;
    if(encryptedData) {
      if(!encryptionKey) throw new Error(`Missing encryption key for encrypted store ${this.encryptedStoreName}`);
      await this.storage.save(
        [EncryptedStorageLayer.STORAGE_REVISION_KEY, EncryptedStorageLayer.STORAGE_KEY],
        [revision, encryptedData]
      );
    } else {
      await this.storage.delete(EncryptedStorageLayer.STORAGE_KEY);
      await this.storage.save(EncryptedStorageLayer.STORAGE_REVISION_KEY, revision);
    }

    this.record = encryptedData && encryptionKey ?
      {kind: 'present', data, revision, key: encryptionKey, ciphertext: encryptedData} :
      {kind: 'cleared', revision};
  }

  private async readRecordSnapshot(): Promise<RecordSnapshot> {
    const [storedRevision, storedCiphertext] = await this.storage.get<unknown>([
      EncryptedStorageLayer.STORAGE_REVISION_KEY,
      EncryptedStorageLayer.STORAGE_KEY
    ]) as [unknown, unknown];
    const revision = storedRevision === undefined || storedRevision === null ? 0 : storedRevision;
    if(typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
      throw new Error(`Invalid record revision in encrypted store ${this.encryptedStoreName}`);
    }
    let ciphertext: Uint8Array | null;
    if(storedCiphertext === undefined || storedCiphertext === null) {
      ciphertext = null;
    } else if(storedCiphertext instanceof Uint8Array) {
      ciphertext = storedCiphertext;
    } else {
      throw new Error(`Stored data in encrypted store ${this.encryptedStoreName} is not a Uint8Array`);
    }

    return {revision, ciphertext};
  }

  private refreshRecordState(record: DecryptedRecord | null, revision: number) {
    if(record) {
      this.record = {
        kind: 'present',
        data: record.data,
        revision,
        key: record.key,
        ciphertext: record.ciphertext
      };
    } else if(this.record.kind === 'present' || this.record.kind === 'cleared') {
      this.record = {kind: 'cleared', revision};
    } else {
      this.record = {kind: 'empty', revision};
    }
  }

  private queueOperation<Result>(operation: () => Promise<Result>) {
    const result = this.saveQueue.then(operation);
    this.saveQueue = result.then((): void => undefined, (): void => undefined);
    return result;
  }

  private queueSaveToIDB = async() => {
    await this.queueOperation(async() => {
      if(!this.dirtyEntries.size && !this.pendingSaves.length) return;
      await this.saveToIDB();
    });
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

  private async readCurrentRecord() {
    const hasStoreLock = typeof navigator !== 'undefined' && !!navigator.locks;
    const readSnapshot = () => hasStoreLock ? this.withStoreLock(() => this.readRecordSnapshot()) : this.readRecordSnapshot();
    let snapshot = await readSnapshot();
    if(!snapshot.ciphertext) return {snapshot, record: null as DecryptedRecord | null};

    // Key readiness can block while a user unlocks. Never hold the cross-tab lock while waiting for it.
    const activeKey = await EncryptionKeyStore.get();
    snapshot = await readSnapshot();
    const record = snapshot.ciphertext ? await this.decryptRecord(snapshot.ciphertext.slice(), false, activeKey) : null;
    return {snapshot, record};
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
    const previousKey = allowPreviousKey && this.record.kind === 'present' && this.record.key !== key ?
      this.record.key : undefined;
    const candidates = previousKey ? [key, previousKey] : [key];
    const ciphertext = storageData.slice();

    let lastError: unknown;
    for(const [index, key] of candidates.entries()) {
      try {
        // * preserve the cached bytes while transferring the IDB copy directly to the crypto worker
        const encryptedData = candidates.length > 1 && index === 0 ? storageData.slice() : storageData;
        const data = await EncryptedStorageLayer.decrypt(encryptedData, key);
        return {data, key, ciphertext};
      } catch(error) {
        const keyRole = index === 0 ? 'active key' : 'previous record key';
        lastError = error;
        const message = `could not decrypt encrypted store ${this.encryptedStoreName} with ${keyRole}`;
        if(index === 0 && candidates.length > 1) this.log.warn(message, error);
        else if(index === candidates.length - 1) this.log.error(message, error);
      }
    }

    const error = new Error(`Encrypted store ${this.encryptedStoreName} could not be decrypted. The passcode may have changed in another tab; reload this tab.`);
    (error as Error & {cause?: unknown}).cause = lastError;
    throw error;
  }

  private async loadFromIDB(generation: number) {
    const {snapshot, record} = await this.readCurrentRecord();
    if(generation !== this.loadGeneration) {
      if(this.clearingPromise) await this.clearingPromise;
      return this.getCachedData();
    }
    this.refreshRecordState(record, snapshot.revision);
    return this.getCachedData();
  }

  private async refreshFromIDB() {
    (this.saveToIDBThrottled as any).clear();
    const generation = this.loadGeneration;
    await this.queueOperation(async() => {
      if(generation !== this.loadGeneration) return;

      // with changes of its own pending, the save reads the record and puts them over it
      if(this.dirtyEntries.size) {
        await this.saveToIDB();
        return;
      }

      if(this.failedEntries.size) {
        const names = Array.from(this.failedEntries.keys()).join(', ');
        this.log.warn(`discarding failed entries for encrypted store ${this.encryptedStoreName} during refresh: ${names}`);
      }
      this.failedEntries.clear();
      this.dirtyData = {};

      // nothing is pending, so the saves still waiting were persisted: the throttled write that would have settled
      // them is cancelled above
      await this.settlePendingSaves(async(): Promise<void> => undefined);
      const stateBeforeRead = this.record.kind;
      const {snapshot, record} = await this.readCurrentRecord();
      if(generation !== this.loadGeneration) return;

      this.refreshRecordState(record, snapshot.revision);
      const recordWasCleared = !record && stateBeforeRead === 'present';
      if(recordWasCleared) {
        this.log.warn(`encrypted store ${this.encryptedStoreName} was cleared by another tab`);
      }
    });
  }

  public async reEncrypt(encryptionKey?: CryptoKey) {
    (this.saveToIDBThrottled as any).clear();
    const generation = this.loadGeneration;
    await this.queueOperation(async() => {
      if(generation !== this.loadGeneration) return;
      const requestedKey = encryptionKey ?? await EncryptionKeyStore.get();
      if(generation !== this.loadGeneration) return;
      // * saves often persist before callers re-encrypt; do not repeat an idle write under the same key
      if(!this.dirtyEntries.size && !this.pendingSaves.length && this.record.kind === 'present' &&
        this.record.key === requestedKey) return;

      await this.saveToIDB(encryptionKey, undefined, true);
    });
  }

  public async flush() {
    (this.saveToIDBThrottled as any).clear();
    const generation = this.loadGeneration;
    await this.queueOperation(async() => {
      if(generation !== this.loadGeneration) return;
      if(this.record.kind === 'cleared' && !this.dirtyEntries.size && !this.pendingSaves.length && !this.failedEntries.size) return;
      if(!this.dirtyEntries.size && !this.pendingSaves.length && !this.failedEntries.size) return;

      await this.saveToIDB(undefined, undefined, false, true);
    });
  }

  /**
   * Resolves once the write that persists this save has finished, and rejects when that write fails
   */
  public async save(entryName: string | string[], value: any | any[]): Promise<void> {
    const generation = this.loadGeneration;
    await this.waitToLoad();
    this.assertCurrentGeneration(generation, 'before the save');

    const names = toArray(entryName);
    const values = toArray(value);

    await this.queueOperation(async() => {
      this.assertCurrentGeneration(generation, 'before the save');

      names.forEach((name, idx) => {
        this.dirtyData[name] = values[idx];
        this.dirtyEntries.add(name);
        this.failedEntries.delete(name);
      });
    });
    this.assertCurrentGeneration(generation, 'before the save');

    const persisted = new Promise<void>((resolve, reject) => {
      this.pendingSaves.push({resolve, reject});
    });
    this.saveToIDBThrottled();
    await persisted;
  }

  public async get<T>(entryNames: string[], useCache = true): Promise<T[]> {
    await this.waitToLoad();
    if(!useCache) await this.refreshFromIDB();

    const data = this.getCachedData();
    return entryNames.map((entryName) => data[entryName]);
  }

  public async getAllEntries(): Promise<IDBStorage.Entries> {
    await this.waitToLoad();

    return Object.entries(this.getCachedData());
  }

  public async getAll<T>(): Promise<T[]> {
    await this.waitToLoad();

    return Object.values(this.getCachedData());
  }

  public async getAllKeys(): Promise<IDBValidKey[]> {
    await this.waitToLoad();

    return Object.keys(this.getCachedData());
  }

  public async delete(entryName: string | string[]): Promise<void> {
    const generation = this.loadGeneration;
    await this.waitToLoad();
    this.assertCurrentGeneration(generation, 'before the delete');

    const names = toArray(entryName);
    await this.queueOperation(async() => {
      this.assertCurrentGeneration(generation, 'before the delete');

      names.forEach(name => {
        delete this.dirtyData[name];
        this.dirtyEntries.add(name);
        this.failedEntries.delete(name);
      });
    });
    this.assertCurrentGeneration(generation, 'before the delete');

    const persisted = new Promise<void>((resolve, reject) => {
      this.pendingSaves.push({resolve, reject});
    });
    this.saveToIDBThrottled();
    await persisted;
  }

  public async clear(): Promise<void> {
    (this.saveToIDBThrottled as any).clear();
    this.loadGeneration++;
    this.loadingDataPromise = undefined;
    const cancelLoadingData = this.cancelLoadingData;
    this.cancelLoadingData = undefined;
    const clearingPromise = (async() => {
      // the saves waiting here are dropped with the record, so they must not resolve as persisted
      const droppedSaves = this.pendingSaves;
      this.pendingSaves = [];
      try {
        await this.withStoreLock(async() => {
          const snapshot = await this.readRecordSnapshot();
          await this.writeRecord(null, undefined, snapshot.revision);
          this.record = {kind: 'empty', revision: this.record.revision};
          this.dirtyData = {};
          this.dirtyEntries.clear();
          this.failedEntries.clear();
        });
      } catch(error) {
        droppedSaves.forEach((save) => save.reject(error));
        throw error;
      }

      droppedSaves.forEach((save) => save.reject(new Error('Encrypted store was cleared, the save is dropped')));
    })();
    this.clearingPromise = clearingPromise;
    clearingPromise.then(
      () => cancelLoadingData?.(this.getCachedData()),
      () => cancelLoadingData?.(this.getCachedData())
    ).then(() => {
      if(this.clearingPromise === clearingPromise) this.clearingPromise = undefined;
    });
    await clearingPromise;
  }
}
