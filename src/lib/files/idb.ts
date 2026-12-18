/*
 * Originally from:
 * https://github.com/zhukov/webogram
 * Copyright (C) 2014 Igor Zhukov <igor.beatle@gmail.com>
 * https://github.com/zhukov/webogram/blob/master/LICENSE
 */

import {Database} from '@config/databases';
import Modes from '@config/modes';
import compareUint8Arrays from '@helpers/bytes/compareUint8Arrays';
import makeError from '@helpers/makeError';
import safeAssign from '@helpers/object/safeAssign';
import {logger} from '@lib/logger';

/**
 * https://developer.mozilla.org/en-US/docs/Web/API/IDBObjectStore/createIndex
 */
export type IDBIndex = {
  indexName: string,
  keyPath: string,
  objectParameters: IDBIndexParameters
};

export type IDBStore = {
  name: string,
  encryptedName?: string,
  indexes?: IDBIndex[]
};

export type IDBOptions = {
  name?: string,
  storeName: string,
  stores?: IDBStore[],
  version?: number
};

const DEBUG = false;

export class IDB {
  private static INSTANCES: IDB[] = [];
  private openDbPromise: MaybePromise<IDBDatabase>;
  private db: IDBDatabase;
  private storageIsAvailable: boolean;
  private log: ReturnType<typeof logger>;
  private name: string;
  private version: number;
  private stores: IDBStore[];

  constructor(db: Database<any>) {
    safeAssign(this, db);

    if(Modes.test) {
      this.name += '_test';
    }

    this.storageIsAvailable = true;
    this.log = logger(['IDB', db.name].join('-'));
    this.log('constructor');

    this.openDatabase(true);

    IDB.INSTANCES.push(this);
  }

  public isAvailable() {
    return this.storageIsAvailable;
  }

