/*
 * Originally from:
 * https://github.com/zhukov/webogram
 * Copyright (C) 2014 Igor Zhukov <igor.beatle@gmail.com>
 * https://github.com/zhukov/webogram/blob/master/LICENSE
 */

import {CommonDatabase, getCommonDatabaseState} from '@config/databases/state';
import Modes from '@config/modes';
import deferredPromise, {CancellablePromise} from '@helpers/cancellablePromise';
import {IS_WORKER} from '@helpers/context';
import makeError from '@helpers/makeError';
import {StringKey, WorkerTaskTemplate} from '@types';
import type EncryptedStorageLayer from '@lib/encryptedStorageLayer';
import {logger} from '@lib/logger';
import MTProtoMessagePort from '@lib/mainWorker/mainMessagePort';
import DeferredIsUsingPasscode from '@lib/passcode/deferredIsUsingPasscode';
import EncryptionKeyStore from '@lib/passcode/keyStore';
import {isPasscodeStorageEnabledPersisted, withPasscodeStorageMigrationLock} from '@lib/passcode/storageMigrationLock';
import {listenForGuestCredentialInvalidation} from '@lib/guestCredentialBroadcast';
import {getRuntimeServerId, getServerStoragePrefix} from '@config/serverContext';

type LocalStorageEntrySnapshot = {present: boolean, value: any};
const ErrorWithCause = Error as new(message?: string, options?: {cause?: unknown}) => Error;

class LocalStorage<Storage extends Record<string, any>> {
  private prefix = '';
  private cache: Partial<Storage> = {};
  private useStorage = true;

  constructor(private log: ReturnType<typeof logger>) {
    if(Modes.test) {
      this.prefix = 't_';
    }
    this.prefix = getServerStoragePrefix() + this.prefix;

    if(typeof window !== 'undefined') {
      window.addEventListener('storage', (event) => {
        if(event.key === null) {
          this.cache = {};
        } else if(event.key.startsWith(this.prefix)) {
          const key = event.key.slice(this.prefix.length);
          delete this.cache[key as keyof Storage];
          if(key === 'guest-credential-lifecycle-clear.v1') {
            delete this.cache['guestCredentials' as keyof Storage];
          }
        }
      });
    }
  }

  public get<T extends keyof Storage>(key: T, useCache = true, strict = false): Storage[T] {
    if(this.cache.hasOwnProperty(key) && useCache) {
      return this.cache[key];
    } else if(this.useStorage) {
      let value: Storage[T];
      try {
        value = localStorage.getItem(this.prefix + (key as string)) as any;
      } catch(err) {
        this.useStorage = false;
        throw makeError('STORAGE_OFFLINE');
      }

      if(value !== null) {
        try {
          value = JSON.parse(value);
        } catch(error) {
          delete this.cache[key];
          if(strict) throw new ErrorWithCause(`Could not parse local storage value for ${String(key)}`, {cause: error});
          this.log.warn('could not parse local storage value', key, error);
          value = undefined;
        }
      } else {
        value = undefined;
      }

      return value;
    } else {
      throw makeError('STORAGE_OFFLINE');
    }
  }

  public getStrict<T extends keyof Storage>(key: T) {
    return this.get(key, false, true);
  }

  public set(obj: Partial<Storage>, onlyLocal = false) {
    let lastError: any;
    for(const key in obj) {
      if(obj.hasOwnProperty(key)) {
        const value = obj[key];
        const hadPreviousCache = Object.prototype.hasOwnProperty.call(this.cache, key);
        const previousCache = this.cache[key];
        this.cache[key] = value;

        if(!onlyLocal) {
          try {
            if(!this.useStorage) {
              throw makeError('STORAGE_OFFLINE');
            }

            const stringified = JSON.stringify(value);
            localStorage.setItem(this.prefix + key, stringified);
          } catch(err) {
            if(hadPreviousCache) this.cache[key] = previousCache;
            else delete this.cache[key];
            this.useStorage = false;
            lastError = err;
          }
        }
      }
    }

    if(lastError) {
      throw lastError;
    }
  }

