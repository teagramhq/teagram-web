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
import EncryptedStorageLayer from '@lib/encryptedStorageLayer';
import type IDBStorage from '@lib/files/idb';
import {logger} from '@lib/logger';
import MTProtoMessagePort from '@lib/mainWorker/mainMessagePort';
import DeferredIsUsingPasscode from '@lib/passcode/deferredIsUsingPasscode';
import {writePasscodeStorage} from '@lib/passcode/storageLock';
import {listenForGuestCredentialInvalidation} from '@lib/guestCredentialBroadcast';
import {getRuntimeServerId, getServerStoragePrefix} from '@config/serverContext';


/** and read back as the number the account data keeps */
function fromAccountSlot(key: string, value: any) {
  if(/^account\d+$/.test(key) && typeof value?.userId === 'string') {
    return {...value, userId: +value.userId};
  }

  return value;
}

/** an account slot is kept as Web A writes and compares it: the user id as a string */
function asAccountSlot(key: string, value: any) {
  if(/^account\d+$/.test(key) && value?.userId !== undefined) {
    return {...value, userId: '' + value.userId};
  }

  return value;
}

class LocalStorage<Storage extends Record<string, any>> {
  private prefix = '';
  private cache: Partial<Storage> = {};
  private useStorage = true;

  constructor() {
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

  public get<T extends keyof Storage>(key: T, useCache = true): Storage[T] {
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
          value = fromAccountSlot(key as string, JSON.parse(value));
        } catch(err) {
          // console.error(err);
        }
      } else {
        value = undefined;
      }