  public openDatabase(createNew = false): IDB['openDbPromise'] {
    if(this.openDbPromise && !createNew) {
      return this.openDbPromise;
    }

    const createIndexes = (os: IDBObjectStore, store: IDBStore) => {
      const indexNames = Array.from(os.indexNames);
      for(const indexName of indexNames) {
        os.deleteIndex(indexName);
      }

      if(!store.indexes?.length) {
        return;
      }

      for(const index of store.indexes) {
        if(os.indexNames.contains(index.indexName)) {
          continue;
        }

        os.createIndex(index.indexName, index.keyPath, index.objectParameters);
      }
    };

    const createObjectStore = (db: IDBDatabase, store: IDBStore) => {
      const os = db.createObjectStore(store.name);
      createIndexes(os, store);
    };

    try {
      var request = indexedDB.open(this.name, this.version);
      if(!request) {
        return Promise.reject();
      }
    } catch(error) {
      this.log.error('error opening db', (error as Error).message);
      this.storageIsAvailable = false;
      return Promise.reject(error);
    }

    let finished = false;
    setTimeout(() => {
      if(!finished) {
        request.onerror(makeError('IDB_CREATE_TIMEOUT') as any as Event);
      }
    }, 3000);

    return this.openDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = (event) => {
        finished = true;
        const db = request.result;
        let calledNew = false;

        this.log('Opened');

        db.onerror = (error) => {
          this.storageIsAvailable = false;
          this.log.error('Error creating/accessing IndexedDB database', error);
          reject(error);
        };

        db.onclose = (e) => {
          this.log.error('closed:', e);
          !calledNew && this.openDatabase();
        };

        db.onabort = (e) => {
          this.log.error('abort:', e);
          const transaction = e.target as IDBTransaction;

          this.openDatabase(calledNew = true);

          if(transaction.onerror) {
            transaction.onerror(e);
          }

          db.close();
        };

        db.onversionchange = (e) => {
          this.log.error('onversionchange, lol?');
        };

        resolve(this.db = db);
      };

      request.onerror = (event) => {
        finished = true;
        this.storageIsAvailable = false;
        this.log.error('Error creating/accessing IndexedDB database', event);
        reject(event);
      };

      request.onupgradeneeded = (event) => {
        finished = true;
        this.log.warn('performing idb upgrade from', event.oldVersion, 'to', event.newVersion);

        const target = event.target as IDBOpenDBRequest;
        const db = target.result;
        this.stores.forEach((store) => {
          /* if(db.objectStoreNames.contains(store.name)) {
            //if(event.oldVersion === 1) {
              db.deleteObjectStore(store.name);
            //}
          } */

          if(!db.objectStoreNames.contains(store.name)) {
            createObjectStore(db, store);
          } else {
            const txn = target.transaction;
            const os = txn.objectStore(store.name);
            createIndexes(os, store);
          }

          if(store.encryptedName && !db.objectStoreNames.contains(store.encryptedName)) {
            db.createObjectStore(store.encryptedName);
          }
        });
      };
    }).then((db) => this.openDbPromise = db);
  }

  // * can't return promise here since some connections can be opened in other threads and it won't resolve
  public async closeDatabase() {
    if(!this.db) {
      return;
    }

    // * overwrite handler to prevent reopening
    this.db.onclose = () => {};
    this.db.close();
  }

  public static create<T extends Database<any>>(db: T) {
    return this.INSTANCES.find((instance) => instance.name === db.name) ?? new IDB(db);
  }

  public static closeDatabases(preserve?: IDB) {
    this.INSTANCES.forEach((storage) => {
      if(preserve && preserve === storage) {
        return;
      }

      storage.closeDatabase();
    });
  }

  public static async closeDatabasesForServer(serverId: string) {
    const {matchesServerDatabase} = await import('./serverDatabaseNames');
    const instances = this.INSTANCES.filter(({name}) => matchesServerDatabase(name, serverId));
    await Promise.all(instances.map(async(storage) => {
      await Promise.resolve(storage.openDbPromise).catch((): undefined => undefined);
      await storage.closeDatabase();
    }));
  }

  /**
   * ! WARNING ! function requires at least one opened connection
   */
  /* public static clearObjectStores() {
    const storage = this.STORAGES[0];
    this.closeDatabases(storage);

    const names = Array.from(storage.db.objectStoreNames);
    const promises = names.map((name) => storage.clear(name));
    return Promise.all(promises);
  } */

  /* public static deleteDatabase() {
    this.closeDatabases();

    const storages = this.STORAGES;
    const dbNames = Array.from(new Set(storages.map((storage) => storage.name)));
    const promises = dbNames.map((dbName) => {
      this.deleteDatabaseByName(dbName);
    });

    return Promise.all(promises);
  } */

  /**
   * Promise will be resolved only when all connections are closed \
   * You can skip waiting since it'll be deleted after all connections are closed
   */
  public static deleteDatabaseByName(dbName: string) {
    return new Promise<void>((resolve, reject) => {
      this.INSTANCES.forEach((storage) => {
        if(storage.name === dbName) {
          return storage.closeDatabase();
        }
      });

      const request = indexedDB.deleteDatabase(dbName);
      request.onerror = () => reject();
      request.onsuccess = () => resolve();
    });
  }
}

namespace IDBStorage {
  export type Entries = Array<[IDBValidKey, any]>
  export type EntryState = {key: IDBValidKey, present: boolean, value?: any};
  export type SourceSnapshot = {storeName: string, entries: Entries};
}

class IDBStorage<T extends Database<any>, StoreName extends string = T['stores'][number]['name']> {
  private log: ReturnType<typeof logger>;
  private storeName: T['stores'][0]['name'];
  private idb: IDB;

  constructor(db: T, storeName: T['stores'][0]['name' | 'encryptedName']) {
    this.storeName = storeName;
    this.log = logger(['IDB', db.name, storeName].join('-'));
    this.idb = IDB.create(db);
  }

  public close() {
    return this.idb.closeDatabase();
  }

  public delete(entryName: string | string[], storeName?: StoreName): Promise<void> {
    // return Promise.resolve();
    const isArray = Array.isArray(entryName);
    if(!isArray) {
      entryName = [].concat(entryName);
    }

    return this.getObjectStore('readwrite', (objectStore) => {
      const promises = (entryName as string[]).map((entryName) => objectStore.delete(entryName));
      return isArray ? promises : promises[0];
    }, DEBUG ? 'delete: ' + (entryName as string[]).join(', ') : '', storeName);
  }