  public restoreIfValueMatches(
    key: keyof Storage,
    expected: LocalStorageEntrySnapshot,
    previous: LocalStorageEntrySnapshot
  ) {
    const storageKey = this.prefix + (key as string);
    let currentValue: string | null;
    try {
      currentValue = localStorage.getItem(storageKey);
    } catch(error) {
      this.useStorage = false;
      throw error;
    }

    const matchesExpectedValue = expected.present ? currentValue !== null &&
      currentValue === String(JSON.stringify(expected.value)) : currentValue === null;
    if(!matchesExpectedValue) {
      if(currentValue === null) {
        delete this.cache[key];
      } else {
        let cachedValue: any = currentValue;
        try {
          cachedValue = JSON.parse(currentValue);
        } catch(error) {
          delete this.cache[key];
          this.log.warn('could not parse local storage value', key, error);
          return false;
        }
        this.cache[key] = cachedValue;
      }
      return false;
    }

    try {
      if(!previous.present) {
        localStorage.removeItem(storageKey);
        delete this.cache[key];
      } else {
        localStorage.setItem(storageKey, JSON.stringify(previous.value));
        this.cache[key] = previous.value;
      }
    } catch(error) {
      this.useStorage = false;
      throw error;
    }

    return true;
  }

  private deleteItem(key: keyof Storage, saveLocal: boolean, strict: boolean) {
    // ! it is needed here
    key = '' + (key as string);

    if(!saveLocal) {
      delete this.cache[key];
    }

    // if(this.useStorage) {
    try {
      localStorage.removeItem(this.prefix + (key as string));
    } catch(err) {
      this.log.error('local storage delete error', err, key);
      if(strict) throw err;
    }
    // }
  }

  public delete(key: keyof Storage, saveLocal = false) {
    this.deleteItem(key, saveLocal, false);
  }

  public deleteStrict(key: keyof Storage, saveLocal = false) {
    this.deleteItem(key, saveLocal, true);
  }

  public deleteIfValueMatches(key: keyof Storage, expectedValue: any): 'deleted' | 'missing' | 'changed' {
    const storageKey = this.prefix + (key as string);
    let currentValue: string | null;
    try {
      currentValue = localStorage.getItem(storageKey);
    } catch(error) {
      this.useStorage = false;
      throw error;
    }

    if(currentValue === null) {
      delete this.cache[key];
      return 'missing';
    }

    let parsedValue: any;
    try {
      parsedValue = JSON.parse(currentValue);
    } catch(error) {
      delete this.cache[key];
      throw new ErrorWithCause(`Could not parse local storage value for ${String(key)}`, {cause: error});
    }

    if(JSON.stringify(parsedValue) !== JSON.stringify(expectedValue)) {
      delete this.cache[key];
      return 'changed';
    }

    try {
      localStorage.removeItem(storageKey);
    } catch(error) {
      this.useStorage = false;
      throw error;
    }

    delete this.cache[key];
    return 'deleted';
  }

  public clear(preserveKeys: (keyof Storage)[] = []) {
    try {
      const obj: Partial<Storage> = {};
      if(preserveKeys?.length) {
        preserveKeys.forEach((key) => {
          const value = this.get(key);
          if(value !== undefined) {
            obj[key] = value;
          }
        });
      }

      if(this.prefix) {
        for(const key of Object.keys(localStorage)) {
          if(key.startsWith(this.prefix)) localStorage.removeItem(key);
        }
      } else {
        const persistentServerKeys = Object.keys(localStorage)
          .filter((key) => key.startsWith('teagram.') || /^teagram-custom-[0-9a-f]{64}:/.test(key))
          .map((key) => [key, localStorage.getItem(key)] as const);
        localStorage.clear();
        persistentServerKeys.forEach(([key, value]) => {
          if(value !== null) localStorage.setItem(key, value);
        });
      }

      Object.keys(this.cache).forEach((key) => {
        if(!preserveKeys.includes(key as keyof Storage)) delete this.cache[key as keyof Storage];
      });

      if(preserveKeys?.length) {
        this.set(obj);
      }
    } catch(err) {
      this.log.error('local storage clear error', err);
      throw err;
    }
  }

