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
import {isPasscodeStorageEnabledPersisted, withPasscodeStorageMigrationLock} from '@lib/passcode/storageMigrationLock';


export interface StorageLayer {
  save: (entryName: string | string[], value: any | any[], migrationLockHeld?: boolean) => Promise<unknown>;
  get: <T>(entryNames: string[]) => Promise<T[]>;
  getAllEntries: () => Promise<IDBStorage.Entries>;
  getAll: <T>() => Promise<T[]>;
  getAllKeys: () => Promise<IDBValidKey[]>;
  delete: (entryName: string | string[]) => Promise<void>;
  clear: () => Promise<void>;
};

type StoredData = Record<string, any>;
type DecryptedRecord = {data: StoredData, key: CryptoKey, ciphertext: Uint8Array};
type RecordSnapshot = {
  revision: number;
  clearEpoch: number;
  ciphertext: Uint8Array | null;
  storedEntries: IDBStorage.EntryState[];
};
type EntrySnapshot = {present: false} | {present: true, value: string | undefined};
type PendingChange = {present: true, value: any} | {present: false};
type FailedEntry = {
  entry: EntrySnapshot;
  base: EntrySnapshot;
  baseRevision: number | undefined;
  baseCiphertext: Uint8Array | null | undefined;
  clearEpoch: number;
};
type CachedRecord = Pick<DecryptedRecord, 'data' | 'key'>;
export type EncryptedStorageSnapshot = {
  revision: number;
  clearEpoch: number;
  ciphertext: Uint8Array | null;
  data: StoredData;
};
const mergeReceiptBrand: unique symbol = Symbol('encrypted storage merge receipt');
export type EncryptedStorageMergeReceipt = {readonly [mergeReceiptBrand]: true};
type EncryptedStorageMergeReceiptData = {
  entries: {name: string, value: string | undefined}[];
  clearIfEmpty: boolean;
};
type RecordState =
  | {kind: 'unseen'}
  | {kind: 'empty' | 'cleared', revision: number, clearEpoch: number}
  | {kind: 'present', data: StoredData, revision: number, clearEpoch: number, key: CryptoKey, ciphertext: Uint8Array};

export class EncryptedStorageWriteConflictError extends Error {
  constructor(encryptedStoreName: string) {
    super(`Encrypted store ${encryptedStoreName} changed while writing`);
    this.name = 'EncryptedStorageWriteConflictError';
  }
}

// Entry names such as __proto__ must remain ordinary keys when we overlay changes.
const copyStoredData = (...sources: (StoredData | null | undefined)[]): StoredData =>
  Object.assign(Object.create(null), ...sources);

const getEntrySnapshot = (data: StoredData | null, name: string): EntrySnapshot => {
  const present = !!data && Object.prototype.hasOwnProperty.call(data, name);
  return present ? {present: true, value: JSON.stringify(data[name])} : {present: false};
};

const sameEntrySnapshot = (left: EntrySnapshot, right: EntrySnapshot) => {
  if(!left.present || !right.present) return left.present === right.present;
  return left.value === right.value;
};

const sameCiphertextSnapshot = (left: Uint8Array | null | undefined, right: Uint8Array | null) => {
  if(left === undefined) return false;
  if(left === null || right === null) return left === right;
  return compareUint8Arrays(left, right);
};

const sameRecordSnapshot = (
  left: Pick<RecordSnapshot, 'revision' | 'clearEpoch' | 'ciphertext'>,
  right: Pick<RecordSnapshot, 'revision' | 'clearEpoch' | 'ciphertext'>
) =>
  left.revision === right.revision &&
  left.clearEpoch === right.clearEpoch &&
  ((left.ciphertext === null && right.ciphertext === null) ||
    (left.ciphertext !== null && right.ciphertext !== null && compareUint8Arrays(left.ciphertext, right.ciphertext)));

export default class EncryptedStorageLayer<T extends Database<any>> implements StorageLayer
{
  private static STORAGE_KEY = 'data';
  private static STORAGE_REVISION_KEY = 'data_revision';
  private static STORAGE_CLEAR_EPOCH_KEY = 'data_clear_epoch';
  // private static STORAGE_THROTTLE_TIME_MS = 250;
  /**
   * Having a delay here can break the app after logout, due to the fact that some updates might be queued in here before the
   * storages were disabled, and after the timeout it will save the data anyway (that might have been cleared for logout)
   */
  private static STORAGE_THROTTLE_TIME_MS = 0;

  private static instances = new Map<string, EncryptedStorageLayer<Database<any>>>();

  private storage: IDBStorage<T>;
  private record: RecordState = {kind: 'unseen'};
  private pendingChanges = new Map<string, PendingChange>();
  private pendingClearEpoch = 0;
  private failedEntries = new Map<string, FailedEntry>();
  private mergeReceipts = new WeakMap<EncryptedStorageMergeReceipt, EncryptedStorageMergeReceiptData>();
  // Keep each cached payload tied to its ciphertext without exposing bytes through getCachedRecord.
  private cachedRecords = new WeakMap<CachedRecord, DecryptedRecord>();
  private log: Logger;

