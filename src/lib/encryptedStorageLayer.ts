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

function byteArraysEqual(left: Uint8Array, right: Uint8Array) {
  if(left.length !== right.length) return false;

  const wordSize = Uint32Array.BYTES_PER_ELEMENT;
  if(left.byteOffset % wordSize === 0 && right.byteOffset % wordSize === 0) {
    const wordLength = Math.floor(left.length / wordSize);
    const leftWords = new Uint32Array(left.buffer, left.byteOffset, wordLength);
    const rightWords = new Uint32Array(right.buffer, right.byteOffset, wordLength);
    for(let index = 0; index < wordLength; ++index) {
      if(leftWords[index] !== rightWords[index]) return false;
    }

    for(let index = wordLength * wordSize; index < left.length; ++index) {
      if(left[index] !== right[index]) return false;
    }

    return true;
  }

  for(let index = 0; index < left.length; ++index) {
    if(left[index] !== right[index]) return false;
  }

  return true;
}

type SerializedProperties = Map<string, string>;

// Keep each JSON property immutable so a matching ciphertext can be updated without cloning or parsing the whole record.
function findJsonStringEnd(json: string, start: number) {
  let position = start + 1;
  while(position < json.length) {
    const quote = json.indexOf('"', position);
    if(quote === -1) break;

    let slash = quote - 1;
    while(json[slash] === '\\') --slash;
    if((quote - slash) % 2 === 1) return quote + 1;

    position = quote + 1;
  }

  throw new Error('Invalid serialized encrypted record');
}

function findJsonValueEnd(json: string, start: number) {
  if(json[start] === '"') return findJsonStringEnd(json, start);

  if(json[start] === '{' || json[start] === '[') {
    let depth = 0;
    for(let index = start; index < json.length; ++index) {
      const character = json[index];
      if(character === '"') {
        index = findJsonStringEnd(json, index) - 1;
      } else if(character === '{' || character === '[') {
        ++depth;
      } else if(character === '}' || character === ']') {
        if(--depth === 0) return index + 1;
      }
    }

    throw new Error('Invalid serialized encrypted record');
  }

  let end = start;
  while(end < json.length && json[end] !== ',' && json[end] !== '}') ++end;
  return end;
}

function indexSerializedProperties(json: string) {
  if(json[0] !== '{' || json[json.length - 1] !== '}') throw new Error('Encrypted record is not a JSON object');

  const properties: SerializedProperties = new Map();
  let position = 1;
  while(position < json.length - 1) {
    if(json[position] === ',') ++position;

    const nameStart = position;
    const nameEnd = findJsonStringEnd(json, nameStart);
    if(json[nameEnd] !== ':') throw new Error('Invalid serialized encrypted record');
    const valueEnd = findJsonValueEnd(json, nameEnd + 1);
    properties.set(json.slice(nameStart, nameEnd), json.slice(nameStart, valueEnd));
    position = valueEnd;
  }

  return properties;
}

function serializeProperties(properties: SerializedProperties, changes?: Map<string, string | undefined>) {
  if(!changes?.size) return `{${Array.from(properties.values()).join(',')}}`;

  const serialized: string[] = [];
  properties.forEach((property, name) => {
    if(changes.has(name)) {
      const replacement = changes.get(name);
      if(replacement !== undefined) serialized.push(replacement);
    } else {
      serialized.push(property);
    }
  });

  changes.forEach((replacement, name) => {
    if(replacement !== undefined && !properties.has(name)) serialized.push(replacement);
  });

  return `{${serialized.join(',')}}`;
}

function serializeStoredData(data: StoredData) {
  const plaintext = JSON.stringify(data);
  const properties = indexSerializedProperties(plaintext);
  return {plaintext, properties};
}