  public deleteAndSave(deleteEntryName: string | string[], saveEntryName: string | string[], value: any | any[], storeName?: StoreName) {
    const deleteNames = Array.isArray(deleteEntryName) ? deleteEntryName : [deleteEntryName];
    const saveNames = Array.isArray(saveEntryName) ? saveEntryName : [saveEntryName];
    const values = Array.isArray(saveEntryName) ? value : [value];
    if(saveNames.length !== values.length) throw new Error('deleteAndSave requires one value per saved key');

    return this.getObjectStore('readwrite', (objectStore) => [
      ...deleteNames.map((name) => objectStore.delete(name)),
      ...saveNames.map((name, index) => objectStore.put(values[index], name))
    ], DEBUG ? `deleteAndSave: ${deleteNames.join(', ')}, ${saveNames.join(', ')}` : '', storeName);
  }

  public async deleteIfValuesMatch(entries: [string, any][], storeName?: StoreName) {
    const results = new Array<'deleted' | 'missing' | 'changed'>(entries.length);
    if(!entries.length) return results;

    await this.getObjectStore('readwrite', (objectStore) => {
      entries.forEach(([entryName, expectedValue], index) => {
        const keyRequest = objectStore.getKey(entryName);
        keyRequest.onsuccess = () => {
          if(keyRequest.result === undefined) {
            results[index] = 'missing';
            return;
          }

          const valueRequest = objectStore.get(entryName);
          valueRequest.onsuccess = () => {
            if(JSON.stringify(valueRequest.result) !== JSON.stringify(expectedValue)) {
              results[index] = 'changed';
              return;
            }

            const deleteRequest = objectStore.delete(entryName);
            deleteRequest.onsuccess = () => results[index] = 'deleted';
          };
        };
      });
      return [];
    }, DEBUG ? `deleteIfValuesMatch: ${entries.map(([name]) => name).join(', ')}` : '', storeName);

    return results;
  }

  public async restoreIfValueMatches(
    entryName: string,
    expected: {present: boolean, value: any},
    previous: {present: boolean, value: any},
    storeName?: StoreName
  ) {
    let restored = false;
    await this.getObjectStore('readwrite', (objectStore) => {
      const keyRequest = objectStore.getKey(entryName);
      keyRequest.onsuccess = () => {
        const present = keyRequest.result !== undefined;
        if(present !== expected.present) return;

        const restore = () => {
          const request = previous.present ? objectStore.put(previous.value, entryName) : objectStore.delete(entryName);
          request.onsuccess = () => restored = true;
        };

        if(!present) {
          restore();
          return;
        }

        const valueRequest = objectStore.get(entryName);
        valueRequest.onsuccess = () => {
          if(JSON.stringify(valueRequest.result) === JSON.stringify(expected.value)) restore();
        };
      };
      return [];
    }, DEBUG ? `restoreIfValueMatches: ${entryName}` : '', storeName);

    return restored;
  }

  public clear(storeName?: StoreName): Promise<void> {
    return this.getObjectStore('readwrite', (objectStore) => objectStore.clear(), DEBUG ? 'clear' : '', storeName);
  }

  public save(entryName: string | string[], value: any | any[], storeName?: StoreName) {
    // const handleError = (error: Error) => {
    //   this.log.error('save: transaction error:', entryName, value, db, error, error && error.name);
    //   if((!error || error.name === 'InvalidStateError')/*  && false */) {
    //     setTimeout(() => {
    //       this.save(entryName, value);
    //     }, 2e3);
    //   } else {
    //     //console.error('IndexedDB saveFile transaction error:', error, error && error.name);
    //   }
    // };

    const isArray = Array.isArray(entryName);
    if(!isArray) {
      entryName = [entryName] as string[];
      value = [value];
    }

    return this.getObjectStore('readwrite', (objectStore) => {
      const promises = (entryName as string[]).map((entryName, idx) => objectStore.put(value[idx], entryName));
      return isArray ? promises : promises[0];
    }, DEBUG ? 'save: ' + (entryName as string[]).join(', ') : '', storeName);
  }

