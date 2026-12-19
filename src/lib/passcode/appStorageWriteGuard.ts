import {isPasscodeStorageEnabledPersisted, withPasscodeStorageMigrationLock} from '@lib/passcode/storageMigrationLock';

type Context<Selection> = {
  load: () => Promise<unknown>,
  getSelection: () => Selection,
  isEncryptable: boolean,
  isEncrypted: (selection: Selection) => boolean,
  hasEncryptionKey: () => boolean,
  createPlainStorage: () => Selection,
  createStorage: () => Promise<Selection>,
  setStorageState: (selection: Selection) => void,
  wrapError: (error: unknown) => Error
};

export async function withAppStorageWrite<Selection, Result>(
  context: Context<Selection>,
  callback: (selection: Selection, migrationLockHeld: boolean) => Promise<Result>
) {
  await context.load();
  const selection = context.getSelection();
  if(!context.isEncryptable) return callback(selection, false);
  if(context.isEncrypted(selection)) {
    if(!context.hasEncryptionKey()) {
      throw context.wrapError(new Error('Passcode is enabled but this worker has no current encryption session; unlock again before saving'));
    }
    return callback(selection, false);
  }

  if((typeof navigator === 'undefined' || !navigator.locks) && !await isPasscodeStorageEnabledPersisted()) {
    return callback(selection, false);
  }

  let enteredLock = false;
  try {
    return await withPasscodeStorageMigrationLock(async() => {
      enteredLock = true;
      if(!await isPasscodeStorageEnabledPersisted()) {
        const plainSelection = context.createPlainStorage();
        context.setStorageState(plainSelection);
        return callback(plainSelection, true);
      }
      if(!context.hasEncryptionKey()) {
        throw context.wrapError(new Error('Passcode is enabled but this worker has no current encryption session; unlock again before saving'));
      }

      const currentSelection = await context.createStorage();
      context.setStorageState(currentSelection);
      return callback(currentSelection, true);
    });
  } catch(error) {
    if(enteredLock) throw error;
    throw context.wrapError(error);
  }
}

export async function withPersistedPasscodeMode<Result>(
  callback: (enabled: boolean) => Promise<Result>,
  migrationLockHeld: boolean
) {
  const check = () => isPasscodeStorageEnabledPersisted().then(callback);
  if(migrationLockHeld || typeof navigator === 'undefined' || !navigator.locks) return check();
  return withPasscodeStorageMigrationLock(check);
}