function patchSerializedRecord(properties: SerializedProperties, data: StoredData, dirtyEntries: Map<string, number>) {
  const changes: Map<string, string | undefined> = new Map();
  dirtyEntries.forEach((_, entryName) => {
    const serializedName = JSON.stringify(entryName);
    const serializedValue = Object.prototype.hasOwnProperty.call(data, entryName) ? JSON.stringify(data[entryName]) : undefined;
    changes.set(serializedName, serializedValue === undefined ? undefined : `${serializedName}:${serializedValue}`);
  });

  return {plaintext: serializeProperties(properties, changes), changes};
}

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
   * A tab that observed its record disappear must not recreate it from stale caller data. This remains set until
   * the tab explicitly clears or restores data, or refreshes from a record another session has restored.
   */
  private recordCleared = false;
  /**
   * The key the stored record is under, as far as this tab knows. The passcode change sets the new key before it
   * re-encrypts, so the record can be under the previous one for a moment
   */
  private recordKey: CryptoKey;
  /**
   * Serialized properties for this tab's last write. They are reusable only while storage still has the exact
   * ciphertext under the same active key; immutable property strings keep mutations to `data` out of the cache
   */
  private lastWrittenRecord?: {ciphertext: Uint8Array, key: CryptoKey, properties: SerializedProperties};
  private warnedMissingStoreLock = false;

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

  private static async encrypt(data: StoredData, encryptionKey?: CryptoKey): Promise<{
    encryptedData: Uint8Array | null,
    properties: SerializedProperties | null
  }> {
    if(!Object.keys(data).length) return {encryptedData: null, properties: null};

    const {plaintext, properties} = serializeStoredData(data);
    const encryptedData = await this.encryptSerialized(plaintext, encryptionKey);
    return {encryptedData, properties};
  }

  private static async encryptSerialized(plaintext: string, encryptionKey?: CryptoKey) {
    const key = encryptionKey ?? await EncryptionKeyStore.get();
    const dataAsBuffer = convertToUint8Array(plaintext);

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

    if(!this.warnedMissingStoreLock) {
      this.warnedMissingStoreLock = true;
      this.log.warn(`navigator.locks is unavailable for encrypted store ${this.encryptedStoreName}; cross-tab writes are not serialized`);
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

    const dirtyEntries = new Map(this.dirtyEntries);

    const startTime = performance.now();

    const written = await this.withStoreLock(async() => {
      const storageData = await this.storage.get(EncryptedStorageLayer.STORAGE_KEY);
      const activeKey = await EncryptionKeyStore.get();
      const lastWrittenRecord = this.lastWrittenRecord;
      const matchesLastWrittenRecord = !this.recordCleared && storageData instanceof Uint8Array && activeKey &&
        lastWrittenRecord?.key === activeKey &&
        byteArraysEqual(storageData, lastWrittenRecord.ciphertext);

      if(matchesLastWrittenRecord && lastWrittenRecord && !leftovers) {
        const {plaintext, changes} = patchSerializedRecord(lastWrittenRecord.properties, this.data, dirtyEntries);
        const keepsRecordKey = !rekey;
        const writeKey = encryptionKey ?? (keepsRecordKey ? this.recordKey : undefined) ?? activeKey;
        const encryptedData = Object.keys(this.data).length ?
          await EncryptedStorageLayer.encryptSerialized(plaintext, writeKey) :
          null;
        const encryptionTime = performance.now();

        await this.writeRecord(encryptedData, writeKey, lastWrittenRecord.properties, changes);

        return {next: this.data, encryptedData, encryptionTime, usedLastWrittenRecord: true};
      }

      const stored = await this.decryptRecord(storageData, rekey);
      // Another tab cleared the record, or this tab already detected that clear: neither may restore cached data.
      if(this.recordCleared || (stored === null && this.recordSeen)) return;

      const next = this.applyDirtyEntries({...leftovers, ...stored}, dirtyEntries);
      // * a save keeps the key the record is under, so it never switches the record's key mid passcode change.
      // * only a re-encrypt (`rekey`) moves the record to the active key
      const keepsRecordKey = !rekey && stored !== null;
      const writeKey = encryptionKey ?? (keepsRecordKey ? this.recordKey : undefined) ?? await EncryptionKeyStore.get();
      const {encryptedData, properties} = await EncryptedStorageLayer.encrypt(next, writeKey);
      const encryptionTime = performance.now();

      await this.writeRecord(encryptedData, writeKey, properties);

      return {next, encryptedData, encryptionTime, usedLastWrittenRecord: false};
    });

    if(!written) {
      if(leftovers) throw new Error('Encrypted store was cleared by another tab');

      this.log.warn('encrypted store was cleared by another tab, the save is dropped');
      this.recordCleared = true;
      this.data = {};
      this.recordSeen = false;
      this.recordKey = undefined;
      this.dirtyEntries.clear();
      // * the saves waiting on this write must not resolve as persisted
      throw new Error('Encrypted store was cleared by another tab, the save is dropped');
    }

    if(!written.usedLastWrittenRecord || leftovers) this.data = {...written.next};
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
   * Replaces the record with this instance's data, for the paths that restore it (`loadDecrypted`). The record is read
   * under the store lock, together with the encryption, and what another tab wrote since this one last saw it is kept
   */
  private async replaceIDB(previous: StoredData) {
    const dirtyEntries = new Map(this.dirtyEntries);
    const replacement = this.data;

    await this.withStoreLock(async() => {
      const storageData = await this.storage.get(EncryptedStorageLayer.STORAGE_KEY);
      // * a record that cannot be decrypted with this tab's keys is not replaced: another tab may have stored it under
      // * a key this tab no longer holds, and writing over it would lose that tab's data
      const stored = await this.decryptRecord(storageData);
      // * a record this tab saw and that is gone now was cleared by another tab: the replacement must not bring it back
      if(stored === null && this.recordSeen) {
        this.recordCleared = true;
        throw new Error('Encrypted store was cleared by another tab');
      }

      const next = {...this.foreignEntries(stored, previous, replacement), ...replacement};
      const {encryptedData, properties} = await EncryptedStorageLayer.encrypt(next);
      const writeKey = encryptedData ? await EncryptionKeyStore.get() : undefined;

      await this.writeRecord(encryptedData, writeKey, properties);
      this.data = next;
      this.recordCleared = false;
    });

    this.clearDirtyEntries(dirtyEntries);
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

  private async writeRecord(
    encryptedData: Uint8Array | null,
    encryptionKey: CryptoKey,
    properties: SerializedProperties | null,
    changes?: Map<string, string | undefined>
  ) {
    if(encryptedData) {
      if(properties === null) throw new Error('Encrypted record is missing its serialized properties');

      await this.storage.save(EncryptedStorageLayer.STORAGE_KEY, encryptedData);
      changes?.forEach((property, name) => {
        if(property === undefined) properties.delete(name);
        else properties.set(name, property);
      });
      this.lastWrittenRecord = {ciphertext: encryptedData, key: encryptionKey, properties};
    } else {
      await this.storage.delete(EncryptedStorageLayer.STORAGE_KEY);
      this.lastWrittenRecord = undefined;
    }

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
  private async readRecord(allowPreviousKey = false): Promise<StoredData | null> {
    const storageData = await this.storage.get(EncryptedStorageLayer.STORAGE_KEY);
    return this.decryptRecord(storageData, allowPreviousKey);
  }

  /**
   * Decrypts the record as read from storage. Throws the same way as `readRecord`
   */
  private async decryptRecord(storageData: unknown, allowPreviousKey = false): Promise<StoredData | null> {
    if(storageData === null || storageData === undefined) return null;
    if(!(storageData instanceof Uint8Array)) throw new Error('Stored data in encrypted store is not a Uint8Array');

    // * the active key first: another tab may have changed the passcode since this one last read the record.
    // * only a re-encrypt write may fall back to the key this tab last saw the record under, to finish a change in flight.
    // * all other reads fail closed when the active key cannot decrypt the record
    const activeKey = await EncryptionKeyStore.get();
    const lastWrittenRecord = this.lastWrittenRecord;
    if(activeKey && lastWrittenRecord?.key === activeKey &&
      byteArraysEqual(storageData, lastWrittenRecord.ciphertext)) {
      return JSON.parse(serializeProperties(lastWrittenRecord.properties));
    }

    const candidates = allowPreviousKey && activeKey && this.recordKey && this.recordKey !== activeKey ?
      [activeKey, this.recordKey] :
      [activeKey];

    let firstError: unknown;
    for(const [index, key] of candidates.entries()) {
      try {
        // * each attempt transfers its input buffer, so a failed key must not detach the retry's ciphertext
        const stored = await EncryptedStorageLayer.decrypt(storageData.slice(), key);
        this.recordKey = key;
        return stored;
      } catch(error) {
        const keyRole = index === 0 ? 'active key' : 'previous record key';
        this.log.error(`could not decrypt encrypted store ${this.encryptedStoreName} with ${keyRole}`, error);
        firstError ??= error;
      }
    }

    throw firstError;
  }

  private async loadFromIDB() {
    const stored = await this.readRecord();
    this.recordCleared = false;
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

      // nothing is pending, so the saves still waiting were persisted: the throttled write that would have settled
      // them is cancelled above
      await this.settlePendingSaves(async(): Promise<void> => undefined);
      const stored = await this.readRecord();
      if(stored !== null) this.recordCleared = false;
      else if(this.recordSeen) {
        this.log.warn(`encrypted store was cleared by another tab: ${this.encryptedStoreName}`);
        this.recordCleared = true;
      }
      this.recordSeen = stored !== null;
      this.data = stored ?? {};
    });
  }

  public async reEncrypt(encryptionKey?: CryptoKey) {
    (this.saveToIDBThrottled as any).clear();
    await this.queueOperation(async() => {
      const requestedKey = encryptionKey ?? await EncryptionKeyStore.get();
      if(this.recordCleared && !this.dirtyEntries.size && !this.pendingSaves.length) return;
      // * saves often persist before callers re-encrypt; do not repeat an idle write under the same key
      if(!this.dirtyEntries.size && !this.pendingSaves.length && this.recordSeen && this.recordKey === requestedKey) return;

      await this.saveToIDB(encryptionKey, undefined, true);
    });
  }

  public async flush() {
    (this.saveToIDBThrottled as any).clear();
    await this.queueOperation(async() => {
      if(this.recordCleared && !this.dirtyEntries.size && !this.pendingSaves.length) return;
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
        this.dirtyEntries.set(name, ++this.dirtyEntryVersion);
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
        this.dirtyEntries.set(name, ++this.dirtyEntryVersion);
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
      this.data = {};
      this.dirtyEntries.clear();
      // the saves waiting here are dropped with the record, so they must not resolve as persisted
      const droppedSaves = this.pendingSaves;
      this.pendingSaves = [];
      try {
        await this.withStoreLock(async() => {
          await this.storage.clear();
          this.lastWrittenRecord = undefined;
          this.recordCleared = false;
          this.recordSeen = false;
          this.recordKey = undefined;
        });
      } catch(error) {
        droppedSaves.forEach((save) => save.reject(error));
        throw error;
      }

      droppedSaves.forEach((save) => save.reject(new Error('Encrypted store was cleared, the save is dropped')));
    });
  }
}