  /** Commits only while the target values and optional full source snapshot still match. */
  public async compareAndWrite(
    expectedEntries: IDBStorage.EntryState[],
    entriesToSave: IDBStorage.Entries,
    entriesToDelete: IDBValidKey[] = [],
    sourceToDelete?: IDBStorage.SourceSnapshot
  ): Promise<boolean> {
    const opened = this.idb.openDatabase();
    const db = opened instanceof Promise ? await opened : opened;
    const storeNames = Array.from(new Set([this.storeName, ...(sourceToDelete ? [sourceToDelete.storeName] : [])]));

    return new Promise<boolean>((resolve, reject) => {
      let transaction: IDBTransaction;
      try {
        transaction = db.transaction(storeNames, 'readwrite', {durability: 'relaxed'});
      } catch(error) {
        reject(error);
        return;
      }

      let abortRequested = false;
      let comparisonFailed = false;
      let transactionError: unknown;
      let checksRemaining = expectedEntries.length + (sourceToDelete ? 1 : 0);
      let writesQueued = false;

      const abort = (error: unknown, compareMismatch = false) => {
        if(abortRequested) return;
        abortRequested = true;
        comparisonFailed = compareMismatch;
        transactionError = error ?? new Error('IndexedDB compare-and-write failed');
        try {
          transaction.abort();
        } catch(abortError) {
          if(compareMismatch) resolve(false);
          else reject(transactionError ?? abortError);
        }
      };

      const sameValue = (left: unknown, right: unknown) => {
        if(left instanceof Uint8Array && right instanceof Uint8Array) return compareUint8Arrays(left, right);
        return JSON.stringify(left) === JSON.stringify(right);
      };
      const commit = () => {
        if(checksRemaining || writesQueued || abortRequested) return;
        writesQueued = true;
        const target = transaction.objectStore(this.storeName);
        entriesToDelete.forEach((key) => target.delete(key));
        entriesToSave.forEach(([key, value]) => target.put(value, key));
        if(sourceToDelete) {
          const sourceStore = transaction.objectStore(sourceToDelete.storeName);
          sourceToDelete.entries.forEach(([key]) => sourceStore.delete(key));
        }
      };

      transaction.onerror = () => {
        transactionError ??= transaction.error;
      };
      transaction.onabort = () => {
        if(comparisonFailed) resolve(false);
        else reject(transactionError ?? transaction.error ?? new Error('IndexedDB compare-and-write aborted'));
      };
      transaction.oncomplete = () => resolve(true);

      const target = transaction.objectStore(this.storeName);
      expectedEntries.forEach(({key, present, value}) => {
        const keyRequest = target.getKey(key);
        keyRequest.onerror = () => abort(keyRequest.error);
        keyRequest.onsuccess = () => {
          if(abortRequested) return;
          const currentIsPresent = keyRequest.result !== undefined;
          if(currentIsPresent !== present) {
            abort(new Error('IndexedDB value changed before compare-and-write'), true);
            return;
          }
          if(!present) {
            checksRemaining--;
            commit();
            return;
          }

          const valueRequest = target.get(key);
          valueRequest.onerror = () => abort(valueRequest.error);
          valueRequest.onsuccess = () => {
            if(abortRequested) return;
            if(!sameValue(valueRequest.result, value)) {
              abort(new Error('IndexedDB value changed before compare-and-write'), true);
              return;
            }
            checksRemaining--;
            commit();
          };
        };
      });

      if(sourceToDelete) {
        const actualEntries: IDBStorage.Entries = [];
        const cursorRequest = transaction.objectStore(sourceToDelete.storeName).openCursor();
        cursorRequest.onerror = () => abort(cursorRequest.error);
        cursorRequest.onsuccess = () => {
          if(abortRequested) return;
          const cursor = cursorRequest.result;
          if(cursor) {
            actualEntries.push([cursor.key, cursor.value]);
            cursor.continue();
            return;
          }

          const sourceMatches = actualEntries.length === sourceToDelete.entries.length && actualEntries.every(([key, value], index) => {
            const [expectedKey, expectedValue] = sourceToDelete.entries[index];
            return sameValue(key, expectedKey) && sameValue(value, expectedValue);
          });
          if(!sourceMatches) {
            abort(new Error(`IndexedDB source store ${sourceToDelete.storeName} changed before compare-and-write`), true);
            return;
          }
          checksRemaining--;
          commit();
        };
      }

      commit();
    });
  }

