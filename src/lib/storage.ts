/*
 * Originally from:
 * https://github.com/zhukov/webogram
 * Copyright (C) 2014 Igor Zhukov <igor.beatle@gmail.com>
 * https://github.com/zhukov/webogram/blob/master/LICENSE
 */

import {Database} from '@config/databases';
import DEBUG, {MOUNT_CLASS_TO} from '@config/debug';
// import DATABASE_SESSION from "@config/databases/session";
import deferredPromise, {CancellablePromise} from '@helpers/cancellablePromise';
import {IS_WORKER} from '@helpers/context';
import throttleWith from '@helpers/schedulers/throttleWith';
// import { WorkerTaskTemplate } from "@types";
import IDBStorage from '@lib/files/idb';
import {logger} from '@lib/logger';
import DeferredIsUsingPasscode from '@lib/passcode/deferredIsUsingPasscode';
import {isPasscodeStorageEnabledPersisted, withPasscodeStorageMigrationLock} from '@lib/passcode/storageMigrationLock';
import type EncryptedStorageLayer from '@lib/encryptedStorageLayer';
import type {StorageLayer} from '@lib/encryptedStorageLayer';

function noop() {}

/* export interface LocalStorageProxySetTask extends WorkerTaskTemplate {
  type: 'localStorageProxy',
  payload: {
    type: 'set',
    keys: string[],
    values: any[]
  }
};

export interface LocalStorageProxyDeleteTask extends WorkerTaskTemplate {
  type: 'localStorageProxy',
  payload: {
    type: 'delete',
    keys: string[]
  }
}; */

const THROTTLE_TIME = 16;
const PASSCODE_MIGRATION_BATCH_SIZE = 250;

export class AppStorageMigrationError extends Error {
  constructor(dbName: string, storeName: string, cause: unknown) {
    const detail = cause instanceof Error ? `: ${cause.message}` : '';
    super(`Could not migrate passcode storage ${dbName}/${storeName}${detail}`);
    this.name = 'AppStorageMigrationError';
    (this as any).cause = cause;
  }
}

type StorageSelection<T extends Database<any>> =
  | {kind: 'plain', storage: IDBStorage<T>}
  | {kind: 'encrypted', storage: EncryptedStorageLayer<T>};
type StorageEntrySnapshot = {present: boolean, value: any};

/* Storage extends {[name: string]: any} *//* Storage extends Record<string, any> */
export default class AppStorage<
  Storage extends Record<string, any>,
  T extends Database<any>
