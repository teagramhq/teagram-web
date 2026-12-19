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
import EncryptionKeyStore from '@lib/passcode/keyStore';
import {isPasscodeStorageEnabledPersisted, withPasscodeStorageMigrationLock} from '@lib/passcode/storageMigrationLock';
import type {StorageMigrationContext, StorageMigrationRegistry} from '@lib/passcode/storageMigration';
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

export class AppStorageMigrationError extends Error {
  constructor(dbName: string, storeName: string, cause: unknown) {
    const detail = cause instanceof Error ? `: ${cause.message}` : '';
    super(`Could not migrate passcode storage ${dbName}/${storeName}${detail}`);
    this.name = 'AppStorageMigrationError';
    (this as any).cause = cause;
  }
}

export type StorageSelection<T extends Database<any>> =
  | {kind: 'plain', storage: IDBStorage<T>}
  | {kind: 'encrypted', storage: EncryptedStorageLayer<T>};

/* Storage extends {[name: string]: any} *//* Storage extends Record<string, any> */
export default class AppStorage<
  Storage extends Record<string, any>,
  T extends Database<any>
> {
  private static STORAGES: AppStorage<any, any>[] = [];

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


  private getPlainStorage(): IDBStorage<T> {
    return new IDBStorage(this.db, this.storeName);
  }

  private async getEncryptedStorage(): Promise<EncryptedStorageLayer<T>> {
    const {default: EncryptedStorageLayer} = await import('@lib/encryptedStorageLayer');
    return EncryptedStorageLayer.getInstance(this.db, this.encryptedStoreName);
  }

  public getStorageMigrationContext(): StorageMigrationContext<T> {
    return {
      isEncryptable: this.isEncryptable,
      db: this.db,
      storeName: this.storeName,
      getStorageState: () => this.storageState,
      setStorageState: (selection) => this.setStorageState(selection),
      restoreStorageState: (selection) => this.restoreStorageState(selection),
      getEncryptedStorage: () => this.getEncryptedStorage(),
      getPlainStorage: () => this.getPlainStorage(),
      log: this.log
    };
  }

  public setStorageState(selection: StorageSelection<T>) {
    this.storageState = selection;
    this.storagePromise = undefined;
  }

  public restoreStorageState(selection: StorageSelection<T> | undefined) {
    this.storageState = selection;
    this.storagePromise = undefined;
  }

  private getStorage(): Promise<StorageLayer> {
    if(this.storageState) return Promise.resolve(this.storageState.storage);

    return this.storagePromise ??= this.createStorage()
    .then((selection) => {
      const state = this.storageState ??= selection;
      return state.storage;
    })
    .finally(() => this.storagePromise = undefined); // * a failed open must not be cached, the next call retries
  }

  private async createStorage(migrationLockHeld = false): Promise<StorageSelection<T>> {
    if(!this.isEncryptable) {
      return {kind: 'plain', storage: this.getPlainStorage()};
    }

    if(!migrationLockHeld && (typeof navigator === 'undefined' || !navigator.locks) &&
      !await isPasscodeStorageEnabledPersisted()) {
      return {kind: 'plain', storage: this.getPlainStorage()};
    }

    let storage: EncryptedStorageLayer<T>;
    try {
      let shouldUseEncryptedStorage = await withPasscodeStorageMigrationLock(
        isPasscodeStorageEnabledPersisted,
        migrationLockHeld
      );
      if(!shouldUseEncryptedStorage) {
        return {kind: 'plain', storage: this.getPlainStorage()};
      }

      storage = await this.getEncryptedStorage();
      await storage.ensureLoaded();
      const plainStorage = this.getPlainStorage();
      while(true) {
        const sourceEntries = await plainStorage.getAllEntries();
        if(sourceEntries.length && !EncryptionKeyStore.getUndeferred()) {
          if(migrationLockHeld) throw new Error('Passcode recovery cannot wait for the encryption key while holding the migration lock');
          await EncryptionKeyStore.get();
        }

        const checkPersistedMode = async() => {
          if(!await isPasscodeStorageEnabledPersisted()) return false;

          const currentEntries = await plainStorage.getAllEntries();
          if(currentEntries.length && !EncryptionKeyStore.getUndeferred()) return 'key-not-ready' as const;
          await this.encryptLeftovers(storage, currentEntries);
          return true;
        };
        const result = await withPasscodeStorageMigrationLock(checkPersistedMode, migrationLockHeld);
        if(result !== 'key-not-ready') {
          shouldUseEncryptedStorage = result;
          break;
        }

        if(migrationLockHeld) throw new Error('Passcode recovery cannot wait for the encryption key while holding the migration lock');
        await EncryptionKeyStore.get();
      }
      if(!shouldUseEncryptedStorage) {
        this.log.warn(`passcode storage is disabled for ${this.db.name}/${this.storeName}; using plaintext storage`);
        return {kind: 'plain', storage: this.getPlainStorage()};
      }
    } catch(error) {
      throw new AppStorageMigrationError(this.db.name, this.storeName, error);
    }

    return {kind: 'encrypted', storage};
  }

  /**
   * A store that was never opened while the passcode was being enabled had nothing to migrate back then
   * (see `toggleEncrypted`), so its data was left lying in the unencrypted store - fold it in on the first open
   */
  private async encryptLeftovers(encryptedStorage: EncryptedStorageLayer<T>, entries?: IDBStorage.Entries) {
    entries ??= await this.getPlainStorage().getAllEntries();
    if(!entries.length) return;

    this.log.warn('found unencrypted entries, encrypting them', entries.length);

    await encryptedStorage.mergeDecrypted(Object.fromEntries(entries), {storeName: this.storeName, entries});
  }

  private async withStorageWrite<Result>(
    callback: (selection: StorageSelection<T>, migrationLockHeld: boolean) => Promise<Result>
  ): Promise<Result> {
    await this.getStorage();
    const selection = this.storageState;
    if(!this.isEncryptable) return callback(selection, false);
    if(selection.kind === 'encrypted') {
      if(!EncryptionKeyStore.getUndeferred()) {
        throw new AppStorageMigrationError(
          this.db.name,
          this.storeName,
          new Error('Passcode is enabled but this worker has no encryption key; unlock again before saving')
        );
      }
      return callback(selection, false);
    }

    if(typeof navigator === 'undefined' || !navigator.locks) {
      if(!await isPasscodeStorageEnabledPersisted()) return callback(selection, false);
    }

    let enteredLock = false;
    try {
      return await withPasscodeStorageMigrationLock(async() => {
        enteredLock = true;

        let currentSelection: StorageSelection<T>;
        try {
          if(!await isPasscodeStorageEnabledPersisted()) {
            currentSelection = {kind: 'plain', storage: this.getPlainStorage()};
            this.setStorageState(currentSelection);
          } else {
            if(!EncryptionKeyStore.getUndeferred()) {
              throw new Error('Passcode is enabled but this worker has no encryption key; unlock again before saving');
            }

            currentSelection = this.storageState?.kind === 'encrypted' ? this.storageState : undefined;
            if(!currentSelection) {
              const encryptedStorage = await this.getEncryptedStorage();
              await encryptedStorage.ensureLoaded();
              await this.encryptLeftovers(encryptedStorage, await this.getPlainStorage().getAllEntries());
              currentSelection = {kind: 'encrypted', storage: encryptedStorage};
              this.setStorageState(currentSelection);
            }
          }
        } catch(error) {
          throw new AppStorageMigrationError(this.db.name, this.storeName, error);
        }

        return callback(currentSelection, true);
      });
    } catch(error) {
      if(error instanceof AppStorageMigrationError || enteredLock) throw error;
      throw new AppStorageMigrationError(this.db.name, this.storeName, error);
    }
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

        await this.withStorageWrite(async(selection, migrationLockHeld) => {
          if(selection.kind === 'encrypted') await selection.storage.save(keys, values, migrationLockHeld);
          else await selection.storage.save(keys, values);
        });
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

        await this.withStorageWrite(async(selection) => {
          await selection.storage.delete(keys);
        });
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
   * Has to be awaited BEFORE the encryption key is replaced, otherwise a store nobody has opened yet
   * would stay encrypted with the old key and become unreadable
   */
  private async loadEncrypted(migrationLockHeld = false) {
    if(!this.isEncryptable) return;
    if(!(await DeferredIsUsingPasscode.isUsingPasscode())) return;

    if(migrationLockHeld) {
      this.storageState ??= await this.createStorage(true);
    } else {
      await this.getStorage();
    }
  }

  private async reEncrypt(encryptionKey?: CryptoKey) {
    const storageState = this.storageState;
    if(storageState?.kind !== 'encrypted') return;

    await storageState.storage.reEncrypt(encryptionKey);
  }

  public static async toggleEncryptedForAll(shouldEncrypt: boolean, migrationLockHeld = false) {
    const {toggleEncryptedForAll} = await import('@lib/passcode/storageMigration');
    const registry: StorageMigrationRegistry = {
      STORAGES: this.STORAGES.map((storage) => storage.getStorageMigrationContext()),
      freezeSavingAsync: (callback) => this.freezeSavingAsync(callback)
    };
    await toggleEncryptedForAll(registry, shouldEncrypt, migrationLockHeld);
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