  // public saveFile(fileName: string, blob: Blob | Uint8Array) {
  //   //return Promise.resolve(blobConstruct([blob]));
  //   if(!(blob instanceof Blob)) {
  //     blob = blobConstruct(blob);
  //   }

  //   return this.save(fileName, blob);
  // }

  /* public saveFileBase64(db: IDBDatabase, fileName: string, blob: Blob | any): Promise<Blob> {
    if(this.getBlobSize(blob) > 10 * 1024 * 1024) {
      return Promise.reject();
    }

    if(!(blob instanceof Blob)) {
      var safeMimeType = blobSafeMimeType(blob.type || 'image/jpeg');
      var address = 'data:' + safeMimeType + ';base64,' + bytesToBase64(blob);
      return this.storagePutB64String(db, fileName, address).then(() => {
        return blob;
      });
    }

    try {
      var reader = new FileReader();
    } catch (e) {
      this.storageIsAvailable = false;
      return Promise.reject();
    }

    let promise = new Promise<Blob>((resolve, reject) => {
      reader.onloadend = () => {
        this.storagePutB64String(db, fileName, reader.result as string).then(() => {
          resolve(blob);
        }, reject);
      }

      reader.onerror = reject;
    });


    try {
      reader.readAsDataURL(blob);
    } catch (e) {
      this.storageIsAvailable = false;
      return Promise.reject();
    }

    return promise;
  }

  public storagePutB64String(db: IDBDatabase, fileName: string, b64string: string) {
    try {
      var objectStore = db.transaction([this.storeName], 'readwrite')
        .objectStore(this.storeName);
      var request = objectStore.put(b64string, fileName);
    } catch(error) {
      this.storageIsAvailable = false;
      return Promise.reject(error);
    }

    return new Promise((resolve, reject) => {
      request.onsuccess = function(event) {
        resolve();
      };

      request.onerror = reject;
    });
  }

  public getBlobSize(blob: any) {
    return blob.size || blob.byteLength || blob.length;
  } */

  public get<T>(entryName: string[], storeName?: StoreName, suppressValueLogging?: boolean): Promise<T[]>;
  public get<T>(entryName: string, storeName?: StoreName, suppressValueLogging?: boolean): Promise<T>;
  public get<T>(entryName: string | string[], storeName?: StoreName, suppressValueLogging = false): Promise<T> | Promise<T[]> {
    // return Promise.reject();

    const isArray = Array.isArray(entryName);
    if(!isArray) {
      if(!entryName) {
        return undefined;
      }

      entryName = [].concat(entryName);
    } else if(!entryName.length) {
      return Promise.resolve([]) as any;
    }

    return this.getObjectStore<T>('readonly', (objectStore) => {
      const promises = (entryName as string[]).map((entryName) => objectStore.get(entryName));
      return isArray ? promises : promises[0];
    }, DEBUG ? 'get: ' + (entryName as string[]).join(', ') : '', storeName, suppressValueLogging);
  }