> {
  private static STORAGES: AppStorage<any, Database<any>>[] = [];

  private storageState: StorageSelection<T>;
  private storagePromise: Promise<StorageLayer>;

  // private cache: Partial<{[key: string]: Storage[typeof key]}> = {};
  private cache: Partial<Storage>;
  private useStorage: boolean;
  private savingFreezed: boolean;

  private getPromises: Map<keyof Storage, CancellablePromise<Storage[keyof Storage]>>;
  private getThrottled: () => void;

  private keysToSet: Set<keyof Storage>;
  private keysToRejectOnSaveError: Set<keyof Storage>;
  private saveThrottled: () => void;
  private saveDeferred: CancellablePromise<void>;

  private keysToDelete: Set<keyof Storage>;
  private deleteThrottled: () => void;
  private deleteDeferred: CancellablePromise<void>;

  private isEncryptable: boolean;
  private encryptedStoreName?: T['stores'][number]['encryptedName'];
  private sensitiveKeys: Set<keyof Storage>;

  private log: ReturnType<typeof logger>;

  private get usingEncryptedStorage() {
    return this.storageState?.kind === 'encrypted';
  }

  constructor(private db: T, private storeName: T['stores'][number]['name'], sensitiveKeys: (keyof Storage)[] = []) {
    this.log = logger(`AS-${db.name}-${storeName}`);
    this.sensitiveKeys = new Set(sensitiveKeys);

    this.cache = {};
    this.getPromises = new Map();
    this.keysToSet = new Set();
    this.keysToRejectOnSaveError = new Set();
    this.saveDeferred = deferredPromise();
    this.keysToDelete = new Set();
    this.deleteDeferred = deferredPromise();

    const store = db.stores.find(store => store.name === storeName);
    this.isEncryptable = !!store?.encryptedName;
    this.encryptedStoreName = store?.encryptedName;

    if(AppStorage.STORAGES.length) {
      this.useStorage = AppStorage.STORAGES[0].useStorage;
    } else {
      this.useStorage = true;
    }

    this.savingFreezed = false;

    AppStorage.STORAGES.push(this);

    this.saveThrottled = throttleWith(queueMicrotask, this._save, /* THROTTLE_TIME,  */false);
    this.deleteThrottled = throttleWith(queueMicrotask, this._delete, /* THROTTLE_TIME,  */false);
    this.getThrottled = throttleWith(queueMicrotask, this._get, /* THROTTLE_TIME,  */false);
  }


  private getPlainStorage() {
    return new IDBStorage(this.db, this.storeName);
  }

  private async getEncryptedStorage() {
    const {default: EncryptedStorageLayer} = await import('@lib/encryptedStorageLayer');
    return EncryptedStorageLayer.getInstance(this.db, this.encryptedStoreName);
  }

  private getStorage(migrationLockHeld = false): Promise<StorageLayer> {
    if(this.storageState) return Promise.resolve(this.storageState.storage);

    const createSelection = () => this.createStorage(migrationLockHeld)
    .then((selection) => {
      const state = this.storageState ??= selection;
      return state.storage;
    });

    // An ordinary open may be waiting for the migration lock held by this caller.
    // Joining that promise would make the migration wait on its own lock.
    if(migrationLockHeld) return createSelection();

    return this.storagePromise ??= createSelection()
    .finally(() => this.storagePromise = undefined); // * a failed open must not be cached, the next call retries
  }

  private async createStorage(migrationLockHeld = false): Promise<StorageSelection<T>> {
    const isEncryptable = this.isEncryptable ?
      await DeferredIsUsingPasscode.isUsingPasscode() :
      false;

    if(!isEncryptable) {
      return {kind: 'plain', storage: this.getPlainStorage()};
    }

    let storage: EncryptedStorageLayer<T>;
    try {
      storage = await this.getEncryptedStorage();
      await storage.ensureLoaded();
      const checkPersistedMode = async() => {
        if(!await isPasscodeStorageEnabledPersisted()) return false;
        await this.encryptLeftovers(storage);
        return true;
      };
      const shouldUseEncryptedStorage = migrationLockHeld ?
        await checkPersistedMode() :
        await withPasscodeStorageMigrationLock(checkPersistedMode);
      if(!shouldUseEncryptedStorage) return {kind: 'plain', storage: this.getPlainStorage()};
    } catch(error) {
      throw new AppStorageMigrationError(this.db.name, this.storeName, error);
    }

    return {kind: 'encrypted', storage};
  }

  /**
   * A store that was never opened while the passcode was being enabled had nothing to migrate back then
   * (see `toggleEncrypted`), so its data was left lying in the unencrypted store - fold it in on the first open
   */
  private async encryptLeftovers(encryptedStorage: EncryptedStorageLayer<T>) {
    const plainStorage = this.getPlainStorage();

    const entries = await plainStorage.getAllEntries();
    if(!entries.length) return;

    this.log.warn('found unencrypted entries, encrypting them', entries.length);

    await encryptedStorage.mergeDecrypted(Object.fromEntries(entries), {storeName: this.storeName, entries});
  }

  private _save = async() => {
    const deferred = this.saveDeferred;
    this.saveDeferred = deferredPromise();

    const set = this.keysToSet;
    if(set.size) {
      const keys = Array.from(set.values()) as string[];
      set.clear();

      const shouldRejectOnSaveError = keys.some((key) => this.keysToRejectOnSaveError.has(key as keyof Storage));
      keys.forEach((key) => this.keysToRejectOnSaveError.delete(key as keyof Storage));

      const values = keys.map((key) => this.cache[key]);
      try {
        // console.log('setItem: will set', key/* , value */);
        // await this.cacheStorage.delete(key); // * try to prevent memory leak in Chrome leading to 'Unexpected internal error.'
        // await this.storage.save(key, new Response(value, {headers: {'Content-Type': 'application/json'}}));

        /* if(db === DATABASE_SESSION && !('localStorage' in self)) { // * support legacy Webogram's localStorage
          self.postMessage({
            type: 'localStorageProxy',
            payload: {
              type: 'set',
              keys,
              values
            }
          } as LocalStorageProxySetTask);
        } */

        const storage = await this.getStorage();
        await storage.save(keys, values);
        // console.log('setItem: have set', key/* , value */);
      } catch(e) {
        // this.useCS = false;
        const usingEncryptedStorage = this.usingEncryptedStorage || e instanceof AppStorageMigrationError;
        if(shouldRejectOnSaveError || keys.some((key) => this.sensitiveKeys.has(key as keyof Storage)) ||
          usingEncryptedStorage) {
          const message = usingEncryptedStorage ? 'set error in encrypted storage' : 'set error for sensitive storage values';
          this.log.error(message, e, keys);
          deferred.reject(e);
        } else {
          this.log.error('set error', e, keys, values);
        }
      }
    }

    if(!deferred.isRejected) deferred.resolve();

    if(set.size) {
      this.saveThrottled();
    }
  };

  private _delete = async() => {
    const deferred = this.deleteDeferred;
    this.deleteDeferred = deferredPromise();

    const set = this.keysToDelete;
    if(set.size) {
      const keys = Array.from(set.values()) as string[];
      set.clear();

      try {
        /* if(db === DATABASE_SESSION && !('localStorage' in self)) { // * support legacy Webogram's localStorage
          self.postMessage({
            type: 'localStorageProxy',
            payload: {
              type: 'delete',
              keys
            }
          } as LocalStorageProxyDeleteTask);
        } */

        const storage = await this.getStorage();
        await storage.delete(keys);
      } catch(e) {
        this.log.error('delete error', e, keys);
        if(keys.some((key) => this.sensitiveKeys.has(key as keyof Storage)) || this.usingEncryptedStorage ||
          e instanceof AppStorageMigrationError) {
          deferred.reject(e);
        }
      }
    }

    if(!deferred.isRejected) deferred.resolve();

    if(set.size) {
      this.deleteThrottled();
    }
  };

  private _get = async() => {
    const keys = Array.from(this.getPromises.keys());

    const handleError = (error: unknown) => {
      const apiError = error as ApiError;
      const ignoreErrors: Set<ErrorType> = new Set(['NO_ENTRY_FOUND', 'STORAGE_OFFLINE']);
      const hasSensitiveKey = keys.some((key) => this.sensitiveKeys.has(key));
      const isMigrationError = error instanceof AppStorageMigrationError;
      if(hasSensitiveKey || isMigrationError || !ignoreErrors.has(apiError?.type)) {
        if(!hasSensitiveKey && !isMigrationError) this.useStorage = false;
        this.log.error(hasSensitiveKey ? 'get error for sensitive storage values' : 'get error', error, keys, this.storeName);
      }

      for(const key of keys) {
        const deferred = this.getPromises.get(key);
        if(deferred) {
          if(this.sensitiveKeys.has(key) || isMigrationError) deferred.reject(error);
          else deferred.resolve(undefined);
          this.getPromises.delete(key);
        }
      }
    };

    const handleFinish = () => {
      if(this.getPromises.size) this.getThrottled();
    };

    try {
      const storage = await this.getStorage();
      let hasSensitiveKey = false;
      if(storage instanceof IDBStorage && this.sensitiveKeys.size) {
        for(const key of keys) {
          if(this.sensitiveKeys.has(key)) {
            hasSensitiveKey = true;
            break;
          }
        }
      }
      const valuesPromise = storage instanceof IDBStorage ?
        storage.get(keys as string[], undefined, hasSensitiveKey) :
        storage.get(keys as string[]);
      valuesPromise.then((values) => {
        for(let i = 0, length = keys.length; i < length; ++i) {
          const key = keys[i];
          const deferred = this.getPromises.get(key);
          if(deferred) {
            // @ts-ignore
            deferred.resolve(this.cache[key] = values[i]);
            this.getPromises.delete(key);
          }
        }

        // console.log('[AS]: get time', keys, performance.now() - perf);
      }, handleError).finally(handleFinish);
    } catch(error) {
      handleError(error);
      handleFinish();
    }
  };

  public isAvailable() {
    return this.useStorage;
  }

  public getCache() {
    return this.cache;
  }

  public getFromCache<T extends keyof Storage>(key: T) {
    return this.cache[key];
  }

  public setToCache(key: keyof Storage, value: Storage[typeof key]) {
    return this.cache[key] = value;
  }

  public async get<T extends keyof Storage>(key: T, useCache = true): Promise<Storage[T]> {
    if(!this.useStorage && this.sensitiveKeys.has(key)) {
      throw new Error('Sensitive storage is unavailable.');
    }

    if(this.cache.hasOwnProperty(key) && useCache) {
      return this.getFromCache(key);
    } else if(this.useStorage) {
      if(!useCache && this.sensitiveKeys.has(key)) {
        await this.getStorage();
        const storageState = this.storageState;
        if(storageState?.kind === 'encrypted') {
          const [value] = await storageState.storage.get<Storage[T]>([key as string], false);
          this.cache[key] = value;
          return value;
        }
      }

      const r = this.getPromises.get(key);
      if(r) return r as any;

      const p = deferredPromise<Storage[T]>();
      this.getPromises.set(key, p as any);

      this.getThrottled();

      return p;
    }/*  else {
      throw 'something went wrong';
    } */
  }

  /** Read the persisted value without the cache or the ordinary non-sensitive error fallback. */
  public async getStrict<T extends keyof Storage>(key: T): Promise<Storage[T]> {
    if(!this.useStorage) throw new Error('Storage is unavailable.');

    const storage = await this.getStorage();
    const [value] = await storage.get<Storage[T]>([key as string]);
    this.cache[key] = value;
    return value;
  }

  public async getAll(): Promise<any[]> {
    const storage = await this.getStorage();
    return storage.getAll().catch(() => [] as any[]);
  }

  public async getAllKeys(): Promise<IDBValidKey[]> {
    const storage = await this.getStorage();
    return storage.getAllKeys().catch(() => [] as IDBValidKey[]);
  }

  public async getAllEntries() {
    const storage = await this.getStorage();
    if(this.sensitiveKeys.size) return storage.getAllEntries();
    return storage.getAllEntries().catch(() => [] as IDBStorage.Entries);
  }

  public async flush() {
    await this.getStorage();
    const storageState = this.storageState;
    if(storageState?.kind === 'encrypted') await storageState.storage.flush();
  }

  private warnAboutSaving() {
    // TODO: Save data only in worker
    // if(DEBUG && typeof window !== 'undefined' && this.isEncryptable) {
    //   const message = 'Encryptable storages should not be used in a window client, only in the shared worker. This avoids data mismatches when the lock screen feature is activated';
    //   this.log.error(message);
    //   throw new Error(message);
    // }
  }

  public set(obj: Partial<Storage>, onlyLocal = false) {
    // console.log('storageSetValue', obj, callback, arguments);

    const canUseStorage = this.useStorage && !onlyLocal && !this.savingFreezed;

    this.warnAboutSaving();

    if((!this.useStorage || this.savingFreezed) && Object.keys(obj).some((key) => this.sensitiveKeys.has(key as keyof Storage))) {
      return Promise.reject(new Error('Sensitive storage is unavailable.'));
    }

    let setSomething = false;
    for(const key in obj) {
      if(obj.hasOwnProperty(key)) {
        const value = obj[key];
        this.setToCache(key, value);

        // let perf = /* DEBUG */false ? performance.now() : 0;
        // value = JSON.stringify(value);

        // if(perf) {
        //   let elapsedTime = performance.now() - perf;
        //   if(elapsedTime > 10) {
        //     console.warn('LocalStorage set: stringify time by JSON.stringify:', elapsedTime, key);
        //   }
        // }

        /* perf = performance.now();
        value = stringify(value);
        console.log('LocalStorage set: stringify time by own stringify:', performance.now() - perf); */

        if(canUseStorage) {
          this.keysToSet.add(key);
          this.keysToDelete.delete(key);
          this.saveThrottled();
        }

        setSomething = true;
      }
    }

    return canUseStorage && setSomething ? this.saveDeferred : Promise.resolve();
  }

  public setDurably(obj: Partial<Storage>) {
    if(!this.useStorage || this.savingFreezed) {
      return Promise.reject(new Error('Durable storage is unavailable.'));
    }

    Object.keys(obj).forEach((key) => this.keysToRejectOnSaveError.add(key as keyof Storage));
    return this.set(obj);
  }

  public delete(key: keyof Storage, saveLocal = false) {
    /* if(!this.cache.hasOwnProperty(key)) {
      return;
    } */

    this.warnAboutSaving();

    if((!this.useStorage || this.savingFreezed) && this.sensitiveKeys.has(key)) {
      return Promise.reject(new Error('Sensitive storage is unavailable.'));
    }

    // ! it is needed here
    key = '' + (key as string);

    if(!saveLocal) {
      delete this.cache[key];
    }

    if(this.useStorage) {
      this.keysToSet.delete(key);
      this.keysToDelete.add(key);
      this.deleteThrottled();
    }

    return this.useStorage ? this.deleteDeferred : Promise.resolve();
  }

  public async clear(saveLocal = false) {
    if(!saveLocal) {
      for(const i in this.cache) {
        delete this.cache[i];
      }
    }

    // * both stores are wiped directly, without opening the storage: opening the encrypted one waits for
    // * the passcode key, and clearing has to work while locked (logging out from the lock screen)
    try {
      await Promise.all([
        this.getPlainStorage().clear(),
        this.isEncryptable && this.getEncryptedStorage().then(storage => storage.clear())
      ]);
    } catch(error) {
      this.log.error('clear error', error, this.storeName);
      throw error;
    }
  }

  public async unfreezeAsync(callback: () => Promise<unknown>) {
    const prevFreezed = this.savingFreezed;
    this.savingFreezed = false;
    try {
      await callback();
    } catch(err) {
      console.error('unfreezeAsync callback error:', err);
    }
    this.savingFreezed = prevFreezed;
  }

  // public close() { // This closes the whole database, not the store!
  //   return this.getStorage().then(storage => storage.close());
  // }

  public static toggleStorage(enabled: boolean, clearWrite: boolean) {
    return Promise.all(this.STORAGES.map((storage) => {
      storage.useStorage = enabled;

      if(!IS_WORKER || !clearWrite) {
        return;
      }

      if(!enabled) {
        storage.keysToSet.clear();
        storage.keysToDelete.clear();
        storage.getPromises.forEach((deferred) => deferred.resolve(undefined));
        storage.getPromises.clear();
      } else {
        return storage.set(storage.cache);
      }
    })).catch(noop);
  }

  public static freezeSaving<T extends Database<any>>(callback: () => any, names: T['stores'][number]['name'][]) {
    this.STORAGES.forEach((storage) => storage.savingFreezed = true);
    try {
      callback();
    } catch(err) {
      console.error('freezeSaving callback error:', err);
    }
    this.STORAGES.forEach((storage) => storage.savingFreezed = false);
  }

  public static async freezeSavingAsync(callback: () => Promise<unknown>) {
    this.STORAGES.forEach((storage) => storage.savingFreezed = true);
    try {
      await callback();
    } catch(err) {
      console.error('freezeSavingAsync callback error:', err);
      throw err;
    } finally {
      this.STORAGES.forEach((storage) => storage.savingFreezed = false);
    }
  }

  /**
   * The direction is taken from the argument, never from `this.storage`: the store might not have been
   * opened yet, and by the time this runs `getStorage` would already answer with the layer the new flag
   * dictates, so the data would be read from the empty destination and left in the source
   */
  private async toggleEncrypted(shouldEncrypt: boolean) {
    if(!this.isEncryptable) return;

    const encryptedStorage = await this.getEncryptedStorage();
    const plainStorage = this.getPlainStorage();

    // A storage open can be waiting for the migration lock held by this passcode transition.
    // The open rechecks the persisted mode under that lock before publishing its selection.
    const previousStorage = this.storageState;
    const plainEntries = await plainStorage.getAllEntries();
    const plainValues = new Map(plainEntries.map(([name, value]) => [name as string, value]));
    const lastCopiedPlainValues = new Map(plainValues);
    const plainChanges = new Map<string, {written: StorageEntrySnapshot, previous: StorageEntrySnapshot}>();
    const encryptedEntriesToPreserve = new Set<string>();
    let mergeReceipt: Awaited<ReturnType<typeof encryptedStorage.mergeDecrypted>> | undefined;
    const copiedEncryptedEntries: {name: string, value: string | undefined}[] = [];

    const removeEncryptedCopiesForMissingPlain = async(names: string[]) => {
      if(!names.length) return;

      await encryptedStorage.removeMergedEntriesMissingFromPlain(mergeReceipt, names);
      const missingNames = new Set(names);
      const copiedEntries = copiedEncryptedEntries.filter(({name}) => missingNames.has(name));
      if(copiedEntries.length) await encryptedStorage.rollbackMergeDecrypted(undefined, copiedEntries);

      names.forEach((name) => {
        lastCopiedPlainValues.delete(name);
        plainChanges.delete(name);
      });
      for(let index = copiedEncryptedEntries.length - 1; index >= 0; --index) {
        if(missingNames.has(copiedEncryptedEntries[index].name)) copiedEncryptedEntries.splice(index, 1);
      }
    };

    const rollbackPlainChanges = async() => {
      const rollbackErrors: unknown[] = [];
      for(const [name, change] of plainChanges) {
        try {
          const restored = await plainStorage.restoreIfValueMatches(name, change.written, change.previous);
          if(!restored) {
            // Leave this migration's encrypted snapshot removable so a retry can copy the current plaintext value.
            this.log.warn(`skipped rollback of plain storage key ${name} because it changed during migration`);
          }
        } catch(error) {
          encryptedEntriesToPreserve.add(name);
          this.log.error(`failed to restore plaintext key ${name} during migration rollback`, error);
          rollbackErrors.push(error);
        }
      }

      if(rollbackErrors.length) {
        const preservedNames = Array.from(encryptedEntriesToPreserve).join(', ');
        const rollbackFailure = new Error(
          `Could not restore plaintext keys for ${this.db.name}/${this.storeName}; encrypted copies preserved for: ${preservedNames}`
        );
        (rollbackFailure as any).cause = rollbackErrors[0];
        (rollbackFailure as any).rollbackErrors = rollbackErrors;
        throw rollbackFailure;
      }
    };

    try {
      if(shouldEncrypt) {
        const encryptedBaseline = (await encryptedStorage.readDecryptedSnapshot()).data;
        mergeReceipt = await encryptedStorage.mergeDecrypted(Object.fromEntries(plainEntries));
        this.storageState = {kind: 'encrypted', storage: encryptedStorage};
        let remainingPlainEntries = await plainStorage.getAllEntries();
        const remainingPlainNames = new Set(remainingPlainEntries.map(([name]) => name as string));
        const missingSnapshotNames = plainEntries.map(([name]) => name as string)
        .filter((name) => !remainingPlainNames.has(name));
        await removeEncryptedCopiesForMissingPlain(missingSnapshotNames);

        while(remainingPlainEntries.length) {
          const names = remainingPlainEntries.map(([name]) => name as string);
          for(let index = 0; index < names.length; index += PASSCODE_MIGRATION_BATCH_SIZE) {
            let pendingNames = names.slice(index, index + PASSCODE_MIGRATION_BATCH_SIZE);
            while(pendingNames.length) {
              const currentValues = await plainStorage.get(pendingNames);
              const copiedNames: string[] = [];
              const copiedValues: any[] = [];

              pendingNames.forEach((key, valueIndex) => {
                const current = currentValues[valueIndex];
                const hadCopiedValue = lastCopiedPlainValues.has(key);
                if(current !== undefined && (!hadCopiedValue ||
                  JSON.stringify(current) !== JSON.stringify(lastCopiedPlainValues.get(key)))) {
                  copiedNames.push(key);
                  copiedValues.push(current);
                }
              });

              if(copiedNames.length) {
                await encryptedStorage.save(copiedNames, copiedValues);
                copiedNames.forEach((key, valueIndex) => {
                  const value = copiedValues[valueIndex];
                  copiedEncryptedEntries.push({name: key, value: JSON.stringify(value)});
                  lastCopiedPlainValues.set(key, value);
                });
              }

              const deletionResults = await plainStorage.deleteIfValuesMatch(
                pendingNames.map((key, valueIndex) => [key, currentValues[valueIndex]])
              );
              const changedNames: string[] = [];
              const missingNames: string[] = [];
              const deletedUndefinedNames: string[] = [];
              deletionResults.forEach((result, valueIndex) => {
                const key = pendingNames[valueIndex];
                const current = currentValues[valueIndex];
                if(result === 'changed') {
                  changedNames.push(key);
                } else if(result === 'missing') {
                  missingNames.push(key);
                } else {
                  plainChanges.set(key, {
                    written: {present: false, value: undefined},
                    previous: {present: true, value: current}
                  });
                  if(current === undefined) deletedUndefinedNames.push(key);
                }
              });

              if(deletedUndefinedNames.length) {
                const entriesToDelete = deletedUndefinedNames.flatMap((name) =>
                  Object.prototype.hasOwnProperty.call(encryptedBaseline, name) ?
                    [{name, value: JSON.stringify(encryptedBaseline[name])}] : []
                );
                if(entriesToDelete.length) await encryptedStorage.rollbackMergeDecrypted(undefined, entriesToDelete);
                await removeEncryptedCopiesForMissingPlain(deletedUndefinedNames);
              }
              await removeEncryptedCopiesForMissingPlain(missingNames);
              pendingNames = changedNames;
            }
          }

          remainingPlainEntries = await plainStorage.getAllEntries();
        }
      } else {
        const encryptedSnapshot = await encryptedStorage.readDecryptedSnapshot();
        const encryptedEntries = Object.entries(encryptedSnapshot.data);
        if(encryptedEntries.length) {
          encryptedEntries.forEach(([name, value]) => {
            plainChanges.set(name, {
              written: {present: true, value},
              previous: {present: plainValues.has(name), value: plainValues.get(name)}
            });
          });
          await plainStorage.save(encryptedEntries.map((entry) => entry[0] as string), encryptedEntries.map((entry) => entry[1]));
        }

        await encryptedStorage.clearIfUnchanged(encryptedSnapshot);

        this.storageState = {kind: 'plain', storage: plainStorage};
      }

      this.storagePromise = undefined;
    } catch(error) {
      const rollbackErrors: unknown[] = [];

      try {
        await rollbackPlainChanges();
      } catch(rollbackError) {
        rollbackErrors.push(rollbackError);
      }

      if(mergeReceipt || copiedEncryptedEntries.length) {
        try {
          await encryptedStorage.rollbackMergeDecrypted(mergeReceipt, copiedEncryptedEntries, encryptedEntriesToPreserve);
        } catch(rollbackError) {
          rollbackErrors.push(rollbackError);
        }
      }

      this.storageState = previousStorage;
      this.storagePromise = undefined;

      if(rollbackErrors.length) {
        const preservedNames = Array.from(encryptedEntriesToPreserve);
        const preservationDetails = preservedNames.length ? `; encrypted copies preserved for keys: ${preservedNames.join(', ')}` : '';
        const rollbackFailure = new Error(
          `Could not restore ${this.db.name}/${this.storeName} after passcode migration failed${preservationDetails}`
        );
        (rollbackFailure as any).cause = error;
        (rollbackFailure as any).rollbackErrors = rollbackErrors;
        throw rollbackFailure;
      }

      throw error;
    }
  }

  /**
   * Has to be awaited BEFORE the encryption key is replaced, otherwise a store nobody has opened yet
   * would stay encrypted with the old key and become unreadable
   */
  private async loadEncrypted(migrationLockHeld = false) {
    if(!this.isEncryptable) return;
    if(!(await DeferredIsUsingPasscode.isUsingPasscode())) return;

    await this.getStorage(migrationLockHeld);
  }

  private async reEncrypt(encryptionKey?: CryptoKey) {
    const storageState = this.storageState;
    if(storageState?.kind !== 'encrypted') return;

    await storageState.storage.reEncrypt(encryptionKey);
  }

  public static async toggleEncryptedForAll(shouldEncrypt: boolean, migrationLockHeld = false) {
    // this.freezeSaving()
    const migrate = () => this.freezeSavingAsync(async() => {
      const migrated: AppStorage<any, Database<any>>[] = [];

      try {
        for(const storage of this.STORAGES) {
          await storage.toggleEncrypted(shouldEncrypt);
          migrated.push(storage);
        }
      } catch(error) {
        const rollbackErrors: unknown[] = [];

        for(const storage of migrated.reverse()) {
          try {
            await storage.toggleEncrypted(!shouldEncrypt);
          } catch(rollbackError) {
            rollbackErrors.push(rollbackError);
          }
        }

        if(rollbackErrors.length) {
          const rollbackFailure = new Error('Could not roll back every passcode storage migration');
          (rollbackFailure as any).cause = error;
          (rollbackFailure as any).rollbackErrors = rollbackErrors;
          throw rollbackFailure;
        }

        throw error;
      }
    });
    if(migrationLockHeld) await migrate();
    else await withPasscodeStorageMigrationLock(migrate);
  }

  public static async loadEncryptedForAll(migrationLockHeld = false) {
    await Promise.all(this.STORAGES.map((storage) => storage.loadEncrypted(migrationLockHeld)));
  }

  public static async reEncryptEncrypted(encryptionKey?: CryptoKey) {
    await this.freezeSavingAsync(async() => {
      for(const storage of this.STORAGES) {
        await storage.reEncrypt(encryptionKey);
      }
    });
  }

  /* public deleteDatabase() {
    return IDBStorage.deleteDatabase().catch(noop);
  } */
}

MOUNT_CLASS_TO && (MOUNT_CLASS_TO.AppStorage = AppStorage);
