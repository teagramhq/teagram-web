import {getCommonDatabaseState} from '@config/databases/state';
import noop from '@helpers/noop';
import settleAll from '@helpers/settleAll';
import {withPasscodeSnapshotLock} from '@lib/chatPageSnapshot';
import commonStateStorage from '@lib/commonStateStorage';
import EncryptedStorageLayer from '@lib/encryptedStorageLayer';
import {isPasscodeStoragePersisted, withPasscodeStorageLock} from '@lib/passcode/storageLock';

/**
 * Clears the passcode protected storage for a logout that leaves no account. The record of the accounts goes first,
 * so no tab writes to an encrypted store behind the other clears, and the passcode entry goes last. Until then it is
 * marked `loggingOut`, which keeps the passcode on for the unencrypted store, and it stays when a clear fails. \
 * Waits for a passcode being enabled, removed or recovered
 */
export default function clearPasscodeStorage(clearRest: () => Promise<unknown>[]) {
  return withPasscodeSnapshotLock(async() => {
    const clearRecord = withPasscodeStorageLock(async() => {
      const passcode = await commonStateStorage.get('passcode', false);
      // * unless it is marked, the record stays: it is what keeps the passcode on then
      // * a custom server can have the passcode on without the entry here
      if(passcode || await isPasscodeStoragePersisted()) await commonStateStorage.set({passcode: {...passcode, loggingOut: true}});
      await EncryptedStorageLayer.getInstance(getCommonDatabaseState(), 'localStorage__encrypted').clearLocked();
    });
    await clearRecord.catch(noop); // * reported below, the rest is cleared either way
    await settleAll([clearRecord, ...clearRest()]);
    await commonStateStorage.clear();
  });
}