  private async getObjectStore<T>(
    mode: IDBTransactionMode,
    callback: (objectStore: IDBObjectStore, onComplete: () => void, onError: () => void) => IDBRequest | IDBRequest[],
    log?: string,
    storeName = this.storeName,
    suppressValueLogging = false
  ) {
    let perf: number;

    if(log) {
      perf = performance.now();
      this.log(log + ': start');
    }

    const _db = this.idb.openDatabase();
    const db = _db instanceof Promise ? await _db : _db;

    let resolve: (value: T) => void, reject: (reason?: any) => void;
    const promise = new Promise<T>((a, b) => [resolve, reject] = [a, b]);

    // * https://developer.chrome.com/blog/indexeddb-durability-mode-now-defaults-to-relaxed
    const transaction = db.transaction([storeName], mode, {durability: 'relaxed'});

    // the watchdog starts only once there is a transaction to watch: it used to
    // be armed before the database was even awaited, and its callback reads
    // `transaction` — so whenever opening the database was itself what hung (a
    // blocked upgrade, say), the timeout fired against the temporal dead zone
    // and the ReferenceError killed the worker instead of logging the stall
    const timeout = setTimeout(() => {
      this.log.error('transaction not finished', transaction, log);
    }, 10000);

    const onError = () => {
      clearTimeout(timeout);
      reject(transaction.error);
    };

    const onComplete = (/* what: string */) => {
      clearTimeout(timeout);

      if(log) {
        this.log(log + ': end', performance.now() - perf/* , what */);
      }

      const results = requests.map((r) => r.result);
      resolve(isArray ? results : results[0]);

      if(log) {
        this.log(log + ': resolved', suppressValueLogging ? '[redacted]' : isArray ? results : results[0]);
      }
    };

    transaction.onerror = onError;

    // * have to wait while clearing or setting something
    const waitForTransactionComplete = mode === 'readwrite';
    if(waitForTransactionComplete) {
      transaction.oncomplete = () => onComplete(/* 'transaction' */);
    }

    const callbackResult = callback(transaction.objectStore(storeName), onComplete, onError);
    const isArray = Array.isArray(callbackResult);
    const requests: IDBRequest[] = isArray ? callbackResult : [].concat(callbackResult) as any;

    if(waitForTransactionComplete) {
      return promise;
    }

    const length = requests.length;
    let left = length;

    const onRequestFinished = () => {
      if(transaction.error) {
        return;
      }

      if(!--left) {
        onComplete(/* 'requests' */);
      }
    };

    for(let i = 0; i < length; ++i) {
      const request = requests[i];
      request.onerror = onError;
      request.onsuccess = onRequestFinished;
    }

    return promise;
  }

  public getAll<T>(storeName?: StoreName): Promise<T[]> {
    return this.getObjectStore<T[]>('readonly', (objectStore) => objectStore.getAll(), DEBUG ? 'getAll' : '', storeName);
  }

  public getAllKeys(storeName?: StoreName): Promise<IDBValidKey[]> {
    return this.getObjectStore<IDBValidKey[]>('readonly', (objectStore) => objectStore.getAllKeys(), DEBUG ? 'getAll' : '', storeName);
  }

  public getAllEntries(storeName?: StoreName) {
    const entries: IDBStorage.Entries = [];
    return new Promise<IDBStorage.Entries>((resolve, reject) => {
      this.getObjectStore<T[]>('readonly', (objectStore, onComplete, onError) => {
        const request = objectStore.openCursor();
        request.onsuccess = (event) => {
          const cursor = (event.target as IDBRequest<IDBCursorWithValue | null>).result;
          if(cursor) {
            entries.push([cursor.key, cursor.value])
            cursor.continue();
          } else {
            onComplete();
            resolve(entries);
          }
        };
        request.onerror = onError;
        return [];
      }, DEBUG ? 'getAllEntries' : '', storeName).catch(reject);
    });
  }

  /* public getAllKeys(): Promise<Array<string>> {
    console.time('getAllEntries');
    return this.openDatabase().then((db) => {
      var objectStore = db.transaction([this.storeName], 'readonly')
        .objectStore(this.storeName);
      var request = objectStore.getAllKeys();

      return new Promise((resolve, reject) => {
        request.onsuccess = function(event) {
          // @ts-ignore
          var result = event.target.result;
          resolve(result);
          console.timeEnd('getAllEntries');
        }

        request.onerror = reject;
      });
    });
  } */

  /* public isFileExists(fileName: string): Promise<boolean> {
    console.time('isFileExists');
    return this.openDatabase().then((db) => {
      var objectStore = db.transaction([this.storeName], 'readonly')
        .objectStore(this.storeName);
      var request = objectStore.openCursor(fileName);

      return new Promise((resolve, reject) => {
        request.onsuccess = function(event) {
          // @ts-ignore
          var cursor = event.target.result;
          resolve(!!cursor);
          console.timeEnd('isFileExists');
        }

        request.onerror = reject;
      });
    });
  } */

  /* public getFileWriter(fileName: string, mimeType: string) {
    var fakeWriter = FileManager.getFakeFileWriter(mimeType, (blob) => {
      return this.saveFile(fileName, blob);
    });

    return Promise.resolve(fakeWriter);
  } */
}

export default IDBStorage;
