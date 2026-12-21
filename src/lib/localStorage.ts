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

  private requiresStrictStorage(key: string) {
    // Legacy DC credentials are stored separately from the encryptable account slots.
    return this.encryptableKeys.has(key) || /^dc\d+_(auth_key|server_salt)$/.test(key);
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
    const localMode = DeferredIsUsingPasscode.isUsingPasscodeUndeferred();
    if(!migrationLockHeld && !EncryptionKeyStore.getUndeferred() && localMode) {
      // Unlock can itself need the migration lock. Remember the epoch before
      // waiting so logout cannot turn this request into a fresh write.
      const storage = await this.getEncryptedStorage(false);
      clearEpoch = await storage.getPersistedClearEpoch();
      if(!await isPasscodeStorageEnabledPersisted()) throw new Error('Passcode was removed before unlock');
      await EncryptionKeyStore.get();
    }

    const update = async() => {
      const enabled = await isPasscodeStorageEnabledPersisted();
      // A partial update may have read its previous value from the other store.
      if(localMode !== undefined && localMode !== enabled) {
        throw new Error('Passcode mode changed in another tab. Reload this tab before saving.');
      }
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

    return this.localStorageProxy<Storage[Key]>('get', key, useCache, this.requiresStrictStorage(key));
  }

  public async getFresh<Key extends keyof Storage>(key: StringKey<Key>) {
    await this.waitEncryptionToFinish();

    if(await this.shouldUseEncryptableStorage(key)) {
      const [value] = await this.encryptedStorageProxy('get', [key], false);
      return value as Storage[Key];
    }

    const value = await this.localStorageProxy<Storage[Key]>('get', key, false, this.requiresStrictStorage(key));
    await this.localStorageProxy<void>('set', {[key]: value}, true);
    return value;
  }

  public async set(obj: Partial<Storage>, migrationLockHeld = false, onPlainCommit?: () => Promise<void>) {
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

      if(Object.keys(obj).length) await this.localStorageProxy<void>('set', obj);
      // Keep dependent plaintext writes in the same migration lock as the original commit.
      if(!encrypted && onPlainCommit) await onPlainCommit();
    };

    if(!encryptableKeys.length && !onPlainCommit) return save(false);
    return this.withCurrentPasscodeMode(save, migrationLockHeld);
  }

  public async delete(key: StringKey<keyof Storage>, migrationLockHeld = false) {
    await this.waitEncryptionToFinish();

    const deletePlain = () => this.localStorageProxy<void>(this.requiresStrictStorage(key) ? 'deleteStrict' : 'delete', key);
    if(!this.encryptableKeys.has(key)) return deletePlain();
    return this.withCurrentPasscodeMode(
      (enabled, clearEpoch) => enabled ?
        this.encryptedStorageProxy('delete', key, true, clearEpoch) : deletePlain(),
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

  public encryptEncryptable(migrationLockHeld = false) {
    return this.migrateLocalStorage('encrypt', migrationLockHeld);
  }

  public decryptEncryptable(migrationLockHeld = false) {
    return this.migrateLocalStorage('decrypt', migrationLockHeld);
  }

  private async migrateLocalStorage(direction: 'encrypt' | 'decrypt', migrationLockHeld: boolean): Promise<void> {
    if(this.warnAboutEncrypting(direction + 'Encryptable')) return;
    if(!migrationLockHeld) return withPasscodeStorageMigrationLock(() => this.migrateLocalStorage(direction, true));

    const encryptionDeferred = this.encryptionDeferred = deferredPromise();
    try {
      const {encrypt, decrypt} = await import('@lib/passcode/localStorageMigration');
      const migrate = direction === 'encrypt' ? encrypt : decrypt;
      await migrate<Storage>({
        encryptableKeys: this.encryptableKeys,
        localStorageProxy: this.localStorageProxy.bind(this),
        getEncryptedStorage: () => this.getEncryptedStorage(),
        log: this.log
      });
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
}
