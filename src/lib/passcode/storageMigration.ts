import {withPasscodeStorageMigrationLock} from '@lib/passcode/storageMigrationLock';
import type {Database} from '@config/databases';
import type EncryptedStorageLayer from '@lib/encryptedStorageLayer';
import type IDBStorage from '@lib/files/idb';
import type {StorageSelection} from '@lib/storage';

const PASSCODE_MIGRATION_BATCH_SIZE = 250;

type StorageEntrySnapshot = {present: boolean, value: any};

export type StorageMigrationContext<T extends Database<any> = Database<any>> = {
  isEncryptable: boolean,
  db: {name: string},
  storeName: string,
  getStorageState: () => StorageSelection<T> | undefined,
  setStorageState: (selection: StorageSelection<T>) => void,
  restoreStorageState: (selection: StorageSelection<T> | undefined) => void,
  getEncryptedStorage: () => Promise<EncryptedStorageLayer<T>>,
  getPlainStorage: () => IDBStorage<T>,
  log: any
};

export type StorageMigrationRegistry = {
  STORAGES: StorageMigrationContext[],
  freezeSavingAsync: (callback: () => Promise<unknown>) => Promise<unknown>
};

export async function toggleEncryptedForAll(
  registry: StorageMigrationRegistry,
  shouldEncrypt: boolean,
  migrationLockHeld = false
) {
  const migrate = () => registry.freezeSavingAsync(async() => {
    const migrated: StorageMigrationContext[] = [];

    try {
      for(const storage of registry.STORAGES) {
        await toggleEncryptedStorage(storage, shouldEncrypt);
        migrated.push(storage);
      }
    } catch(error) {
      const rollbackErrors: unknown[] = [];

      for(const storage of migrated.reverse()) {
        try {
          await toggleEncryptedStorage(storage, !shouldEncrypt);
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

  await withPasscodeStorageMigrationLock(migrate, migrationLockHeld);
}

/**
 * The direction comes from the argument, never the current storage selection: an unopened store
 * would otherwise read from the empty destination and leave its data in the source.
 */
export async function toggleEncryptedStorage(storage: StorageMigrationContext, shouldEncrypt: boolean) {
  if(!storage.isEncryptable) return;

  const encryptedStorage = await storage.getEncryptedStorage();
  const plainStorage = storage.getPlainStorage();
  const getPlainEntries = async() => {
    const entries: [string, any][] = [];
    for(const [name, value] of await plainStorage.getAllEntries()) {
      if(typeof name !== 'string') {
        throw new Error(`Passcode migration encountered a non-string key in ${storage.db.name}/${storage.storeName}`);
      }
      entries.push([name, value]);
    }
    return entries;
  };

  // A storage open can be waiting for the migration lock held by this passcode transition.
  // The open rechecks the persisted mode under that lock before publishing its selection.
  const previousStorage = storage.getStorageState();
  const plainEntries = await getPlainEntries();
  const plainValues = new Map(plainEntries.map(([name, value]) => [name, value]));
  const lastCopiedPlainValues = new Map(plainValues);
  const plainChanges = new Map<string, {written: StorageEntrySnapshot, previous: StorageEntrySnapshot}>();
  const encryptedEntriesToPreserve = new Set<string>();
  let mergeReceipt: any;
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
          storage.log.warn(`skipped rollback of plain storage key ${name} because it changed during migration`);
        }
      } catch(error) {
        encryptedEntriesToPreserve.add(name);
        storage.log.error(`failed to restore plaintext key ${name} during migration rollback`, error);
        rollbackErrors.push(error);
      }
    }

    if(rollbackErrors.length) {
      const preservedNames = Array.from(encryptedEntriesToPreserve).join(', ');
      const rollbackFailure = new Error(
        `Could not restore plaintext keys for ${storage.db.name}/${storage.storeName}; encrypted copies preserved for: ${preservedNames}`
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
      storage.setStorageState({kind: 'encrypted', storage: encryptedStorage});
      let remainingPlainEntries = await getPlainEntries();
      const remainingPlainNames = new Set(remainingPlainEntries.map(([name]) => name));
      const missingSnapshotNames = plainEntries.map(([name]) => name)
      .filter((name: string) => !remainingPlainNames.has(name));
      await removeEncryptedCopiesForMissingPlain(missingSnapshotNames);

      while(remainingPlainEntries.length) {
        const names = remainingPlainEntries.map(([name]: [string, any]) => name);
        for(let index = 0; index < names.length; index += PASSCODE_MIGRATION_BATCH_SIZE) {
          let pendingNames = names.slice(index, index + PASSCODE_MIGRATION_BATCH_SIZE);
          while(pendingNames.length) {
            const currentValues = await plainStorage.get(pendingNames);
            const copiedNames: string[] = [];
            const copiedValues: any[] = [];

            pendingNames.forEach((key: string, valueIndex: number) => {
              const current = currentValues[valueIndex];
              const hadCopiedValue = lastCopiedPlainValues.has(key);
              if(current !== undefined && (!hadCopiedValue ||
                JSON.stringify(current) !== JSON.stringify(lastCopiedPlainValues.get(key)))) {
                copiedNames.push(key);
                copiedValues.push(current);
              }
            });

            if(copiedNames.length) {
              await encryptedStorage.save(copiedNames, copiedValues, true);
              copiedNames.forEach((key: string, valueIndex: number) => {
                const value = copiedValues[valueIndex];
                copiedEncryptedEntries.push({name: key, value: JSON.stringify(value)});
                lastCopiedPlainValues.set(key, value);
              });
            }

            const deletionResults = await plainStorage.deleteIfValuesMatch(
              pendingNames.map((key: string, valueIndex: number) => [key, currentValues[valueIndex]])
            );
            const changedNames: string[] = [];
            const missingNames: string[] = [];
            const deletedUndefinedNames: string[] = [];
            deletionResults.forEach((result: string, valueIndex: number) => {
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

        remainingPlainEntries = await getPlainEntries();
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
        await plainStorage.save(encryptedEntries.map((entry: any[]) => entry[0]), encryptedEntries.map((entry: any[]) => entry[1]));
      }

      await encryptedStorage.clearIfUnchanged(encryptedSnapshot);
      storage.setStorageState({kind: 'plain', storage: plainStorage});
    }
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

    storage.restoreStorageState(previousStorage);

    if(rollbackErrors.length) {
      const preservedNames = Array.from(encryptedEntriesToPreserve);
      const preservationDetails = preservedNames.length ? `; encrypted copies preserved for keys: ${preservedNames.join(', ')}` : '';
      const rollbackFailure = new Error(
        `Could not restore ${storage.db.name}/${storage.storeName} after passcode migration failed${preservationDetails}`
      );
      (rollbackFailure as any).cause = error;
      (rollbackFailure as any).rollbackErrors = rollbackErrors;
      throw rollbackFailure;
    }

    throw error;
  }
}