  public toggleStorage(enabled: boolean, clearWrite: boolean) {
    this.useStorage = enabled;

    if(!clearWrite) {
      return;
    }

    if(enabled) {
      return this.set(this.cache);
    }
  }
}

export interface LocalStorageProxyTask extends WorkerTaskTemplate {
  type: 'localStorageProxy',
  payload: {
    type: 'set' | 'get' | 'getStrict' | 'delete' | 'deleteStrict' | 'deleteIfValueMatches' | 'clear' | 'toggleStorage' | 'restoreIfValueMatches',
    args: any[]
  }
};

type EncryptedLocalStorageProxyTaskType = 'save' | 'get' | 'delete' | 'flush';

export interface LocalStorageEncryptedProxyTaskPayload {
  type: EncryptedLocalStorageProxyTaskType;
  args: Parameters<EncryptedStorageLayer<any>[EncryptedLocalStorageProxyTaskType]>;
};

export default class LocalStorageController<Storage extends Record<string, any>> {
  private static STORAGES: LocalStorageController<any>[] = [];

  private static ENCRYPTION_DB = getCommonDatabaseState();
  private static ENCRYPTION_DB_STORE_NAME = 'localStorage__encrypted' as const;

  private log = logger('[local-storage-controller]');

  private storage: LocalStorage<Storage>;
  private encryptedStorage: EncryptedStorageLayer<CommonDatabase>;

  private encryptableKeys: Set<keyof Storage>;
  private encryptionDeferred: CancellablePromise<void>;

  constructor(encryptableKeys: (keyof Storage)[] = []) {
    LocalStorageController.STORAGES.push(this);
    this.encryptableKeys = new Set(encryptableKeys);

    if(!IS_WORKER) {
      this.storage = new LocalStorage(this.log);
    }

    const guestCredentialsKey = 'guestCredentials' as keyof Storage;
    if(this.encryptableKeys.has(guestCredentialsKey)) {
      const refreshGuestCredentials = () => {
        void this.get(guestCredentialsKey as StringKey<keyof Storage>, false).catch((error) => {
          this.log.error('failed to refresh guest credentials after cross-tab invalidation', error);
        });
      };
      listenForGuestCredentialInvalidation(getRuntimeServerId(), refreshGuestCredentials);
      if(typeof window !== 'undefined') {
        window.addEventListener('storage', (event) => {
          if(event.key === `${getServerStoragePrefix()}guest-credential-lifecycle-clear.v1`) {
            refreshGuestCredentials();
          }
        });
      }
    }
  }

  private async getEncryptedStorage(load = true) {
    if(!this.encryptedStorage) {
      const {default: EncryptedStorageLayer} = await import('@lib/encryptedStorageLayer');
      this.encryptedStorage = EncryptedStorageLayer.getInstance(
        LocalStorageController.ENCRYPTION_DB, LocalStorageController.ENCRYPTION_DB_STORE_NAME
      );
    }

    if(load) await this.encryptedStorage.ensureLoaded();

    return this.encryptedStorage;
  }

  private async shouldUseEncryptableStorage(key: keyof Storage) {
    const isEncryptable = this.encryptableKeys.has(key);
    if(isEncryptable === false) return false;

    return DeferredIsUsingPasscode.isUsingPasscode();
  }

  public async localStorageProxy<T>(type: LocalStorageProxyTask['payload']['type'], ...args: LocalStorageProxyTask['payload']['args']): Promise<T> {
    if(IS_WORKER) {
      const port = MTProtoMessagePort.getInstance<false>();
      return port.invoke('localStorageProxy', {type, args});
    }

    args = Array.prototype.slice.call(args);

    // @ts-ignore
    return this.storage[type].apply(this.storage, args as any);
  }

