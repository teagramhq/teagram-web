import {getCommonDatabaseState, getDatabaseState} from '@config/databases/state';
import type {Database} from '@config/databases';
import settleAll from '@helpers/settleAll';
import type {ActiveAccountNumber} from '@lib/accounts/types';
import EncryptedStorageLayer from '@lib/encryptedStorageLayer';
import {isPasscodeStoragePersisted, PasscodeStorageError, withPasscodeStorageLock} from '@lib/passcode/storageLock';

/**
 * Clears the encrypted stores of every account before a passcode is set up. With the passcode off, what a removed one
 * has left there is dead, but would fail the setup: the new key does not open it. The unencrypted stores stay. \
 * Only until the setup is marked: from then on a record can be what that setup has encrypted itself
 */
export default function clearLeftoverRecords() {
  return withPasscodeStorageLock(async() => {
    if(await isPasscodeStoragePersisted()) throw new PasscodeStorageError();

    const databases: Database<any>[] = [
      getCommonDatabaseState(),
      ...([1, 2, 3, 4] as ActiveAccountNumber[]).map(getDatabaseState)
    ];
    await settleAll(databases.flatMap((db) => db.stores.map(({encryptedName}) => {
      return encryptedName && EncryptedStorageLayer.getInstance(db, encryptedName).clearLocked();
    })));
  });
}
