import {getCommonDatabaseState} from '@config/databases/state';
import {getServerStoragePrefix} from '@config/serverContext';
import IDBStorage from '@lib/files/idb';

export function withPasscodeStorageMigrationLock<Result>(callback: () => Promise<Result>) {
  if(typeof navigator === 'undefined' || !navigator.locks) return callback();

  return navigator.locks.request(`${getServerStoragePrefix()}passcode-storage-migration`, callback);
}

export async function isPasscodeStorageEnabledPersisted() {
  const commonStorage = new IDBStorage(getCommonDatabaseState(), 'session');
  const [settings, passcode] = await commonStorage.get<unknown>(['settings', 'passcode']) as [
    {passcode?: {enabled?: boolean}} | undefined,
    {recoveryPending?: boolean} | undefined
  ];

  return !!settings?.passcode?.enabled || !!passcode?.recoveryPending;
}