  public async encryptedStorageProxy<T extends EncryptedLocalStorageProxyTaskType>(
    type: T,
    ...args: Parameters<EncryptedStorageLayer<any>[T]>
  ): Promise<Awaited<ReturnType<EncryptedStorageLayer<any>[T]>>> {
    if(!IS_WORKER) {
      const port = MTProtoMessagePort.getMasterInstance();
      return port.invoke('localStorageEncryptedProxy', {type, args});
    }

    const encryptedStorage = await this.getEncryptedStorage();
    // @ts-ignore
    return encryptedStorage[type](...args);
  }

  private async waitEncryptionToFinish() {
    if(this.encryptionDeferred) await this.encryptionDeferred;
  }

  private async withCurrentPasscodeMode<Result>(
    callback: (enabled: boolean, clearEpoch?: number) => Promise<Result>,
    migrationLockHeld = false
  ): Promise<Result> {
    let clearEpoch: number | undefined;
    if(!migrationLockHeld && !EncryptionKeyStore.getUndeferred() && DeferredIsUsingPasscode.isUsingPasscodeUndeferred()) {
      // Unlock can itself need the migration lock. Remember the epoch before
      // waiting so logout cannot turn this request into a fresh write.
      const storage = await this.getEncryptedStorage(false);
      clearEpoch = await storage.getPersistedClearEpoch();
      if(!await isPasscodeStorageEnabledPersisted()) throw new Error('Passcode was removed before unlock');
      await EncryptionKeyStore.get();
    }

    const update = async() => {
      const enabled = await isPasscodeStorageEnabledPersisted();
      if(clearEpoch !== undefined && !enabled) throw new Error('Passcode was removed while waiting for unlock');
      if(enabled && !EncryptionKeyStore.getUndeferred()) {
        throw new Error('Passcode is enabled but this worker has no current encryption session; unlock again before saving');
      }
      return callback(enabled, clearEpoch);
    };

    if(migrationLockHeld || typeof navigator === 'undefined' || !navigator.locks) return update();
    return withPasscodeStorageMigrationLock(update);
  }


  public async get<Key extends keyof Storage>(key: StringKey<Key>, useCache?: boolean) {
    await this.waitEncryptionToFinish();

    if(await this.shouldUseEncryptableStorage(key)) {
      const result = await this.encryptedStorageProxy('get', [key], useCache);
      return result[0] as Storage[Key];
    }

    return this.localStorageProxy<Storage[Key]>('get', key, useCache);
  }

  public async getFresh<Key extends keyof Storage>(key: StringKey<Key>) {
    await this.waitEncryptionToFinish();

    if(await this.shouldUseEncryptableStorage(key)) {
      const [value] = await this.encryptedStorageProxy('get', [key], false);
      return value as Storage[Key];
    }

    const value = await this.localStorageProxy<Storage[Key]>('get', key, false);
    await this.localStorageProxy<void>('set', {[key]: value}, true);
    return value;
  }

  public async set(obj: Partial<Storage>, migrationLockHeld = false) {
    await this.waitEncryptionToFinish();

    obj = {...obj};

    const encryptableKeys = Object.keys(obj).filter(key => this.encryptableKeys.has(key));
    const save = async(encrypted: boolean, clearEpoch?: number) => {
      if(encrypted && encryptableKeys.length) {
        const values = encryptableKeys.map((key) => obj[key]);
        await this.encryptedStorageProxy('save', encryptableKeys, values, true, clearEpoch);
        encryptableKeys.forEach((key) => {
          delete obj[key];
        });
      }

      if(Object.keys(obj).length) return this.localStorageProxy<void>('set', obj);
    };

    if(!encryptableKeys.length) return save(false);
    return this.withCurrentPasscodeMode(save, migrationLockHeld);
  }

  public async delete(key: StringKey<keyof Storage>, migrationLockHeld = false) {
    await this.waitEncryptionToFinish();

    if(!this.encryptableKeys.has(key)) return this.localStorageProxy<void>('delete', key);
    return this.withCurrentPasscodeMode(
      (enabled, clearEpoch) => enabled ?
        this.encryptedStorageProxy('delete', key, true, clearEpoch) : this.localStorageProxy<void>('delete', key),
      migrationLockHeld
    );
  }

