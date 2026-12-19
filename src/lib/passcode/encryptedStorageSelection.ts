import type {Database} from '@config/databases';
import IDBStorage from '@lib/files/idb';
import {isPasscodeStorageEnabledPersisted, withPasscodeStorageMigrationLock} from '@lib/passcode/storageMigrationLock';
import type EncryptedStorageLayer from '@lib/encryptedStorageLayer';
import type {StorageSelection} from '@lib/storage';

type Context<T extends Database<any>> = {
  migrationLockHeld: boolean,
  requireEncryptionKey: boolean,
  persistedModeChecked: boolean,
  hasEncryptionKey: () => boolean,
  waitForEncryptionKey: () => Promise<unknown>,
  getPlainStorage: () => IDBStorage<T>,
  getEncryptedStorage: () => Promise<EncryptedStorageLayer<T>>,
  encryptLeftovers: (storage: EncryptedStorageLayer<T>, entries?: IDBStorage.Entries) => Promise<void>
};

export async function createEncryptedStorageSelection<T extends Database<any>>(
  context: Context<T>
): Promise<StorageSelection<T>> {
  const shouldUseEncryptedStorage = context.persistedModeChecked || await withPasscodeStorageMigrationLock(
    isPasscodeStorageEnabledPersisted,
    context.migrationLockHeld
  );
  if(!shouldUseEncryptedStorage) {
    return {kind: 'plain', storage: context.getPlainStorage()};
  }
  if(context.requireEncryptionKey && !context.hasEncryptionKey()) {
    throw new Error('Passcode is enabled but this worker has no current encryption session; unlock again before saving');
  }

  const storage = await context.getEncryptedStorage();
  await storage.ensureLoaded();
  const plainStorage = context.getPlainStorage();
  while(true) {
    const sourceEntries = await plainStorage.getAllEntries();
    if(sourceEntries.length && !context.hasEncryptionKey()) {
      if(context.migrationLockHeld) {
        throw new Error('Passcode recovery cannot wait for the encryption key while holding the migration lock');
      }
      await context.waitForEncryptionKey();
    }

    const result = await withPasscodeStorageMigrationLock(async() => {
      if(!await isPasscodeStorageEnabledPersisted()) return false;

      const entries = await plainStorage.getAllEntries();
      if(entries.length && !context.hasEncryptionKey()) return undefined;
      await context.encryptLeftovers(storage, entries);
      return true;
    }, context.migrationLockHeld);
    if(result === undefined) {
      if(context.migrationLockHeld) {
        throw new Error('Passcode recovery cannot wait for the encryption key while holding the migration lock');
      }
      await context.waitForEncryptionKey();
      continue;
    }
    if(!result) return {kind: 'plain', storage: plainStorage};
    return {kind: 'encrypted', storage};
  }
}