  private loadingDataPromise: Promise<void>;
  private cancelLoadingData: () => void;
  private clearingPromise: Promise<void>;
  private loadGeneration = 0;
  // * Separates saves queued before a remote clear from new saves issued after it
  private remoteClearGeneration = 0;
  private hasLoadedData = false;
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
      return Promise.reject(new Error(
        `Web Locks are required to write encrypted store ${this.encryptedStoreName}. ` +
        'This browser does not support Web Locks. Update your browser; encrypted saves remain disabled until Web Locks are available.'
      ));
    }

    return navigator.locks.request(this.storeLockName, callback);
  }

  private assertCurrentGeneration(generation: number, action: string) {
    if(generation !== this.loadGeneration) {
      throw new Error(`Encrypted store ${this.encryptedStoreName} was cleared ${action}`);
    }
  }

  private assertCurrentRemoteClearGeneration(generation: number, action: string) {
    if(generation !== this.remoteClearGeneration) {
      const revision = this.record.kind === 'unseen' ? 'unread' : this.record.revision;
      throw new Error(`Encrypted store ${this.encryptedStoreName} was cleared by another tab ${action} ` +
        `(revision ${revision}; this tab had loaded data: ${this.hasLoadedData})`);
    }
  }

  private getCachedData() {
    const data = copyStoredData(this.record.kind === 'present' ? this.record.data : undefined);
    const changedEntries = new Set([...this.pendingChanges.keys(), ...this.failedEntries.keys()]);
    changedEntries.forEach((name) => {
      const pending = this.pendingChanges.get(name);
      if(pending) {
        if(pending.present) data[name] = pending.value;
        else delete data[name];
        return;
      }

      const failed = this.failedEntries.get(name);
      if(failed?.entry.present) {
        data[name] = failed.entry.value === undefined ? undefined : JSON.parse(failed.entry.value);
      } else {
        delete data[name];
      }
    });
    return data;
  }

  private getCachedEntry(name: string) {
    const pending = this.pendingChanges.get(name);
    if(pending) return pending.present ? pending.value : undefined;

    const failed = this.failedEntries.get(name);
    if(failed) return failed.entry.present && failed.entry.value !== undefined ? JSON.parse(failed.entry.value) : undefined;

    if(this.record.kind !== 'present' || !Object.prototype.hasOwnProperty.call(this.record.data, name)) return;
    return this.record.data[name];
  }

  private discardFailedEntries(action: string) {
    if(!this.failedEntries.size) return;

    const names = Array.from(this.failedEntries.keys()).join(', ');
    this.log.warn(`discarding failed entries for encrypted store ${this.encryptedStoreName} ${action}: ${names}`);
    this.failedEntries.clear();
  }

  private getRecordClearEpoch() {
    return this.record.kind === 'unseen' ? 0 : this.record.clearEpoch;
  }

  private discardFailedEntriesFromOlderClearEpoch(clearEpoch: number, action = 'during refresh') {
    const staleNames = Array.from(this.failedEntries)
    .filter(([, failed]) => failed.clearEpoch < clearEpoch)
    .map(([name]) => name);
    if(!staleNames.length) return;

    this.log.warn(
      `discarding failed entries for encrypted store ${this.encryptedStoreName} ${action} from an older clear epoch: ${staleNames.join(', ')}`
    );
    staleNames.forEach((name) => {
      this.failedEntries.delete(name);
    });
  }

  private discardAbsentFailedEntriesWithChangedBase(
    snapshot: RecordSnapshot,
    compareCiphertext: (left: Uint8Array | null | undefined, right: Uint8Array | null) => boolean
  ) {
    const staleNames = Array.from(this.failedEntries)
    .filter(([, failed]) => failed.entry.present && !failed.base.present && (
      failed.baseRevision !== snapshot.revision ||
      failed.clearEpoch !== snapshot.clearEpoch ||
      !compareCiphertext(failed.baseCiphertext, snapshot.ciphertext)
    ))
    .map(([name]) => name);
    if(!staleNames.length) return;

    this.log.warn(
      `discarding failed entries for encrypted store ${this.encryptedStoreName} because their absent base changed: ${staleNames.join(', ')}`
    );
    staleNames.forEach((name) => {
      this.failedEntries.delete(name);
    });
  }

  private getCachedRecord(snapshot: RecordSnapshot, key?: CryptoKey): CachedRecord | undefined {
    if(this.record.kind !== 'present' || !sameRecordSnapshot(snapshot, this.record) ||
      (key && this.record.key !== key)) return;

    const cachedRecord = {
      data: copyStoredData(this.record.data),
      key: this.record.key
    };
    this.cachedRecords.set(cachedRecord, {
      ...cachedRecord,
      ciphertext: this.record.ciphertext.slice()
    });
    return cachedRecord;
  }

  public loadEncrypted(): Promise<void> {
    if(this.clearingPromise) return this.clearingPromise;
    if(this.record.kind !== 'unseen') return Promise.resolve();
    if(this.loadingDataPromise) return this.loadingDataPromise;

    const generation = this.loadGeneration;
    let cancelLoadingData: () => void;
    const invalidated = new Promise<void>((resolve) => cancelLoadingData = resolve);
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

  /**
   * Folds data that was left in the unencrypted store into this one. \
   * The already encrypted values win, they are the newer ones
   */
  public async mergeDecrypted(data: StoredData, sourceSnapshot?: IDBStorage.SourceSnapshot) {
    const generation = this.loadGeneration;
    await this.ensureLoaded();
    const remoteClearGeneration = this.remoteClearGeneration;
    this.assertCurrentGeneration(generation, 'during passcode migration');
    this.assertCurrentRemoteClearGeneration(remoteClearGeneration, 'during passcode migration');

    let entriesToMerge = sourceSnapshot?.entries;
    let dataToMerge = sourceSnapshot ? Object.fromEntries(sourceSnapshot.entries) : data;
    for(let retry = 0; ; retry++) {
      try {
        const result = await this.queueOperation(async() => {
          this.assertCurrentGeneration(generation, 'during passcode migration');
          this.assertCurrentRemoteClearGeneration(remoteClearGeneration, 'during passcode migration');

          this.log('merging decrypted');
          return this.saveToIDB(
            undefined,
            dataToMerge,
            false,
            false,
            sourceSnapshot && entriesToMerge ? {...sourceSnapshot, entries: entriesToMerge} : sourceSnapshot
          );
        });
        return this.createMergeReceipt(result);
      } catch(error) {
        if(!sourceSnapshot || !(error instanceof EncryptedStorageWriteConflictError)) throw error;

        const attempt = retry + 1;
        this.log.warn(
          `encrypted store ${this.encryptedStoreName} changed during source store ${sourceSnapshot.storeName} migration ` +
          `(attempt ${attempt} of 3)`,
          error
        );
        if(retry >= 2) {
          error.message += ` after ${attempt} attempts`;
          throw error;
        }

        entriesToMerge = await new IDBStorage(
          this.db,
          sourceSnapshot.storeName as T['stores'][0]['name' | 'encryptedName']
        ).getAllEntries();
        if(!entriesToMerge.length) return this.createMergeReceipt(undefined);
        dataToMerge = Object.fromEntries(entriesToMerge);
      }
    }
  }

  private createMergeReceipt(result: {mergeEntries: {name: string, value: string | undefined}[], clearIfEmpty: boolean} | undefined) {
    const receipt = Object.freeze({[mergeReceiptBrand]: true}) as EncryptedStorageMergeReceipt;
    this.mergeReceipts.set(receipt, {
      entries: result?.mergeEntries ?? [],
      clearIfEmpty: result?.clearIfEmpty ?? false
    });
    return receipt;
  }

  public async rollbackMergeDecrypted(
    receipt: EncryptedStorageMergeReceipt | undefined,
    copiedEntries: {name: string, value: string | undefined}[] = [],
    preservedEntryNames: ReadonlySet<string> = new Set()
  ) {
    const remoteClearGeneration = this.remoteClearGeneration;
    const receiptData = receipt ? this.mergeReceipts.get(receipt) : undefined;
    if(receipt && !receiptData) throw new Error(`Invalid encrypted storage merge receipt for ${this.encryptedStoreName}`);
    const entriesToRestore = [...(receiptData?.entries ?? []), ...copiedEntries]
    .filter(({name}) => !preservedEntryNames.has(name));
    const shouldClearIfEmpty = !!receiptData?.clearIfEmpty && !preservedEntryNames.size;
    if(!entriesToRestore.length && !shouldClearIfEmpty) {
      if(receipt) this.mergeReceipts.delete(receipt);
      return;
    }

    await this.queueOperation(async() => {
      this.assertCurrentRemoteClearGeneration(remoteClearGeneration, 'during migration rollback');
      const activeKey = await EncryptionKeyStore.get();
      await this.withStoreLock(async() => {
        const snapshot = await this.readRecordSnapshot();
        if(!snapshot.ciphertext) {
          this.refreshRecordState(null, snapshot.revision, snapshot.clearEpoch);
          return;
        }
        const storedRecord = this.getCachedRecord(snapshot, activeKey) ??
          await this.decryptRecord(snapshot.ciphertext, false, activeKey);

        const next = copyStoredData(storedRecord.data);
        const entriesToRemove = entriesToRestore.filter(({name, value}) =>
          Object.prototype.hasOwnProperty.call(next, name) && JSON.stringify(next[name]) === value
        );
        entriesToRemove.forEach(({name}) => delete next[name]);
        if(shouldClearIfEmpty && !Object.keys(next).length) {
          await this.writeRecord(null, undefined, snapshot.revision, snapshot.clearEpoch, undefined, snapshot);
          this.record = {kind: 'empty', revision: snapshot.revision + 1, clearEpoch: snapshot.clearEpoch + 1};
          return;
        }
        if(!entriesToRemove.length) {
          this.refreshRecordState(storedRecord, snapshot.revision, snapshot.clearEpoch);
          return;
        }

        const encryptedData = await EncryptedStorageLayer.encrypt(next, storedRecord.key);
        await this.writeRecord(encryptedData, storedRecord.key, snapshot.revision, snapshot.clearEpoch, next, snapshot);
      });
    });
    if(receipt) this.mergeReceipts.delete(receipt);
  }

  public async removeMergedEntriesMissingFromPlain(receipt: EncryptedStorageMergeReceipt | undefined, entryNames: string[]) {
    if(!receipt) return;
    const receiptData = this.mergeReceipts.get(receipt);
    if(!receiptData) throw new Error(`Invalid encrypted storage merge receipt for ${this.encryptedStoreName}`);

    const missingNames = new Set(entryNames);
    const entriesToRemove = receiptData.entries.filter(({name}) => missingNames.has(name));
    if(!entriesToRemove.length) return;

    const scopedReceipt = Object.freeze({[mergeReceiptBrand]: true}) as EncryptedStorageMergeReceipt;
    this.mergeReceipts.set(scopedReceipt, {entries: entriesToRemove, clearIfEmpty: false});
    await this.rollbackMergeDecrypted(scopedReceipt);

    const removedNames = new Set(entriesToRemove.map(({name}) => name));
    receiptData.entries = receiptData.entries.filter(({name}) => !removedNames.has(name));
  }

  public async readDecryptedSnapshot(): Promise<EncryptedStorageSnapshot> {
    await this.queueOperation(async() => {
      if(!this.pendingChanges.size && !this.pendingSaves.length) return;
      await this.saveToIDB();
    });
    const {snapshot, record} = await this.readCurrentRecord();
    return {
      revision: snapshot.revision,
      clearEpoch: snapshot.clearEpoch,
      ciphertext: snapshot.ciphertext?.slice() ?? null,
      data: record?.data ?? {}
    };
  }

  public async clearIfUnchanged(expected: Pick<EncryptedStorageSnapshot, 'revision' | 'clearEpoch' | 'ciphertext'>) {
    await this.queueOperation(async() => {
      if(this.pendingChanges.size) await this.saveToIDB();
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
          await this.writeRecord(null, undefined, current.revision, current.clearEpoch, undefined, current);
          this.record = {kind: 'empty', revision: current.revision + 1, clearEpoch: current.clearEpoch + 1};
          this.pendingChanges.clear();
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
  private saveToIDB = (
    encryptionKey?: CryptoKey,
    leftovers?: StoredData,
    rekey = false,
    retryFailed = false,
    sourceSnapshot?: IDBStorage.SourceSnapshot
  ) => {
    return this.settlePendingSaves(() => this.writeToIDB(encryptionKey, leftovers, rekey, retryFailed, sourceSnapshot)).catch((error) => {
      const base = this.record.kind === 'present' ? this.record.data : {};
      const baseRevision = this.record.kind === 'unseen' ? undefined : this.record.revision;
      const baseCiphertext = this.record.kind === 'unseen' ? undefined :
        this.record.kind === 'present' ? this.record.ciphertext.slice() : null;
      this.rememberFailedEntries(base, this.getRecordClearEpoch(), baseRevision, baseCiphertext);
      throw error;
    });
  };

  private rememberFailedEntries(
    base: StoredData | null,
    clearEpoch: number,
    baseRevision: number | undefined,
    baseCiphertext: Uint8Array | null | undefined
  ) {
    const cachedData = this.getCachedData();
    this.pendingChanges.forEach((_, name) => {
      this.failedEntries.set(name, {
        entry: getEntrySnapshot(cachedData, name),
        base: getEntrySnapshot(base, name),
        baseRevision,
        baseCiphertext,
        clearEpoch
      });
    });
    this.pendingChanges.clear();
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

  private writeToIDB = async(
    encryptionKey?: CryptoKey,
    leftovers?: StoredData,
    rekey = false,
    retryFailed = false,
    sourceSnapshot?: IDBStorage.SourceSnapshot
  ) => {
    const generation = this.loadGeneration;
    const hadFreshWrites = this.pendingChanges.size > 0;
    const writeBaseClearEpoch = hadFreshWrites ? this.pendingClearEpoch :
      this.hasLoadedData ? this.getRecordClearEpoch() : undefined;
    let failedBaseClearEpoch = this.getRecordClearEpoch();
    await this.waitToLoad();
    this.assertCurrentGeneration(generation, 'before the write');

    const startTime = performance.now();
    // A first write already waited for the key before taking the migration lock.
    // If the tab locked again during the throttle, release the lock without waiting for unlock.
    const firstWrite = hadFreshWrites && this.record.kind !== 'present';
    const activeKey = firstWrite ? EncryptionKeyStore.getUndeferred() : await EncryptionKeyStore.get();
    this.assertCurrentGeneration(generation, 'before the write');
    if(firstWrite && !activeKey) {
      const names = Array.from(this.pendingChanges.keys()).join(', ');
      this.pendingChanges.clear();
      this.log.error(`Dropped entries for encrypted store ${this.encryptedStoreName} after key loss: ${names}`);
      throw new Error(`Missing encryption key for encrypted store ${this.encryptedStoreName}. Unlock the passcode, then save again.`);
    }
    let failedBase: StoredData | null = null;
    let failedBaseKnown = false;
    let failedBaseRevision = this.record.kind === 'unseen' ? undefined : this.record.revision;
    let failedBaseCiphertext: Uint8Array | null | undefined = this.record.kind === 'unseen' ? undefined :
      this.record.kind === 'present' ? this.record.ciphertext.slice() : null;
    const entriesBeforeWrite = Array.from(this.pendingChanges.keys());
    const ciphertextComparisons = new WeakMap<Uint8Array, boolean>();
    const compareCiphertextSnapshot = (left: Uint8Array | null | undefined, right: Uint8Array | null) => {
      if(!(left instanceof Uint8Array)) return sameCiphertextSnapshot(left, right);
      if(ciphertextComparisons.has(left)) return ciphertextComparisons.get(left)!;
      const matches = sameCiphertextSnapshot(left, right);
      ciphertextComparisons.set(left, matches);
      return matches;
    };

    let written: {
      encryptedData: Uint8Array;
      encryptionTime: number;
      mergeEntries: {name: string, value: string | undefined}[];
      clearIfEmpty: boolean;
    } | undefined;
    let remoteClearObserved = false;
    try {
      written = await this.withStoreLock(async() => {
        this.assertCurrentGeneration(generation, 'before the write');

        const snapshot = await this.readRecordSnapshot();
        failedBaseClearEpoch = snapshot.clearEpoch;
        failedBaseRevision = snapshot.revision;
        const ciphertextForCache = snapshot.ciphertext?.slice() ?? null;
        failedBaseCiphertext = ciphertextForCache;
        this.discardFailedEntriesFromOlderClearEpoch(snapshot.clearEpoch, retryFailed ? 'during flush' : 'during write');
        this.discardAbsentFailedEntriesWithChangedBase(
          {...snapshot, ciphertext: ciphertextForCache},
          compareCiphertextSnapshot
        );
        let storedRecord: CachedRecord | null = null;
        if(snapshot.ciphertext) {
          const cachedRecord = this.getCachedRecord(snapshot);
          if(cachedRecord) {
            failedBase = cachedRecord.data;
            failedBaseKnown = true;
          }
          storedRecord = cachedRecord?.key === activeKey ? cachedRecord :
            await this.decryptRecord(snapshot.ciphertext, rekey, activeKey);
        }

        const hasPendingWrite = hadFreshWrites || Object.keys(leftovers ?? {}).length > 0 || rekey;
        if(hasPendingWrite && writeBaseClearEpoch !== undefined && snapshot.clearEpoch > writeBaseClearEpoch) {
          this.refreshRecordState(
            storedRecord,
            snapshot.revision,
            snapshot.clearEpoch
          );
          const droppedEntries = Array.from(new Set([...entriesBeforeWrite, ...Object.keys(leftovers ?? {})]));
          droppedEntries.forEach((name) => {
            this.pendingChanges.delete(name);
            this.failedEntries.delete(name);
          });
          const names = droppedEntries.join(', ') || 'record contents';
          this.log.warn(
            `encrypted store ${this.encryptedStoreName} was cleared by another tab; dropping write from an older clear epoch: ${names}`
          );
          throw new Error(
            `Encrypted store ${this.encryptedStoreName} was cleared by another tab; dropped entries: ${names}`
          );
        }

        const recordWasCleared = this.record.kind === 'cleared' || this.hasObservedRemoteClear(snapshot.revision);
        if(!snapshot.ciphertext && recordWasCleared) {
          remoteClearObserved = true;
          if(this.failedEntries.size) {
            const names = Array.from(this.failedEntries.keys()).join(', ');
            const action = retryFailed ? 'during flush' : 'during write';
            this.log.warn(`discarding failed entries for encrypted store ${this.encryptedStoreName} ${action}: ${names}`);
          }
          this.failedEntries.clear();
          this.refreshRecordState(null, snapshot.revision, snapshot.clearEpoch);
          return;
        }

        const stored = storedRecord?.data ?? null;
        failedBase = stored ?? {};
        failedBaseKnown = true;
        const base = copyStoredData(leftovers, stored);
        const retriedEntries: string[] = [];
        const supersededEntries: string[] = [];
        if(retryFailed) {
          for(const [name, failed] of this.failedEntries) {
            const currentEntry = getEntrySnapshot(stored, name);
            if(this.pendingChanges.has(name) || sameEntrySnapshot(currentEntry, failed.entry)) {
              supersededEntries.push(name);
              continue;
            }
            if(!sameEntrySnapshot(currentEntry, failed.base)) {
              supersededEntries.push(name);
              continue;
            }
            if(failed.entry.present && !failed.base.present && !currentEntry.present &&
              (failed.baseRevision !== snapshot.revision || failed.clearEpoch !== snapshot.clearEpoch ||
                !compareCiphertextSnapshot(failed.baseCiphertext, ciphertextForCache))) {
              // An absent entry may have been deleted after this failed write, so only retry it if the record is unchanged.
              supersededEntries.push(name);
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
        if(supersededEntries.length) {
          this.log.warn(`discarding failed entries for encrypted store ${this.encryptedStoreName} during flush: ${supersededEntries.join(', ')}`);
          supersededEntries.forEach((name) => {
            this.failedEntries.delete(name);
          });
        }

        const mergeEntries = leftovers ? Object.keys(leftovers)
          .filter((name) => !Object.prototype.hasOwnProperty.call(stored ?? {}, name) && !this.pendingChanges.has(name))
          .map((name) => ({name, value: JSON.stringify(leftovers[name])})) : [];
        if(retryFailed && !this.pendingChanges.size && !mergeEntries.length && !retriedEntries.length) {
          this.refreshRecordState(
            storedRecord,
            snapshot.revision,
            snapshot.clearEpoch
          );
          return;
        }

        const next = this.applyPendingChanges(base);
        const failedEntriesToRebase = retryFailed ? [] : Array.from(this.failedEntries)
        .filter(([name, failed]) => failed.entry.present && !failed.base.present &&
          !this.pendingChanges.has(name) && !Object.prototype.hasOwnProperty.call(next, name));
        // * a save keeps the key the record is under, so it never switches the record's key mid passcode change.
        // * only a re-encrypt (`rekey`) moves the record to the active key
        const writeKey = encryptionKey ?? (!rekey && storedRecord ? storedRecord.key : undefined) ?? activeKey;
        const encryptedData = await EncryptedStorageLayer.encrypt(next, writeKey);
        const encryptionTime = performance.now();
        await this.writeRecord(encryptedData, writeKey, snapshot.revision, snapshot.clearEpoch, next, snapshot, sourceSnapshot);
        if(failedEntriesToRebase.length) {
          const baseCiphertext = encryptedData.slice();
          failedEntriesToRebase.forEach(([name, failed]) => {
            this.failedEntries.set(name, {
              ...failed,
              baseRevision: snapshot.revision + 1,
              baseCiphertext
            });
          });
        }
        retriedEntries.forEach((name) => this.failedEntries.delete(name));

        return {encryptedData, encryptionTime, mergeEntries, clearIfEmpty: !snapshot.ciphertext && !this.pendingChanges.size};
      });
    } catch(error) {
      if(failedBaseKnown) {
        this.rememberFailedEntries(failedBase, failedBaseClearEpoch, failedBaseRevision, failedBaseCiphertext);
      }
      throw error;
    }

    this.assertCurrentGeneration(generation, 'before the write');

    if(!written) {
      if(!remoteClearObserved) return;
      if(retryFailed && !rekey && !hadFreshWrites) {
        if(this.failedEntries.size) {
          const names = Array.from(this.failedEntries.keys()).join(', ');
          this.log.warn(`discarding failed entries for encrypted store ${this.encryptedStoreName} during flush: ${names}`);
        }
        this.failedEntries.clear();
        return;
      }
      this.log.warn(`encrypted store ${this.encryptedStoreName} was cleared by another tab; dropping write`);
      const droppedEntries = entriesBeforeWrite.join(', ');
      this.pendingChanges.clear();
      // * the saves waiting on this write must not resolve as persisted
      throw new Error(`Encrypted store ${this.encryptedStoreName} was cleared by another tab; dropped entries: ${droppedEntries}`);
    }

    this.pendingChanges.clear();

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
   * Puts this instance's own changes over `base`: a set wins, a delete removes the entry
   */
  private applyPendingChanges(base: StoredData) {
    this.pendingChanges.forEach((change, entryName) => {
      if(change.present) base[entryName] = change.value;
      else delete base[entryName];
    });

    return base;
  }

  private writeRecord(
    encryptedData: Uint8Array,
    encryptionKey: CryptoKey,
    currentRevision: number,
    currentClearEpoch: number,
    data: StoredData,
    expectedSnapshot?: RecordSnapshot,
    sourceSnapshot?: IDBStorage.SourceSnapshot
  ): Promise<void>;
  private writeRecord(
    encryptedData: null,
    encryptionKey: undefined,
    currentRevision: number,
    currentClearEpoch: number,
    data?: undefined,
    expectedSnapshot?: RecordSnapshot
  ): Promise<void>;
  private async writeRecord(
    encryptedData: Uint8Array | null,
    encryptionKey: CryptoKey | undefined,
    currentRevision: number,
    currentClearEpoch: number,
    data?: StoredData,
    expectedSnapshot?: RecordSnapshot,
    sourceSnapshot?: IDBStorage.SourceSnapshot
  ) {
    const revision = currentRevision + 1;
    const clearEpoch = encryptedData ? currentClearEpoch : currentClearEpoch + 1;
    let nextRecord: RecordState;
    if(encryptedData) {
      if(!encryptionKey) throw new Error(`Missing encryption key for encrypted store ${this.encryptedStoreName}`);
      if(data === undefined) throw new Error(`Missing decrypted data for encrypted store ${this.encryptedStoreName}`);
      nextRecord = this.presentRecord({data, key: encryptionKey, ciphertext: encryptedData}, revision, clearEpoch);
      if(expectedSnapshot) {
        const committed = await this.storage.compareAndWrite(
          expectedSnapshot.storedEntries,
          [
            [EncryptedStorageLayer.STORAGE_REVISION_KEY, revision],
            [EncryptedStorageLayer.STORAGE_CLEAR_EPOCH_KEY, clearEpoch],
            [EncryptedStorageLayer.STORAGE_KEY, encryptedData]
          ],
          [],
          sourceSnapshot
        );
        if(!committed) throw new EncryptedStorageWriteConflictError(this.encryptedStoreName);
      } else {
        if(sourceSnapshot) throw new Error('A source snapshot requires a record snapshot');
        await this.storage.save(
          [EncryptedStorageLayer.STORAGE_REVISION_KEY, EncryptedStorageLayer.STORAGE_CLEAR_EPOCH_KEY, EncryptedStorageLayer.STORAGE_KEY],
          [revision, clearEpoch, encryptedData]
        );
      }
    } else {
      nextRecord = {kind: 'cleared', revision, clearEpoch};
      if(expectedSnapshot) {
        const committed = await this.storage.compareAndWrite(
          expectedSnapshot.storedEntries,
          [
            [EncryptedStorageLayer.STORAGE_REVISION_KEY, revision],
            [EncryptedStorageLayer.STORAGE_CLEAR_EPOCH_KEY, clearEpoch]
          ],
          [EncryptedStorageLayer.STORAGE_KEY]
        );
        if(!committed) throw new EncryptedStorageWriteConflictError(this.encryptedStoreName);
      } else {
        await this.storage.deleteAndSave(
          EncryptedStorageLayer.STORAGE_KEY,
          [EncryptedStorageLayer.STORAGE_REVISION_KEY, EncryptedStorageLayer.STORAGE_CLEAR_EPOCH_KEY],
          [revision, clearEpoch]
        );
      }
    }

    this.record = nextRecord;
    if(encryptedData) this.hasLoadedData = true;
  }

  private async readRecordSnapshot(): Promise<RecordSnapshot> {
    const [storedRevision, storedClearEpoch, storedCiphertext] = await this.storage.get<unknown>([
      EncryptedStorageLayer.STORAGE_REVISION_KEY,
      EncryptedStorageLayer.STORAGE_CLEAR_EPOCH_KEY,
      EncryptedStorageLayer.STORAGE_KEY
    ]) as [unknown, unknown, unknown];
    const revision = storedRevision === undefined || storedRevision === null ? 0 : storedRevision;
    if(typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
      throw new Error(`Invalid record revision in encrypted store ${this.encryptedStoreName}`);
    }
    const clearEpoch = storedClearEpoch === undefined || storedClearEpoch === null ? 0 : storedClearEpoch;
    if(typeof clearEpoch !== 'number' || !Number.isSafeInteger(clearEpoch) || clearEpoch < 0) {
      throw new Error(`Invalid clear epoch in encrypted store ${this.encryptedStoreName}`);
    }
    let ciphertext: Uint8Array | null;
    if(storedCiphertext === undefined || storedCiphertext === null) {
      ciphertext = null;
    } else if(storedCiphertext instanceof Uint8Array) {
      ciphertext = storedCiphertext;
    } else {
      throw new Error(`Stored data in encrypted store ${this.encryptedStoreName} is not a Uint8Array`);
    }

    return {
      revision,
      clearEpoch,
      ciphertext,
      storedEntries: [
        {key: EncryptedStorageLayer.STORAGE_REVISION_KEY, present: storedRevision !== undefined, value: storedRevision},
        {key: EncryptedStorageLayer.STORAGE_CLEAR_EPOCH_KEY, present: storedClearEpoch !== undefined, value: storedClearEpoch},
        {
          key: EncryptedStorageLayer.STORAGE_KEY,
          present: storedCiphertext !== undefined,
          value: storedCiphertext instanceof Uint8Array ? storedCiphertext.slice() : storedCiphertext
        }
      ]
    };
  }

  public async getPersistedClearEpoch() {
    return (await this.readRecordCounters()).clearEpoch;
  }

  private async readRecordCounters() {
    const [storedRevision, storedClearEpoch] = await this.storage.get<unknown>([
      EncryptedStorageLayer.STORAGE_REVISION_KEY,
      EncryptedStorageLayer.STORAGE_CLEAR_EPOCH_KEY
    ]) as [unknown, unknown];
    const revision = storedRevision === undefined || storedRevision === null ? 0 : storedRevision;
    if(typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
      throw new Error(`Invalid record revision in encrypted store ${this.encryptedStoreName}`);
    }
    const clearEpoch = storedClearEpoch === undefined || storedClearEpoch === null ? 0 : storedClearEpoch;
    if(typeof clearEpoch !== 'number' || !Number.isSafeInteger(clearEpoch) || clearEpoch < 0) {
      throw new Error(`Invalid clear epoch in encrypted store ${this.encryptedStoreName}`);
    }

    return {revision, clearEpoch};
  }

  private presentRecord(
    record: DecryptedRecord | CachedRecord,
    revision: number,
    clearEpoch: number
  ): Extract<RecordState, {kind: 'present'}> {
    const decryptedRecord = 'ciphertext' in record ? record : this.cachedRecords.get(record);
    if(!decryptedRecord) throw new Error(`Missing cached ciphertext for encrypted store ${this.encryptedStoreName}`);

    return {
      kind: 'present',
      data: decryptedRecord.data,
      revision,
      clearEpoch,
      key: decryptedRecord.key,
      ciphertext: decryptedRecord.ciphertext
    };
  }

  private refreshRecordState(record: DecryptedRecord | CachedRecord | null, revision: number, clearEpoch: number) {
    this.discardFailedEntriesFromOlderClearEpoch(clearEpoch);
    const observedRemoteClear = (this.record.kind !== 'unseen' && clearEpoch > this.getRecordClearEpoch()) ||
      (!record && this.hasObservedRemoteClear(revision));
    if(observedRemoteClear) this.remoteClearGeneration++;

    if(record) {
      this.hasLoadedData = true;
      this.record = this.presentRecord(record, revision, clearEpoch);
    } else if(observedRemoteClear) {
      this.record = {kind: 'cleared', revision, clearEpoch};
      const droppedSaves = this.pendingSaves;
      this.pendingSaves = [];
      const droppedEntries = Array.from(this.pendingChanges.keys()).join(', ') || 'record contents';
      const error = new Error(
        `Encrypted store ${this.encryptedStoreName} was cleared by another tab; dropped entries: ${droppedEntries}`
      );
      droppedSaves.forEach((save) => save.reject(error));
      this.pendingChanges.clear();
      this.failedEntries.clear();
    } else if(this.record.kind === 'cleared') {
      this.record = {kind: 'cleared', revision, clearEpoch};
    } else {
      this.record = {kind: 'empty', revision, clearEpoch};
    }
  }

  private hasObservedRemoteClear(revision: number) {
    if(this.record.kind === 'present') return true;
    if(this.record.kind === 'unseen' || this.record.kind === 'empty') return false;
    return revision > this.record.revision;
  }

  private queueOperation<Result>(operation: () => Promise<Result>) {
    const result = this.saveQueue.then(operation);
    this.saveQueue = result.then((): void => undefined, (): void => undefined);
    return result;
  }

  private queueSaveToIDB = async() => {
    await this.queueOperation(async() => {
      if(!this.pendingChanges.size && !this.pendingSaves.length) return;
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
    if(record) this.hasLoadedData = true;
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
      return;
    }
    this.refreshRecordState(record, snapshot.revision, snapshot.clearEpoch);
  }

  private async refreshFromIDB() {
    (this.saveToIDBThrottled as any).clear();
    const generation = this.loadGeneration;
    await this.queueOperation(async() => {
      if(generation !== this.loadGeneration) return;

      // with changes of its own pending, the save reads the record and puts them over it
      if(this.pendingChanges.size) {
        await this.saveToIDB();
        this.discardFailedEntries('during refresh');
        return;
      }

      this.discardFailedEntries('during refresh');
      this.pendingChanges.clear();

      // nothing is pending, so the saves still waiting were persisted: the throttled write that would have settled
      // them is cancelled above
      await this.settlePendingSaves(async(): Promise<void> => undefined);
      const stateBeforeRead = this.record.kind;
      const {snapshot, record} = await this.readCurrentRecord();
      if(generation !== this.loadGeneration) return;

      this.refreshRecordState(record, snapshot.revision, snapshot.clearEpoch);
      const recordWasCleared = !record && stateBeforeRead === 'present';
      if(recordWasCleared) {
        this.log.warn(`encrypted store ${this.encryptedStoreName} was cleared by another tab`);
      }
    });
  }

  public async reEncrypt(encryptionKey?: CryptoKey) {
    (this.saveToIDBThrottled as any).clear();
    const generation = this.loadGeneration;
    const remoteClearGeneration = this.remoteClearGeneration;
    await this.queueOperation(async() => {
      this.assertCurrentGeneration(generation, 'before re-encryption');
      this.assertCurrentRemoteClearGeneration(remoteClearGeneration, 'before re-encryption');
      const requestedKey = encryptionKey ?? await EncryptionKeyStore.get();
      this.assertCurrentGeneration(generation, 'before re-encryption');
      // * saves often persist before callers re-encrypt; do not repeat an idle write under the same key
      if(!this.pendingChanges.size && !this.pendingSaves.length && this.record.kind === 'present' &&
        this.record.key === requestedKey) return;

      await this.saveToIDB(encryptionKey, undefined, true);
    });
  }

  public async flush() {
    (this.saveToIDBThrottled as any).clear();
    const generation = this.loadGeneration;
    const remoteClearGeneration = this.remoteClearGeneration;
    await this.queueOperation(async() => {
      if(generation !== this.loadGeneration) return;
      this.assertCurrentRemoteClearGeneration(remoteClearGeneration, 'before the flush');
      if(this.record.kind === 'cleared' && !this.pendingChanges.size && !this.pendingSaves.length && !this.failedEntries.size) return;
      if(!this.pendingChanges.size && !this.pendingSaves.length && !this.failedEntries.size) return;

      await this.saveToIDB(undefined, undefined, false, true);
    });
  }

  /**
   * Resolves once the write that persists this save has finished, and rejects when that write fails
   */
  public async save(entryName: string | string[], value: any | any[], migrationLockHeld = false, clearEpoch?: number): Promise<void> {
    const values = toArray(value);
    return this.queueChanges(toArray(entryName), (idx) => ({present: true, value: values[idx]}), migrationLockHeld, clearEpoch);
  }

  public async delete(entryName: string | string[], migrationLockHeld = false, clearEpoch?: number): Promise<void> {
    return this.queueChanges(toArray(entryName), () => ({present: false}), migrationLockHeld, clearEpoch);
  }

  private async queueChanges(
    names: string[],
    change: (index: number) => PendingChange,
    migrationLockHeld: boolean,
    epochBeforeUnlock?: number
  ) {
    const generation = this.loadGeneration;
    let remoteClearGeneration = this.remoteClearGeneration;
    // An empty cache can predate a completed clear. Sample the persisted epoch
    // before waiting for a load, the key or a lock, then check it under the store lock.
    const [clearEpoch] = await Promise.all([
      this.record.kind === 'present' ? this.record.clearEpoch : this.getPersistedClearEpoch(),
      this.waitToLoad()
    ]);
    const baseEpoch = epochBeforeUnlock === undefined ? clearEpoch : Math.min(epochBeforeUnlock, clearEpoch);
    const assertCurrentSave = () => {
      this.assertCurrentGeneration(generation, 'before the save');
      this.assertCurrentRemoteClearGeneration(remoteClearGeneration, 'before the save');
    };
    assertCurrentSave();

    const stageChanges = () => {
      // Coalescing saves must never advance the epoch of an older pending change.
      this.pendingClearEpoch = this.pendingChanges.size ? Math.min(this.pendingClearEpoch, baseEpoch) : baseEpoch;
      names.forEach((name, idx) => {
        this.pendingChanges.set(name, change(idx));
        this.failedEntries.delete(name);
      });
    };
    const persist = () => {
      assertCurrentSave();
      const persisted = new Promise<void>((resolve, reject) => {
        this.pendingSaves.push({resolve, reject});
      });
      this.saveToIDBThrottled();
      return persisted;
    };

    const needsMigrationLock = await this.queueOperation(async() => {
      assertCurrentSave();
      if(this.record.kind === 'present') {
        stageChanges();
        return false;
      }

      // A clear can supersede an earlier first write still waiting on the throttle.
      if(this.pendingChanges.size && this.record.kind === 'empty') {
        await this.withStoreLock(async() => {
          assertCurrentSave();
          const snapshot = await this.readRecordSnapshot();
          if(!snapshot.ciphertext && snapshot.clearEpoch > this.pendingClearEpoch) {
            this.refreshRecordState(null, snapshot.revision, snapshot.clearEpoch);
            remoteClearGeneration = this.remoteClearGeneration;
          }
        });
      }
      return true;
    });
    if(!needsMigrationLock) return persist();

    // Removal queues a snapshot under the migration lock. Wait for the key outside
    // both the queue and the lock, then protect the first write through commit.
    if(!migrationLockHeld) await EncryptionKeyStore.get();
    return withPasscodeStorageMigrationLock(async() => {
      const enabled = await isPasscodeStorageEnabledPersisted();
      await this.queueOperation(async() => {
        assertCurrentSave();
        if(!enabled || !EncryptionKeyStore.getUndeferred()) {
          throw new Error(
            `Encrypted store ${this.encryptedStoreName} was cleared by another tab; ` +
            'reload this tab and unlock before saving'
          );
        }
        if(this.record.kind === 'cleared') {
          this.record = {kind: 'empty', revision: this.record.revision, clearEpoch: this.record.clearEpoch};
        }
        stageChanges();
      });
      return persist();
    }, migrationLockHeld);
  }

  public async get<T>(entryNames: string[], useCache = true): Promise<T[]> {
    await this.ensureLoaded();
    if(!useCache) await this.refreshFromIDB();

    return entryNames.map((entryName) => this.getCachedEntry(entryName));
  }

  public async getAllEntries(): Promise<IDBStorage.Entries> {
    await this.ensureLoaded();

    return Object.entries(this.getCachedData());
  }

  public async getAll<T>(): Promise<T[]> {
    await this.ensureLoaded();

    return Object.values(this.getCachedData());
  }

  public async getAllKeys(): Promise<IDBValidKey[]> {
    await this.ensureLoaded();

    return Object.keys(this.getCachedData());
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
          const counters = await this.readRecordCounters();
          await this.writeRecord(null, undefined, counters.revision, counters.clearEpoch);
          this.record = {kind: 'empty', revision: counters.revision + 1, clearEpoch: counters.clearEpoch + 1};
          this.pendingChanges.clear();
          this.failedEntries.clear();
        });
      } catch(error) {
        droppedSaves.forEach((save) => save.reject(error));
        this.pendingChanges.clear();
        this.failedEntries.clear();
        throw error;
      }

      droppedSaves.forEach((save) => save.reject(new Error('Encrypted store was cleared, the save is dropped')));
    })();
    this.clearingPromise = clearingPromise;
    clearingPromise.then(
      () => cancelLoadingData?.(),
      () => cancelLoadingData?.()
    ).then(() => {
      if(this.clearingPromise === clearingPromise) this.clearingPromise = undefined;
    });
    await clearingPromise;
  }
}
