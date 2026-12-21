import {getCommonDatabaseState} from '@config/databases/state';
import IDBStorage from '@lib/files/idb';

export async function isPasscodeStorageEnabledPersisted() {
  const commonStorage = new IDBStorage(getCommonDatabaseState(), 'session');
  const [settings, passcode] = await commonStorage.get<unknown>(['settings', 'passcode']) as [
    {passcode?: {enabled?: boolean}} | undefined,
    unknown
  ];

  // Another tab can overwrite settings. Only explicit removal deletes the passcode record.
  return !!passcode || !!settings?.passcode?.enabled;
}