  public async flush(migrationLockHeld = false) {
    await this.waitEncryptionToFinish();
    if(!this.encryptableKeys.size) return;
    await this.withCurrentPasscodeMode(async(enabled) => {
      if(enabled) await this.encryptedStorageProxy('flush');
    }, migrationLockHeld);
  }

  public toggleStorage(enabled: boolean, clearWrite: boolean) {
    return this.localStorageProxy<void>('toggleStorage', enabled, clearWrite);
  }

  private warnAboutEncrypting(methodName: string) {
    if(IS_WORKER) return false;

    this.log.warn(`${methodName} should not be called in a window client, call it only in the MTProto worker`);
    return true;
  }

  public async encryptEncryptable(migrationLockHeld = false): Promise<void> {
    if(this.warnAboutEncrypting('encryptEncryptable')) return;
    if(!migrationLockHeld) return withPasscodeStorageMigrationLock(() => this.encryptEncryptable(true));

    const encryptionDeferred = this.encryptionDeferred = deferredPromise();
    try {
      const encryptableKeys = Array.from(this.encryptableKeys.values());
      const values = await Promise.all(encryptableKeys.map((key) => this.localStorageProxy('getStrict', key)));

      const filteredEntries = encryptableKeys
      /*                    */.map((key, idx) => [key, values[idx]] as const)
      /*                    */.filter((entry) => entry[1]);

      const data = Object.fromEntries(filteredEntries);

      this.encryptedStorage = await this.getEncryptedStorage();
      let mergeReceipt: Awaited<ReturnType<typeof this.encryptedStorage.mergeDecrypted>> | undefined;
      const removedKeys = new Set<keyof Storage>();

      try {
        mergeReceipt = await this.encryptedStorage.mergeDecrypted(data);

        // Let window clients have the values in cache while we delete them, they might not have the values yet tho
        for(const [key, value] of filteredEntries) {
          await this.localStorageProxy('set', {[key]: value}, /* onlyLocal = */true);
        }

        const staleKeys: string[] = [];
        const changedKeys: string[] = [];
        for(const [key, value] of filteredEntries) {
          const result = await this.localStorageProxy<'deleted' | 'missing' | 'changed'>('deleteIfValueMatches', key, value);
          if(result === 'deleted') {
            removedKeys.add(key as keyof Storage);
          } else {
            staleKeys.push(key as string);
            if(result === 'changed') changedKeys.push(key as string);
          }
        }

        if(staleKeys.length) await this.encryptedStorage.removeMergedEntriesMissingFromPlain(mergeReceipt, staleKeys);
        if(changedKeys.length) {
          throw new Error(`Local storage keys changed during encryption migration: ${changedKeys.join(', ')}`);
        }

        const remainingValues = await Promise.all(encryptableKeys.map((key) => this.localStorageProxy('getStrict', key)));
        const remainingKeys = encryptableKeys.filter((_, index) => remainingValues[index] !== undefined);
        if(remainingKeys.length) {
          throw new Error(`Local storage keys remain in plaintext after encryption migration: ${remainingKeys.join(', ')}`);
        }
      } catch(error) {
        const rollbackErrors: unknown[] = [];
        const failedRestoreNames = new Set<string>();

        for(let i = 0; i < encryptableKeys.length; ++i) {
          const key = encryptableKeys[i];
          if(!removedKeys.has(key)) continue;

          try {
            const restored = await this.localStorageProxy<boolean>(
              'restoreIfValueMatches',
              key,
              {present: false, value: undefined},
              {present: true, value: values[i]}
            );
            if(!restored) {
              // Roll back our copied snapshot so a later retry can migrate the newer plaintext value.
              this.log.warn(`skipped restoring local storage key ${String(key)} because it changed during migration rollback`);
            }
          } catch(rollbackError) {
            failedRestoreNames.add(key as string);
            rollbackErrors.push(rollbackError);
          }
        }

        if(mergeReceipt) {
          try {
            await this.encryptedStorage.rollbackMergeDecrypted(mergeReceipt, [], failedRestoreNames);
          } catch(rollbackError) {
            rollbackErrors.push(rollbackError);
          }
        }

        if(rollbackErrors.length) {
          const rollbackFailure = new Error('Could not roll back local storage encryption');
          (rollbackFailure as any).cause = error;
          (rollbackFailure as any).rollbackErrors = rollbackErrors;
          throw rollbackFailure;
        }

        throw error;
      }
    } finally {
      encryptionDeferred.resolve();
      if(this.encryptionDeferred === encryptionDeferred) this.encryptionDeferred = undefined;
    }
  }