      return value;
    } else {
      throw makeError('STORAGE_OFFLINE');
    }
  }

  public set(obj: Partial<Storage>, onlyLocal = false) {
    let lastError: any;
    for(const key in obj) {
      if(obj.hasOwnProperty(key)) {
        const value = obj[key];
        this.cache[key] = value;

        if(!onlyLocal) {
          try {
            if(!this.useStorage) {
              throw makeError('STORAGE_OFFLINE');
            }

            const stringified = JSON.stringify(asAccountSlot(key, value));
            localStorage.setItem(this.prefix + key, stringified);
          } catch(err) {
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

  public delete(key: keyof Storage, saveLocal = false) {
    // ! it is needed here
    key = '' + (key as string);

    if(!saveLocal) {
      delete this.cache[key];
    }

    // if(this.useStorage) {
    try {
      localStorage.removeItem(this.prefix + (key as string));
    } catch(err) {

    }
    // }
  }

  public clear(preserveKeys: (keyof Storage)[] = []) {
    // * not swallowed: a logout must not pass for done with keys left behind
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
    type: 'set' | 'get' | 'delete' | 'clear' | 'toggleStorage',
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
      this.storage = new LocalStorage();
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

  private async getEncryptedStorage() {
    this.encryptedStorage ??= EncryptedStorageLayer.getInstance(
      LocalStorageController.ENCRYPTION_DB, LocalStorageController.ENCRYPTION_DB_STORE_NAME
    );

    await this.encryptedStorage.loadEncrypted();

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

  public async set(obj: Partial<Storage>) {
    await this.waitEncryptionToFinish();

    obj = {...obj};

    const encryptableKeys = Object.keys(obj).filter(key => this.encryptableKeys.has(key));

    if(encryptableKeys.length) {
      const values = encryptableKeys.map((key) => obj[key as keyof Storage]);
      const plain = Object.fromEntries(encryptableKeys.map((key, idx) => [key, values[idx]]));
      encryptableKeys.forEach((key) => {
        delete obj[key as keyof Storage];
      });

      await writePasscodeStorage(
        () => this.localStorageProxy<void>('set', plain),
        () => this.encryptedStorageProxy('save', encryptableKeys, values)
      );
    }

    if(Object.keys(obj).length) {
      return this.localStorageProxy<void>('set', obj);
    }
  }

  public async delete(key: StringKey<keyof Storage>) {
    await this.waitEncryptionToFinish();

    const deletePlain = () => this.localStorageProxy<void>('delete', key);
    if(!this.encryptableKeys.has(key)) return deletePlain();

    return writePasscodeStorage(deletePlain, () => this.encryptedStorageProxy('delete', key));
  }

  public async flush() {
    await this.waitEncryptionToFinish();
    if(!this.encryptableKeys.size || !await DeferredIsUsingPasscode.isUsingPasscode()) return;
    await this.encryptedStorageProxy('flush');
  }

  public toggleStorage(enabled: boolean, clearWrite: boolean) {
    return this.localStorageProxy<void>('toggleStorage', enabled, clearWrite);
  }

  private warnAboutEncrypting(methodName: string) {
    if(IS_WORKER) return false;

    this.log.warn(`${methodName} should not be called in a window client, call it only in the MTProto worker`);
    return true;
  }

  /** The `companion` is stored together with the encrypted record */
  public async encryptEncryptable(companion?: IDBStorage.Companion) {
    if(this.warnAboutEncrypting('encryptEncryptable')) return;

    const encryptionDeferred = this.encryptionDeferred = deferredPromise();
    try {
      const encryptableKeys = Array.from(this.encryptableKeys.values());
      const values = await Promise.all(encryptableKeys.map((key) => this.localStorageProxy('get', key, false)));

      const filteredEntries = encryptableKeys
      /*                    */.map((key, idx) => [key, values[idx]])
      /*                    */.filter((entry) => entry[1]);

      const data = Object.fromEntries(filteredEntries);

      this.encryptedStorage = EncryptedStorageLayer.getInstance(
        LocalStorageController.ENCRYPTION_DB, LocalStorageController.ENCRYPTION_DB_STORE_NAME
      );
      const {restore} = await this.encryptedStorage.readForTransition();

      try {
        await this.encryptedStorage.mergeDecrypted(data, companion);

        // Let window clients have the values in cache while we delete them, they might not have the values yet tho
        for(const [key] of filteredEntries) {
          await this.localStorageProxy('set', key, /* onlyLocal = */true);
        }

        for(const [key] of filteredEntries) {
          await this.localStorageProxy('delete', key);
        }
      } catch(error) {
        const rollbackErrors: unknown[] = [];

        for(let i = 0; i < encryptableKeys.length; ++i) {
          try {
            if(values[i] === undefined) await this.localStorageProxy('delete', encryptableKeys[i]);
            else await this.localStorageProxy('set', {[encryptableKeys[i]]: values[i]});
          } catch(rollbackError) {
            rollbackErrors.push(rollbackError);
          }
        }

        try {
          await restore();
        } catch(rollbackError) {
          rollbackErrors.push(rollbackError);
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
   * Reads the encrypted store with the current key, to be awaited under the passcode storage lock before that key
   * is replaced. Fails when another tab has replaced it already
   */
  public async loadEncryptable() {
    if(this.warnAboutEncrypting('loadEncryptable')) return;

    const encryptedStorage = await this.getEncryptedStorage();
    await encryptedStorage.readForTransition();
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

  public async decryptEncryptable() {
    if(this.warnAboutEncrypting('decryptEncryptable')) return;

    const encryptionDeferred = this.encryptionDeferred = deferredPromise();
    try {
      const encryptedStorage = await this.getEncryptedStorage();

      const {entries, restore} = await encryptedStorage.readForTransition();
      const filteredEntries = entries.filter((entry) => this.encryptableKeys.has(entry[0] as any)); // just in case
      const keys = filteredEntries.map(([key]) => key as keyof Storage);
      const previousValues = await Promise.all(keys.map((key) => this.localStorageProxy('get', key, false)));
      const data = Object.fromEntries(filteredEntries);

      try {
        await this.localStorageProxy('set', data);
        await encryptedStorage.clearMigrated();
      } catch(error) {
        const rollbackErrors: unknown[] = [];

        for(let i = 0; i < keys.length; ++i) {
          try {
            if(previousValues[i] === undefined) await this.localStorageProxy('delete', keys[i]);
            else await this.localStorageProxy('set', {[keys[i]]: previousValues[i]});
          } catch(rollbackError) {
            rollbackErrors.push(rollbackError);
          }
        }

        try {
          await restore();
        } catch(rollbackError) {
          rollbackErrors.push(rollbackError);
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
