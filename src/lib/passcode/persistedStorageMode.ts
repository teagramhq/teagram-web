import {getCommonDatabaseState} from '@config/databases/state';
import IDBStorage from '@lib/files/idb';

export async function isPasscodeStorageEnabledPersisted() {
  const commonStorage = new IDBStorage(getCommonDatabaseState(), 'session');
  const [settings, passcode] = await commonStorage.get<unknown>(['settings', 'passcode']) as [
    {passcode?: {enabled?: boolean}} | undefined,
    {recoveryPending?: boolean} | undefined
  ];

  return !!settings?.passcode?.enabled || !!passcode?.recoveryPending;
}