  /**
   * Reads the encrypted store into memory with the current key, to be awaited before that key is replaced
   */
  public async loadEncryptable() {
    if(this.warnAboutEncrypting('loadEncryptable')) return;

    const encryptedStorage = await this.getEncryptedStorage();
    await encryptedStorage.ensureLoaded();
  }

  public async reEncryptEncryptable(encryptionKey?: CryptoKey) {
    if(this.warnAboutEncrypting('reEncryptEncryptable')) return;

    const encryptionDeferred = this.encryptionDeferred = deferredPromise();
    try {
      const encryptedStorage = await this.getEncryptedStorage();
      await encryptedStorage.reEncrypt(encryptionKey);
    } finally {
      encryptionDeferred.resolve();
      if(this.encryptionDeferred === encryptionDeferred) this.encryptionDeferred = undefined;
    }
  }

  public async decryptEncryptable(migrationLockHeld = false): Promise<void> {
    if(this.warnAboutEncrypting('decryptEncryptable')) return;
    if(!migrationLockHeld) return withPasscodeStorageMigrationLock(() => this.decryptEncryptable(true));

    const encryptionDeferred = this.encryptionDeferred = deferredPromise();
    try {
      const encryptedStorage = await this.getEncryptedStorage();

      const encryptedSnapshot = await encryptedStorage.readDecryptedSnapshot();
      const entries = Object.entries(encryptedSnapshot.data);
      const filteredEntries = entries.filter((entry) => this.encryptableKeys.has(entry[0] as any)); // just in case
      const keys = filteredEntries.map(([key]) => key as keyof Storage);
      const previousValues = await Promise.all(keys.map((key) => this.localStorageProxy('get', key)));
      const data = Object.fromEntries(filteredEntries) as Partial<Storage>;
      const copiedEntries: {key: keyof Storage, value: any, previousValue: any}[] = [];

      try {
        for(let i = 0; i < keys.length; ++i) {
          const key = keys[i];
          const value = data[key];
          await this.localStorageProxy('set', {[key]: value});
          copiedEntries.push({key, value, previousValue: previousValues[i]});
        }
        await encryptedStorage.clearIfUnchanged(encryptedSnapshot);
      } catch(error) {
        const rollbackErrors: unknown[] = [];

        for(const {key, value, previousValue} of copiedEntries) {
          try {
            const restored = await this.localStorageProxy<boolean>(
              'restoreIfValueMatches',
              key,
              {present: true, value},
              {present: previousValue !== undefined, value: previousValue}
            );
            if(!restored) this.log.warn(`skipped restoring local storage key ${String(key)} because it changed during rollback`);
          } catch(rollbackError) {
            rollbackErrors.push(rollbackError);
          }
        }

        if(rollbackErrors.length) {
          const rollbackFailure = new Error('Could not roll back local storage decryption');
          (rollbackFailure as any).cause = error;
          (rollbackFailure as any).rollbackErrors = rollbackErrors;
          throw rollbackFailure;
        }

        throw error;
      }
    } finally {
      encryptionDeferred.resolve();
      if(this.encryptionDeferred === encryptionDeferred) this.encryptionDeferred = undefined;
    }
  }
}
