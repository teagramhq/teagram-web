export function withPasscodeStorageMigrationLock<Result>(callback: () => Promise<Result>, lockHeld = false) {
  if(lockHeld) return callback();
  if(typeof navigator === 'undefined' || !navigator.locks) {
    return Promise.reject(new Error(
      'Web Locks are required to update passcode storage. This browser does not support Web Locks. ' +
      'Update your browser before changing passcode settings.'
    ));
  }

  return navigator.locks.request('passcode-storage-migration', callback);
}

export async function isPasscodeStorageEnabledPersisted() {
  const {isPasscodeStorageEnabledPersisted} = await import('@lib/passcode/persistedStorageMode');
  return isPasscodeStorageEnabledPersisted();
}
